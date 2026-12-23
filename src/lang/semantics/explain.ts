// Why and why not: explanations of a tick's facts, computed on demand.
//
// Why: a fact is either input (declared, inserted by an actor or an `at` block, actor
// state, the clock) or derived by a rule. For a derived fact we re-run one of its rules
// with the head's values already bound, and report the solution's bindings and the
// facts, absences and conditions it used. Those facts can be explained in turn. In a
// recursive rule group a fact could be "explained" by itself, so there we evaluate the
// group once more from scratch and only accept solutions whose facts of the group were
// derived before this one: the explanation then always ends.
//
// Why not: for each rule that could give the fact, run its body with the head's values
// bound, one step at a time in the order evaluation uses, and report the first step
// that leaves no candidates, with the reason: no matching row, a `not` whose fact holds,
// a condition that is false, an error.

import { eventRows } from "./events.ts";
import { FloorError, lineOf, type Loc } from "../core/errors.ts";
import type { BodyItem, Expr } from "../core/model.ts";
import { withParams } from "./generics.ts";
import { columnTypes, relLabel, type CompiledProgram, type RuleInfo, type Stratum } from "./checker.ts";
import { EMPTY } from "./formulas.ts";
import { derivationOrder, polarView, possibleOf } from "./engine.ts";
import { hasWild, isPattern, patVars, refs, type Ctx, type DbView, type Step } from "./interp.ts";
import type { Tuple, TupleSet } from "./tuples.ts";
import { Ctor, Env, Rec, Ref, show, tupleKey, typeName, type Value } from "./values.ts";
import { isEmpty, type Ty } from "./types.ts";
import type { Origin, TickRecord } from "./runtime.ts";

/** A fact with some columns left open: null matches any value. */
export type Pattern = readonly (Value | null)[];

export interface Why {
  rel: string;
  tuple: Tuple;
  /** `knows(@ana, "x")`, or a check's, reaction's or watch's own description */
  text: string;
  how: How;
}

export type How =
  | { k: "fact"; loc: Loc } // declared in the program
  | { k: "input"; since: number; by?: Origin } // inserted at tick `since`
  | { k: "state"; since: number; actor: string; messages: number[] } // actor state, as set by these messages of tick `since`
  | { k: "spawned"; since: number } // an actor's kind or constructor argument
  | { k: "clock" }
  | { k: "event"; rel: string }
  | { k: "prev"; tick: number; why?: Why } // read with prev: it held at the end of `tick`
  // view: a check's, reaction's or watch's query. library: a library rule as the library writes it; loc is then where the program uses it
  | { k: "rule"; rule: number; src: string; loc: Loc; bindings: [string, Value][]; premises: Premise[]; view: boolean; library?: string }
  | { k: "unknown"; reason: string };

export type Premise =
  | { k: "fact"; rel: string; tuple: Tuple; text: string; derived: boolean; why?: Why }
  | { k: "absent"; item: string; rel: string; pattern: Pattern; text: string } // a `not` that held
  | { k: "test"; item: string; values: [string, Value][] }; // a condition or binding that held

export interface WhyNot {
  rel: string;
  pattern: Pattern;
  text: string;
  /** Rows that do match: then there is nothing to explain. */
  present: Tuple[];
  /** For an input relation: the last time a matching fact was there. */
  /** how a missing input fact went away; `replaced` is an insert into a keyed relation, `with` the row that took its key */
  removed?: { tick: number; tuple: Tuple; by?: Origin; kind: "deleted" | "replaced" | "clock" | "event" | "state"; messages?: number[]; with?: Tuple };
  input: boolean;
  rules: Miss[];
  /** For a relation with a min/max column: the row of the same group that holds a better value. */
  beaten?: { tuple: Tuple; fn: "min" | "max"; col: string };
  /** Matching facts that are neither true nor false (the well-founded semantics). */
  undef?: Tuple[];
}

export interface Miss {
  rule: number;
  src: string;
  loc: Loc;
  /** A library rule, as the library writes it; `loc` is where the program uses it. */
  library?: string;
  /** The body item that ruled out every candidate, in the program's notation. */
  item?: string;
  itemLoc?: Loc;
  reason: string;
  /** Up to three of the bindings that reached that item. */
  tried: [string, Value][][];
  /** Something to ask next: why a blocking fact holds, or why a needed one doesn't. */
  next?: { k: "why"; rel: string; tuple: Tuple; text: string } | { k: "whyNot"; rel: string; pattern: Pattern; text: string };
}

export interface ExplainLimits {
  /** How deep to explain the facts a rule used. */
  depth?: number;
  /** How many facts to explain in all. */
  nodes?: number;
}

const env0 = new Env(new Map());
const STOP = Symbol("stop");
const MAX_FRONTIER = 5000;
const MAX_SOLUTIONS = 20000;

export class Explainer {
  private orders = new Map<string, Map<string, Map<string, number>>>();

  constructor(readonly prog: CompiledProgram, private readonly history: readonly TickRecord[]) {}

  private db(r: TickRecord): DbView {
    const get = (rel: string) => this.set(r, rel);
    // with undefined facts, `not` holds only of what is certainly false
    return r.undef.size ? polarView(get, possibleOf(get, r.undef)) : { get };
  }

  private set(r: TickRecord, rel: string): TupleSet | undefined {
    if (this.prog.rels.get(rel)?.kind === "event") return eventRows(r, rel);
    return r.derived.get(rel) ?? r.base.get(rel);
  }

  /** A fact as text: a view is shown as its check, reaction or watch. */
  factText(rel: string, t: Pattern): string {
    const info = this.prog.rels.get(rel);
    if (info?.view) return relLabel(this.prog, rel);
    if (info?.kind === "prev" && this.prog.rels.get(info.of!)?.past?.op === "since") return `${relLabel(this.prog, rel)}${this.sinceVals(info.of!, t)}`;
    if (info?.kind === "prev") return `${relLabel(this.prog, rel)}(${t.map((v) => (v === null ? "_" : show(v))).join(", ")})`;
    if (info?.past?.op === "since") return `${relLabel(this.prog, rel)}${this.sinceVals(rel, t)}`;
    if (info?.past) return `${relLabel(this.prog, rel)}(${t.map((v) => (v === null ? "_" : show(v))).join(", ")})`;
    const vals = t.map((v) => (v === null ? "_" : show(v)));
    const inst = info?.instance;
    const g = inst && this.prog.generics.generics.get(inst.of);
    if (inst && g) return `${inst.of}(${withParams(g, inst.shown, vals).join(", ")})`;
    return `${rel}(${vals.join(", ")})`;
  }

  /** The values of a `q since r` answer's variables: ` (c = @ana, t = 3)`. */
  private sinceVals(rel: string, t: Pattern): string {
    const h = this.prog.rels.get(rel)?.past;
    if (h?.op !== "since" || !h.vars.length) return "";
    return ` (${h.vars.map((n, i) => `${n} = ${t[i] === null ? "_" : show(t[i]!)}`).join(", ")})`;
  }

  private itemText(s: Step): string {
    const fe = this.prog.frontend;
    const formula = this.prog.shown.get(s.loc);
    if (fe && formula) {
      try { return fe.printQuery([formula]); } catch { /* below */ }
    }
    const past = s.k === "atom" || s.k === "not" ? this.prog.rels.get(s.rel)?.past : undefined;
    if (fe && past) {
      const item: BodyItem = past.op === "since"
        ? { k: "atom", atom: past.hold, since: past.from, loc: s.loc }
        : { k: s.k as "atom" | "not", atom: { rel: past.of, args: (s as { args: Expr[] }).args, loc: s.loc }, past: past.op, loc: s.loc };
      try { return fe.printQuery([item]); } catch { /* below */ }
    }
    const prevOf = s.k === "atom" || s.k === "not" ? this.prog.rels.get(s.rel)?.of : undefined;
    const shown = (rel: string, args: Expr[]): { rel: string; args: Expr[] } => {
      // an instance is shown as its definition given relations: reach(trusts, x, y)
      const inst = this.prog.rels.get(rel)?.instance;
      const g = inst && this.prog.generics.generics.get(inst.of);
      if (!inst || !g) return { rel, args };
      return { rel: inst.of, args: withParams(g, inst.shown.map((name) => ({ k: "var", name, loc: s.loc }) as Expr), args) };
    };
    const item: BodyItem = s.k === "atom" || s.k === "not"
      ? { k: s.k, atom: { ...shown(prevOf ?? s.rel, s.args), loc: s.loc }, ...(prevOf ? { prev: true as const } : {}), loc: s.loc }
      : s;
    if (!fe) return s.k;
    try { return fe.printQuery([item]); } catch { return s.k; }
  }

  // ------------------------------------------------------------------ why

  /** Why a fact holds at a tick. */
  why(rel: string, tuple: Tuple, tick: number, limits: ExplainLimits = {}): Why {
    const budget = { nodes: limits.nodes ?? 60 };
    return this.explain(rel, tuple, this.record(tick), limits.depth ?? 8, budget);
  }

  private record(tick: number): TickRecord {
    const r = this.history[tick];
    if (!r) throw new FloorError(`No tick ${tick}`);
    return r;
  }

  private explain(rel: string, tuple: Tuple, r: TickRecord, depth: number, budget: { nodes: number }): Why {
    budget.nodes--;
    const text = this.factText(rel, tuple);
    const info = this.prog.rels.get(rel);
    const set = this.set(r, rel);
    if (!info || !set?.has(tuple)) return { rel, tuple, text, how: { k: "unknown", reason: `${text} does not hold at tick ${r.tick}` } };
    if (info.kind === "prev") {
      // %prev.rel at tick t is rel at the end of tick t - 1
      const before = this.history[r.tick - 1];
      const why = before && depth > 0 && budget.nodes > 0 ? this.explain(info.of!, tuple, before, depth - 1, budget) : undefined;
      return { rel, tuple, text, how: { k: "prev", tick: r.tick - 1, why } };
    }
    if (info.kind !== "derived") return { rel, tuple, text, how: this.inputHow(rel, tuple, r) };

    const stratum = this.prog.strata.find((s) => s.rels.includes(rel))!;
    const order = stratum.recursive ? this.order(stratum, r) : null;
    const limit = order ? order.get(rel)!.get(tupleKey(tuple)) ?? Infinity : Infinity;
    const db = this.db(r);
    for (const rule of stratum.rules) {
      if (rule.head.rel !== rel) continue;
      const found = this.solution(rule, tuple, db, order, stratum, limit);
      if (!found) continue;
      const premises = this.premises(rule, found, db, r, depth, budget);
      const bindings = [...found.names()].filter((n) => !n.startsWith("_")).sort().map((n) => [n, found.get(n)!] as [string, Value]);
      return { rel, tuple, text, how: { k: "rule", rule: rule.id, src: rule.src, loc: rule.decl.loc, bindings, premises, view: !!info.view, ...(rule.library ? { library: rule.library } : {}) } };
    }
    return { rel, tuple, text, how: { k: "unknown", reason: "No rule gives it now (it may have been derived from an error's fallback)" } };
  }

  /** Where an input fact came from: walk back through the ticks it has been there. */
  private inputHow(rel: string, tuple: Tuple, r: TickRecord): How {
    const info = this.prog.rels.get(rel)!;
    if (info.kind === "clock") return { k: "clock" };
    if (info.kind === "event") return { k: "event", rel };
    const k = tupleKey(tuple);
    let since = r.tick;
    while (since > 0 && this.history[since - 1].base.get(rel)?.hasKey(k)) since--;
    const at = this.history[since];
    if (info.kind === "state") {
      const actor = (tuple[0] as { id: string }).id;
      if (since === 0 || at.spawned.includes(actor)) return { k: "spawned", since };
      const messages = at.messages.flatMap((m, i) => (m.to.id === actor && m.status === "handled" ? [i] : []));
      return { k: "state", since, actor, messages };
    }
    if (info.kind === "kind" || info.owner) return { k: "spawned", since };
    if (since === 0) {
      const f = this.prog.facts.find((f) => f.rel === rel && tupleKey(f.tuple) === k);
      if (f) return { k: "fact", loc: f.loc };
    }
    return { k: "input", since, by: at.origins.get(rel)?.get(k) };
  }

  /** The order a recursive group's facts are first derived in, at a tick (computed once). */
  private order(s: Stratum, r: TickRecord): Map<string, Map<string, number>> {
    const id = `${r.tick}:${s.index}`;
    let o = this.orders.get(id);
    if (!o) {
      o = derivationOrder(this.prog, s, r.base as Map<string, TupleSet>, r.derived as Map<string, TupleSet>, r.undef);
      this.orders.set(id, o);
    }
    return o;
  }

  /** A solution of the rule that gives the tuple; in a recursive group, one that uses only earlier facts of the group. */
  private solution(rule: RuleInfo, tuple: Tuple, db: DbView, order: Map<string, Map<string, number>> | null, s: Stratum, limit: number): Env | null {
    const interp = this.prog.interp;
    let env: Env | null = env0;
    for (let i = 0; i < tuple.length && env; i++) {
      const p = rule.head.args[i];
      if (isPattern(p)) env = interp.match(p, tuple[i], env);
    }
    if (!env) return null;
    const ctx: Ctx = { db };
    const want = tupleKey(tuple);
    let best: Env | null = null;
    let bestRank = Infinity;
    let n = 0;
    try {
      interp.run(rule.plan.steps, 0, env, ctx, (e) => {
        if (tupleKey(rule.head.args.map((a) => interp.eval(a, e, ctx))) !== want) return;
        if (!order) { best = e; throw STOP; }
        let rank = -1;
        for (const step of rule.plan.steps) {
          if (step.k !== "atom" || !s.rels.includes(step.rel)) continue;
          const t = this.matched(step, e, db);
          rank = Math.max(rank, t ? order.get(step.rel)!.get(tupleKey(t)) ?? Infinity : Infinity);
        }
        if (rank < limit && rank < bestRank) { best = e; bestRank = rank; }
        if (++n > MAX_SOLUTIONS) throw STOP;
      });
    } catch (err) {
      if (err !== STOP) {
        if (err instanceof FloorError) return best;
        throw err;
      }
    }
    return best;
  }

  /** The row a positive atom matched in a solution. */
  private matched(step: Extract<Step, { k: "atom" | "not" }>, env: Env, db: DbView): Tuple | null {
    const interp = this.prog.interp;
    const set = db.get(step.rel);
    if (!set) return null;
    const cols: number[] = [], vals: Value[] = [], open: number[] = [];
    step.args.forEach((a, j) => {
      if (a.k === "wild") return;
      if (isPattern(a) && (hasWild(a) || ![...patVars(a)].every((n) => env.has(n)))) { open.push(j); return; }
      cols.push(j);
      vals.push(interp.eval(a, env, { db }));
    });
    let found: Tuple | null = null;
    set.some(cols, vals, (t) => open.every((j) => interp.match(step.args[j], t[j], env)) && !!(found = t));
    return found;
  }

  private premises(rule: RuleInfo, e: Env, db: DbView, r: TickRecord, depth: number, budget: { nodes: number }): Premise[] {
    const steps = [...(rule.written ?? rule).plan.steps].sort((a, b) => a.loc.offset - b.loc.offset);
    const out: Premise[] = [];
    for (const s of steps) {
      if (s.k === "atom") {
        const t = this.matched(s, e, db);
        if (!t) continue;
        const derived = this.prog.rels.get(s.rel)?.kind === "derived";
        const p: Premise = { k: "fact", rel: s.rel, tuple: t, text: this.factText(s.rel, t), derived };
        if (depth > 0 && budget.nodes > 0) p.why = this.explain(s.rel, t, r, depth - 1, budget);
        out.push(p);
      } else if (s.k === "not") {
        const pattern = this.pattern(s.args, e, db);
        out.push({ k: "absent", item: this.itemText(s), rel: s.rel, pattern, text: this.factText(s.rel, pattern) });
      } else {
        const names = refs(s.e);
        if (s.k !== "guard") patVars(s.pat, names);
        const values = [...names].filter((n) => e.has(n) && !n.startsWith("_")).sort().map((n) => [n, e.get(n)!] as [string, Value]);
        out.push({ k: "test", item: this.itemText(s), values });
      }
    }
    return out;
  }

  /** An atom's arguments as a pattern: bound values, null where still open. */
  private pattern(args: Expr[], env: Env, db: DbView): Pattern {
    const interp = this.prog.interp;
    return args.map((a) => {
      if (a.k === "wild") return null;
      if (isPattern(a) && (hasWild(a) || ![...patVars(a)].every((n) => env.has(n)))) return null;
      try { return interp.eval(a, env, { db }); } catch { return null; }
    });
  }

  // ------------------------------------------------------------------ why not

  /** Why no fact matches the pattern at a tick. */
  whyNot(rel: string, pattern: Pattern, tick: number): WhyNot {
    const r = this.record(tick);
    const info = this.prog.rels.get(rel);
    if (!info) throw new FloorError(this.prog.interp.unknownRel(rel));
    if (pattern.length !== info.arity) throw new FloorError(`Relation '${rel}' has ${info.arity} column${info.arity === 1 ? "" : "s"}`);
    const text = this.factText(rel, pattern);
    const present = this.matching(this.set(r, rel), pattern);
    const out: WhyNot = { rel, pattern, text, present, input: info.kind !== "derived", rules: [] };
    if (present.length) return out;
    const undef = this.matching(r.undef.get(rel), pattern);
    if (undef.length) out.undef = undef;
    if (info.kind !== "derived") {
      for (let t = r.tick - 1; t >= 0; t--) {
        const before = this.matching(this.set(this.history[t], rel), pattern);
        if (!before.length) continue;
        const gone = before[0];
        const at = this.history[t + 1];
        if (info.kind === "clock" || info.kind === "event") out.removed = { tick: t + 1, tuple: gone, kind: info.kind };
        else if (info.kind === "state") {
          const actor = (gone[0] as Ref).id;
          const messages = at.messages.flatMap((m, i) => (m.to.id === actor && m.status === "handled" ? [i] : []));
          out.removed = { tick: t + 1, tuple: gone, kind: "state", messages };
        } else {
          const by = at.origins.get(rel)?.get(tupleKey(gone));
          const keys = info.keys;
          const successor = keys && at.base.get(rel)?.lookup(keys, keys.map((i) => gone[i]))[0];
          out.removed = successor
            ? { tick: t + 1, tuple: gone, kind: "replaced", by, with: successor }
            : { tick: t + 1, tuple: gone, kind: "deleted", by };
        }
        break;
      }
      return out;
    }
    const lat = info.lattice;
    if (lat && pattern[lat.col] !== null) {
      const group = info.cols.map((_, i) => i).filter((i) => i !== lat.col);
      if (group.every((i) => pattern[i] !== null)) {
        const best = this.set(r, rel)?.lookup(group, group.map((i) => pattern[i]!))[0];
        if (best) out.beaten = { tuple: best, fn: lat.fn, col: info.cols[lat.col] };
      }
    }
    const db = this.db(r);
    for (const rule of this.prog.rules) if (rule.head.rel === rel) out.rules.push(this.miss(rule, pattern, db, r.tick));
    return out;
  }

  private matching(set: TupleSet | undefined, pattern: Pattern): Tuple[] {
    if (!set) return [];
    const cols: number[] = [], vals: Value[] = [];
    pattern.forEach((v, i) => { if (v !== null) { cols.push(i); vals.push(v); } });
    const out: Tuple[] = [];
    set.some(cols, vals, (t) => out.push(t) >= 20);
    return out;
  }

  /** Why a query has no answers at a tick: the first of its items that rules out every candidate. */
  whyNotQuery(body: BodyItem[], src: string, tick: number): WhyNot {
    const r = this.record(tick);
    const plan = this.prog.interp.cachedPlan(body, new Set()), written = { plan: this.prog.interp.writtenPlan(body, new Set()) };
    const loc = body[0]?.loc ?? { line: 1, col: 1, offset: 0, end: 0 };
    const rule = { id: -1, src, plan, written, head: { rel: "", args: [], loc }, decl: { loc } } as unknown as RuleInfo;
    const db = this.db(r);
    const present: Tuple[] = [];
    try {
      this.prog.interp.run(plan.steps, 0, env0, { db, now: r.tick }, (e) => {
        present.push(plan.locals.map((n) => e.get(n)!));
        if (present.length >= 20) throw STOP;
      });
    } catch (err) {
      if (err !== STOP && !(err instanceof FloorError)) throw err;
    }
    const out: WhyNot = { rel: "", pattern: [], text: src, present, input: false, rules: [] };
    if (!present.length) out.rules.push(this.miss(rule, [], db, r.tick));
    return out;
  }

  private miss(rule: RuleInfo, pattern: Pattern, db: DbView, now?: number): Miss {
    const interp = this.prog.interp;
    const base = { rule: rule.id, src: rule.src, loc: rule.decl.loc, ...(rule.library ? { library: rule.library } : {}), tried: [] as [string, Value][][] };
    let env: Env | null = env0;
    for (let i = 0; i < pattern.length; i++) {
      const p = rule.head.args[i], v = pattern[i];
      if (v === null || !isPattern(p)) continue;
      const next: Env | null = interp.match(p, v, env!);
      if (!next) {
        const col = this.prog.rels.get(rule.head.rel)!.cols[i] ?? `column ${i + 1}`;
        return { ...base, reason: `This rule's ${col} is ${this.prog.frontend?.printExpr(p) ?? "fixed"}, never ${show(v)}` };
      }
      env = next;
    }
    const ctx: Ctx = { db, now };
    let frontier: Env[] = [env!];
    const { steps } = (rule.written ?? rule).plan;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const next: Env[] = [];
      let error: FloorError | null = null;
      for (const e of frontier) {
        try {
          interp.run([s], 0, e, ctx, (e2) => { if (next.push(e2) >= MAX_FRONTIER) throw STOP; });
        } catch (err) {
          if (err === STOP) break;
          if (!(err instanceof FloorError)) throw err;
          error ??= err;
        }
      }
      if (next.length) { frontier = next; continue; }
      const tried = frontier.slice(0, 3).map((e) => this.bindings(e));
      const at = { ...base, item: this.itemText(s), itemLoc: s.loc, tried };
      if (error) return { ...at, reason: `It fails with an error: ${error.message}` };
      return { ...at, ...this.blocked(s, frontier, db, now) };
    }
    // every step had solutions: the head gives other facts
    const produced = new Map<string, Tuple>();
    for (const e of frontier) {
      try {
        const t = rule.head.args.map((a) => interp.eval(a, e, ctx));
        produced.set(tupleKey(t), t);
      } catch (err) { if (!(err instanceof FloorError)) throw err; }
    }
    const some = [...produced.values()].slice(0, 3).map((t) => this.factText(rule.head.rel, t));
    return { ...base, reason: some.length ? `The rule's body holds, but it gives ${some.join(", ")}${produced.size > 3 ? ", …" : ""} instead` : "The rule's head can't be evaluated" };
  }

  private bindings(e: Env): [string, Value][] {
    return [...e.names()].filter((n) => !n.startsWith("_")).sort().map((n) => [n, e.get(n)!]);
  }

  /** Why a step left no candidates. */
  private blocked(s: Step, frontier: Env[], db: DbView, now?: number): Pick<Miss, "reason" | "next"> {
    const interp = this.prog.interp;
    const e = frontier[0];
    const many = frontier.length > 1 ? ` (for any of the ${frontier.length} candidates; the first is shown)` : "";
    if (s.k === "atom") {
      const pattern = this.pattern(s.args, e, db);
      const text = this.factText(s.rel, pattern);
      const hints = this.columnHints(s.rel, pattern, db);
      const derived = this.prog.rels.get(s.rel)?.kind === "derived";
      return {
        reason: `No ${relLabel(this.prog, s.rel)} row matches ${text}${many}${hints.length ? `: ${hints.join("; ")}` : ""}`,
        next: derived ? { k: "whyNot", rel: s.rel, pattern, text } : undefined,
      };
    }
    if (s.k === "not") {
      const pattern = this.pattern(s.args, e, db);
      const row = this.matched(s, e, db);
      return {
        reason: `${row ? this.factText(s.rel, row) : this.factText(s.rel, pattern)} holds${many}`,
        next: row && this.prog.rels.get(s.rel)?.kind === "derived" ? { k: "why", rel: s.rel, tuple: row, text: this.factText(s.rel, row) } : undefined,
      };
    }
    const names = new Set<string>();
    refs(s.e, names);
    const vals = [...names].filter((n) => e.has(n) && !n.startsWith("_")).map((n) => `${n} = ${show(e.get(n)!)}`).join(", ");
    if (s.k === "guard") {
      const { found, next } = this.counterexample(s.e, e, db, now);
      return { reason: `It is false${vals ? ` for ${vals}` : ""}${many}${found}`, ...(next ? { next } : {}) };
    }
    let v: Value | undefined;
    try { v = interp.eval(s.e, e, { db }); } catch { /* reported as an error above */ }
    if (s.k === "in") return { reason: Array.isArray(v) && !v.length ? `The list is empty${many}` : `No element matches${many}` };
    const held = [...patVars(s.pat)].filter((n) => e.has(n) && !n.startsWith("_")).map((n) => `${n} = ${show(e.get(n)!)}`).join(", ");
    if (v === undefined) return { reason: `It can't be evaluated${many}` };
    if (s.k === "bind" && s.solve) {
      // run backwards (see solve.ts): no value of the unknowns gives v
      const unknown = [...refs(s.pat)].filter((n) => !e.has(n) && !interp.globals.has(n));
      const text = this.prog.frontend?.printExpr(s.pat) ?? "it";
      return { reason: `No value of ${unknown.join(", ")} makes ${text} equal ${show(v)}${many}` };
    }
    return { reason: `It gives ${show(v)}${held ? `, but ${held}` : ", which doesn't match"}${many}` };
  }

  /** For a `forall` or `not (…)` that is false (see formulas.ts): a solution of the query that should have none. */
  private counterexample(e: Expr, env: Env, db: DbView, now?: number): { found: string; next?: Miss["next"] } {
    const none = { found: "" };
    if (e.k !== "call" || e.fn.k !== "var" || e.fn.name !== EMPTY || e.args[0]?.k !== "comp") return none;
    const interp = this.prog.interp, { body } = e.args[0], had = env.names();
    const bound = new Set([...refs(e.args[0])].filter((n) => had.has(n)));
    let first: Env | undefined;
    try {
      interp.run(interp.cachedPlan(body, bound).steps, 0, env, { db, now }, (e2) => { first = e2; throw STOP; });
    } catch (err) { if (err !== STOP && !(err instanceof FloorError)) throw err; }
    if (!first) return none;
    const at = first;
    const vals = [...at.names()].filter((n) => !had.has(n) && !/^[_%]/.test(n)).sort().map((n) => `${n} = ${show(at.get(n)!)}`);
    // forall q { r }: what is missing is r
    const last = body[body.length - 1];
    const pattern = last?.k === "not" && !last.prev && this.prog.rels.get(last.atom.rel)?.kind === "derived" ? this.pattern(last.atom.args, at, db) : undefined;
    return {
      found: vals.length ? `. A counterexample: ${vals.join(", ")}` : "",
      ...(pattern && last.k === "not" ? { next: { k: "whyNot" as const, rel: last.atom.rel, pattern, text: this.factText(last.atom.rel, pattern) } } : {}),
    };
  }

  /** For columns a row would need: is the value anywhere in that column at all? */
  private columnHints(rel: string, pattern: Pattern, db: DbView): string[] {
    const set = db.get(rel);
    const info = this.prog.rels.get(rel)!;
    if (!set?.some([], [], () => true)) return [`${relLabel(this.prog, rel)} is empty`];
    const printed = columnTypes(this.prog, rel);
    const tys = info.kind === "state" ? [{ refs: new Set([info.owner!]) }, this.prog.typing.fields.get(rel)] : this.prog.typing.rels.get(rel);
    const out: string[] = [];
    pattern.forEach((v, i) => {
      if (v === null || set.some([i], [v], () => true)) return;
      const col = !info.cols[i] || /^c\d+$/.test(info.cols[i]) ? `column ${i + 1}` : `'${info.cols[i]}'`;
      const ty = tys?.[i];
      const clash = ty && !isEmpty(ty) && !fits(v, ty) ? ` (${article(typeName(v))}; the column holds ${printed[i]})` : "";
      out.push(`no row has ${show(v)} in ${col}${clash}`);
    });
    return out;
  }
}

/** Could a value be of this type? Only the kind of value is compared. */
function fits(v: Value, t: Ty): boolean {
  if (t.any) return true;
  if (typeof v === "number") return !!t.num;
  if (typeof v === "string") return !!t.str;
  if (typeof v === "boolean") return !!t.bool;
  if (Array.isArray(v)) return !!t.list;
  if (v instanceof Ref) return !!t.refs?.size;
  if (v instanceof Ctor) return !!t.ctors?.has(v.name);
  if (v instanceof Rec) return !!t.rec;
  return !!t.fn;
}

const article = (w: string) => `${/^[aeiou]/i.test(w) ? "an" : "a"} ${w}`;

/** An explanation as indented text, for the command line and tests. */
export function formatWhy(w: Why, indent = ""): string {
  const lines: string[] = [];
  const how = w.how;
  const head = `${indent}${w.text}`;
  switch (how.k) {
    case "fact": lines.push(`${head}  — a fact (${lineOf(how.loc)})`); break;
    case "clock": lines.push(`${head}  — the clock`); break;
    case "event": lines.push(`${head}  — ${how.rel === "received" ? "a message handled" : "emitted"} this tick`); break;
    case "prev":
      lines.push(`${head}  — it held at the end of tick ${how.tick}`);
      if (how.why) lines.push(formatWhy(how.why, indent + "    "));
      break;
    case "spawned": lines.push(`${head}  — set when the actor was spawned (tick ${how.since})`); break;
    case "state": lines.push(`${head}  — actor state since tick ${how.since}${how.messages.length ? `, set handling ${how.messages.length} message${how.messages.length > 1 ? "s" : ""}` : ""}`); break;
    case "input": lines.push(`${head}  — inserted at tick ${how.since}${how.by ? ` by ${how.by.from}` : ""}`); break;
    case "unknown": lines.push(`${head}  — ${how.reason}`); break;
    case "rule": {
      const by = how.view ? `its query holds at ${lineOf(how.loc)}` : how.library ? `by the library's rule \`${how.library}\`, used at ${lineOf(how.loc)}` : `by the rule at ${lineOf(how.loc)}`;
      lines.push(`${head}  — ${by}${how.bindings.length ? `, with ${how.bindings.map(([n, v]) => `${n} = ${show(v)}`).join(", ")}` : ""}`);
      for (const p of how.premises) {
        if (p.k === "fact") lines.push(p.why ? formatWhy(p.why, indent + "  ") : `${indent}  ${p.text}`);
        else if (p.k === "absent") lines.push(`${indent}  ${p.item}: no ${p.text}`);
        else lines.push(`${indent}  ${p.item}${p.values.length ? `  (${p.values.map(([n, v]) => `${n} = ${show(v)}`).join(", ")})` : ""}`);
      }
    }
  }
  return lines.join("\n");
}

export function formatWhyNot(w: WhyNot): string {
  if (w.present.length) return `${w.text} holds: ${w.present.slice(0, 3).map((t) => `(${t.map(show).join(", ")})`).join(", ")}`;
  if (w.input) {
    const r = w.removed;
    if (r?.kind === "clock") return `${w.text} is not there: the clock moved on at tick ${r.tick}`;
    if (r?.kind === "event") return `${w.text} is not there: it was at tick ${r.tick - 1}, and an event holds for one tick`;
    if (r?.kind === "state") return `${w.text} is not there: the actor's state changed at tick ${r.tick}`;
    if (r?.kind === "replaced") return `${w.text} is not there: ${w.rel}(${r.with!.map(show).join(", ")}) replaced it at tick ${r.tick}${r.by ? `, inserted by ${r.by.from}` : ""}`;
    if (r) return `${w.text} is not there: it was deleted at tick ${r.tick}${r.by ? ` by ${r.by.from}` : ""}`;
    return `${w.text} is not there: it is not a fact, and nothing has inserted it`;
  }
  if (w.undef?.length) {
    const facts = w.undef.slice(0, 3).map((t) => `${w.rel}(${t.map(show).join(", ")})`).join(", ");
    return `${w.text} is undefined (${facts}): it depends on itself through 'not', and has no founded answer, true or false. ` +
      `Rules read it as not holding, and 'not' of it as not holding either.`;
  }
  if (w.beaten) {
    const b = w.beaten;
    return `${w.text} does not hold: ${w.rel} keeps the ${b.fn === "min" ? "smallest" : "largest"} ${b.col}, and ${w.rel}(${b.tuple.map(show).join(", ")}) has a ${b.fn === "min" ? "smaller" : "larger"} one`;
  }
  if (!w.rules.length) return `${w.text}: no rule gives ${w.rel}`;
  const where = (m: Miss) => (m.rule < 0 ? "" : m.library ? `the library's rule \`${m.library}\`, used at ${lineOf(m.loc)}: ` : `rule at ${lineOf(m.loc)}: `);
  return [`${w.text} does not hold:`, ...w.rules.map((m) => `  ${where(m)}${m.item ? `${m.item} — ` : ""}${m.reason}`)].join("\n");
}

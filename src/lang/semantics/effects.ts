// Effects: what a piece of code can do besides compute a value.
//
// Floor's tick already works like an effect handler. Code never changes the world
// while it runs: it *requests* changes, and the tick decides what they mean. Reads
// are answered from the snapshot taken at the start of the tick; inserts, deletes,
// spawns and state updates are buffered and applied together; messages wait for the
// next tick; effects for the host wait until the tick commits; a failed `never`
// throws all the requests away. (`Ctx` in interp.ts is the run-time side of this:
// the capabilities a piece of code was given.)
//
// So each place code can be written is a context that handles some effects and not
// others. This module names the effects, infers which ones each declaration uses,
// and checks them against one table (CONTEXTS) instead of a special case per rule:
//
//   functions are pure                 fn          handles nothing
//   rules can read but not `now`       rule        handles reads
//   reactions can't insert or spawn    when        handles reads, time, sends, emits
//   `self` and `:=` only in actors     handler     handles everything
//   ...
//
// A function or handler may declare its effects (`fn f(p) ! reads = ...`,
// `on go(to) ! state, writes { ... }`). A declared row must cover what the body does,
// and a function that declares `reads` may read facts: it can then only be used where
// reading is allowed. Effects are charged where code is *written* or a function is
// *named*, not where a function value is finally called, so no effect polymorphism is
// needed: `xs.map(x => len([c for parent(x, c)]))` reads where the lambda is written.

import { SENDER } from "./clauses.ts";
import type { BodyItem, Decl, EffectKind, Expr, Stmt, TestQuery } from "../core/model.ts";
import { EFFECTS } from "../core/model.ts";
import { FloorError, NOWHERE, type Loc } from "../core/errors.ts";
import { quoteWord, type Concept, type Frontend } from "../core/frontend.ts";
import { boundBy, itemRel, patVars, type Interp } from "./interp.ts";

export { EFFECTS };
export type { EffectKind };

/** Where code can be written. Each handles a fixed set of effects (CONTEXTS). */
export type Context =
  | "fn" | "value" | "init" | "rule" | "check" | "show" | "test" | "when" | "at" | "handler" | "console";

interface ContextInfo {
  /** The effects this context handles. A function's row is its declared effects instead. */
  allows: readonly EffectKind[];
  /** How a person would name it, e.g. "a `when` reaction"; `{q:when}` spells a keyword. */
  name: string;
}

export const CONTEXTS: Record<Context, ContextInfo> = {
  fn: { allows: [], name: "a function" },
  value: { allows: [], name: "a value computed when the program loads" },
  init: { allows: [], name: "a state field's initial value" },
  rule: { allows: ["reads"], name: "a rule" },
  check: { allows: ["reads", "time"], name: "a check" },
  show: { allows: ["reads", "time"], name: "a {q:show}" },
  test: { allows: ["reads", "time"], name: "a test" },
  when: { allows: ["reads", "time", "sends", "emits"], name: "a {q:when} reaction" },
  at: { allows: ["reads", "time", "writes", "spawns", "sends", "emits"], name: "an at block" },
  handler: { allows: EFFECTS, name: "a handler" },
  console: { allows: ["reads", "time", "sends", "emits"], name: "input from outside" },
};

/** What each effect means, for people. */
export const EFFECT_MEANING: Record<EffectKind, string> = {
  reads: "reads facts as of the start of the tick (relations, actors' public state, lookups)",
  time: "reads the clock, {q:now}",
  state: "is an actor: uses {q:self} or changes its own state with {q:assign}",
  writes: "inserts or deletes facts, at the end of the tick",
  spawns: "creates actors, at the end of the tick",
  sends: "sends messages, delivered next tick",
  emits: "emits effects for the host, after the tick commits",
};

/**
 * Four steps from pure code to code that changes the world. A row's tier is the
 * first one that contains it: the "transitions" a reader sees between paradigms.
 */
export const TIERS: { name: string; effects: readonly EffectKind[]; means: string }[] = [
  { name: "pure", effects: [], means: "computes a value; the same inputs always give the same output" },
  { name: "reads", effects: ["reads", "time"], means: "observes the world as it is this tick" },
  { name: "requests", effects: ["reads", "time", "sends", "emits"], means: "asks for something to happen later: a message, an effect" },
  { name: "changes", effects: EFFECTS, means: "changes the world at the end of the tick" },
];

export function tierOf(effects: Iterable<EffectKind>): string {
  const set = [...effects];
  return TIERS.find((t) => set.every((e) => t.effects.includes(e)))!.name;
}

/** One use of an effect: where, and what it does, e.g. "inserts into 'knows'". */
export interface Use { effect: EffectKind; what: string; loc: Loc }

/** The effects of one declaration, or of one handler of an actor. */
export interface EffectRow {
  /** e.g. "fn feel", "on Character.go", "when #2", "rule together" */
  label: string;
  context: Context;
  loc: Loc;
  /** What the code does, in the order Floor lists effects. */
  effects: EffectKind[];
  /** Declared with `!`, for functions and handlers. */
  declared?: EffectKind[];
  uses: Use[];
}

export interface EffectResult {
  rows: EffectRow[];
  /** Function name -> its declared effects (functions without a declaration are pure). */
  fnEffects: Map<string, EffectKind[]>;
  /** Function name -> every relation it reads, following calls to other reading functions. */
  fnReads: Map<string, Set<string>>;
}

const order = (s: Iterable<EffectKind>): EffectKind[] => EFFECTS.filter((e) => [...s].includes(e));

/**
 * Infer effects for a whole program, and report every effect used where its context
 * doesn't handle it. `fail` receives each error; it is called once per declaration
 * at most (the first problem), so one mistake doesn't produce a cascade.
 */
export function checkEffects(decls: Decl[], interp: Interp, frontend: Frontend | null, fail: (e: FloorError, d: Decl) => void, actorOnly = false): EffectResult {
  const fnEffects = new Map<string, EffectKind[]>();
  const fnDecls = new Map<string, Extract<Decl, { k: "fn" }>>();
  for (const d of decls) {
    if (d.k !== "fn") continue;
    fnDecls.set(d.name, d);
    fnEffects.set(d.name, d.effects ? order(d.effects) : []);
  }
  const ctx = new Ctxt(interp, frontend, fnEffects, actorOnly);

  // Relations a reading function reads, through other reading functions too.
  const fnReads = new Map<string, Set<string>>();
  const direct = new Map<string, { rels: Set<string>; calls: Set<string> }>();
  for (const [name, d] of fnDecls) {
    if (!fnEffects.get(name)!.includes("reads")) continue;
    const rels = new Set<string>(), calls = new Set<string>();
    for (const u of ctx.expr(d.body, new Set(d.params))) {
      if (u.rel) rels.add(u.rel);
      if (u.fn) calls.add(u.fn);
    }
    direct.set(name, { rels, calls });
  }
  for (const name of direct.keys()) {
    const seen = new Set<string>(), out = new Set<string>(), todo = [name];
    while (todo.length) {
      const f = todo.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const dd = direct.get(f);
      if (!dd) continue;
      dd.rels.forEach((r) => out.add(r));
      todo.push(...dd.calls);
    }
    fnReads.set(name, out);
  }

  const rows: EffectRow[] = [];
  const row = (d: Decl, label: string, context: Context, loc: Loc, uses: Use[], declared?: EffectKind[]) => {
    const r: EffectRow = { label, context, loc, effects: order(new Set(uses.map((u) => u.effect))), uses, ...(declared ? { declared } : {}) };
    rows.push(r);
    const problem = ctx.judge(r);
    if (problem) fail(problem, d);
    return r;
  };

  for (const d of decls) {
    switch (d.k) {
      case "fn": {
        if (d.effects) {
          const bad = d.effects.find((e) => !EFFECTS.includes(e));
          if (bad) { fail(new FloorError(`Unknown effect '${bad}'. Effects are ${EFFECTS.join(", ")}`, d.loc), d); break; }
          const notFn = d.effects.find((e) => e !== "reads" && e !== "time");
          if (notFn) {
            fail(new FloorError(`A function can declare only reads and time: it computes a value, and ${notFn} needs statements. Write a handler for that.`, d.loc), d);
            break;
          }
        }
        row(d, `fn ${d.name}`, "fn", d.loc, ctx.expr(d.body, new Set(d.params)), d.effects ? order(d.effects) : undefined);
        break;
      }
      case "fact": row(d, "fact", "value", d.loc, d.atoms.flatMap((a) => a.args.flatMap((x) => ctx.expr(x, new Set())))); break;
      case "show": row(d, "show", "show", d.loc, ctx.body(d.body, new Set())); break;
      case "spawn": row(d, `spawn @${d.name}`, "value", d.loc, d.args.flatMap((x) => ctx.expr(x, new Set()))); break;
      case "rule": {
        const uses = [...ctx.body(d.body, new Set()), ...d.head.args.flatMap((x) => ctx.expr(x, new Set()))];
        row(d, `rule ${d.head.rel}`, "rule", d.loc, uses);
        break;
      }
      case "check": row(d, d.level, "check", d.loc, [...ctx.body(d.body, new Set()), ...ctx.expr(d.message, new Set())]); break;
      case "when": row(d, "when", "when", d.loc, [...ctx.body(d.body, new Set()), ...ctx.stmts(d.block, new Set())]); break;
      case "at": row(d, `at ${d.tick}`, "at", d.loc, ctx.stmts(d.block, new Set())); break;
      case "test": {
        const query = (its: TestQuery[]): Use[] => its.flatMap((it) => it.k === "at" ? [...query(it.items), ...ctx.expr(it.tick, new Set())]
          : it.k === "forall" ? [...query(it.cond), ...query(it.then)] : ctx.body([it], new Set()));
        const items = (its: typeof d.items): Use[] => its.flatMap((it) => (it.k === "expect" ? query(it.body) : it.k === "without" ? items(it.items ?? []) : []));
        row(d, `test "${d.name}"`, "test", d.loc, items(d.items));
        break;
      }
      case "actor": {
        let bad = false;
        for (const s of d.state) {
          const r = row(d, `${d.name}.${s.name} initial value`, "init", s.loc, ctx.expr(s.init, new Set(d.params)));
          if (ctx.judge(r)) { bad = true; break; }
        }
        if (bad) break;
        for (const h of d.handlers) {
          if (h.effects) {
            const unknown = h.effects.find((e) => !EFFECTS.includes(e));
            if (unknown) { fail(new FloorError(`Unknown effect '${unknown}'. Effects are ${EFFECTS.join(", ")}`, h.loc), d); break; }
          }
          const r = row(d, `on ${d.name}.${h.name}`, "handler", h.loc, ctx.stmts(h.body, new Set([SENDER, ...h.params, ...d.params, ...d.state.map((s) => s.name)])), h.effects ? order(h.effects) : undefined);
          if (ctx.judge(r)) break;
        }
        break;
      }
    }
  }
  return { rows, fnEffects, fnReads };
}

/** Check statements typed in from outside (the console, a host) before running them. */
export function checkInputEffects(stmts: Stmt[], interp: Interp, frontend: Frontend | null, fnEffects: Map<string, EffectKind[]>): void {
  const ctx = new Ctxt(interp, frontend, fnEffects);
  const r: EffectRow = { label: "input", context: "console", loc: stmts[0]?.loc ?? NOWHERE, effects: [], uses: ctx.stmts(stmts, new Set()) };
  r.effects = order(new Set(r.uses.map((u) => u.effect)));
  const problem = ctx.judge(r);
  if (problem) throw problem;
}

type Found = Use & { rel?: string; fn?: string };

/** The inference itself: walks expressions, queries and statements, listing every use of an effect. */
class Ctxt {
  constructor(readonly interp: Interp, readonly fe: Frontend | null, readonly fnEffects: Map<string, EffectKind[]>, readonly actorOnly = false) {}

  q = (c: Concept, fallback?: string) => quoteWord(this.fe, c, fallback);
  /** Fill in `{q:word}` (quoted) and `{w:word}` placeholders with the program's own spelling. */
  spell = (s: string) =>
    s.replace(/\{q:(\w+)\}/g, (_, c: string) => this.q(c as Concept)).replace(/\{w:(\w+)\}/g, (_, c: string) => this.fe?.word(c as Concept) || c);

  private isRel(name: string, bound: ReadonlySet<string>) {
    return !bound.has(name) && this.interp.isRel(name) && !this.fnEffects.has(name);
  }

  private reads(rel: string, loc: Loc): Found {
    const shown = rel.startsWith("%prev.") ? `${this.fe?.word("prev") ?? "prev"} ${rel.slice(6)}` : rel;
    return { effect: "reads", what: `reads '${shown}'`, loc, rel };
  }

  /** A function named in code: its declared effects happen here. */
  private named(name: string, loc: Loc, bound: ReadonlySet<string>): Found[] {
    if (bound.has(name)) return [];
    const effs = this.fnEffects.get(name);
    if (!effs?.length) return [];
    return effs.map((effect) => ({ effect, what: `calls '${name}', which ${effect === "reads" ? "reads facts" : `uses ${this.q("now")}`}`, loc, fn: name }));
  }

  expr(e: Expr, bound: ReadonlySet<string>): Found[] {
    const out: Found[] = [];
    const walk = (x: Expr, b: ReadonlySet<string>) => {
      const plus = (names: Iterable<string>) => new Set([...b, ...names]);
      switch (x.k) {
        case "self": out.push({ effect: "state", what: `uses ${this.q("self")}`, loc: x.loc }); return;
        case "now": out.push({ effect: "time", what: `uses ${this.q("now")}`, loc: x.loc }); return;
        case "var": out.push(...this.named(x.name, x.loc, b)); return;
        case "str": x.parts.forEach((p) => typeof p !== "string" && walk(p, b)); return;
        case "ctor":
          if (this.interp.kinds.has(x.name)) out.push(this.reads(x.name, x.loc));
          x.args.forEach((a) => walk(a, b));
          return;
        case "list": x.items.forEach((a) => walk(a, b)); if (x.rest) walk(x.rest, b); return;
        case "record": if (x.spread) walk(x.spread, b); x.fields.forEach((f) => walk(f.value, b)); return;
        case "field": walk(x.obj, b); return;
        case "call":
          if (x.fn.k === "var" && this.isRel(x.fn.name, b) && !this.interp.globals.has(x.fn.name)) out.push(this.reads(x.fn.name, x.loc));
          else walk(x.fn, b);
          x.args.forEach((a) => walk(a, b));
          return;
        case "qcall": out.push(this.reads(`${x.cls}.${x.name}`, x.loc)); x.args.forEach((a) => walk(a, b)); return;
        case "unary": walk(x.e, b); return;
        case "binary": walk(x.l, b); walk(x.r, b); return;
        case "if": walk(x.cond, b); walk(x.t, b); walk(x.e, b); return;
        case "let": walk(x.value, b); walk(x.body, plus(patVars(x.pat))); return;
        case "match":
          walk(x.e, b);
          for (const a of x.arms) {
            const sh = plus(patVars(a.pat));
            if (a.guard) walk(a.guard, sh);
            walk(a.body, sh);
          }
          return;
        case "lambda": {
          const before = out.length;
          walk(x.body, plus(x.params));
          if (out.slice(before).some((u) => u.effect === "reads" || u.effect === "time")) this.interp.openLambdas.add(x);
          return;
        }
        case "lookup":
          if (this.interp.catalog.get(x.rel)?.kind === "computed") out.push(...this.named(x.rel, x.loc, new Set()));
          else out.push(this.reads(x.rel, x.loc));
          x.keys.forEach((k) => walk(k, b)); return;
        case "comp": {
          const inner = new Set(b);
          out.push(...this.body(x.body, inner));
          walk(x.head, inner);
          return;
        }
        default: return;
      }
    };
    walk(e, bound);
    return out;
  }

  /** A query. Adds the variables it binds to `bound`. */
  body(items: BodyItem[], bound: Set<string>): Found[] {
    const out: Found[] = [];
    const read = items.map((raw) => {
      try { return this.interp.normalize(raw); } catch { return raw; /* an unknown relation: reported elsewhere */ }
    });
    boundBy(read, bound); // whichever order they are written in
    for (const it of read) {
      switch (it.k) {
        case "atom": case "not":
          out.push(this.reads(itemRel(it), it.atom.loc));
          it.atom.args.forEach((a) => out.push(...this.expr(a, bound)));
          if (it.k === "atom") it.atom.args.forEach((a) => patVars(a, bound));
          break;
        case "bind": case "in":
          out.push(...this.expr(it.e, bound));
          patVars(it.pat, bound);
          break;
        case "guard": out.push(...this.expr(it.e, bound)); break;
      }
    }
    return out;
  }

  stmts(stmts: Stmt[], bound: ReadonlySet<string>): Found[] {
    const out: Found[] = [];
    const vars = new Set(bound);
    const ex = (e: Expr) => out.push(...this.expr(e, vars));
    for (const s of stmts) {
      switch (s.k) {
        case "assign": out.push({ effect: "state", what: `changes state with ${this.q("assign")}`, loc: s.loc }); ex(s.e); break;
        case "let": ex(s.e); patVars(s.pat, vars); break;
        case "spawn": out.push({ effect: "spawns", what: `creates an actor (${s.cls})`, loc: s.loc }); s.args.forEach(ex); vars.add(s.name); break;
        case "insert": out.push({ effect: "writes", what: `inserts into '${s.atom.rel}'`, loc: s.loc }); s.atom.args.forEach(ex); break;
        case "retract": out.push({ effect: "writes", what: `deletes from '${s.atom.rel}'`, loc: s.loc }); s.atom.args.forEach(ex); break;
        case "send": out.push({ effect: "sends", what: `sends '${s.msg}'`, loc: s.loc }); ex(s.target); s.args.forEach(ex); break;
        case "emit": out.push({ effect: "emits", what: `emits '${s.name}'`, loc: s.loc }); s.args.forEach(ex); break;
        case "if": ex(s.cond); out.push(...this.stmts(s.then, vars)); if (s.else) out.push(...this.stmts(s.else, vars)); break;
        case "for": {
          const inner = new Set(vars);
          out.push(...this.body(s.body, inner));
          out.push(...this.stmts(s.block, inner));
          break;
        }
        case "match":
          ex(s.e);
          for (const a of s.arms) {
            const inner = new Set([...vars, ...patVars(a.pat)]);
            if (a.guard) out.push(...this.expr(a.guard, inner));
            out.push(...this.stmts(a.body, inner));
          }
          break;
      }
    }
    return out;
  }

  /** The first effect a row uses that its context (or its declaration) doesn't allow, as an error. */
  judge(r: EffectRow): FloorError | null {
    const input = this.actorOnly && r.context === "at";
    const info = CONTEXTS[input ? "console" : r.context];
    // In actor-only programs the checker proves that writes are local. Keep
    // them visible in reports without requiring them in a handler's contract.
    const allowed: readonly EffectKind[] = r.declared && this.actorOnly && r.context === "handler"
      ? [...r.declared, "state", "writes"] : r.declared ?? info.allows;
    const use = r.uses.find((u) => !allowed.includes(u.effect));
    if (!use) return null;
    const who = cap(this.who(r));
    const tip = this.spell(hint(input ? "console" : r.context, use.effect, r.label));
    let msg: string;
    if (r.declared && r.context === "handler") {
      // a handler's declaration narrows what it may do
      msg = `${who} is declared ! ${r.declared.join(", ")}, but it ${use.what} (${use.effect}). Declare ! ${order([...r.declared, use.effect]).join(", ")}, or take this out.`;
    } else if (r.context === "fn") {
      msg = `${who} ${use.what}, but functions are pure${r.declared ? ` apart from what they declare (${r.declared.join(", ")})` : ""}. ${tip}`;
    } else if (!allowed.length) {
      msg = `${who} ${use.what}, but it must be pure. ${tip}`;
    } else {
      msg = `${who} can't ${use.what.replace(/^(\w+?)s\b/, "$1")}: it may only ${list(allowed.map((e) => VERB[e]))}. ${tip}`;
    }
    return new FloorError(msg.trim(), use.loc);
  }

  private who(r: EffectRow): string {
    if (r.context === "fn") return `function '${r.label.slice(3)}'`;
    if (r.context === "handler") return `handler '${r.label.slice(3)}'`;
    return this.spell(CONTEXTS[r.context].name);
  }
}

const VERB: Record<EffectKind, string> = {
  reads: "read facts", time: "read the clock", state: "use its actor's state", writes: "insert and delete facts",
  spawns: "create actors", sends: "send messages", emits: "emit effects",
};

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** What to do instead: one sentence per (context, effect) that needs one. */
function hint(c: Context, e: EffectKind, label: string): string {
  const fname = c === "fn" ? label.slice(3) : "f";
  if (c === "fn") {
    if (e === "reads") return `Pass the data in as an argument, write a rule, or declare that it reads: {w:fn} ${fname}(…) ! reads.`;
    if (e === "time") return `Pass the time in as an argument, or declare that it reads the clock: {w:fn} ${fname}(…) ! time.`;
    return "A function doesn't belong to an actor: pass the value in as an argument.";
  }
  if (c === "init") return "Compute it from the constructor parameters only.";
  if (c === "value") return "It is computed before the program runs.";
  if (e === "state") return "{q:self} and {q:assign} only exist inside an actor's handlers.";
  if (c === "rule" && e === "time") return "Write {w:now} in the rule itself, and give the function the tick.";
  if (c === "when" && e === "writes") return "In Floor, rules only request actions: send a message to an actor that owns this change.";
  if (c === "when" && e === "spawns") return "Send a message to an actor that does.";
  if (c === "console" && (e === "writes" || e === "spawns")) return "Facts change through actors: send one a message.";
  return "";
}

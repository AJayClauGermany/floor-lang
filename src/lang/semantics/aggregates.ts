// Incremental aggregates, and what a change to a relation can affect.
//
// An aggregate site is an expression `agg([e for query])` in a rule, where agg is
// sum, len, count, avg, min or max. The variables the comprehension shares with the
// rule are its group key: `n = len([d for ancestor(a, d)])` has one group per `a`,
// and `t = sum([c for line(i, c)])` has a single group. For each site the engine
// keeps a running state per group (count, total, and for min/max the values with
// their multiplicities), updated from the comprehension's added and removed
// solutions, so an aggregate costs time proportional to what changed.
//
// The state stands in for evaluating the comprehension only when it gives exactly
// the same answer. A sum or average is kept only while every element is an integer
// (floating point addition depends on order); an empty min, max or average, or an
// element that was not a number or that failed to evaluate, falls back to ordinary
// evaluation, which then fails or not exactly as it would have.
//
// This module also finds, for every rule, where it reads relations other than as
// positive atoms (under `not`, or inside expressions), and which rule variable each
// such read is keyed by. The engine uses that to re-derive only the solutions a
// change can affect.

import type { BodyItem, Expr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import type { CompiledProgram, RuleInfo } from "./checker.ts";
import { itemRel, exprRelations, isPattern, patVars, queryNames, refs, type Ctx, type DbView, type Plan } from "./interp.ts";
import * as H from "./hamt.ts";
import { compare, key, type Env, type Value } from "./values.ts";

export type AggFn = "sum" | "len" | "count" | "avg" | "min" | "max";
const AGG_FNS = new Set<string>(["sum", "len", "count", "avg", "min", "max"]);

type Call = Extract<Expr, { k: "call" }>;
type Comp = Extract<Expr, { k: "comp" }>;

export interface AggSite {
  id: string;
  rule: RuleInfo;
  call: Call;
  fn: AggFn;
  comp: Comp;
  /** rule variables the comprehension uses: its group key */
  group: string[];
  /** the comprehension's other variables, which tell its solutions apart (positions in lists among them) */
  local: string[];
  /** which of its items go through a list (see Interp.places) */
  places: Map<number, string>;
  /** the comprehension's query with the group key unbound */
  full: Plan;
  /** the same, reading one atom (by normalized item index) from the delta */
  deltas: Map<number, Plan>;
  rels: Set<string>;
  /** Its value can be worked out one variable at a time (eliminate.ts), so its solutions needn't be gone through if there are many. */
  eliminates: boolean;
  /** There were too many: no state is kept, and each use evaluates it. */
  abandoned?: boolean;
}

/** A read of a relation other than as a positive atom of the rule body. */
export interface Read {
  rel: string;
  /** the rule variable that the read's rows are matched against, and its column */
  keyVar?: string;
  col?: number;
}

export interface RuleReads {
  rule: RuleInfo;
  /** rule variables (bound by the body outside comprehensions) */
  vars: Set<string>;
  reads: Read[];
  sites: AggSite[];
}

interface Group {
  /** number of solutions */
  n: number;
  /** total of the number elements */
  sum: number;
  /** elements that are not safe integers (so the running total isn't exact) */
  inexact: number;
  /** elements that are not numbers, or that failed to evaluate */
  bad: number;
  /** min/max only: value key -> value and how many solutions gave it */
  vals: H.Root<{ v: Value; c: number }>;
  /** min/max only: the current extreme, if known */
  ext?: Value;
}

/** site id -> group key -> group */
export type AggState = Map<string, H.Root<Group>>;

const cache = new WeakMap<CompiledProgram, Map<number, RuleReads>>();

/** Aggregate sites and non-positive reads of every rule in a non-recursive stratum. */
export function ruleReads(prog: CompiledProgram): Map<number, RuleReads> {
  let m = cache.get(prog);
  if (m) return m;
  m = new Map();
  for (const s of prog.strata) {
    if (s.recursive) continue;
    for (const r of s.rules) m.set(r.id, analyse(prog, r));
  }
  cache.set(prog, m);
  return m;
}

function analyse(prog: CompiledProgram, rule: RuleInfo): RuleReads {
  const interp = prog.interp;
  const vars = new Set(rule.plan.locals);
  const sites: AggSite[] = [];
  const reads: Read[] = [];
  const isRel = interp.isRel;

  const trySite = (call: Call): AggSite | null => {
    if (call.fn.k !== "var" || !AGG_FNS.has(call.fn.name) || vars.has(call.fn.name) || prog.fns.includes(call.fn.name)) return null;
    if (call.args.length !== 1 || call.args[0].k !== "comp") return null;
    const comp = call.args[0];
    let items: BodyItem[];
    try { items = comp.body.map((it) => interp.normalize(it)); } catch { return null; }
    const rels = new Set<string>();
    for (const it of items) {
      if (it.k === "not") return null;
      const exprs = it.k === "atom" ? it.atom.args.filter((a) => !isPattern(a)) : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : [it.pat, it.e];
      if (exprs.some((e) => exprRelations(e, isRel, undefined, interp.fnReads).size)) return null;
      if (it.k === "atom") rels.add(it.atom.rel);
    }
    if (exprRelations(comp.head, isRel, undefined, interp.fnReads).size || !rels.size) return null;
    const bodyRefs = new Set<string>();
    for (const it of items) itemRefs(it, bodyRefs);
    const group = [...bodyRefs].filter((n) => vars.has(n)).sort();
    if ([...refs(comp.head)].some((n) => vars.has(n) && !group.includes(n))) return null;
    let full: Plan;
    const deltas = new Map<number, Plan>();
    const places = interp.places(comp.body, new Set(group));
    try {
      full = interp.plan(comp.body, new Set(), undefined, [], undefined, places);
      items.forEach((it, i) => { if (it.k === "atom") deltas.set(i, interp.plan(comp.body, new Set(), i, [], undefined, places)); });
    } catch { return null; }
    if (!group.every((g) => full.locals.includes(g))) return null;
    return {
      id: `${rule.id}:${sites.length}`, rule, call, fn: call.fn.name as AggFn, comp, group, places,
      local: full.locals.filter((n) => !group.includes(n)), full, deltas, rels,
      // also if a relation with too many facts to list was put in place here (demand.ts)
      eliminates: [...bodyRefs].some((n) => n.startsWith("_%")) || interp.elimination(call, call.fn.name, new Set(group)) !== null,
    };
  };

  // reads inside an expression; `shadow` holds names bound around it that aren't the rule's:
  // by lambdas, let and match, and by a comprehension's query
  const walk = (e: Expr, shadow: ReadonlySet<string>) => {
    const key = (args: Expr[], rel: string) => {
      const i = args.findIndex((a) => a.k === "var" && vars.has(a.name) && !shadow.has(a.name));
      reads.push(i >= 0 ? { rel, keyVar: (args[i] as { name: string }).name, col: i } : { rel });
    };
    const plus = (names: Iterable<string>) => new Set([...shadow, ...names]);
    switch (e.k) {
      case "call": {
        // one state per group of the rule's variables: no use if the answer depends on any other
        if (![...refs(e)].some((n) => shadow.has(n))) {
          const site = trySite(e);
          if (site) { sites.push(site); return; }
        }
        if (e.fn.k === "var" && isRel(e.fn.name) && !interp.globals.has(e.fn.name)) key(e.args, e.fn.name);
        else walk(e.fn, shadow);
        e.args.forEach((a) => walk(a, shadow));
        return;
      }
      case "ctor": if (interp.kinds.has(e.name)) key(e.args, e.name); e.args.forEach((a) => walk(a, shadow)); return;
      case "qcall": key(e.args, `${e.cls}.${e.name}`); e.args.forEach((a) => walk(a, shadow)); return;
      case "lookup": {
        if (prog.catalog.get(e.rel)?.kind === "computed") {
          interp.fnReads.get(e.rel)?.forEach(rel => reads.push({ rel }));
          e.keys.forEach(a => walk(a, shadow));
          return;
        }
        // keyed by the first key that is a rule variable, at that key column
        const info = prog.rels.get(e.rel);
        const cols = info?.keys ?? [];
        const args: Expr[] = new Array(info?.arity ?? 0).fill(null).map(() => ({ k: "wild", loc: e.loc }) as Expr);
        e.keys.forEach((k, i) => { if (cols[i] !== undefined) args[cols[i]] = k; });
        key(args, e.rel);
        e.keys.forEach((a) => walk(a, shadow));
        return;
      }
      case "comp": {
        const sh = plus([...queryNames(e.body)].filter((n) => !vars.has(n)));
        for (const it of e.body) {
          if (it.k === "atom" || it.k === "not") {
            if (isRel(itemRel(it))) key(it.atom.args, itemRel(it));
            it.atom.args.forEach((a) => walk(a, sh));
          } else if (it.k === "guard") walk(it.e, sh);
          else if (it.k !== "forall") { walk(it.pat, sh); walk(it.e, sh); }
        }
        walk(e.head, sh);
        return;
      }
      case "str": e.parts.forEach((p) => typeof p !== "string" && walk(p, shadow)); return;
      case "list": e.items.forEach((a) => walk(a, shadow)); if (e.rest) walk(e.rest, shadow); return;
      case "record": if (e.spread) walk(e.spread, shadow); e.fields.forEach((f) => walk(f.value, shadow)); return;
      case "field": walk(e.obj, shadow); return;
      case "unary": walk(e.e, shadow); return;
      case "binary": walk(e.l, shadow); walk(e.r, shadow); return;
      case "if": walk(e.cond, shadow); walk(e.t, shadow); walk(e.e, shadow); return;
      case "let": walk(e.value, shadow); walk(e.body, plus(patVars(e.pat))); return;
      case "match":
        walk(e.e, shadow);
        for (const a of e.arms) {
          const sh = plus(patVars(a.pat));
          if (a.guard) walk(a.guard, sh);
          walk(a.body, sh);
        }
        return;
      case "lambda": walk(e.body, plus(e.params)); return;
      case "var":
        // a function declared `! reads`: what it reads isn't keyed by any rule variable
        if (!shadow.has(e.name)) interp.fnReads.get(e.name)?.forEach((rel) => reads.push({ rel }));
        return;
      default: return;
    }
  };

  for (const raw of rule.decl.body) {
    const it = interp.normalize(raw);
    if (it.k === "not") {
      const i = it.atom.args.findIndex((a) => a.k === "var" && vars.has(a.name));
      reads.push(i >= 0 ? { rel: it.atom.rel, keyVar: (it.atom.args[i] as { name: string }).name, col: i } : { rel: it.atom.rel });
      it.atom.args.forEach((a) => !isPattern(a) && walk(a, new Set()));
    } else if (it.k === "atom") it.atom.args.forEach((a) => !isPattern(a) && walk(a, new Set()));
    else if (it.k === "guard") walk(it.e, new Set());
    else if (it.k !== "forall") { walk(it.pat, new Set()); walk(it.e, new Set()); }
  }
  for (const h of rule.head.args) walk(h, new Set());
  return { rule, vars, reads, sites };
}

function itemRefs(it: BodyItem, out: Set<string>) {
  switch (it.k) {
    case "atom": case "not": it.atom.args.forEach((a) => refs(a, out)); break;
    case "bind": case "in": refs(it.pat, out); refs(it.e, out); break;
    case "guard": refs(it.e, out); break;
  }
}

// ---------------------------------------------------------------- state

const EMPTY: Group = { n: 0, sum: 0, inexact: 0, bad: 0, vals: null };

export const groupKey = (vals: readonly Value[]) => vals.map(key).join("\u0001");

/** One solution's contribution to its group: its element, or `undefined` if evaluating it failed. */
function apply(site: AggSite, g: Group, v: Value | undefined, sign: 1 | -1, owner: H.Owner): Group {
  const out: Group = { ...g, n: g.n + sign };
  if (v === undefined || (typeof v !== "number" && (site.fn === "sum" || site.fn === "avg"))) {
    out.bad += sign;
    return out;
  }
  if (site.fn === "sum" || site.fn === "avg") {
    const x = v as number;
    if (Number.isSafeInteger(x)) out.sum += sign * x;
    else out.inexact += sign;
    if (!Number.isSafeInteger(out.sum)) out.inexact += 1e9; // precision is gone for good
  }
  if (site.fn === "min" || site.fn === "max") {
    const k = key(v);
    const prev = H.get(g.vals, k);
    const c = (prev?.c ?? 0) + sign;
    out.vals = c > 0 ? H.set(g.vals, k, { v, c }, owner) : H.remove(g.vals, k, owner);
    const dir = site.fn === "min" ? -1 : 1;
    if (sign > 0) {
      if (g.n === 0 || (g.ext !== undefined && compare(v, g.ext) * dir > 0)) out.ext = v;
    } else if (c === 0 && g.ext !== undefined && compare(v, g.ext) === 0) out.ext = undefined; // rescanned on demand
  }
  return out;
}

/** The aggregate's value for a group, or undefined when ordinary evaluation must decide. */
export function valueOf(site: AggSite, g: Group | undefined): Value | undefined {
  const n = g?.n ?? 0;
  if (g && g.bad) return undefined;
  switch (site.fn) {
    case "len": case "count": return n;
    case "sum": return g && g.inexact ? undefined : (g?.sum ?? 0);
    case "avg": return !g || n === 0 || g.inexact ? undefined : g.sum / n;
    case "min": case "max": {
      if (!g || n === 0) return undefined;
      if (g.ext !== undefined) return g.ext;
      const dir = site.fn === "min" ? -1 : 1;
      let best: Value | undefined;
      H.forEach(g.vals, (_, { v }) => { if (best === undefined || compare(v, best) * dir > 0) best = v; });
      g.ext = best; // a cache: the group is otherwise unchanged
      return best;
    }
  }
}

type Run = (plan: Plan, db: DbView, emit: (env: Env) => void) => void;

/** Group the comprehension's solutions from scratch. */
export function build(site: AggSite, db: DbView, run: Run, evalHead: (env: Env, ctx: Ctx) => Value | undefined, most: number): H.Root<Group> {
  if (site.abandoned) throw new FloorError("Too many solutions to keep a state for");
  const owner = {};
  let table: H.Root<Group> = null;
  const seen = new Set<string>();
  let fractions = false;
  run(site.full, db, (env) => {
    const gk = groupKey(site.group.map((n) => env.get(n)!));
    const sk = gk + "\u0002" + groupKey(site.local.map((n) => env.get(n)!));
    if (seen.has(sk)) return;
    seen.add(sk);
    const g = H.get(table, gk) ?? EMPTY, v = evalHead(env, { db });
    fractions ||= typeof v === "number" && !Number.isInteger(v);
    // a running total of fractions is no use, and whole numbers may be too many to go through
    if (site.eliminates && seen.size > (fractions ? most / 5 : (most * 200) / site.full.locals.length)) { site.abandoned = true; throw new FloorError("Too many solutions to keep a state for"); }
    table = H.set(table, gk, apply(site, g, v, 1, owner), owner);
  });
  return table;
}

/**
 * Apply a change. A solution can leave only if it used a removed row (found in the old
 * database) and arrive only if it uses an added row (found in the new one). Because a
 * comprehension's elements are distinct solutions, each such solution is then checked
 * against the other database: it may also have been derivable some other way.
 * Returns the new table and the groups whose value may have changed.
 */
export function update(
  site: AggSite,
  table: H.Root<Group>,
  oldDb: DbView, newDb: DbView,
  removed: Map<string, unknown>, added: Map<string, unknown>,
  run: Run,
  exists: (db: DbView, env: Env) => boolean,
  evalHead: (env: Env, ctx: Ctx) => Value | undefined,
): { table: H.Root<Group>; changed: Map<string, Value[]> } {
  const owner = {};
  const sweep = (db: DbView, delta: Map<string, unknown>) => {
    const found = new Map<string, Env>();
    for (const plan of site.deltas.values()) {
      const step = plan.steps.find((s) => s.k === "atom" && s.delta);
      if (!step || step.k !== "atom" || !delta.has(step.rel)) continue;
      run(plan, db, (env) => {
        const sk = groupKey(site.group.map((n) => env.get(n)!)) + "\u0002" + groupKey(site.local.map((n) => env.get(n)!));
        if (!found.has(sk)) found.set(sk, env);
      });
    }
    return found;
  };
  const gone = sweep(oldDb, removed);
  const came = sweep(newDb, added);
  const touched = new Map<string, Value[]>();
  const before = new Map<string, Value | undefined>();
  const change = (env: Env, db: DbView, sign: 1 | -1) => {
    const gv = site.group.map((n) => env.get(n)!);
    const gk = groupKey(gv);
    const g = H.get(table, gk) ?? EMPTY;
    if (!touched.has(gk)) { touched.set(gk, gv); before.set(gk, valueOf(site, g)); }
    const next = apply(site, g, evalHead(env, { db }), sign, owner);
    table = next.n === 0 && !next.bad ? H.remove(table, gk, owner) : H.set(table, gk, next, owner);
  };
  for (const [sk, env] of gone) if (!came.has(sk) && !exists(newDb, env)) change(env, oldDb, -1);
  for (const [sk, env] of came) if (!gone.has(sk) && !exists(oldDb, env)) change(env, newDb, 1);
  const changed = new Map<string, Value[]>();
  for (const [gk, gv] of touched) {
    const was = before.get(gk);
    const now = valueOf(site, H.get(table, gk));
    if (was === undefined || now === undefined || key(was) !== key(now)) changed.set(gk, gv);
  }
  return { table, changed };
}

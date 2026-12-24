// Large sums of products, worked out one variable at a time.
//
//   sum([p * q * r for start(a, p), step(a, b, q), step(b, c, r)])
//
// Adding up every (a, b, c) takes time exponential in the number of variables. But only the
// first two factors mention `a`, so `a` can be summed out of them first, which leaves a
// table with one number for each `b`:
//
//   m1(b, sum over a of p * q)
//   sum([m * r for m1(b, m), step(b, c, r)])
//
// This is variable elimination (the sum-product algorithm). A probability model is such a
// sum: its factors are relations from assignments to weights, and a marginal or a posterior
// adds the weights of the assignments that agree with it. Counting answers is the same sum
// with every weight 1, so `len` and `count` are included.
//
// Each stage is itself a query, over some of the comprehension's items and the tables of
// earlier stages. The ordinary planner orders it, and conditions narrow it (search.ts).
//
// A joint model that a rule lists is put in place of the atom that reads it if it is too
// large (demand.ts). That brings in variables the sum doesn't name, such as each factor's
// weight. The sum goes through the facts of the joint relation, and those are told apart
// by the named variables alone: two ways to the same fact count once. So it has to be sure
// that each hidden weight follows from the named variables, as it does in a table with one
// weight for each assignment (`follows`).
//
// The answer is that of adding every solution up, except that fractions are rounded in
// another order, so the last few digits can differ. Whole numbers give the same number. A sum is
// therefore added up as written first, and only one that takes long is done this way
// (Interp.total). Where this can't be sure to agree, such as when a calculation fails for
// values that may be in no solution, it declines, and the solutions are added up after all.

import type { BodyItem, Expr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import { hasWild, isPattern, patVars, queryNames, refs, type Ctx, type DbView, type Interp, type Plan } from "./interp.ts";
import { LazySet, TupleSet } from "./tuples.ts";
import { key, type Env, type Value } from "./values.ts";

type Call = Extract<Expr, { k: "call" }>;
type Comp = Extract<Expr, { k: "comp" }>;

/** Something to multiply by, or to divide by. */
interface Factor { e: Expr; vars: Set<string>; divide: boolean }

/** A part of the sum that is still to do: an item of the query, a table, or a factor that spans several items. */
interface Part { vars: Set<string>; item?: BodyItem; place?: string; weight?: string; factors: Factor[]; /** its item has hidden variables that may have several values */ some?: boolean }

interface Stage {
  plan: Plan;
  /** the variables that tell the stage's solutions apart */
  vars: string[];
  /** the variables left for later stages: the columns of its table, before the weight */
  out: string[];
  factors: Factor[];
  /** the weight columns of the tables it reads */
  weights: string[];
  /** its table, if a later stage reads it */
  rel?: string;
  /** can a solution be found twice? */
  repeats: boolean;
}

/** Columns of a relation that must decide other columns, for the hidden variables there. */
interface Follows { rel: string; from: number[]; to: number[] }
/** A column that must hold numbers only. */
interface Numbers { rel: string; col: number }

/** The most rows of a table, and the most solutions of a stage that may have to be told apart. */
const MAX_ROWS = 1_000_000;

export class Elimination {
  private constructor(private readonly interp: Interp, private readonly stages: Stage[], private readonly constant: Factor[], private readonly follows: Follows[], private readonly numbers: Numbers[]) {}

  /**
   * How to work out `sum`, `len` or `count` of a comprehension this way, with the names in
   * `bound` known. Nothing if it can't be, or if one stage would have to do everything.
   */
  static of(interp: Interp, call: Call, fn: string, bound: ReadonlySet<string>): Elimination | null {
    try { return plan(interp, call.args[0] as Comp, fn, bound, (...parts) => new Elimination(interp, ...parts)); } catch (e) {
      if (e instanceof FloorError) return null; // evaluating it reports the error
      throw e;
    }
  }

  /** The sum, or undefined if it has to be added up instead. */
  run(env: Env, ctx: Ctx): number | undefined {
    try { return this.total(env, ctx); } catch (e) {
      if (e === DECLINE || (e instanceof FloorError && !e.fatal)) return undefined;
      throw e;
    }
  }

  private total(env: Env, ctx: Ctx): number {
    const { interp } = this, base = ctx.db!;
    // in a handler, a table may be read as everyone sees it or as the actor has left it
    const all = (rel: string, ok: (set: TupleSet | undefined) => boolean) => ok(base.get(rel)) && (!base.own || ok(base.own(rel)));
    if (!this.follows.every((f) => all(f.rel, (set) => decides(set, f))) || !this.numbers.every((n) => all(n.rel, (set) => numeric(set, n.col)))) throw DECLINE;
    const tables = new Map<string, TupleSet>();
    const db: DbView = {
      get: (rel) => tables.get(rel) ?? base.get(rel),
      own: base.own && ((rel) => base.own!(rel)),
      negGet: base.negGet && ((rel) => base.negGet!(rel)),
      flipped: base.flipped,
    };
    const inner: Ctx = { ...ctx, db };
    const multiply = (w: number, factors: Factor[], e: Env) => {
      for (const f of factors) {
        const v = interp.eval(f.e, e, inner);
        if (typeof v !== "number" || (f.divide && v === 0)) throw DECLINE;
        w = f.divide ? sure(w / v, w) : product(w, v);
      }
      return w;
    };
    // Every table is scaled by a power of two, which is exact, so that a long chain of small
    // weights doesn't end at 0. `scale` is what the answer still has to be multiplied by.
    let answer = 1, scale = 0;
    for (const s of this.stages) {
      const groups = new Map<string, { vals: Value[]; weights: number[] }>();
      const seen = s.repeats ? new Set<string>() : undefined;
      interp.run(s.plan.steps, 0, env, inner, (e) => {
        if (seen) {
          const k = keyOf(s.vars.map((n) => e.get(n)!));
          if (seen.has(k)) return;
          if (seen.add(k).size > MAX_ROWS) throw DECLINE;
        }
        let w = multiply(1, s.factors, e);
        for (const n of s.weights) w = product(w, e.get(n) as number);
        const vals = s.out.map((n) => e.get(n)!), k = keyOf(vals);
        const g = groups.get(k);
        if (g) g.weights.push(w);
        else if (groups.set(k, { vals, weights: [w] }).size > MAX_ROWS) throw DECLINE;
      });
      if (!groups.size) return 0; // no solution
      let max = 0;
      // smallest first: the order that rows are found in must not show in the last digits
      const sums = [...groups.values()].map(({ vals, weights }) => {
        const w = weights.sort((a, b) => a - b).reduce((a, b) => a + b, 0);
        if (!Number.isFinite(w)) throw DECLINE;
        max = Math.max(max, Math.abs(w));
        return { vals, w };
      });
      const by = max ? Math.floor(Math.log2(max)) : 0;
      scale += by;
      if (s.rel) tables.set(s.rel, TupleSet.from(s.out.length + 1, sums.map(({ vals, w }) => [...vals, times2(w, -by)])));
      else answer = product(answer, times2(sums[0].w, -by));
    }
    const out = times2(multiply(answer, this.constant, env), scale);
    if (!Number.isFinite(out)) throw DECLINE;
    return out;
  }
}

const DECLINE = Symbol("decline");

const looked = new WeakMap<object, Map<string, boolean>>();
/** Whether something holds for the rows of a relation, found out once for each version of it. */
function rowsAre(set: TupleSet | undefined, what: string, ask: (rows: Iterable<readonly Value[]>) => boolean): boolean {
  if (set instanceof LazySet) return false;
  const rows = set?.all();
  if (!rows) return true;
  let m = looked.get(rows);
  if (!m) { m = new Map(); looked.set(rows, m); }
  const k = `${set!.size}:${what}`;
  let out = m.get(k);
  if (out === undefined) m.set(k, out = ask(set!.rows.values()));
  return out;
}

const numeric = (set: TupleSet | undefined, col: number) => rowsAre(set, `${col}`, (rows) => [...rows].every((t) => typeof t[col] === "number"));

/** Do the rows of a relation that agree on some columns agree on the others too? */
function decides(set: TupleSet | undefined, { from, to }: Follows): boolean {
  return rowsAre(set, `${from}:${to}`, (rows) => {
    const seen = new Map<string, string>();
    for (const t of rows) {
      const a = keyOf(from.map((i) => t[i])), b = keyOf(to.map((i) => t[i])), was = seen.get(a);
      if (was === undefined) seen.set(a, b);
      else if (was !== b) return false;
    }
    return true;
  });
}

/** Too small to be a number is not 0: that would say that something can't be. */
const product = (a: number, b: number) => sure(a * b, a && b);
function sure(x: number, unless0: number): number {
  if (!Number.isFinite(x) || (Math.abs(x) < SMALLEST && unless0 !== 0)) throw DECLINE;
  return x;
}
const SMALLEST = 2 ** -1022;

/** x * 2 ** n, also where 2 ** n is no number. */
function times2(x: number, n: number): number {
  for (; n > 1000; n -= 1000) x *= 2 ** 1000;
  for (; n < -1000; n += 1000) x *= 2 ** -1000;
  return x * 2 ** n;
}

const keyOf = (vals: Value[]) => vals.map(key).join("\u0001");

function plan(interp: Interp, comp: Comp, fn: string, bound: ReadonlySet<string>, make: (s: Stage[], constant: Factor[], follows: Follows[], numbers: Numbers[]) => Elimination): Elimination | null {
  const { items, places, locals: names } = interp.expanded(comp.body, bound);
  const locals = new Set(names);
  const varsOf = (ns: Iterable<string>) => new Set([...ns].filter((n) => locals.has(n)));
  if (items.some((it) => it.k === "forall")) return null;
  for (const it of items) for (const n of queryNames([it])) if (n.startsWith("_%")) locals.add(n);

  // the factors of what is added up
  let factors: Factor[] = [];
  if (fn === "sum") split(comp.head, false, (e, divide) => factors.push({ e, vars: varsOf(refs(e)), divide }));
  else if (!harmless(comp.head)) return null;
  const all = items.map((item, i): Part => ({
    item, place: places.get(i), factors: [],
    vars: varsOf([...queryNames([item]), ...(places.has(i) ? [places.get(i)!] : [])]),
  }));
  let parts = all;
  // `w = p * q` for a weight that nothing else mentions: use its factors
  for (let again = true; again;) {
    again = false;
    for (const f of factors) {
      const x = f.e.k === "var" && locals.has(f.e.name) ? f.e.name : undefined;
      const by = x === undefined ? [] : parts.filter((p) => p.vars.has(x));
      const it = by.length === 1 ? by[0].item : undefined;
      if (it?.k !== "bind") continue;
      const def = it.pat.k === "var" && it.pat.name === x ? it.e : it.e.k === "var" && it.e.name === x ? it.pat : undefined;
      if (!def || refs(def).has(x!)) continue;
      parts = parts.filter((p) => p !== by[0]);
      factors = factors.flatMap((g) => {
        if (g.e.k !== "var" || g.e.name !== x) return [g];
        const out: Factor[] = [];
        split(def, g.divide, (e, divide) => out.push({ e, vars: varsOf(refs(e)), divide }));
        return out;
      });
      if (factors.some((g) => g.vars.has(x!))) return null; // also used inside another factor
      again = true;
      break;
    }
  }
  // `w = p * q` for a weight that nothing at all mentions, as when counting: it tells no
  // solutions apart that the other variables don't, but p and q have to be numbers
  const numbers: Numbers[] = [], weights: string[] = [];
  parts = parts.filter((p) => {
    if (p.item?.k !== "bind") return true;
    const { pat, e } = p.item;
    const [x, def] = pat.k === "var" ? [pat, e] : [e, pat];
    if (x.k !== "var" || !names.includes(x.name) || factors.some((f) => f.vars.has(x.name)) || parts.some((q) => q !== p && q.vars.has(x.name))) return true;
    const columns: Numbers[] = [];
    let ok = true;
    split(def, false, (f, divide) => {
      const from = f.k === "var" && f.name !== x.name ? parts.flatMap(({ item: it }) => (it?.k === "atom" ? it.atom.args.flatMap((a, col) => (a.k === "var" && a.name === f.name ? [{ rel: it.atom.rel, col }] : [])) : [])) : [];
      if (divide || (f.k !== "num" && !from.length)) ok = false; else columns.push(...from.slice(0, 1));
    });
    if (!ok) return true;
    numbers.push(...columns);
    locals.delete(x.name);
    // what it is made of has to follow from the other variables, as if it were a factor
    refs(def).forEach((n) => weights.push(n));
    return false;
  });
  const follows = hidden(interp.globals, parts, [...factors.flatMap((f) => [...f.vars]), ...weights], new Set(names), locals, bound);
  if (!follows) return null;
  const constant = factors.filter((f) => !f.vars.size);
  for (const f of factors) {
    if (!f.vars.size) continue;
    const home = parts.find((p) => [...f.vars].every((n) => p.vars.has(n)));
    if (home) home.factors.push(f); else parts.push({ vars: f.vars, factors: [f] });
  }

  const order = [...locals];
  const stages: Stage[] = [];
  let real = 0; // stages with something to go through
  while (parts.length) {
    // sum out the variable that brings the fewest others together
    const uses = new Map(order.map((n) => [n, parts.filter((p) => p.vars.has(n))]));
    const shared = order.filter((n) => uses.get(n)!.length > 1);
    let group = [parts[0]], least = Infinity;
    for (const n of shared) {
      const size = shared.filter((m) => uses.get(n)!.some((p) => p.vars.has(m))).length;
      if (size < least) { least = size; group = uses.get(n)!; }
    }
    // The parts around it may each have variables of their own, such as the many features
    // that depend on one cause. Sum those out of each part first, not out of all together.
    const own = group.filter((g) => [...g.vars].some((n) => uses.get(n)!.length === 1 && !g.factors.some((f) => f.e.k === "var" && f.e.name === n)));
    if (group.length > 1 && own.length > 1) {
      const alone = own.filter((g) => ordered(interp, [g], bound) && [...g.vars].some((n) => uses.get(n)!.length > 1));
      if (alone.length > 1) { alone.forEach((g) => { stage([g], ordered(interp, [g], bound)!); }); continue; }
    }
    // what gives its variables their values has to come along
    let p: Plan | null;
    while (!(p = ordered(interp, group, bound))) {
      const known = new Set(group.flatMap((g) => [...g.vars]));
      const more = (q: Part) => [...q.vars].filter((n) => !known.has(n)).length;
      const left = parts.filter((q) => !group.includes(q));
      const near = left.filter((q) => [...q.vars].some((n) => known.has(n)));
      const next = (near.length ? near : left).sort((a, b) => more(a) - more(b))[0];
      if (!next) return null;
      group = [...group, next];
    }
    stage(group, p);
  }
  return real > 1 ? make(stages, constant, follows, numbers) : null;

  /** Work out some parts together, which leaves a table of the variables that others need. */
  function stage(group: Part[], p: Plan) {
    parts = parts.filter((q) => !group.includes(q));
    const vars = order.filter((n) => group.some((g) => g.vars.has(n)));
    const out = vars.filter((n) => parts.some((q) => q.vars.has(n)));
    const s: Stage = {
      plan: p, vars, out, factors: group.flatMap((g) => g.factors), weights: group.flatMap((g) => (g.weight ? [g.weight] : [])),
      repeats: group.some((g) => g.item && (g.some || repeats(g.item, g.place))),
    };
    if (vars.length) real++;
    if (out.length) {
      const t = interp.scratch(out, comp.loc);
      s.rel = t.rel;
      parts.push({ vars: new Set(out), weight: t.weight, item: t.item, factors: [] });
    }
    stages.push(s);
  }
}

/**
 * Hidden variables (`_%…`) don't tell solutions apart. One that only its own item mentions
 * asks whether there is some value. Any other must follow from the variables that do: then
 * there is one value for each solution, and it can be treated like them. Returns what the
 * tables must be like for that, and takes the first kind out of `parts`. Nothing if one
 * doesn't follow.
 */
function hidden(functions: ReadonlyMap<string, Value>, parts: Part[], needed: string[], named: ReadonlySet<string>, locals: Set<string>, bound: ReadonlySet<string>): Follows[] | null {
  const open = new Set([...locals].filter((n) => !named.has(n)));
  if (!open.size) return [];
  for (const n of open) {
    const by = parts.filter((p) => p.vars.has(n));
    if (by.length > 1 || needed.includes(n)) continue;
    by.forEach((p) => { p.vars.delete(n); if (p.item!.k !== "bind") p.some = true; });
    if (by[0]?.item!.k === "bind") return null;
    open.delete(n);
    locals.delete(n);
  }
  const out: Follows[] = [];
  const known = (e: Expr) => e.k !== "wild" && !(isPattern(e) && hasWild(e)) && [...refs(e)].every((n) => !open.has(n) && (locals.has(n) || bound.has(n) || functions.has(n)));
  while (open.size) {
    // what is calculated or given first (`0 = a`), and then the table with the fewest to find
    let found = false;
    for (const { item: it } of parts) {
      if (it?.k !== "bind") continue;
      for (const [x, e] of [[it.pat, it.e], [it.e, it.pat]]) if (x.k === "var" && known(e) && open.delete(x.name)) found = true;
    }
    if (found) continue;
    let best: (Follows & { names: string[] }) | undefined;
    for (const { item: it } of parts) {
      if (it?.k !== "atom") continue;
      const from: number[] = [], to: number[] = [], names: string[] = [];
      it.atom.args.forEach((a, i) => { if (a.k === "var" && open.has(a.name)) { to.push(i); names.push(a.name); } else if (known(a)) from.push(i); });
      if (to.length && (!best || to.length < best.to.length)) best = { rel: it.atom.rel, from, to, names };
    }
    if (!best) return null;
    best.names.forEach((n) => open.delete(n));
    out.push(best);
  }
  return out;
}

/** The plan of some parts as a query of their own, if it gives all their variables values. */
function ordered(interp: Interp, group: Part[], bound: ReadonlySet<string>): Plan | null {
  const items = group.filter((g) => g.item);
  try {
    const p = interp.plan(items.map((g) => g.item!), bound, undefined, [], undefined, new Map(items.flatMap((g, i) => (g.place ? [[i, g.place] as const] : []))));
    const has = new Set(p.locals);
    // the plan doesn't count hidden variables, but it has a value for each that an item gives one
    for (const g of items) if (g.item!.k !== "guard" && g.item!.k !== "not") for (const n of g.vars) if (n.startsWith("_%")) has.add(n);
    return group.every((g) => [...g.vars].every((n) => has.has(n))) ? p : null;
  } catch (e) {
    if (e instanceof FloorError) return null;
    throw e;
  }
}

/** Can an item be satisfied twice by the same values? */
function repeats(it: BodyItem, place?: string): boolean {
  switch (it.k) {
    case "atom": return it.atom.args.some((a) => isPattern(a) && hasWild(a));
    case "in": return place === undefined;
    case "bind": return !isPattern(it.pat) && !isPattern(it.e); // may be solved, with several answers
    default: return false;
  }
}

/** Take a product apart. */
function split(e: Expr, divide: boolean, out: (e: Expr, divide: boolean) => void) {
  if (e.k === "binary" && (e.op === "*" || e.op === "/")) {
    split(e.l, divide, out);
    split(e.r, e.op === "/" ? !divide : divide, out);
  } else out(e, divide);
}

/** An element that can't fail, so counting needs no look at it. */
function harmless(e: Expr): boolean {
  return e.k === "num" || e.k === "bool" || e.k === "var" || (e.k === "str" && e.parts.every((p) => typeof p === "string")) || (e.k === "list" && !e.rest && e.items.every(harmless));
}

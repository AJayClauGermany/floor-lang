// Queries of a test that say when: `asked(c) at t, answered(c) at u, u <= t + 2`.
//
// Every part has a tick of the finished run. `q at t` holds for each tick at which q does,
// and t is that tick. What has no `at` is about the tick the whole query is asked of. The
// parts are joined in an order in which each knows what it needs, as in any query, and each
// is answered by the query engine at its own tick. This is first-order logic over the
// run, with ticks as values (Kamp 1968: with `<`, it says all that temporal logic can).
//
// Nothing holds at a tick that the run doesn't have. So at tick 0, `not p(x) at t - 1` is true.
//
// A part can also be about other worlds, `q given { … }`: it is asked at the end of another run
// for each case, which is what the parts before it give the names in its setup (worlds.ts).
// All of a part's cases are known before the first of them runs, so there can be a limit.
//
// A comprehension that has such parts is a list, worked out before what uses it.

import type { BodyItem, Expr, TestQuery } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { isPattern, patNames } from "../core/rewrite.ts";
import type { CompiledProgram } from "./checker.ts";
import { refs, type Interp } from "./interp.ts";
import type { Runtime } from "./runtime.ts";
import { Closure, compareLists, show, tupleKey, type Value } from "./values.ts";
import { namesOf, place, worldsOf, type Expect, type World } from "./worlds.ts";

/** What some of a query's variables stand for. */
export type Known = ReadonlyMap<string, Value>;

/** Whether a query says when anywhere: then it is for this file, not for the query engine. */
export function timed(items: readonly TestQuery[]): boolean {
  return items.some((it) => it.k === "at" || it.k === "asked" || it.k === "gather" || (it.k === "forall" && (timed(it.cond) || timed(it.then))));
}

export type Asked = Extract<TestQuery, { k: "asked" }>;

/** The parts of a query that are about other worlds, those in its lists too. */
export function asksOf(items: readonly TestQuery[]): Asked[] {
  return items.flatMap((it) => it.k === "asked" ? [it] : it.k === "at" ? asksOf(it.items) : it.k === "gather" ? asksOf(it.body) : it.k === "forall" ? [...asksOf(it.cond), ...asksOf(it.then)] : []);
}

/** A program's expectation as it was compiled: the one at the same place. */
export function compiledExpect(prog: CompiledProgram, it: Pick<Expect, "loc">): Expect {
  let all = compiled.get(prog.tests);
  if (!all) compiled.set(prog.tests, all = new Map(prog.tests.flatMap((t) => t.items.flatMap((x) => (x.k === "expect" ? [[place(x.loc), x] as const] : [])))));
  return all.get(place(it.loc))!;
}
const compiled = new WeakMap<CompiledProgram["tests"], Map<string, Expect>>();

/** The world that a part of a query asks about, its program, and the query as that program has it. */
export interface Timeline { world: World; prog: CompiledProgram; body: TestQuery[] }
export type Timelines = (it: Asked) => Timeline;

export function timelinesOf(prog: CompiledProgram): Timelines {
  const all = new Map(worldsOf(prog.source).flatMap((w) => (w.asks ? [[place(w.asks.loc), w] as const] : [])));
  return (it) => {
    const world = all.get(it.query)!, there = prog.world(world);
    return { world, prog: there, body: compiledExpect(there, it).body };
  };
}

/** One part of a query, once those before it are done. `binds`: `at t` tries every tick for this name. */
export interface Part {
  it: TestQuery;
  /** What the query engine answers: the item, or what is `at` the tick. */
  items?: BodyItem[];
  /** In place of `items`, where there is an `at` inside as well. */
  inner: Part[];
  /** The second query of a `forall`. */
  then: Part[];
  any?: string;
  /** The tick, as a query with one answer. */
  tick?: BodyItem[];
  /** Another world: `inner` is planned for its program. */
  there?: Timeline;
  /** The variables that tell a list's answers apart, in the order they are written. */
  order?: string[];
  /** Whether it runs other worlds. */
  runs: boolean;
}

const TICK = "%tick", HEAD = "%head";

const plainItems = (items: TestQuery[]): items is BodyItem[] => !timed(items);

/** Asked of a program without other worlds. */
const nowhere: Timelines = () => { throw new Error("no other worlds here"); };

/**
 * The order to ask a query's parts in. Throws FloorError if there is none. Adds what they bind to `known`.
 * `around`: names that what is outside of the query may bind, so that a list in it can't have them for itself.
 */
export function plan(items: TestQuery[], known: Set<string>, interp: Interp, there: Timelines = nowhere, around: ReadonlySet<string> = new Set()): Part[] {
  const out: Part[] = [];
  let left = items.flatMap((it) => timeless(it, interp));
  const scope = new Set([...around, ...known, ...left.flatMap(gives)]);
  // other worlds are asked once all else has said which, and a `forall` compares with whatever the rest binds, so it comes last
  const stage = (it: TestQuery) => (it.k === "forall" && timed([it]) ? 2 : asksOf([it]).length ? 1 : 0);
  while (left.length) {
    const ready: { part: Part; adds: Set<string> }[] = [];
    let problem: unknown;
    for (const now of [0, 1, 2]) {
      if (now === 2 && left.some((x) => stage(x) < 2)) break;
      for (const it of left) {
        if (stage(it) !== now) continue;
        try {
          const mine = new Set(known);
          const part = one(it, mine, interp, there, scope);
          ready.push({ part, adds: new Set([...mine].filter((n) => !known.has(n))) });
          if (ready.at(-1)!.adds.size === 0) break; // a condition: the sooner the better
        } catch (e) {
          if (!(e instanceof FloorError)) throw e;
          problem ??= e;
        }
      }
      if (ready.length) break;
    }
    if (!ready.length) throw problem;
    const next = ready.find((r) => !r.adds.size) ?? ready[0];
    out.push(next.part);
    for (const n of next.adds) known.add(n);
    left = left.filter((x) => x !== next.part.it);
  }
  return out;
}

/** The names an item may give a value, in the order they are written. */
function gives(it: TestQuery): string[] {
  const out = new Set<string>();
  const pat = (e: Expr) => { if (isPattern(e)) patNames(e, out); };
  switch (it.k) {
    case "atom": it.atom.args.forEach(pat); break;
    case "in": pat(it.pat); break;
    case "bind": pat(it.pat); pat(it.e); break;
    case "guard": if (it.e.k === "ctor" || it.e.k === "qcall") it.e.args.forEach(pat); break;
    case "at": return [...it.items.flatMap(gives), ...(it.tick.k === "var" ? [it.tick.name] : [])];
    case "asked": return it.names;
    case "gather": return [it.name];
  }
  return [...out];
}

/** The lists that are worked out inside of an item. */
const listsIn = (it: TestQuery): string[] =>
  it.k === "gather" ? [it.name, ...it.body.flatMap(listsIn)] : it.k === "at" ? it.items.flatMap(listsIn) : it.k === "forall" ? [...it.cond, ...it.then].flatMap(listsIn) : [];

/** What a list, or a setup, needs from around it has to be known before it. */
function needs(names: Iterable<string>, known: ReadonlySet<string>, scope: ReadonlySet<string>, what: string, loc: Loc) {
  for (const n of names) if (scope.has(n) && !known.has(n)) throw new FloorError(`'${n}' has no value yet where ${what} needs it: something else in the query has to say what it is`, loc, "check");
}

/** `t = 1, p(x) at t + 1`: what reads neither facts nor the clock is the same at any tick, so it needn't wait for the tick. */
function timeless(it: TestQuery, interp: Interp): TestQuery[] {
  if (it.k !== "at") return [it];
  const reads = (x: unknown): boolean => {
    if (!x || typeof x !== "object") return false;
    if (Array.isArray(x)) return x.some(reads);
    const o = x as Record<string, unknown>;
    if (o.k === "comp" || o.k === "lookup" || o.k === "qcall") return true;
    if (o.k === "var") { const f = interp.globals.get(o.name as string); return o.name === "now" || (f instanceof Closure && f.open); }
    return Object.entries(o).some(([k, y]) => k !== "loc" && reads(y));
  };
  const free = (x: TestQuery) => (x.k === "bind" || x.k === "in" || x.k === "guard") && !reads(x);
  const out = it.items.filter(free);
  return out.length ? [...out, { ...it, items: it.items.filter((x) => !free(x)) }] : [it];
}

function one(it: TestQuery, known: Set<string>, interp: Interp, there: Timelines, scope: ReadonlySet<string>): Part {
  const runs = asksOf([it]).length > 0;
  // `[…] = [6, 7]` compares the list with something, and doesn't say what it is
  if (it.k !== "gather") {
    const own = new Set(listsIn(it));
    needs([...namesOf(it)].filter((n) => n.startsWith("%list") && !own.has(n)), known, scope, "this", it.loc);
  }
  if (it.k === "forall" && timed([it])) {
    const inside = new Set(known);
    return { it, runs, inner: plan(it.cond, inside, interp, there, scope), then: plan(it.then, inside, interp, there, scope) };
  }
  if (it.k === "asked") {
    needs(it.uses, known, new Set(it.uses), "the setup of another world", it.loc);
    const t = there(it);
    return { it, runs, there: t, inner: plan(t.body, known, t.prog.interp), then: [] };
  }
  if (it.k === "gather") {
    needs(namesOf(it), known, scope, "this list", it.loc);
    const { loc } = it.head, inside = new Set(known);
    const inner = plan([...it.body, { k: "bind", pat: { k: "var", name: HEAD, loc }, e: it.head, loc }], inside, interp, there, scope);
    known.add(it.name);
    const order = [...new Set(it.body.flatMap((x) => (x.k === "gather" ? [] : gives(x))))].filter((n) => !known.has(n) && inside.has(n));
    return { it, runs, inner, then: [], order };
  }
  if (it.k !== "at") {
    for (const n of interp.plan([it as BodyItem], known).locals) known.add(n);
    return { it, runs, items: [it as BodyItem], inner: [], then: [] };
  }
  const any = it.tick.k === "var" && !known.has(it.tick.name) ? it.tick.name : undefined;
  if (any !== undefined) known.add(any);
  else {
    const open = [...refs(it.tick)].find((n) => !known.has(n) && !interp.globals.has(n));
    if (open) throw new FloorError(`'${open}' in 'at …' isn't known yet: a tick can be a name by itself, or be worked out from names that something else in the query gives a value`, it.tick.loc, "check");
  }
  const { loc } = it.tick;
  const tick: BodyItem[] | undefined = any === undefined ? [{ k: "bind", pat: { k: "var", name: TICK, loc }, e: it.tick, loc }] : undefined;
  if (plainItems(it.items)) {
    for (const n of interp.plan(it.items, known).locals) known.add(n);
    return { it, runs, items: it.items, inner: [], then: [], any, tick };
  }
  return { it, runs, inner: plan(it.items, known, interp, there, scope), then: [], any, tick };
}

/** The variables a query names, for showing its answers. */
export function shownNames(items: TestQuery[]): string[] {
  const out = new Set<string>();
  const go = (its: TestQuery[]) => {
    for (const it of its) {
      if (it.k === "at") { go(it.items); patNames(it.tick, out); }
      else if (it.k === "atom") it.atom.args.forEach((a) => patNames(a, out));
      else if (it.k === "bind" || it.k === "in") patNames(it.pat, out);
      else if (it.k === "asked") it.names.forEach((n) => out.add(n));
    }
  };
  go(items);
  return [...out].filter((n) => !/^[_%]/.test(n));
}

export const showKnown = (names: string[], known: Known) => names.filter((n) => known.has(n)).map((n) => `${n} = ${show(known.get(n)!)}`).join(", ");

/** What is known when a part is asked, and the tick it is asked of. `from`: which of several that were asked together this comes from. */
export interface Ask { known: Known; tick: number; from: number }

/** The finished runs of another world, one for each of the cases: what `uses` stand for in each. */
export type Runs = (there: Timeline, cases: Value[][]) => (() => Runtime)[];

/** Every answer of a planned query. */
export function answers(rt: Runtime, parts: Part[], asks: Iterable<Ask>, runs: Runs): Iterable<Ask> {
  return parts.reduce((asks, p) => step(rt, p, asks, runs), asks);
}

export function* step(rt: Runtime, p: Part, asks: Iterable<Ask>, runs: Runs): Generator<Ask> {
  const { it } = p;
  if (it.k === "forall" && timed([it])) {
    for (const some of together(asks, p.runs)) {
      const bad = counterexamples(rt, p, some, runs);
      for (const [i, a] of some.entries()) if (!bad.has(i)) yield a;
    }
  } else if (it.k === "gather") {
    for (const some of together(asks, p.runs)) {
      const found = some.map((): Known[] => []);
      for (const a of answers(rt, p.inner, numbered(some), runs)) found[a.from].push(a.known);
      for (const [i, a] of some.entries()) yield { ...a, known: new Map(a.known).set(it.name, listed(found[i], p.order!)) };
    }
  } else if (it.k === "asked") {
    const all = [...asks];
    const there = runs(p.there!, all.map((a) => it.uses.map((n) => a.known.get(n)!)));
    for (const [i, a] of all.entries()) {
      const other = there[i]();
      // all at once: the names in its setup have these values only until the next case is asked
      for (const x of [...answers(other, p.inner, [{ known: a.known, tick: other.tick, from: 0 }], runs)]) yield { ...a, known: x.known };
    }
  } else if (it.k !== "at") {
    for (const a of asks) yield* plainly(rt, p.items!, [a]);
  } else for (const some of together(ticksOf(rt, p, asks), p.runs)) {
    const at = numbered(some);
    for (const x of p.items ? plainly(rt, p.items, at) : answers(rt, p.inner, at, runs)) yield { known: x.known, tick: some[x.from].asked, from: some[x.from].from };
  }
}

function* plainly(rt: Runtime, items: BodyItem[], asks: Ask[]): Generator<Ask> {
  for (const a of asks) for (const known of rt.solutionsAt(items, a.tick, a.known)) yield { ...a, known };
}

/** `q at t`: q is asked of each tick that t can be. `asked`: the tick the whole was asked of. */
function* ticksOf(rt: Runtime, p: Part, asks: Iterable<Ask>): Generator<Ask & { asked: number }> {
  for (const a of asks) {
    const asked = a.tick;
    if (p.any === undefined) yield { ...a, tick: tickOf(rt, p.tick!, a.known, asked), asked };
    else for (let t = 0; t <= rt.tick; t++) yield { ...a, known: new Map(a.known).set(p.any, t), tick: t, asked };
  }
}

const numbered = (asks: Ask[]) => asks.map((a, from) => ({ ...a, from }));

/** All at once where other worlds are run, so that they can be counted before. One by one otherwise, so that the first answer comes first. */
function* together<A extends Ask>(asks: Iterable<A>, all: boolean): Generator<A[]> {
  if (all) yield [...asks];
  else for (const a of asks) yield [a];
}

/** A comprehension's elements: one for each answer, which differ in their variables and are in the order of those. */
function listed(found: Known[], order: string[]): Value[] {
  const rows = new Map<string, { by: Value[]; v: Value }>();
  for (const k of found) {
    const by = order.filter((n) => k.has(n)).map((n) => k.get(n)!);
    rows.set(tupleKey(by), { by, v: k.get(HEAD)! });
  }
  return [...rows.values()].sort((a, b) => compareLists(a.by, b.by)).map((r) => r.v);
}

/** For each time a `forall` is asked, an answer of its first query that has none of the second, if there is one. */
export function counterexamples(rt: Runtime, p: Part, asks: Ask[], runs: Runs): Map<number, Known> {
  const bad = new Map<number, Known>();
  const cases = answers(rt, p.inner, numbered(asks), runs);
  if (!p.runs) {
    for (const c of cases) if (answers(rt, p.then, [c], runs)[Symbol.iterator]().next().done) { bad.set(c.from, c.known); break; }
    return bad;
  }
  const all = [...cases], good = new Set<number>();
  for (const x of answers(rt, p.then, numbered(all), runs)) good.add(x.from);
  all.forEach((c, i) => { if (!good.has(i) && !bad.has(c.from)) bad.set(c.from, c.known); });
  return bad;
}

function tickOf(rt: Runtime, tick: BodyItem[], known: Known, asked: number): number {
  const [now] = rt.solutionsAt(tick, asked, known), t = now?.get(TICK);
  if (typeof t !== "number" || !Number.isInteger(t)) throw new FloorError(`'at' needs a whole tick number, not ${t === undefined ? "nothing" : show(t)}`, tick[0].loc);
  return t;
}

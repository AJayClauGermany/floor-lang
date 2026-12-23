// Queries of a test that say when: `asked(c) at t, answered(c) at u, u <= t + 2`.
//
// Every part has a tick of the finished run. `q at t` holds for each tick at which q does,
// and t is that tick. What has no `at` is about the tick the whole query is asked of. The
// parts are joined in an order in which each knows what it needs, as in any query, and each
// is answered by the query engine at its own tick. This is first-order logic over the
// run, with ticks as values (Kamp 1968: with `<`, it says all that temporal logic can).
//
// Nothing holds at a tick that the run doesn't have. So at tick 0, `not p(x) at t - 1` is true.

import type { BodyItem, TestQuery } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import { patNames } from "../core/rewrite.ts";
import { refs, type Interp } from "./interp.ts";
import type { Runtime } from "./runtime.ts";
import { Closure, show, type Value } from "./values.ts";

/** What some of a query's variables stand for. */
export type Known = ReadonlyMap<string, Value>;

/** Whether a query says when anywhere: then it is for this file, not for the query engine. */
export function timed(items: readonly TestQuery[]): boolean {
  return items.some((it) => it.k === "at" || (it.k === "forall" && (timed(it.cond) || timed(it.then))));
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
}

const TICK = "%tick";

const plainItems = (items: TestQuery[]): items is BodyItem[] => !timed(items);

/** The order to ask a query's parts in. Throws FloorError if there is none. Adds what they bind to `known`. */
export function plan(items: TestQuery[], known: Set<string>, interp: Interp): Part[] {
  const out: Part[] = [];
  let left = items.flatMap((it) => timeless(it, interp));
  // a `forall` compares with whatever the rest binds, so it comes last
  const later = (it: TestQuery) => it.k === "forall" && timed([it]);
  while (left.length) {
    const ready: { part: Part; adds: Set<string> }[] = [];
    let problem: unknown;
    for (const it of left) {
      if (later(it) && left.some((x) => !later(x))) continue;
      try {
        const now = new Set(known);
        const part = one(it, now, interp);
        ready.push({ part, adds: new Set([...now].filter((n) => !known.has(n))) });
        if (ready.at(-1)!.adds.size === 0) break; // a condition: the sooner the better
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        problem ??= e;
      }
    }
    if (!ready.length) throw problem;
    const next = ready.find((r) => !r.adds.size) ?? ready[0];
    out.push(next.part);
    for (const n of next.adds) known.add(n);
    left = left.filter((x) => x !== next.part.it);
  }
  return out;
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

function one(it: TestQuery, known: Set<string>, interp: Interp): Part {
  if (it.k === "forall" && timed([it])) {
    const inside = new Set(known);
    return { it, inner: plan(it.cond, inside, interp), then: plan(it.then, inside, interp) };
  }
  if (it.k !== "at") {
    for (const n of interp.plan([it as BodyItem], known).locals) known.add(n);
    return { it, items: [it as BodyItem], inner: [], then: [] };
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
    return { it, items: it.items, inner: [], then: [], any, tick };
  }
  return { it, inner: plan(it.items, known, interp), then: [], any, tick };
}

/** The variables a query names, for showing its answers. */
export function shownNames(items: TestQuery[]): string[] {
  const out = new Set<string>();
  const go = (its: TestQuery[]) => {
    for (const it of its) {
      if (it.k === "at") { go(it.items); patNames(it.tick, out); }
      else if (it.k === "atom") it.atom.args.forEach((a) => patNames(a, out));
      else if (it.k === "bind" || it.k === "in") patNames(it.pat, out);
    }
  };
  go(items);
  return [...out].filter((n) => !n.startsWith("_"));
}

export const showKnown = (names: string[], known: Known) => names.filter((n) => known.has(n)).map((n) => `${n} = ${show(known.get(n)!)}`).join(", ");

/** Every answer of a planned query, asked of `tick`. */
export function* answers(rt: Runtime, parts: Part[], known: Known, tick: number, i = 0): Generator<Known> {
  if (i === parts.length) { yield known; return; }
  for (const k of each(rt, parts[i], known, tick)) yield* answers(rt, parts, k, tick, i + 1);
}

function* each(rt: Runtime, p: Part, known: Known, tick: number): Generator<Known> {
  const { it } = p;
  if (it.k === "forall" && timed([it])) {
    if (!counterexample(rt, p, known, tick)) yield known;
    return;
  }
  if (it.k !== "at") { yield* rt.solutionsAt(p.items!, tick, known); return; }
  const ticks = p.any === undefined ? [tickOf(rt, p.tick!, known, tick)] : Array.from({ length: rt.tick + 1 }, (_, t) => t);
  for (const t of ticks) {
    const now = p.any === undefined ? known : new Map(known).set(p.any, t);
    yield* p.items ? rt.solutionsAt(p.items, t, now) : answers(rt, p.inner, now, t);
  }
}

/** An answer of a `forall`'s first query that has none of the second. */
export function counterexample(rt: Runtime, p: Part, known: Known, tick: number): Known | null {
  for (const k of answers(rt, p.inner, known, tick)) {
    if (answers(rt, p.then, k, tick).next().done) return k;
  }
  return null;
}

function tickOf(rt: Runtime, tick: BodyItem[], known: Known, asked: number): number {
  const [now] = rt.solutionsAt(tick, asked, known), t = now?.get(TICK);
  if (typeof t !== "number" || !Number.isInteger(t)) throw new FloorError(`'at' needs a whole tick number, not ${t === undefined ? "nothing" : show(t)}`, tick[0].loc);
  return t;
}

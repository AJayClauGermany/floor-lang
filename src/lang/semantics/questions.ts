// Questions from outside a program that a test could ask as well: they can say when, and in
// which world.
//
//   knows(@dov, s) at t, t <= 3
//   knows(@dov, s) given { without at 3 }
//   clue(r, c, v), solutions() given { without clue(r, c, v) }
//
// Such a question is read as the only expectation of a test that isn't in the program. So it
// means what it would there, and can be pasted into one. The program is compiled again with
// it, which checks it, and gives the programs of the worlds it asks about (worlds.ts).
//
// What another world adds or leaves out is all that is different in it. It gets the same input
// from outside as this one, at the same ticks (Runtime.again).

import type { Expr, Program, TestQuery } from "../core/model.ts";
import type { Frontend } from "../core/frontend.ts";
import { FloorError, OUTSIDE, type Loc } from "../core/errors.ts";
import { rewriteBody, rewriteSetup, saysWhen, type Rewrite } from "../core/rewrite.ts";
import { numberScenes } from "../core/scenes.ts";
import type { CompiledProgram } from "./checker.ts";
import type { Known, Runs, Timeline } from "./moments.ts";
import type { Interp } from "./interp.ts";
import type { Runtime } from "./runtime.ts";
import { Ctor, Rec, Ref, isFn, ownName, show, tupleKey, unstorable, type Value } from "./values.ts";
import { worldKey, type Test } from "./worlds.ts";

/** How many worlds a test or a question may ask about, unless its host says otherwise. */
export const WORLD_LIMIT = 1000;

/** The variable that is what an expression gives, where a question is one. */
export const VALUE = "%value";

/** `x` with every place in it moved by `by`. */
function moved<T>(x: T, by: number): T {
  if (!x || typeof x !== "object") return x;
  if (Array.isArray(x)) return x.map((y) => moved(y, by)) as T;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "loc" && v ? shifted(v as Loc, by) : moved(v, by)])) as T;
}
const shifted = (l: Loc, by: number): Loc => ({ ...l, offset: l.offset + by, end: l.end + by });

/** An error about a question, with its place in the question. */
export function aboutQuestion(e: FloorError): FloorError {
  if (e.loc && e.loc.offset >= OUTSIDE) e.loc = shifted(e.loc, -OUTSIDE);
  return e;
}

/** Whether something asked by itself is an expression, to be worked out, and not a query. `(square 3)` is one, but `(square 3 y)` asks for a `y`. */
export function isExpression(it: TestQuery, interp: Interp): boolean {
  if (it.k === "atom" && interp.globals.has(it.atom.rel) && !it.once && !it.prev) it = interp.normalize(it);
  return it.k === "guard" && !(it.e.k === "ctor" && interp.kinds.has(it.e.name));
}

/** A program without its tests, and with a question in their place. */
export function withQuestion(source: Program, question: TestQuery[], interp: Interp): Program {
  const loc = question[0].loc;
  const body = question.length === 1 ? [valued(question[0], interp)] : question;
  const test: Test = moved({ k: "test", name: "", outside: true, items: [{ k: "expect", neg: false, body, loc }], loc: { ...loc, offset: 0, end: Number.MAX_SAFE_INTEGER - OUTSIDE } }, OUTSIDE);
  numberScenes([...source.decls.filter((d) => d.k === "at"), test]);
  return { ...source, decls: [...source.decls.filter((d) => d.k !== "test"), test] };
}

/** `total() given { … }` and `total() at 3` ask what it is, and so does a list that says when. */
function valued(it: TestQuery, interp: Interp): TestQuery {
  if ((it.k === "given" || it.k === "at") && it.items.length === 1) return { ...it, items: [valued(it.items[0], interp)] };
  if (it.k === "atom" && isExpression(it, interp)) it = interp.normalize(it);
  return it.k === "guard" && isExpression(it, interp) ? { k: "bind", pat: { k: "var", name: VALUE, loc: it.loc }, e: it.e, loc: it.loc } : it;
}

/** Whether a question is what an expression is, somewhere or at some tick. */
export function asksValue([it, ...more]: TestQuery[], interp: Interp): boolean {
  return !more.length && (it.k === "given" || it.k === "at" ? asksValue(it.items, interp) : isExpression(it, interp));
}

/** A question about one tick, of this run or of another world's. Null if it is about more. */
export function onePlace(question: TestQuery[]): { body: TestQuery[]; tick?: number; given?: Extract<TestQuery, { k: "given" }> } | null {
  const given = question.length === 1 && question[0].k === "given" ? question[0] : undefined;
  let body = given ? given.items : question, tick: number | undefined;
  const [it] = body;
  if (body.length === 1 && it.k === "at") {
    if (it.tick.k !== "num") return null;
    body = it.items;
    tick = it.tick.v;
  }
  return saysWhen(body) ? null : { body, tick, given };
}

/** Where a question was asked, for people: `at tick 6, and in 12 other worlds`. */
export function whereAsked(a: { tick?: number; worlds: number; ended?: number }): string {
  if (a.ended !== undefined) return `in another world, which ended at tick ${a.ended}`;
  return `${a.tick === undefined ? "in the whole run" : `at tick ${a.tick}`}${a.worlds ? `, and in ${a.worlds.toLocaleString("en-US")} other world${a.worlds === 1 ? "" : "s"}` : ""}`;
}

export interface OtherRuns {
  runs: Runs;
  /** The worlds asked about so far, by their setup and the values in it. Null: not run yet. */
  tried: ReadonlyMap<string, Runtime | null>;
}

/** Runs the worlds that a test, or a question, asks about: at most `most`, counted before any of them runs. */
export function otherRuns(o: { asker: string; most?: number; start: (p: CompiledProgram) => Runtime; frontend: Frontend | null }): OtherRuns {
  const tried = new Map<string, Runtime | null>(), most = o.most ?? WORLD_LIMIT;
  const runs: Runs = (t, cases) => {
    const { loc } = t.world.asks!, ks = cases.map((c) => `${worldKey(t.world)} ${tupleKey(c)}`);
    for (const k of ks) if (!tried.has(k)) tried.set(k, null);
    if (tried.size > most) throw new FloorError(`This ${o.asker} asks about ${tried.size.toLocaleString("en-US")} worlds, and it may ask about ${most.toLocaleString("en-US")}. None of these were tried`, loc);
    return cases.map((c, i) => () => {
      const fail = (message: string) => { throw new FloorError(`${givenAs(t, new Map(t.world.uses.map((n, j) => [n, c[j]])), o.frontend)} can't be answered: ${message}`, loc); };
      try {
        const p = t.prog.cases?.(c) ?? t.prog;
        const rt = tried.get(ks[i]) ?? o.start(p);
        tried.set(ks[i], rt);
        return rt.stopped === undefined ? rt : fail(rt.stopped);
      } catch (e) {
        return e instanceof FloorError && !e.message.includes("can't be answered: ") ? fail(e.message) : (() => { throw e; })();
      }
    });
  };
  return { runs, tried };
}

/** `clue(0, 1, 2)` for `clue(r, c, v)`: a part about another world as it is written, for one case. It can be pasted into a test. */
export function givenAs(t: Timeline, known: Known, fe: Frontend | null): string {
  const it = t.world.asks!;
  const value: Rewrite = (e, hidden) => {
    const v = e.k === "var" && t.world.uses.includes(e.name) && !hidden.has(e.name) ? known.get(e.name) : undefined;
    return v === undefined || unstorable(v)?.source ? null : written(v, e.loc); // a lambda has no name to write
  };
  const none = new Set<string>();
  return fe ? fe.printQuery([{ ...it, items: rewriteBody(it.items, none, value).map(unvalued), setup: it.setup.map((x) => rewriteSetup(x, none, value)) }]) : "another world";
}

/** An expression that is asked for its value, as it was written. */
function unvalued(it: TestQuery): TestQuery {
  if (it.k === "at") return { ...it, items: it.items.map(unvalued) };
  return it.k === "bind" && it.pat.k === "var" && it.pat.name === VALUE ? { k: "guard", e: it.e, loc: it.loc } : it;
}

/** A value as it is written in a program. */
function written(v: Value, loc: Loc): Expr {
  if (typeof v === "number") return v < 0 ? { k: "unary", op: "-", e: { k: "num", v: -v, loc }, loc } : { k: "num", v, loc };
  if (typeof v === "string") return { k: "str", parts: [v], loc };
  if (typeof v === "boolean") return { k: "bool", v, loc };
  if (isFn(v)) return { k: "var", name: ownName(v.name), loc };
  if (v instanceof Ref) return { k: "ref", name: v.id, loc };
  if (v instanceof Ctor) return { k: "ctor", name: v.name, args: v.args.map((x) => written(x, loc)), loc };
  if (v instanceof Rec) return { k: "record", fields: Object.entries(v.fields).map(([name, x]) => ({ name, value: written(x, loc) })), loc };
  return { k: "list", items: Array.isArray(v) ? v.map((x: Value) => written(x, loc)) : [], loc };
}

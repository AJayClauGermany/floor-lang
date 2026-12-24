// The worlds a program's tests look at. A program is one world with one timeline. A test
// that has a setup of its own sees another: the same program, run again from the start, with
// more facts, actors and input, or without some of what it has.
//
//   test "without the clue in the corner there are two answers" {
//     without clue(0, 0, _)
//     expect count(2)
//   }
//
// One query can be asked in a world of its own as well, on top of the test's: one for each
// value that the rest of the query gives the names in its setup.
//
//   expect forall clue(r, c, v) { answers(n) given { without clue(r, c, v) }, n > 1 }
//
// Such a setup is compiled once. Its names from the query become constants of that program,
// `%r`, `%c` and `%v`, whose values are filled in before each run (checker.ts, `cases`). What
// is left of the query names the world, and moments.ts joins what is found in each.

import { isIn } from "../core/model.ts";
import type { BodyItem, Decl, Expr, Given, Program, Setup, TestItem, TestQuery } from "../core/model.ts";
import type { Frontend } from "../core/frontend.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { isPattern, patNames, rewriteExpr, rewriteSetup, saysWhen, type Rewrite } from "../core/rewrite.ts";
import { functionNames } from "./functions.ts";
import { BUILTINS } from "./builtins.ts";

export type Test = Extract<Decl, { k: "test" }>;
export type Expect = Extract<TestItem, { k: "expect" }>;
export type Without = Extract<TestItem, { k: "without" }>;
type AskedItem = Extract<TestQuery, { k: "given" }>;

/** Some of a test's expectations, and what is different in the world they are about. */
export interface World {
  test: Test;
  given: Given[];
  without: Without[];
  /** What to check in it, for the checker and the test runner: `given` in it is an `asked` or gone, as this is that world. */
  expects: Expect[];
  /** The same as they are written, in the same order. None for a world that only a part of a query asks about. */
  written: Expect[];
  /** What the test leaves out for all of its expectations. */
  left: Without[];
  /** The names in the setup that stand for a value from the query, each a constant called `%name`: there is a world for each. */
  uses: string[];
  /** The part of a query that asks about it, as it is written. */
  asks?: AskedItem;
}

const cache = new WeakMap<Program, World[]>();

/** The worlds of a program's tests, each with expectations next to each other, in the order they are written. Those that parts of queries ask about follow the test's own. */
export function worldsOf(program: Program): World[] {
  let out = cache.get(program);
  if (!out) {
    const names = new Set([...functionNames(program.decls), ...program.decls.flatMap((d) => (d.k === "fn" && d.constant ? [d.name] : []))]);
    out = program.decls.flatMap((d) => (d.k === "test" ? ofTest(d, names) : []));
    cache.set(program, out);
  }
  return out;
}

/** `names`: the program's functions and constants, which mean themselves wherever a query names one. */
function ofTest(test: Test, names: ReadonlySet<string>): World[] {
  const out: World[] = [], asked: World[] = [];
  const own = split(test.items.filter((it): it is Setup => it.k !== "expect"));
  const base = { test, written: [], left: own.without, uses: [] };
  let last: World | null = null;
  for (const it of test.items) {
    if (it.k !== "expect") continue;
    const [only] = it.body;
    // nothing else is asked, so the whole expectation is about that world
    if (it.body.length === 1 && only.k === "given" && !test.outside) {
      const more = split(only.setup), [q] = only.items;
      loose(more.without, names);
      const at = q.k === "at" && q.tick.k === "num" ? { at: q.tick.v, ...(q.sceneName !== undefined ? { sceneName: q.sceneName } : {}) } : {};
      out.push({ ...base, given: [...own.given, ...more.given], without: [...own.without, ...more.without], written: [it],
        expects: [{ ...it, ...at, body: new Prepare(base, own, names, asked).query("at" in at ? (q as Extract<TestQuery, { k: "at" }>).items : only.items) }] });
      last = null;
      continue;
    }
    if (!last) out.push(last = { ...base, ...own, expects: [], written: [] });
    last.expects.push({ ...it, body: new Prepare(base, own, names, asked).query(it.body) });
    last.written.push(it);
  }
  return [...out, ...asked];
}

const split = (setup: Setup[]): Pick<World, "given" | "without"> => ({
  given: setup.flatMap((it) => (it.k === "given" ? [it.decl] : [])),
  without: setup.flatMap((it) => (it.k === "without" ? [it] : [])),
});

/** A name in what a query's setup leaves out that nothing gives a value, so that it would match anything: more likely it was meant to have one. */
function loose(without: Without[], own: ReadonlySet<string>) {
  for (const a of without.flatMap((w) => w.facts ?? [])) {
    const names = a.args.flatMap((x) => variables(x));
    for (const { name, loc } of names) {
      if (/^[_%]/.test(name) || own.has(name) || names.filter((n) => n.name === name).length > 1) continue;
      throw new FloorError(`Nothing in the rest of the query gives '${name}' a value, so this would leave out '${a.rel}' whatever is there. Write '_' if it should`, loc, "check");
    }
  }
}

const NOTHING: ReadonlySet<string> = new Set();

/** Takes a query's worlds out of it, and the comprehensions that the query engine can't answer by itself. */
class Prepare {
  private lists = 0;
  constructor(
    private readonly base: Pick<World, "test" | "left" | "written" | "uses">,
    private readonly own: Pick<World, "given" | "without">,
    /** The program's functions and constants. */
    private readonly fixed: ReadonlySet<string>,
    /** Where the worlds go. */
    private readonly asked: World[],
  ) {}

  /** `around`: names that what is outside of these items gives a value. */
  query(items: TestQuery[], around: ReadonlySet<string> = NOTHING): TestQuery[] {
    if (!saysWhen(items)) return items;
    const binds = items.map((it) => this.names([it]));
    return items.flatMap((it, i): TestQuery[] => {
      if (!saysWhen(it)) return [it];
      const known = new Set([...around, ...binds.flatMap((b, j) => (j === i ? [] : [...b]))]);
      switch (it.k) {
        case "forall": return [{ ...it, cond: this.query(it.cond, known), then: this.query(it.then, new Set([...known, ...this.names(it.cond)])) }];
        case "at": {
          const [tick, lists] = this.take(it.tick, known);
          return [...lists, { ...it, items: this.query(it.items, new Set([...known, ...patterns(it.tick)])), tick }];
        }
        case "given": return [this.world(it, known)];
        case "atom": case "not": {
          const parts = it.atom.args.map((a) => this.take(a, known));
          return [...parts.flatMap(([, l]) => l), { ...it, atom: { ...it.atom, args: parts.map(([e]) => e) } }];
        }
        case "bind": case "in": {
          const [pat, a] = this.take(it.pat, known), [e, b] = this.take(it.e, known);
          return [...a, ...b, { ...it, pat, e }];
        }
        case "guard": { const [e, lists] = this.take(it.e, known); return [...lists, { ...it, e }]; }
        default: return [it];
      }
    });
  }

  private world(it: AskedItem, around: ReadonlySet<string>): TestQuery {
    const uses = new Set<string>();
    const hole: Rewrite = (e, hidden) => {
      if (e.k !== "var" || !around.has(e.name) || hidden.has(e.name) || this.fixed.has(e.name)) return null;
      uses.add(e.name);
      return { ...e, name: `%${e.name}` };
    };
    const more = split(it.setup.map((s) => rewriteSetup(s, NOTHING, hole)));
    loose(more.without, this.fixed);
    const names = [...this.names(it.items)];
    const w: World = {
      ...this.base, given: [...this.own.given, ...more.given], without: [...this.own.without, ...more.without], uses: [...uses], asks: it,
      expects: [{ k: "expect", neg: false, body: this.query(it.items, around), known: names.filter((n) => around.has(n)).concat([...mentioned(it.items)].filter((n) => around.has(n))), loc: it.loc }],
    };
    this.asked.push(w);
    return { k: "asked", world: worldKey(w), query: place(it.loc), uses: w.uses, names, loc: it.loc };
  }

  /** An expression whose comprehensions that say when, or in which world, are lists worked out before it. */
  private take(e: Expr, around: ReadonlySet<string>): [Expr, TestQuery[]] {
    const lists: TestQuery[] = [];
    const out = rewriteExpr(e, NOTHING, (x, hidden) => {
      if (x.k !== "comp" || !saysWhen(x)) return null;
      const own = [...mentioned(x)].find((n) => hidden.has(n));
      if (own) throw new FloorError(`This list is worked out before what is around it, so it can't use '${own}', which only has a value inside a function, a match or a let. Say it as part of the query, like 'xs = [ … ]'`, x.loc, "check");
      const body = x.body as TestQuery[], inner = new Set([...around, ...this.names(body)]);
      const [head, more] = this.take(x.head, inner);
      const name = `%list${++this.lists}`;
      lists.push({ k: "gather", name, head, body: [...this.query(this.places(body, around), around), ...more], loc: x.loc });
      return { k: "var", name, loc: x.loc };
    });
    return [out, lists];
  }

  /** The items of a comprehension, where those that go through a list give each element its place in it, as interp.ts does (`places`): so the answers keep its order and its repeats. */
  private places(items: TestQuery[], outer: ReadonlySet<string>): TestQuery[] {
    const known = new Set(outer);
    const go = (its: TestQuery[]): TestQuery[] => its.map((it): TestQuery => {
      if (it.k === "at") return { ...it, items: go(it.items) };
      const mine = this.names([it]);
      const through = it.k === "in" && [...mine].some((n) => !known.has(n));
      mine.forEach((n) => known.add(n));
      if (!through) return it;
      const loc = it.loc;
      return { ...it, pat: { k: "list", items: [{ k: "var", name: `%at${++this.lists}`, loc }, it.pat], loc }, e: { k: "call", fn: { k: "var", name: "%indexed", loc }, args: [it.e], loc } };
    });
    return go(items);
  }

  /** The names that a query gives a value, in the order they are written. */
  private names(items: TestQuery[], out = new Set<string>()): Set<string> {
    const pats = (args: Expr[]) => args.forEach((a) => patterns(a).forEach((n) => { if (!this.fixed.has(n)) out.add(n); }));
    const condition = (e: Expr) => {
      if (e.k === "binary" && (e.op === "and" || e.op === "or")) { condition(e.l); condition(e.r); }
      else if (e.k === "ctor" || e.k === "qcall") pats(e.args);
      else if (isIn(e)) pats([e.args[0]]);
      else if (e.k === "call" && e.fn.k === "var" && !this.fixed.has(e.fn.name)) pats(e.args);
    };
    for (const it of items) {
      if (it.k === "atom") pats(it.atom.args);
      else if (it.k === "in") pats([it.pat]);
      // of `f = double`, the function is what f is
      else if (it.k === "bind") for (const n of [...patterns(it.pat), ...patterns(it.e)]) { if (!this.fixed.has(n) && !BUILTINS.has(n)) out.add(n); }
      else if (it.k === "guard") condition(it.e);
      else if (it.k === "at") { this.names(it.items, out); pats([it.tick]); }
      else if (it.k === "given") this.names(it.items, out);
    }
    return out;
  }
}

/** What a pattern gives a value; nothing, if it isn't one. */
function patterns(e: Expr): Set<string> {
  const out = new Set<string>();
  if (isPattern(e)) patNames(e, out);
  return out;
}

/** Each place a pattern has a variable. */
function variables(e: Expr): { name: string; loc: Loc }[] {
  const out: { name: string; loc: Loc }[] = [];
  rewriteExpr(e, NOTHING, (x) => { if (x.k === "var") out.push({ name: x.name, loc: x.loc }); return null; });
  return out;
}

/** Every variable in it. */
function mentioned(x: unknown, out = new Set<string>()): Set<string> {
  if (!x || typeof x !== "object") return out;
  if (Array.isArray(x)) { x.forEach((y) => mentioned(y, out)); return out; }
  const o = x as Record<string, unknown>;
  if (o.k === "var") out.add(o.name as string);
  if (o.k === "asked") [...o.uses as string[], ...o.names as string[]].forEach((n) => out.add(n));
  for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") mentioned(v, out);
  return out;
}
/** What a test names anywhere, but for the relations it only adds facts to. */
export function namesOutsideFacts(test: Test): ReadonlySet<string> {
  const out = new Set<string>();
  const go = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(go); return; }
    const o = x as Record<string, unknown>;
    if (o.k === "fact") { go((o.atoms as { args: Expr[] }[]).map((a) => a.args)); return; }
    for (const n of [o.rel, o.name]) if (typeof n === "string") out.add(n);
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") go(v);
  };
  go(test.items);
  return out;
}

/** Every name that one item of a prepared query mentions. */
export const namesOf = (it: TestQuery): ReadonlySet<string> => mentioned(it);

/** Whether a world is the program's own. */
export const plain = (w: World) => !w.given.length && !w.without.length;

export const place = (l: Loc) => `${l.file ?? ""}:${l.offset}:${l.end}`;

const keys = new WeakMap<World, string>();
/** The same for every world that differs from the program in the same way, wherever that is written. */
export function worldKey(w: World): string {
  let k = keys.get(w);
  if (k === undefined) {
    const text = (x: unknown) => JSON.stringify(x, (name, v) => (name === "loc" || name === "c" ? undefined : v));
    const left = w.without.map((x) => (x.facts ? text(x.facts) : `at ${x.tick}`));
    keys.set(w, k = [...w.given.map(text), "-", ...[...new Set(left)].sort()].join(" "));
  }
  return k;
}

/** What a world leaves out, as written: `at 3`, `"The storm"`, `clue(0, 0, _)`. */
export function leftOut(it: Without, fe: Frontend | null): string {
  if (it.facts) return fe ? fe.printQuery(it.facts.map((atom): BodyItem => ({ k: "atom", atom, loc: atom.loc }))) : it.facts.map((a) => a.rel).join(", ");
  return it.sceneName !== undefined ? JSON.stringify(it.sceneName) : `at ${it.tick}`;
}

/** Whether something in a setup stands for a value from the query, one of `uses`. */
export const isCase = (x: unknown, uses: readonly string[]): boolean => { const all = mentioned(x); return uses.some((n) => all.has(`%${n}`)); };

/** A program as it is in a world, with every test that is about it. The facts it leaves out are the checker's to find. */
export function inWorld(source: Program, worlds: World[]): Program {
  const [w] = worlds;
  const ticks = new Set(w.without.flatMap((x) => (x.facts ? [] : [x.tick!])));
  const label = (d: Decl) => (d.k === "at" && d.scene ? d.label : undefined);
  const named = new Set(w.given.map(label));
  // of two blocks with one name, the query's stands in for the test's
  const given = w.given.filter((d, i) => label(d) === undefined || !w.given.some((x, j) => j > i && label(x) === label(d)));
  const decls = source.decls.flatMap((d): Decl[] => {
    if (d.k === "test") return [];
    if (d.k !== "at") return [d];
    if (d.scene && named.has(d.label!)) return [];
    // a block with a name keeps its tick, also when nothing happens in it
    return !ticks.has(d.tick) ? [d] : d.scene ? [{ ...d, block: [] }] : [];
  });
  const { loc } = w.asks ?? w.test;
  const holes = w.uses.map((n): Decl => ({ k: "fn", name: `%${n}`, params: [], constant: true, body: { k: "call", fn: { k: "var", name: "%hole", loc }, args: [], loc }, loc }));
  return { ...source, decls: [...decls, ...holes, ...given, ...worlds.map((x): Test => ({ k: "test", name: x.test.name, items: x.expects, loc: x.test.loc }))] };
}

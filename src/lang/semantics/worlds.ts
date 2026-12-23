// The worlds a program's tests look at. A program is one world with one timeline. A test
// that has a setup of its own sees another: the same program, run again from the start, with
// more facts, actors and input, or without some of what it has.
//
//   test "without the clue in the corner there are two answers" {
//     without clue(0, 0, _)
//     expect count(2)
//   }
//
// A block's setup counts for everything in it. What is in a `without … { }` adds to that, for
// the tests in its own block.

import type { BodyItem, Decl, Given, Program, TestItem } from "../core/model.ts";
import type { Frontend } from "../core/frontend.ts";
import type { Loc } from "../core/errors.ts";

export type Test = Extract<Decl, { k: "test" }>;
export type Expect = Extract<TestItem, { k: "expect" }>;
export type Without = Extract<TestItem, { k: "without" }>;

/** Some of a test's expectations, and what is different in the world they are about. */
export interface World {
  test: Test;
  given: Given[];
  without: Without[];
  expects: Expect[];
}

/** A test's worlds, each with a run of expectations next to each other, in the order they are written. */
export function worldsOf(test: Test): World[] {
  const out: World[] = [];
  const block = (items: TestItem[], outer: Pick<World, "given" | "without">) => {
    const given = [...outer.given], without = [...outer.without];
    for (const it of items) {
      if (it.k === "given") given.push(it.decl);
      if (it.k === "without" && !it.items) without.push(it);
    }
    let last: World | null = null;
    for (const it of items) {
      if (it.k === "expect") {
        if (!last) out.push(last = { test, given, without, expects: [] });
        last.expects.push(it);
      } else if (it.k === "without" && it.items) {
        block(it.items, { given, without: [...without, it] });
        last = null;
      }
    }
  };
  block(test.items, { given: [], without: [] });
  return out;
}

/** Whether a world is the program's own. */
export const plain = (w: World) => !w.given.length && !w.without.length;

const place = (l: Loc) => `${l.file ?? ""}:${l.offset}`;

/** The same for every world that differs from the program in the same way. */
export const worldKey = (w: World) => [...w.given.map((d) => place(d.loc)), "-", ...new Set(w.without.map((x) => (x.facts ? place(x.loc) : `at ${x.tick}`)))].sort().join(" ");

/** What a world leaves out, as written: `at 3`, `"The storm"`, `clue(0, 0, _)`. */
export function leftOut(it: Without, fe: Frontend | null): string {
  if (it.facts) return fe ? fe.printQuery(it.facts.map((atom): BodyItem => ({ k: "atom", atom, loc: atom.loc }))) : it.facts.map((a) => a.rel).join(", ");
  return it.sceneName !== undefined ? JSON.stringify(it.sceneName) : `at ${it.tick}`;
}

/** A program as it is in a world, with every test that is about it. The facts it leaves out are the checker's to find. */
export function inWorld(source: Program, worlds: World[]): Program {
  const [w] = worlds;
  const ticks = new Set(w.without.flatMap((x) => (x.facts ? [] : [x.tick!])));
  const named = new Set(w.given.flatMap((d) => (d.k === "at" && d.scene ? [d.label!] : [])));
  const decls = source.decls.flatMap((d): Decl[] => {
    if (d.k === "test") return [];
    if (d.k !== "at") return [d];
    if (d.scene && named.has(d.label!)) return [];
    // a block with a name keeps its tick, also when nothing happens in it
    return !ticks.has(d.tick) ? [d] : d.scene ? [{ ...d, block: [] }] : [];
  });
  return { ...source, decls: [...decls, ...w.given, ...worlds.map((x): Test => ({ k: "test", name: x.test.name, items: x.expects, loc: x.test.loc }))] };
}

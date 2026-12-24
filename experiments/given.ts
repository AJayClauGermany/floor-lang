// EXPERIMENTAL. Not part of Floor: nothing in src/ imports it.
//
// docs/try-many.md proposes `q given { setup }`: a query asked of another run of the program,
// one for each value of the names that the setup uses. This finds the answers the slow way. The
// values are written into the setup as text, and each world is compiled and run by itself.

import { compile, Runtime, show, type Value } from "../src/lang/index.ts";
import { worldsOf, type Test } from "../src/lang/semantics/worlds.ts";

export interface Asked {
  /** The rest of the query, which gives the setup's names their values: one world for each answer. */
  cases: string;
  /** What is in the braces. */
  setup: string;
  /** The query before `given`. */
  query: string;
}

export interface Tried {
  /** The setup as this world has it, to paste into a test. */
  setup: string;
  /** What the names stand for, in the order `cases` has them. */
  values: Value[];
  /** The answers, at the last tick. */
  answers: Value[][];
}

export interface Cost { worlds: number; compiling: number; running: number }

const NAME = "%world";

export function tryMany(source: string, { cases, setup, query }: Asked, cost: Cost = { worlds: 0, compiling: 0, running: 0 }): Tried[] {
  const here = new Runtime(compile(source));
  here.run();
  const { cols, rows } = here.query(cases);
  return rows.map((values) => {
    const known = new Map(cols.map((c, i) => [c, show(values[i])]));
    // texts are left as they are, so that a name isn't found in a scene's title
    const now = setup.replace(/"(?:[^"\\]|\\.)*"|[a-z_]\w*/g, (w) => known.get(w) ?? w);
    const start = performance.now();
    const prog = compile(`${source}\ntest "${NAME}" {\n${now}\nexpect true\n}`);
    const test = prog.source.decls.find((d): d is Test => d.k === "test" && d.name === NAME)!;
    const rt = new Runtime(prog.world(worldsOf(test)[0]));
    const compiled = performance.now();
    rt.run();
    if (rt.stopped !== undefined) throw new Error(`given { ${now} }: ${rt.stopped}`);
    const answers = rt.query(query).rows;
    cost.worlds++;
    cost.compiling += compiled - start;
    cost.running += performance.now() - compiled;
    return { setup: now, values, answers };
  });
}

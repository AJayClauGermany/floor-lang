// Public API for embedding Floor in another program.
//
//   import { Floor } from "floor-lang";
//   const rt = Floor.start(source, { effects: { print: ([msg]) => console.log(msg) } });
//   rt.watch("total(t)", ({ rows }) => render(rows));
//   rt.send("@cart", "add", ["apple", 3]);
//   rt.step();

import { compile, CompileErrors, type CompiledProgram } from "./program.ts";
import { Runtime, type RuntimeOptions } from "./runtime.ts";

export { compile, CompileErrors } from "./program.ts";
export type { CompiledProgram, RelInfo, Stratum, RuleInfo } from "./program.ts";
export { Runtime } from "./runtime.ts";
export type { TickRecord, Effect, Violation, MessageLog, QueryResult, RuntimeOptions, ActorSnap } from "./runtime.ts";
export { FloorError } from "./lexer.ts";
export { parse } from "./parser.ts";
export { show, display, toJS, fromJS, Ref, Ctor, Rec, key } from "./values.ts";
export type { Value } from "./values.ts";
export type { StratumStat } from "./engine.ts";
export { TupleSet } from "./tuples.ts";

export const Floor = {
  compile,
  /** Compile, create a runtime and initialise it (tick 0). */
  start(src: string, opts?: RuntimeOptions): Runtime {
    const rt = new Runtime(compile(src), opts);
    rt.init();
    return rt;
  },
  /** Compile and run until quiet; returns the runtime for inspection. */
  run(src: string, opts?: RuntimeOptions): Runtime {
    const rt = new Runtime(compile(src), opts);
    rt.run();
    return rt;
  },
};

export type { CompileErrors as CompileErrorsType };
export function isCompiled(x: unknown): x is CompiledProgram { return !!x && typeof x === "object" && "strata" in x; }

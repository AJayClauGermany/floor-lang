// Public API for embedding Floor in another program.
//
//   import { Floor } from "floor-lang";
//   const rt = Floor.start(source, { effects: { print: ([msg]) => console.log(msg) } });
//   rt.watch("total(t)", ({ rows }) => render(rows));
//   rt.send("@cart", "add", ["apple", 3]);
//   rt.step();
//
// The language is in three layers:
//   core/       the semantic model: what a program means
//   semantics/  checker, interpreter, incremental engine, runtime (core only)
//   syntax/     notations: options, presets, lexer, parser, printer
// Pass `syntax` to read and write a program in another notation.
//
// Two more layers are about embedding (docs/embedding.md):
//   host/       what a program needs from its host and offers it (hostContract, toWit),
//               that world implemented for a typed component (typedExports),
//               and ways to decide when ticks happen (onInput, every, manual)
//   wasm/       functions compiled to WebAssembly, whose imports are their effects

import { CompileErrors, compileProgram, type CheckOptions, type CompiledProgram } from "./semantics/checker.ts";
import { Runtime, type RuntimeOptions } from "./semantics/runtime.ts";
import { runTests, type TestOptions, type TestResult } from "./semantics/testing.ts";
import { FloorError } from "./core/errors.ts";
import type { Program } from "./core/model.ts";
import { DEFAULT_SYNTAX, Syntax, readSource, type FrontMatter } from "./syntax/index.ts";
import { settingsOf, type Settings } from "./semantics/settings.ts";
import { JS_EFFECTS, readOffer, splitOffers, type Offer } from "./semantics/offers.ts";
export { JS_EFFECTS } from "./semantics/offers.ts";
import { link, type ReadFile } from "./modules.ts";
export { hasImports, resolvePath, stdNames } from "./modules.ts";
export type { ReadFile } from "./modules.ts";
export { BUILTIN_NAMES } from "./semantics/builtins.ts";
export { JS_ENV, PRELUDE, STD } from "./std/index.ts";
export { RELATIONS_LIBRARY, relationsLibrary } from "./std/relations.ts";

export { compileProgram, CompileErrors, columnTypes, relLabel } from "./semantics/checker.ts";
export { printType } from "./semantics/types.ts";
export { CONTEXTS, EFFECTS, EFFECT_MEANING, TIERS, tierOf } from "./semantics/effects.ts";
export type { Context as EffectContext, EffectResult, EffectRow, Use as EffectUse } from "./semantics/effects.ts";
export type { Ty, TypeInfo } from "./semantics/types.ts";
export type { CompiledProgram, RelInfo, Stratum, RuleInfo } from "./semantics/checker.ts";
export type { Relation, RelationCatalog, ComputedRelation } from "./semantics/relations.ts";
export { Runtime } from "./semantics/runtime.ts";
export type { Message, TickRecord, Origin, Effect, Violation, MessageLog, QueryResult, QueryChange, Answer, AskOptions, RunUntil, WatchCallback, RuntimeOptions, ActorSnap } from "./semantics/runtime.ts";
export { FloorError, lineOf } from "./core/errors.ts";
export type { Loc } from "./core/errors.ts";
export type * from "./core/model.ts";
export type { Frontend, Concept } from "./core/frontend.ts";
export { samePrograms, canonical, commentsOf } from "./core/compare.ts";
export { show, display, toJS, fromJS, Ref, Ctor, Rec, key } from "./semantics/values.ts";
export type { Value } from "./semantics/values.ts";
export type { StratumStat } from "./semantics/engine.ts";
export { formatWhy, formatWhyNot } from "./semantics/explain.ts";
export { whereAsked } from "./semantics/questions.ts";
export { runTests, formatTests } from "./semantics/testing.ts";
export type { TestResult, ExpectResult, TestOptions } from "./semantics/testing.ts";
export type { Why, WhyNot, How, Premise, Miss, Pattern, ExplainLimits } from "./semantics/explain.ts";
export { TupleSet } from "./semantics/tuples.ts";
export { hostContract, formatContract, toWit, witName, witPlan, printWit, camel, GUARANTEES } from "./host/contract.ts";
export type { HostContract, Param, DeclaredType, WitPlan, WitType, WitParam, WitDef } from "./host/contract.ts";
export { typedExports, witCodec } from "./host/typed.ts";
export type { TypedExports, WitCodec } from "./host/typed.ts";
export { onInput, every, manual } from "./host/drive.ts";
export type { Driver, OnInputOptions, EveryOptions } from "./host/drive.ts";
export { compileFunctions, useWasm, WasmFunctions } from "./wasm/functions.ts";
export type { WasmBuild, WasmFn, WasmOptions, Kind as WasmKind, WasmEffect } from "./wasm/functions.ts";
export { Syntax, CLASSIC_SYNTAX, DEFAULT_SYNTAX, convert, PRESETS, FEATURES, VOCABULARY, CLASSIC, RECOMMENDED, preset, validate } from "./syntax/index.ts";
export type { SourceToken, SourceTokenKind } from "./syntax/tokens.ts";
export { readSource, frontMatterFor, parseFrontMatter, printFrontMatter, isDefault, SYNTAX_VERSIONS, SYNTAX_VERSION } from "./syntax/index.ts";
export type { SyntaxOptions, Preset, Feature, Word, Group, Source, ConvertOptions, FrontMatter, FrontMatterOptions } from "./syntax/index.ts";

export interface CompileOptions {
  /**
   * The notation the source is written in, if it has no front matter that says
   * (default: the latest default syntax). Front matter always wins.
   */
  syntax?: Syntax;
  /** The program's own path. Imports are found from its folder, and imported files can import from it. */
  file?: string;
  /**
   * The text of an imported file, by its path (from `file`'s folder resolved, "lib/dice.floor"),
   * or null if there is none. Without it a program can only import from the standard library.
   */
  read?: ReadFile;
  /**
   * The environment: libraries in scope without an import, by name (default: JS_ENV). With
   * `[]` a program has only the prelude, and what it imports.
   */
  env?: readonly string[];
  /**
   * The effects the runtime offers: anything else a program emits is an error. A list of
   * them, with what each is given if you like (`["print(text)", "heater(room: String, power)"]`),
   * or the runtime's handlers, by name. `"listed"` is for a tool that only shows effects:
   * `print`, and those that the program's comments name. Without it, those if the comments name
   * any, and otherwise nothing is checked: a host that takes every effect can't miss one.
   */
  effects?: readonly string[] | Readonly<Record<string, unknown>> | "listed";
  /** What the program's comments say of its runtime (semantics/settings.ts). `compile` reads it. */
  needs?: Settings;
  /** For tests: how many facts are too many to list (default: MAX_FACTS; see semantics/demand.ts). */
  most?: number;
}

/** Parse source text in its syntax, link the files it imports from, then check it. Throws CompileErrors. */
export function compile(src: string, opts: CompileOptions = {}): CompiledProgram {
  let ast, syntax, needs;
  try {
    const read = readSource(src, opts.syntax ?? DEFAULT_SYNTAX);
    syntax = read.syntax;
    needs = settingsOf(read.body, syntax);
    ast = syntax.parse(read.body);
  } catch (e) {
    if (e instanceof FloorError) throw new CompileErrors([e]);
    throw e;
  }
  return compileModel(ast, { ...opts, syntax, needs });
}

/**
 * Link and check a program that is parsed already, which is what `compile` does next. Tools
 * that keep the parsed program, or parse it their own way, start here (src/tools/).
 */
export function compileModel(ast: Program, opts: CompileOptions = {}): CompiledProgram {
  const syntax = opts.syntax ?? DEFAULT_SYNTAX;
  const errors: FloorError[] = [];
  const linked = link(ast, { file: opts.file, read: opts.read, env: opts.env, syntax }, (e) => errors.push(e));
  if (errors.length) throw new CompileErrors(errors);
  // an imported file's private names, dice/helper, are not how it writes them
  const tidy = (e: FloorError) => { if (e.loc?.file) e.message = linked.clean(e.message); return e; };
  const about = [...(opts.needs?.problems ?? [])]; // what is wrong in the comments about the runtime
  try {
    const listed = opts.effects === "listed" || (opts.effects === undefined && !!opts.needs?.effects.length);
    const texts = listed ? JS_EFFECTS : opts.effects && opts.effects !== "listed" ? (Array.isArray(opts.effects) ? opts.effects as string[] : Object.keys(opts.effects)) : undefined;
    let offers: Map<string, Offer> | undefined;
    try {
      offers = texts && new Map(texts.map((t) => readOffer(t, parse)).map((o) => [o.name, o]));
    } catch (e) { throw e instanceof FloorError ? new CompileErrors([e]) : e; }
    for (const { text, loc } of opts.needs?.effects ?? []) for (const t of splitOffers(text)) {
      try {
        const o = readOffer(t, parse);
        if (listed) offers!.set(o.name, o);
      } catch (e) {
        if (!(e instanceof FloorError)) throw e;
        about.push(new FloorError(e.message, loc, "check"));
      }
    }
    const prog = compileProgram(linked.ast, syntax, { offers, listed, library: linked.library, builtins: linked.builtins, offer: linked.offer, most: opts.most });
    prog.warnings.forEach(tidy);
    prog.warnings.unshift(...about);
    prog.hints.forEach(tidy);
    if (opts.needs?.steps !== undefined) prog.steps = opts.needs.steps;
    return prog;
  } catch (e) {
    if (!(e instanceof CompileErrors)) throw e;
    for (const err of e.errors) tidy(err);
    throw new CompileErrors([...about, ...e.errors]); // it may be why there is an error
  }
}

/** Parse source text in the default syntax. */
export function parse(src: string) { return DEFAULT_SYNTAX.parse(src); }

export type RunOptions = RuntimeOptions & Omit<CompileOptions, "effects">;
/** A host's handlers say what it offers, unless it also takes whatever has none. */
const forHost = ({ effects, onEffect, ...opts }: RunOptions): CompileOptions => (effects && !onEffect ? { ...opts, effects } : opts);

export const Floor = {
  compile,
  /** Compile, create a runtime and initialise it (tick 0). */
  start(src: string, opts: RunOptions = {}): Runtime {
    const rt = new Runtime(compile(src, forHost(opts)), opts);
    rt.init();
    return rt;
  },
  /** Compile and run the program's `test` blocks. */
  test(src: string, opts: TestOptions & CompileOptions = {}): TestResult[] {
    return runTests(compile(src, opts), opts);
  },
  /** Compile and run until quiet; returns the runtime for inspection. */
  run(src: string, opts: RunOptions = {}): Runtime {
    const rt = new Runtime(compile(src, forHost(opts)), opts);
    rt.run();
    return rt;
  },
};

export function isCompiled(x: unknown): x is CompiledProgram { return !!x && typeof x === "object" && "strata" in x; }

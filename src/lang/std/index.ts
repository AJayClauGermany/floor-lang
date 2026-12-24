// What a program can use without writing it. There are three layers:
//
//   PRELUDE      in every program, whatever runs it
//   an environment   libraries a runtime chooses to have in scope already; JS_ENV is ours
//   STD          every library, which any program can import by name
//
// A name is in the prelude if programs can hardly be written without it: what takes lists,
// text and options apart, and the aggregates rules use. Everything else is in a library.
// `unstable_` says what it means: the library may change or go in any version. One that is
// finished loses the prefix. Importing what the environment has already is fine and changes
// nothing, so a program that imports all it uses runs in any environment.
//
// A library is Floor source, in a syntax pinned by its front matter, or a list of built-in
// functions (semantics/builtins.ts). `natives` gives names inside a source to builtins that
// programs can't name themselves.

import { NUMBERS } from "./numbers.ts";
import { PROBABILITY } from "./probability.ts";
import { RANDOM } from "./random.ts";
import { RELATIONS_LIBRARY } from "./relations.ts";

export interface StdModule {
  source?: string;
  natives?: Readonly<Record<string, string>>;
  builtins?: readonly string[];
}

export const PRELUDE: readonly string[] = [
  "len", "empty", "contains", "map", "filter", "fold", "range", // lists
  "count", "sum", "min", "max", "any", "all", // aggregates
  "str", "show", // text
  "getOr", "and_then", "or_error", // options and results
];

export const STD: Readonly<Record<string, StdModule>> = {
  unstable_math: { builtins: ["abs", "floor", "ceil", "round", "sqrt", "pow", "ln", "log", "clamp", "avg", "div"] },
  unstable_numbers: { source: NUMBERS },
  unstable_strings: { builtins: ["upper", "lower", "trim", "split", "join", "startsWith", "number", "chars", "digit", "replace", "repeat", "pad_left", "pad_right"] },
  unstable_lists: { builtins: ["find", "first", "last", "nth", "rest", "take", "drop", "reverse", "sort", "sortBy", "unique", "flatten", "zip", "numbered", "windows"] },
  unstable_values: { builtins: ["keys", "get", "has", "typeOf"] },
  unstable_relations: { source: RELATIONS_LIBRARY },
  unstable_random: { source: RANDOM, natives: { draw: "%random" } },
  unstable_probability: { source: PROBABILITY, natives: { e_to: "%exp" } },
};

/** What a library no longer has, where its name means something else now. */
export const MOVED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  unstable_probability: { log: "The natural logarithm is 'ln' now, in unstable_math. 'log' there is the one to base ten." },
};

/** What the JavaScript runtime has in scope without an import: all but what is new. */
export const JS_ENV: readonly string[] = ["unstable_math", "unstable_strings", "unstable_lists", "unstable_values", "unstable_relations"];

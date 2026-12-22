// The standard library: modules every program can import by name, and only by importing.
//
//   from unstable_random use roll, shuffle
//
// Nothing here is in a program's names until it asks. `unstable_` says what it means: the
// module may change or go in any version. One that is finished loses the prefix.
//
// A module is Floor source, in a syntax pinned by its front matter. `natives` gives names
// inside it to builtins that programs can't name themselves.

import { RANDOM } from "./random.ts";

export interface StdModule { source: string; natives?: Readonly<Record<string, string>> }

export const STD: Readonly<Record<string, StdModule>> = {
  unstable_random: { source: RANDOM, natives: { draw: "%random" } },
};

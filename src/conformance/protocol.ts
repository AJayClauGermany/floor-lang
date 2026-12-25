// What a runtime is asked, and what it answers, as JSON: spec/conformance/README.md in types.
//
// Nothing here is about JavaScript. A runtime in any language reads a Request from each line
// of its input and writes an Answer on one line of its output.

/** A Floor value. Numbers, texts, booleans and lists are JSON's own; anything else is an object with one of these keys. */
export type Json =
  | number | string | boolean | Json[]
  | { ctor: string; args: Json[] }
  | { actor: string }
  | { record: { [field: string]: Json } }
  | { fn: string }
  | { number: "Infinity" | "-Infinity" | "NaN" };

/** A message from the host, which arrives in this tick. */
export interface Input { tick: number; to: string; message: string; args?: Json[] }

export interface Request {
  /** The program's text. It has the prelude in scope and no library. */
  program: string;
  /** Files it can import, by path. */
  files?: { [path: string]: string };
  input?: Input[];
  /** The last tick that may run. */
  ticks: number;
}

export type Outcome = "handled" | "failed" | "refused" | "not understood" | "no such actor";
export interface Message { to: string; message: string; args: Json[]; outcome: Outcome }
export type Shown = { value: Json } | { cols: string[]; rows: Json[][] } | { error: true };

/** What can be observed of one tick. */
export interface Tick {
  rejected: boolean;
  facts: { [relation: string]: Json[][] };
  /** Facts that are neither true nor false. */
  undefined: { [relation: string]: Json[][] };
  messages: Message[];
  /** Each effect: its name, then its arguments. */
  effects: Json[][];
  never: string[];
  warn: string[];
  /** One for each `show`, in source order. */
  shown: Shown[];
}

/** How a run ended: nothing left to happen, no good state to go on from, or at the last tick that may run. */
export type Ended = "idle" | "stopped" | "limit";
export interface Run { ticks: Tick[]; ended: Ended; tests: { [name: string]: boolean } }

export type Answer =
  | Run
  /** The program is refused before it runs: the line of each error. */
  | { errors: { line: number; message?: string }[] }
  /** The runtime doesn't have something the program uses. */
  | { unsupported: string };

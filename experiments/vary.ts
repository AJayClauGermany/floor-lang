// EXPERIMENTAL. Not part of Floor: nothing in src/ imports it.
//
// docs/purpose.md asks for a host that varies one input at a time, stops each run at an
// observation, when nothing is left to happen or at a budget, says which it was, and can
// replay a run from its inputs. It takes no more than `Runtime.runUntil`: a run is a new
// Runtime of one compiled program, and its inputs are the messages it is sent.

import { Runtime, type CompiledProgram, type Value } from "../src/lang/index.ts";

/** A message, and the tick it is sent after (0: before the first). */
export interface Input { after?: number; to: string; message: string; args: Value[] }

export interface Question {
  /** Stop when this has an answer. */
  until: string;
  maxTicks: number;
  /** What to read when a run has ended, by name. */
  read?: Record<string, string>;
}

export interface Outcome<K> {
  key: K;
  inputs: Input[];
  /** `match` answers the question. The others say only that this run didn't, as far as it went. */
  ended: "match" | "idle" | "limit" | "stopped";
  tick: number;
  answer: Value[][];
  read: Record<string, Value[][]>;
}

/** One run, from its inputs alone: the same inputs give the same run. */
export function play(prog: CompiledProgram, inputs: readonly Input[], ask: Question): { rt: Runtime; end: Omit<Outcome<unknown>, "key" | "inputs"> } {
  const rt = new Runtime(prog);
  rt.init();
  const late = [...inputs].sort((a, b) => (a.after ?? 0) - (b.after ?? 0));
  let left = ask.maxTicks, end;
  do {
    while (late.length && (late[0].after ?? 0) <= rt.tick) { const m = late.shift()!; rt.send(m.to, m.message, m.args); }
    // up to the next input, or to the end
    const span = late.length ? Math.min(left, late[0].after! - rt.tick) : left;
    end = rt.runUntil(ask.until, { maxTicks: span, idleTicks: late.length > 0 });
    left -= end.ticks.length;
  } while (end.ended === "limit" && left > 0);
  return { rt, end: { ended: end.ended, tick: rt.tick, answer: end.answer.rows, read: Object.fromEntries(Object.entries(ask.read ?? {}).map(([k, q]) => [k, rt.query(q).rows])) } };
}

/** A run for each case. Runs share the compiled program and nothing else. */
export function vary<K>(prog: CompiledProgram, cases: Iterable<K>, inputs: (key: K) => Input[], ask: Question): Outcome<K>[] {
  return [...cases].map((key) => { const sent = inputs(key); return { key, inputs: sent, ...play(prog, sent, ask).end }; });
}

/** Cases that differ from `base` in one setting. */
export function oneAtATime<S extends Record<string, unknown>>(base: S, options: { [K in keyof S]?: readonly S[K][] }): S[] {
  return [base, ...Object.entries(options).flatMap(([k, vs]) => (vs as readonly unknown[]).filter((v) => v !== base[k]).map((v) => ({ ...base, [k]: v })))];
}

/** How many runs share an answer to `by`, with the first of each to replay. */
export function group<K>(outcomes: readonly Outcome<K>[], by: (o: Outcome<K>) => string): Map<string, { runs: number; first: Outcome<K> }> {
  const out = new Map<string, { runs: number; first: Outcome<K> }>();
  for (const o of outcomes) { const g = out.get(by(o)); if (g) g.runs++; else out.set(by(o), { runs: 1, first: o }); }
  return out;
}

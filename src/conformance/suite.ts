// The conformance suite: the rules in spec/*.md, the cases in spec/conformance/**, and
// whether an answer (protocol.ts) is what a case expects. The formats are described in
// spec/README.md and spec/conformance/README.md. It knows nothing of any runtime.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Answer, Ended, Input, Json, Request, Run } from "./protocol.ts";

/** From the most settled to the least. A rule without a mark is experimental, so that forgetting one promises nothing. */
export const LEVELS = ["stable", "candidate", "experimental"] as const;
export type Level = (typeof LEVELS)[number];
export type Status = Level | "open";
export interface Rule { id: string; status: Status; file: string; line: number }

/** Part of what a tick can show. What a case leaves out isn't compared. */
export interface ExpectedTick {
  rejected?: boolean;
  facts?: { [relation: string]: Json[][] };
  undefined?: { [relation: string]: Json[][] };
  messages?: { to?: string; message?: string; args?: Json[]; outcome?: string }[];
  effects?: Json[][];
  never?: string[];
  warn?: string[];
  shown?: ({ value: Json } | { rows: Json[][]; cols?: string[] } | { error: true } | null)[];
}

export interface Expected {
  about: string;
  rules: string[];
  files?: Request["files"];
  input?: Input[];
  ticks?: number;
  /** The program is refused, with an error in this line, or in one of these where two disagree. With `replace` changed to `with`, it isn't. */
  error?: { line: number | number[]; replace: string; with: string };
  /** By tick, or `last`. */
  at?: { [tick: string]: ExpectedTick };
  /** The number of the last tick. */
  last?: number;
  ended?: Ended;
  tests?: { [name: string]: boolean };
}

export interface Case { name: string; program: string; expected: Expected; level: Level }
export interface Suite { rules: Map<string, Rule>; cases: Case[] }

/** The last tick that may run, unless the case says. */
export const TICKS = 50;

const RULE = /^- \*\*\[([a-z0-9.-]+)\]\*\*(?: \*\((stable|candidate|open)\)\*)? /;
const MARKER = "/* expect";
const KEYS = new Set(["about", "rules", "files", "input", "ticks", "error", "at", "last", "ended", "tests"]);
const TICK_KEYS = new Set(["rejected", "facts", "undefined", "messages", "effects", "never", "warn", "shown"]);

/** The rules a chapter of the specification has. */
export function rulesIn(text: string, file: string): Rule[] {
  return text.split("\n").flatMap((line, i) => {
    const m = RULE.exec(line);
    return m ? [{ id: m[1], status: (m[2] ?? "experimental") as Status, file, line: i + 1 }] : [];
  });
}

/** A case file: a program, and after it a comment that starts with `expect` and says as JSON what is to be observed. */
export function readCase(text: string, name: string, rules: ReadonlyMap<string, Rule>): Case {
  const wrong = (why: string): never => { throw new Error(`${name}: ${why}`); };
  const at = text.lastIndexOf(MARKER), end = text.lastIndexOf("*/");
  if (at < 0 || end < at) wrong(`a case ends with a comment, '${MARKER} { … } */'`);
  let expected: Expected;
  try { expected = JSON.parse(text.slice(at + MARKER.length, end)) as Expected; } catch (e) { return wrong(`what it expects isn't JSON: ${(e as Error).message}`); }
  for (const k of Object.keys(expected)) if (!KEYS.has(k)) wrong(`there is no '${k}'. A case can have ${[...KEYS].join(", ")}`);
  for (const [t, x] of Object.entries(expected.at ?? {})) {
    if (t !== "last" && !/^\d+$/.test(t)) wrong(`'${t}' is not a tick`);
    for (const k of Object.keys(x)) if (!TICK_KEYS.has(k)) wrong(`a tick has no '${k}'. It has ${[...TICK_KEYS].join(", ")}`);
  }
  if (!expected.about) wrong("say in 'about' what it is about");
  if (!expected.rules?.length) wrong("name in 'rules' the rules it is for");
  const mine = expected.rules.map((id) => rules.get(id) ?? wrong(`there is no rule '${id}'`));
  for (const r of mine) if (r.status === "open") wrong(`'${r.id}' is open: nothing is expected of a runtime there`);
  const observes = expected.at || expected.tests || expected.ended || expected.last !== undefined;
  if (!expected.error === !observes) wrong("it expects an error, or something of a run");
  const program = text.slice(0, at);
  if (expected.error && program.split(expected.error.replace).length !== 2) wrong(`its program has to have '${expected.error.replace}' once`);
  return { name, program, expected, level: LEVELS[Math.max(...mine.map((r) => LEVELS.indexOf(r.status as Level)))] };
}

const filesIn = (dir: string, end: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? filesIn(join(dir, e.name), end) : e.name.endsWith(end) ? [join(dir, e.name)] : []));

/** The suite in a folder, `spec/`. */
export function loadSuite(dir: string): Suite {
  const rules = new Map<string, Rule>();
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".md")).sort()) {
    for (const r of rulesIn(readFileSync(join(dir, f), "utf8"), f)) {
      if (rules.has(r.id)) throw new Error(`${f}:${r.line}: there is a rule '${r.id}' already, in ${rules.get(r.id)!.file}`);
      rules.set(r.id, r);
    }
  }
  const at = join(dir, "conformance");
  return { rules, cases: filesIn(at, ".floor").map((f) => readCase(readFileSync(f, "utf8"), relative(at, f).replace(/\.floor$/, "").replaceAll("\\", "/"), rules)) };
}

/** What a runtime is asked for a case, one request after the other. */
export function requestsOf({ program, expected }: Case): Request[] {
  const request = { program, ...(expected.files ? { files: expected.files } : {}), ...(expected.input ? { input: expected.input } : {}), ticks: expected.ticks ?? TICKS };
  return expected.error ? [request, { ...request, program: program.replace(expected.error.replace, () => expected.error!.with) }] : [request];
}

export type Verdict = { result: "passed" } | { result: "unsupported"; why: string } | { result: "failed"; why: string[] };

const text = (x: unknown) => JSON.stringify(x);
/** Facts, answers and violations have no order, so they are compared as sorted lists: a repeated one still shows. */
const sorted = (xs: readonly unknown[]) => xs.map(canonical).sort();
/** JSON with the fields of objects in one order. */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (x && typeof x === "object") return `{${Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${text(k)}:${canonical(v)}`).join(",")}}`;
  return text(x);
}

/** Whether the answers to a case's requests are what it expects. */
export function judge({ expected }: Case, answers: readonly Answer[]): Verdict {
  for (const a of answers) if ("unsupported" in a) return { result: "unsupported", why: a.unsupported };
  const why: string[] = [];
  const [first, second] = answers;
  if (expected.error) {
    const lines = [expected.error.line].flat(), line = lines.join(" or ");
    if (!("errors" in first)) why.push(`it should be refused, for line ${line}, and it ran`);
    else if (!first.errors.some((e) => lines.includes(e.line))) why.push(`the error should be in line ${line}, not ${first.errors.map((e) => `${e.line} (${e.message ?? "?"})`).join(", ")}`);
    if ("errors" in second) why.push(`with ${text(expected.error.with)} for ${text(expected.error.replace)} it should run, and it was refused: ${second.errors.map((e) => e.message ?? `line ${e.line}`).join("; ")}`);
  } else if ("errors" in first) why.push(`it should run, and it was refused: ${first.errors.map((e) => `line ${e.line}: ${e.message ?? "?"}`).join("; ")}`);
  else judgeRun(expected, first as Run, why);
  return why.length ? { result: "failed", why } : { result: "passed" };
}

function judgeRun(expected: Expected, run: Run, why: string[]) {
  const same = (what: string, want: unknown, got: unknown, asSets = false) => {
    const equal = asSets ? isDeepStrictEqual(sorted(want as unknown[]), sorted((got as unknown[] | undefined) ?? [])) : canonical(want) === canonical(got ?? null);
    if (!equal) why.push(`${what}: expected ${text(want)}, got ${text(got ?? null)}`);
  };
  if (expected.last !== undefined) same("the last tick", expected.last, run.ticks.length - 1);
  if (expected.ended) same("how it ended", expected.ended, run.ended);
  for (const [name, passed] of Object.entries(expected.tests ?? {})) same(`test ${text(name)}`, passed, run.tests[name]);
  for (const [t, want] of Object.entries(expected.at ?? {})) {
    const n = t === "last" ? run.ticks.length - 1 : Number(t), got = run.ticks[n], at = `tick ${n}`;
    if (!got) { why.push(`${at}: the run ended at tick ${run.ticks.length - 1}`); continue; }
    if (want.rejected !== undefined) same(`${at}, rejected`, want.rejected, got.rejected);
    for (const [rel, rows] of Object.entries(want.facts ?? {})) same(`${at}, ${rel}`, rows, got.facts[rel], true);
    for (const [rel, rows] of Object.entries(want.undefined ?? {})) same(`${at}, undefined ${rel}`, rows, got.undefined?.[rel], true);
    if (want.effects) same(`${at}, effects`, want.effects, got.effects);
    if (want.never) same(`${at}, never`, want.never, got.never, true);
    if (want.warn) same(`${at}, warn`, want.warn, got.warn, true);
    if (want.messages) {
      const keys = (i: number) => Object.keys(want.messages![i] ?? {});
      same(`${at}, messages`, want.messages, got.messages.map((m, i) => Object.fromEntries(Object.entries(m).filter(([k]) => !want.messages![i] || keys(i).includes(k)))));
    }
    want.shown?.forEach((w, i) => {
      const g = got.shown[i];
      if (!w) return;
      if (!("rows" in w) || !g || !("rows" in g)) { same(`${at}, show ${i + 1}`, w, g); return; }
      if (w.cols) same(`${at}, show ${i + 1}, columns`, w.cols, g.cols);
      same(`${at}, show ${i + 1}`, w.rows, g.rows, true);
    });
  }
}

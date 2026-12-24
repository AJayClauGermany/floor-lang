// The test runner: `test` blocks are assertions about a program's timeline.
//
//   test "Dov learns the secret only because Ben came to the lighthouse" {
//     expect knows(@dov, _) at t, t <= 6
//     expect not knows(@dov, _) given { without at 3 }
//   }
//
// The program runs as usual (to quiet, or the tick limit), and each `expect` is checked
// against the ticks it names: the last one, `at 3`, or any that fits, `at t` (moments.ts).
//
// Two operators from future-time temporal logic look at the whole run. A run is finite,
// so they have the finite-trace semantics (LTLf, De Giacomo and Vardi 2013): what is
// still owed when the program stops counts as not done. With `at`, a query can say the
// rest, such as the response and precedence patterns of Dwyer, Avrunin and Corbett (1999).
//
//   expect always q                      q holds at every tick (G q)
//   expect eventually q                  q holds at some tick (F q)
//   expect forall asked(c) at t { answered(c) at u, u >= t, u <= t + 2 }
//   expect forall knows(s) at t { told(s) at u, u <= t }
//
// A test can have its own facts, actors and `at` blocks, and leave out some of the program's.
// The program is then run again from the start (worlds.ts): the playground's "what if this
// scene never happened?", written down. So can one query, `q given { … }`, also for each of
// many cases. Runs are shared between expectations that change the same.

import type { BodyItem, Expr, TestQuery } from "../core/model.ts";
import type { Loc } from "../core/errors.ts";
import { REFERENCE_WORDS, type Concept } from "../core/frontend.ts";
import { showInstances } from "./generics.ts";
import { FloorError } from "../core/errors.ts";
import { CompileErrors, type CompiledProgram } from "./checker.ts";
import { Runtime } from "./runtime.ts";
import { hasGiven, rewriteBody, rewriteSetup, type Rewrite } from "../core/rewrite.ts";
import { answers, asksOf, compiledExpect, counterexamples, plan, showKnown, shownNames, step, timed, timelinesOf, type Ask, type Known, type Part, type Runs, type Timeline, type Timelines } from "./moments.ts";
import { formatWhyNot } from "./explain.ts";
import { Ctor, Rec, Ref, isFn, ownName, show, tupleKey, unstorable, type Value } from "./values.ts";
import { leftOut, worldKey, worldsOf, type Expect, type World } from "./worlds.ts";

export interface ExpectResult {
  /** the expectation as written, e.g. `expect knows(@dov, _) at 6` */
  src: string;
  passed: boolean;
  /** why it failed, or where it held */
  detail: string;
  /** what its test left out of the run it was checked against, as written: `at 3`, `clue(0, 0, _)` */
  without: string[];
  /** some of it is asked in other worlds, `q given { … }` */
  elsewhere?: true;
  loc: Loc;
}

export interface TestResult {
  name: string;
  passed: boolean;
  expects: ExpectResult[];
  loc: Loc;
}

export interface TestOptions {
  /** the tick limit of each run (default 200) */
  maxTicks?: number;
  /** how many candidates each tick may try (see RuntimeOptions.searchLimit) */
  searchLimit?: number;
  /** how many calls one call may make (see RuntimeOptions.stepLimit) */
  stepLimit?: number;
  /** how many worlds the queries of one test may ask about, in all (default 1,000). They are counted before any of them runs. */
  worldLimit?: number;
}

/** How many worlds a test may ask about, unless its host says otherwise. */
export const WORLD_LIMIT = 1000;

type Verdict = [passed: boolean, detail: string];

export function runTests(prog: CompiledProgram, opts: TestOptions = {}): TestResult[] {
  const runs = new Map<string, Runtime>();
  const start = (p: CompiledProgram) => {
    const rt = new Runtime(p, { maxTicks: opts.maxTicks, searchLimit: opts.searchLimit, stepLimit: opts.stepLimit });
    rt.run(opts.maxTicks);
    return rt;
  };
  const run = (w: World): Runtime => {
    const k = worldKey(w);
    let rt = runs.get(k);
    if (!rt) runs.set(k, rt = start(prog.world(w)));
    return rt;
  };
  const there = timelinesOf(prog);
  /** The worlds that the queries of one test ask about, by their setup and the values in it. */
  let tried = new Map<string, Runtime | null>();
  const others: Runs = (t, cases) => {
    const most = opts.worldLimit ?? WORLD_LIMIT, ks = cases.map((c) => `${worldKey(t.world)} ${tupleKey(c)}`);
    for (const k of ks) if (!tried.has(k)) tried.set(k, null);
    if (tried.size > most) throw new FloorError(`This test asks about ${tried.size.toLocaleString("en-US")} worlds, and it may ask about ${most.toLocaleString("en-US")}. None of these were tried`, t.world.asks!.loc);
    return cases.map((c, i) => () => {
      const fail = (message: string) => { throw new FloorError(`${given(t, new Map(t.world.uses.map((n, j) => [n, c[j]])), fe)} can't be answered: ${message}`, t.world.asks!.loc); };
      try {
        const p = t.prog.cases?.(c) ?? t.prog;
        const rt = tried.get(ks[i]) ?? start(p);
        tried.set(ks[i], rt);
        return rt.stopped === undefined ? rt : fail(rt.stopped);
      } catch (e) {
        return e instanceof FloorError && !e.message.includes("can't be answered: ") ? fail(e.message) : (() => { throw e; })();
      }
    });
  };
  const fe = prog.frontend;
  const word = (c: Concept) => fe?.word(c) ?? REFERENCE_WORDS[c];
  const notText = () => { const n = word("not"); return /^[a-z]/i.test(n) ? `${n} ` : n; };
  const query = (p: CompiledProgram, body: TestQuery[]) => (fe ? fe.printQuery(showInstances(body, p.generics)) : "…");

  /** `written`: the expectation as the source has it. The world's own program has it compiled, at the same place. */
  const check = (it0: Expect, written: Expect, w: World): ExpectResult => {
    const when = written.sceneName !== undefined ? ` at ${JSON.stringify(written.sceneName)}` : written.at !== undefined ? ` at ${written.at}` : "";
    // a query with other worlds in it is shown as it is written
    const own = asksOf(it0.body).length > 0 || written.body[0]?.k === "given" || it0.body.some((x) => x.k === "gather");
    const src = (p: CompiledProgram, compiled: Expect, it = own ? written : compiled) => `${word("expect")} ${it.over ? `${word(it.over)} ` : ""}${it.neg ? notText() : ""}${query(p, it.body)}${when}`;
    const without = [...new Set(w.left.map((x) => leftOut(x, fe)))];
    let rt: Runtime;
    try {
      rt = run(w);
    } catch (e) {
      const errs = e instanceof CompileErrors ? e.errors : e instanceof FloorError ? [e] : null;
      if (!errs) throw e;
      return { src: src(prog, written), passed: false, detail: `without ${w.without.map((x) => leftOut(x, fe)).join(" and ")}, the program doesn't compile: ${errs.map((x) => x.message).join("; ")}`, without, loc: written.loc };
    }
    const it = compiledExpect(rt.prog, it0);
    const text = src(rt.prog, it);
    const res = ([passed, detail]: Verdict): ExpectResult => ({ src: text, passed, detail, without, ...(hasGiven(written.body) ? { elsewhere: true as const } : {}), loc: written.loc });
    const last = rt.tick;
    // a program that stopped has no state to test from there on
    if (rt.stopped !== undefined && !(it.at !== undefined && it.at < last)) return res([false, rt.stopped]);
    try {
      return res(timed(it.body) ? timedVerdict(rt, it, it.at ?? last, there, others, fe) : verdict(rt, it, query(rt.prog, it.body)));
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      return res([false, e.message]);
    }
  };

  const worlds = worldsOf(prog.source).filter((w) => !w.asks);
  return prog.source.decls.flatMap((test) => {
    if (test.k !== "test") return [];
    tried = new Map();
    const expects = worlds.flatMap((w) => (w.test === test ? w.expects.map((it, i) => check(it, w.written[i], w)) : []));
    return [{ name: test.name, passed: expects.every((e) => e.passed), expects, loc: test.loc }];
  });
}

/** `clue(0, 1, 2)` for `clue(r, c, v)`: a part about another world as it is written, for one case. It can be pasted into a test. */
function given(t: Timeline, known: Known, fe: CompiledProgram["frontend"]): string {
  const it = t.world.asks!;
  const value: Rewrite = (e, hidden) => {
    const v = e.k === "var" && t.world.uses.includes(e.name) && !hidden.has(e.name) ? known.get(e.name) : undefined;
    return v === undefined || unstorable(v)?.source ? null : written(v, e.loc); // a lambda has no name to write
  };
  const none = new Set<string>();
  return fe ? fe.printQuery([{ ...it, items: rewriteBody(it.items, none, value), setup: it.setup.map((x) => rewriteSetup(x, none, value)) }]) : "another world";
}

/** A value as it is written in a program. */
function written(v: Value, loc: Loc): Expr {
  if (typeof v === "number") return v < 0 ? { k: "unary", op: "-", e: { k: "num", v: -v, loc }, loc } : { k: "num", v, loc };
  if (typeof v === "string") return { k: "str", parts: [v], loc };
  if (typeof v === "boolean") return { k: "bool", v, loc };
  if (isFn(v)) return { k: "var", name: ownName(v.name), loc };
  if (v instanceof Ref) return { k: "ref", name: v.id, loc };
  if (v instanceof Ctor) return { k: "ctor", name: v.name, args: v.args.map((x) => written(x, loc)), loc };
  if (v instanceof Rec) return { k: "record", fields: Object.entries(v.fields).map(([name, x]) => ({ name, value: written(x, loc) })), loc };
  return { k: "list", items: Array.isArray(v) ? v.map((x: Value) => written(x, loc)) : [], loc };
}

/** Whether an expectation holds at the ticks it is about. */
function verdict(rt: Runtime, it: Expect, q: string): Verdict {
  const body = it.body as BodyItem[], last = rt.tick;
  const rows = (t: number) => rt.queryItems(body, t);
  const holds = (t: number) => (rows(t).rows.length > 0) !== it.neg;
  const which = (t: number) => {
    const r = rows(t);
    const first = r.rows[0];
    return first && r.cols.length ? ` (${r.cols.map((c, i) => `${c} = ${show(first[i])}`).join(", ")}${r.rows.length > 1 ? `, and ${r.rows.length - 1} more` : ""})` : "";
  };
  const whyNot = (t: number) => {
    try { return `: ${formatWhyNot(rt.whyNotItems(body, q, t)).replace(/\n\s*/g, " ")}`; } catch { return ""; }
  };
  if (it.over === "always") {
    for (let t = 0; t <= last; t++) {
      if (!holds(t)) return [false, it.neg ? `it holds at tick ${t}${which(t)}` : `it doesn't hold at tick ${t}${whyNot(t)}`];
    }
    return [true, `at every tick, 0 to ${last}`];
  }
  if (it.over === "eventually") {
    for (let t = 0; t <= last; t++) if (holds(t)) return [true, `at tick ${t}`];
    return [false, it.neg ? `it holds at every tick, 0 to ${last}` : `it doesn't hold at any tick, 0 to ${last}${whyNot(last)}`];
  }
  const t = it.at ?? last;
  if (t > last) return [false, `the program stopped at tick ${last}`];
  if (holds(t)) return [true, `at tick ${t}`];
  return [false, it.neg ? `it holds at tick ${t}${which(t)}` : `it doesn't hold at tick ${t}${whyNot(t)}`];
}

/** The same for one that says when, or in which world (moments.ts): it has an answer, or none. */
function timedVerdict(rt: Runtime, it: Expect, tick: number, there: Timelines, others: Runs, fe: CompiledProgram["frontend"]): Verdict {
  const last = rt.tick;
  if (tick > last) return [false, `the program stopped at tick ${last}`];
  const parts = plan(it.body, new Set(), rt.prog.interp, there);
  const ask: Ask = { known: new Map(), tick, from: 0 };
  const seen = new Set<string>(); // the worlds it asks about
  const runs: Runs = (t, cases) => { cases.forEach((c) => seen.add(`${worldKey(t.world)} ${tupleKey(c)}`)); return others(t, cases); };
  const worlds = () => `${seen.size.toLocaleString("en-US")} other world${seen.size === 1 ? "" : "s"}`;
  const found = answers(rt, parts, [ask], runs)[Symbol.iterator]().next();
  if (!found.done) {
    const which = showKnown(shownNames(it.body), found.value.known);
    return it.neg ? [false, `it holds${which ? `: ${which}` : ""}`] : [true, `${which || "it holds"}${seen.size ? `, with ${worlds()} tried` : ""}`];
  }
  if (it.neg) return [true, seen.size ? `it has no answer in ${worlds()}` : `it has no answer, from tick 0 to ${last}`];
  // of a `forall`, the first thing it isn't true of
  const [only] = parts;
  if (parts.length === 1 && only.it.k === "forall") {
    const known = counterexamples(rt, only, [ask], runs).get(0)!;
    const which = showKnown(shownNames(only.it.cond), known);
    const replay = asksOf(only.it.then).map((x) => given(there(x), known, fe));
    return [false, `it isn't so${which ? ` for ${which}` : ""}${replay.length ? `: ${replay.join(", ")}` : `, and the program stopped at tick ${last}`}`];
  }
  return [false, whereItEnds(rt, parts, ask, runs) ?? (seen.size ? `nothing fits, with ${worlds()} tried` : `no tick from 0 to ${last} fits`)];
}

/** Why there is no answer, if it is one part that says so: what a list is instead, or that a query holds in none of the worlds. */
function whereItEnds(rt: Runtime, parts: Part[], ask: Ask, runs: Runs): string | null {
  if (!parts.some((p) => p.runs || p.it.k === "gather")) return null;
  let asks = [ask];
  for (const p of parts) {
    const next = [...step(rt, p, asks, runs)];
    if (next.length) { asks = next; continue; }
    if (p.it.k === "asked") return asks.length === 1 ? "it doesn't hold in that world" : `it holds in none of the ${asks.length.toLocaleString("en-US")} worlds`;
    const lists = asks.length === 1 ? parts.flatMap((x) => (x.it.k === "gather" && asks[0].known.has(x.it.name) ? [show(asks[0].known.get(x.it.name)!)] : [])) : [];
    return lists.length && p.items ? `the list${lists.length > 1 ? "s are" : " is"} ${lists.join(" and ")}` : null;
  }
  return null;
}

/** Test results as text, for the command line. */
export function formatTests(results: TestResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${r.passed ? "✓" : "✗"} ${r.name}`);
    for (const e of r.expects) {
      lines.push(`    ${e.passed ? "✓" : "✗"} ${e.src}${e.without.length ? ` (without ${e.without.join(", ")})` : ""}${e.passed ? "" : ` — ${e.detail}`}`);
    }
  }
  const failed = results.filter((r) => !r.passed).length;
  lines.push(results.length ? `${results.length - failed} of ${results.length} tests passed` : "No tests");
  return lines.join("\n");
}

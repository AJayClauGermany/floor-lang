// The test runner: `test` blocks are assertions about a program's timeline.
//
//   test "Dov learns the secret only because Ben came to the lighthouse" {
//     expect knows(@dov, _) by 6
//     without at 3 { expect not knows(@dov, _) }
//   }
//
// The program runs as usual (to quiet, or the tick limit), and each `expect` is checked
// against the ticks it names. `without at N` runs the program again without its `at N`
// blocks: the playground's "what if this scene never happened?" experiment, written
// down. Runs are shared between tests that leave out the same blocks.

import type { BodyItem, TestItem } from "../core/model.ts";
import type { Loc } from "../core/errors.ts";
import { FloorError } from "../core/errors.ts";
import { CompileErrors, compileProgram, type CompiledProgram } from "./checker.ts";
import { Runtime } from "./runtime.ts";
import { formatWhyNot } from "./explain.ts";
import { show } from "./values.ts";

export interface ExpectResult {
  /** the expectation as written, e.g. `expect knows(@dov, _) by 6` */
  src: string;
  passed: boolean;
  /** why it failed, or where it held */
  detail: string;
  /** the `at` blocks left out of the run it was checked against */
  without: number[];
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
}

export function runTests(prog: CompiledProgram, opts: TestOptions = {}): TestResult[] {
  const runs = new Map<string, Runtime>();
  const runWithout = (ticks: number[]): Runtime => {
    const k = [...ticks].sort((a, b) => a - b).join(",");
    let rt = runs.get(k);
    if (!rt) {
      const p = ticks.length
        ? compileProgram({ ...prog.source, decls: prog.source.decls.filter((d) => d.k !== "test" && !(d.k === "at" && ticks.includes(d.tick))) }, prog.frontend)
        : prog;
      rt = new Runtime(p, { maxTicks: opts.maxTicks });
      rt.run(opts.maxTicks);
      runs.set(k, rt);
    }
    return rt;
  };
  const fe = prog.frontend;
  const word = (c: "expect" | "not") => fe?.word(c) ?? c;
  const query = (body: BodyItem[]) => (fe ? fe.printQuery(body) : "…");

  const check = (it: Extract<TestItem, { k: "expect" }>, without: number[]): ExpectResult => {
    const when = it.at !== undefined ? ` at ${it.at}` : it.by !== undefined ? ` by ${it.by}` : "";
    const notWord = word("not");
    const q = query(it.body);
    const src = `${word("expect")} ${it.neg ? (/^[a-z]/i.test(notWord) ? `${notWord} ` : notWord) : ""}${q}${when}`;
    const res = (passed: boolean, detail: string): ExpectResult => ({ src, passed, detail, without, loc: it.loc });
    let rt: Runtime;
    try {
      rt = runWithout(without);
    } catch (e) {
      const errs = e instanceof CompileErrors ? e.errors : e instanceof FloorError ? [e] : null;
      if (!errs) throw e;
      return res(false, `without 'at ${without.join("' and 'at ")}', the program doesn't compile: ${errs.map((x) => x.message).join("; ")}`);
    }
    const last = rt.tick;
    const rows = (t: number) => rt.queryItems(it.body, t);
    const holds = (t: number) => (rows(t).rows.length > 0) !== it.neg;
    const answers = (t: number) => {
      const r = rows(t);
      const first = r.rows[0];
      return first && r.cols.length ? ` (${r.cols.map((c, i) => `${c} = ${show(first[i])}`).join(", ")}${r.rows.length > 1 ? `, and ${r.rows.length - 1} more` : ""})` : "";
    };
    const whyNot = (t: number) => {
      try { return `: ${formatWhyNot(rt.whyNotItems(it.body, q, t)).replace(/\n\s*/g, " ")}`; } catch { return ""; }
    };
    try {
      if (it.by !== undefined) {
        const upTo = Math.min(it.by, last);
        for (let t = 0; t <= upTo; t++) if (holds(t)) return res(true, `at tick ${t}`);
        return res(false, it.neg
          ? `it holds at every tick up to ${upTo}${it.by > last ? ` (the program stopped at tick ${last})` : ""}`
          : `it doesn't hold at any tick up to ${upTo}${it.by > last ? ` (the program stopped at tick ${last})` : ""}`);
      }
      const t = it.at ?? last;
      if (t > last) return res(false, `the program stopped at tick ${last}`);
      if (holds(t)) return res(true, `at tick ${t}`);
      return res(false, it.neg ? `it holds at tick ${t}${answers(t)}` : `it doesn't hold at tick ${t}${whyNot(t)}`);
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      return res(false, e.message);
    }
  };

  const walk = (items: TestItem[], without: number[], out: ExpectResult[]) => {
    for (const it of items) {
      if (it.k === "expect") out.push(check(it, without));
      else walk(it.items, [...without, it.tick], out);
    }
  };

  return prog.tests.map((d) => {
    const expects: ExpectResult[] = [];
    walk(d.items, [], expects);
    return { name: d.name, passed: expects.every((e) => e.passed), expects, loc: d.loc };
  });
}

/** Test results as text, for the command line. */
export function formatTests(results: TestResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${r.passed ? "✓" : "✗"} ${r.name}`);
    for (const e of r.expects) {
      const where = e.without.length ? ` (without at ${e.without.join(", at ")})` : "";
      lines.push(`    ${e.passed ? "✓" : "✗"} ${e.src}${where}${e.passed ? "" : ` — ${e.detail}`}`);
    }
  }
  const failed = results.filter((r) => !r.passed).length;
  lines.push(results.length ? `${results.length - failed} of ${results.length} tests passed` : "No tests");
  return lines.join("\n");
}

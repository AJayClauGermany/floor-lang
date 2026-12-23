// The test runner: `test` blocks are assertions about a program's timeline.
//
//   test "Dov learns the secret only because Ben came to the lighthouse" {
//     expect knows(@dov, _) by 6
//     without at 3 { expect not knows(@dov, _) }
//   }
//
// The program runs as usual (to quiet, or the tick limit), and each `expect` is checked
// against the ticks it names.
//
// Four operators from future-time temporal logic look at the whole run. A run is finite,
// so they have the finite-trace semantics (LTLf, De Giacomo and Vardi 2013): what is
// still owed when the program stops counts as not done. The last two are the response
// and precedence patterns of Dwyer, Avrunin and Corbett (1999).
//
//   expect always q                      q holds at every tick (G q)
//   expect eventually q                  q holds at some tick (F q)
//   expect asked(c, x) leads to answered(c, x) within 2
//                                        each answer of the first query, when it becomes
//                                        true (as `when` sees it), is followed, at that tick
//                                        or within 2 after, by an answer of the second with
//                                        the same c and x (G(p -> F q), p an event)
//   expect knows(_, s) only after told(s)
//                                        no answer of the first query before the second
//                                        (with the first one's s) has had one (q precedes p)
//
// `without at N` runs the program again without its `at N` blocks: the playground's "what if this scene never happened?" experiment, written
// down. Runs are shared between tests that leave out the same blocks.

import type { BodyItem, TestItem } from "../core/model.ts";
import type { Loc } from "../core/errors.ts";
import { REFERENCE_WORDS, type Concept } from "../core/frontend.ts";
import { showInstances } from "./generics.ts";
import { FloorError } from "../core/errors.ts";
import { CompileErrors, compileProgram, type CompiledProgram } from "./checker.ts";
import { Runtime } from "./runtime.ts";
import { formatWhyNot } from "./explain.ts";
import { show, type Value } from "./values.ts";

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
  /** how many candidates each tick may try (see RuntimeOptions.searchLimit) */
  searchLimit?: number;
  /** how many calls one call may make (see RuntimeOptions.stepLimit) */
  stepLimit?: number;
}

export function runTests(prog: CompiledProgram, opts: TestOptions = {}): TestResult[] {
  const runs = new Map<string, Runtime>();
  const runWithout = (ticks: number[]): Runtime => {
    const k = [...ticks].sort((a, b) => a - b).join(",");
    let rt = runs.get(k);
    if (!rt) {
      let p = prog;
      if (ticks.length) {
        // A named scene keeps its time slot even when it is the last input.
        const decls = prog.source.decls.flatMap(d => {
          if (d.k === "test") return [];
          if (d.k !== "at" || !ticks.includes(d.tick)) return [d];
          return d.scene ? [{ ...d, block: [] }] : [];
        });
        p = compileProgram({ ...prog.source, decls }, prog.frontend, { actorOnly: prog.actorOnly, library: prog.library, builtins: prog.builtins, offer: prog.interp.offer });
      }
      rt = new Runtime(p, { maxTicks: opts.maxTicks, searchLimit: opts.searchLimit, stepLimit: opts.stepLimit });
      rt.run(opts.maxTicks);
      runs.set(k, rt);
    }
    return rt;
  };
  const fe = prog.frontend;
  const word = (c: Concept) => fe?.word(c) ?? REFERENCE_WORDS[c];
  const notText = () => { const n = word("not"); return /^[a-z]/i.test(n) ? `${n} ` : n; };
  const query = (body: BodyItem[]) => (fe ? fe.printQuery(showInstances(body, prog.generics)) : "…");

  const check = (it: Extract<TestItem, { k: "expect" }>, without: number[]): ExpectResult => {
    const when = it.sceneName ? ` at ${JSON.stringify(it.sceneName)}` : it.at !== undefined ? ` at ${it.at}` : it.by !== undefined ? ` by ${it.by}` : "";
    const q = query(it.body);
    const src = it.leadsTo
      ? `${word("expect")} ${q} ${word("leads_to")} ${query(it.leadsTo.body)}${it.leadsTo.within !== undefined ? ` ${word("within")} ${it.leadsTo.within}` : ""}`
      : it.after ? `${word("expect")} ${q} ${word("only_after")} ${query(it.after)}`
      : `${word("expect")} ${it.over ? `${word(it.over)} ` : ""}${it.neg ? notText() : ""}${q}${when}`;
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
    // a program that stopped has no state to test from there on
    if (rt.stopped !== undefined && !(it.at !== undefined && it.at < last)) return res(false, rt.stopped);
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
      if (it.leadsTo) return res(...leadsTo(rt, it.body, it.leadsTo.body, it.leadsTo.within, q, query(it.leadsTo.body)));
      if (it.after) return res(...onlyAfter(rt, it.body, it.after, q, query(it.after)));
      if (it.over === "always") {
        for (let t = 0; t <= last; t++) {
          if (!holds(t)) return res(false, it.neg ? `it holds at tick ${t}${answers(t)}` : `it doesn't hold at tick ${t}${whyNot(t)}`);
        }
        return res(true, `at every tick, 0 to ${last}`);
      }
      if (it.over === "eventually") {
        for (let t = 0; t <= last; t++) if (holds(t)) return res(true, `at tick ${t}`);
        return res(false, it.neg ? `it holds at every tick, 0 to ${last}` : `it doesn't hold at any tick, 0 to ${last}${whyNot(last)}`);
      }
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

  type Verdict = [passed: boolean, detail: string];
  const bindings = (cols: string[], row: Value[]) => cols.map((c, i) => `${c} = ${show(row[i])}`).join(", ");
  const asMap = (cols: string[], row: Value[]) => new Map(cols.map((c, i) => [c, row[i]] as [string, Value]));

  /** G(p -> F q), F bounded by `within`: each answer of p is followed by one of q, with p's bindings. */
  const leadsTo = (rt: Runtime, p: BodyItem[], q: BodyItem[], within: number | undefined, pText: string, qText: string): Verdict => {
    const last = rt.tick;
    const answered = new Set<string>();
    let longest = 0;
    let before = new Set<string>();
    for (let t = 0; t <= last; t++) {
      const ps = rt.queryItems(p, t);
      const now = new Set(ps.rows.map((row) => row.map(show).join("\u0001")));
      // like `when`, an answer is owed a response when it becomes true, not at every
      // tick it stays true: facts persist, and the response may be brief
      const fresh = ps.rows.filter((row) => !before.has(row.map(show).join("\u0001")));
      before = now;
      for (const row of fresh) {
        const env = asMap(ps.cols, row);
        const deadline = within === undefined ? last : Math.min(t + within, last);
        let found = -1;
        for (let u = t; u <= deadline && found < 0; u++) if (rt.queryItems(q, u, env).rows.length) found = u;
        const at = `${pText} became true at tick ${t}${ps.cols.length ? ` (${bindings(ps.cols, row)})` : ""}`;
        if (found < 0) {
          const late = within !== undefined && t + within > last;
          return [false, within === undefined
            ? `${at}, and ${qText} never held after it (the program stopped at tick ${last})`
            : `${at}, and ${qText} didn't hold by tick ${t + within}${late ? ` (the program stopped at tick ${last})` : ""}`];
        }
        answered.add(row.map(show).join("\u0001"));
        longest = Math.max(longest, found - t);
      }
    }
    if (!answered.size) return [true, `${pText} never held, so nothing was owed`];
    const n = answered.size;
    return [true, `${n} answer${n === 1 ? "" : "s"} of ${pText}, each followed; the longest wait was ${longest} tick${longest === 1 ? "" : "s"}`];
  };

  /** q precedes p: no answer of p before q, with p's bindings, has had one. */
  const onlyAfter = (rt: Runtime, p: BodyItem[], q: BodyItem[], pText: string, qText: string): Verdict => {
    const last = rt.tick;
    let first = -1;
    for (let t = 0; t <= last; t++) {
      const ps = rt.queryItems(p, t);
      for (const row of ps.rows) {
        const env = asMap(ps.cols, row);
        let before = -1;
        for (let u = 0; u <= t && before < 0; u++) if (rt.queryItems(q, u, env).rows.length) before = u;
        if (before < 0) return [false, `${pText} held at tick ${t}${ps.cols.length ? ` (${bindings(ps.cols, row)})` : ""}, but ${qText} hadn't held yet`];
        if (first < 0) first = t;
      }
    }
    return [true, first < 0 ? `${pText} never held` : `${pText} first held at tick ${first}`];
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

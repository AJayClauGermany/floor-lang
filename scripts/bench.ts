// How much work the reactive core does: npm run bench
//
// 1. For each example, how often each rule group is skipped, extended
//    incrementally or recomputed from scratch (after the initial tick), and why.
// 2. Reachability over a chain of N edges, removing and re-adding one edge per
//    tick. Removals in recursive rules are recomputed from scratch today, so this
//    shows the gap that delete-and-re-derive or DBSP-style maintenance would close.

import { readFileSync, readdirSync } from "node:fs";
import { Floor } from "../src/lang/index.ts";

const dir = new URL("../examples/", import.meta.url);
const total = { skipped: 0, incremental: 0, recomputed: 0 };
const reasons = new Map<string, number>();
console.log("Rule-group evaluations after tick 0, per example:");
for (const f of readdirSync(dir).filter((x) => x.endsWith(".floor")).sort()) {
  const rt = Floor.run(readFileSync(new URL(f, dir), "utf8"));
  const c = { skipped: 0, incremental: 0, recomputed: 0 };
  for (const rec of rt.history.slice(1)) {
    for (const s of rec.stats) {
      c[s.mode]++;
      total[s.mode]++;
      if (s.mode === "recomputed") {
        const why = s.reason.replace(/'[^']*'/g, "X");
        reasons.set(why, (reasons.get(why) ?? 0) + 1);
      }
    }
  }
  console.log(`  ${f.padEnd(20)} ${String(rt.history.length).padStart(3)} ticks  skipped ${c.skipped}  incremental ${c.incremental}  recomputed ${c.recomputed}`);
}
console.log(`  total: skipped ${total.skipped}, incremental ${total.incremental}, recomputed ${total.recomputed}`);
for (const [why, n] of reasons) console.log(`  recomputed because ${why}: ${n}`);

const N = Number(process.argv[2] ?? 400);
let src = "relation edge(a, b)\n";
src += "fact " + Array.from({ length: N }, (_, i) => `edge(${i}, ${i + 1})`).join(", ") + "\n";
src += "rule reach(a, b) if edge(a, b)\nrule reach(a, c) if reach(a, b), edge(b, c)\n";
src += "rule reachable(n) if n = len([x for reach(0, x)])\n";
for (let t = 1; t <= 6; t++) src += `at ${t} { ${t % 2 ? "delete" : "insert"} edge(${N - 3}, ${N - 2}) }\n`;
const t0 = performance.now();
const rt = Floor.run(src);
const ms = performance.now() - t0;
console.log(`\nReachability over a chain of ${N} edges (${rt.history.at(-1)!.derived.get("reach")!.size} reach facts):`);
for (const rec of rt.history) {
  const what = rec.tick === 0 ? "initial" : rec.tick % 2 ? "remove one edge" : "add it back";
  console.log(`  tick ${rec.tick} ${what.padEnd(16)} ${rec.stats.map((s) => `${s.rels.join("+")}: ${s.mode}, ${s.derivations} derived`).join("; ")}`);
}
console.log(`  ${Math.round(ms)} ms in total`);

// EXPERIMENTAL. The measurements in docs/experiments.md. It takes about half a minute:
//
//   node --expose-gc --experimental-transform-types --no-warnings experiments/measure.ts

import { readFileSync } from "node:fs";
import { compile, Ref, Runtime } from "../src/lang/index.ts";
import { answers, ballots, direct, filling, PROGRAMS, WAYS } from "./tally.ts";
import { play, type Input } from "./vary.ts";

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error("Run it with --expose-gc");
const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1e6; };
const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1];
const time = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t; };
const row = (...xs: (string | number)[]) => console.log(`| ${xs.map((x) => (typeof x === "number" ? (x < 10 ? x.toFixed(1) : Math.round(x).toLocaleString("en")) : x)).join(" | ")} |`);

console.log("Counting ballots (ms, ms, MB)\n");
row("Ballots", "Kept as", "Count them all", "Count one more", "Memory");
for (const n of [1000, 4000, 16000]) {
  const all = ballots(n, 5), more = ballots(9, 6), want = direct(all).join();
  row(n, "a direct tally in JavaScript", median([1, 2, 3].map(() => time(() => direct(all)))), "", "");
  for (const way of WAYS) {
    const prog = compile(PROGRAMS[way]), fill = filling(way, all);
    const first: number[] = [], next: number[] = [];
    let memory = 0;
    for (let i = 0; i < 3; i++) {
      const before = heap();
      const rt = new Runtime(prog);
      rt.init();
      rt.send("@box", "fill", [fill]);
      first.push(time(() => rt.step()));
      if (answers(rt).join() !== want) throw new Error(`${way} counted wrong`);
      memory = heap() - before;
      for (const b of more.slice(i * 3, i * 3 + 3)) { rt.send("@box", "add", [b]); next.push(time(() => rt.step())); }
    }
    row(n, way, median(first), median(next), memory);
  }
}

console.log("\nKeeping every tick of a repeated game (ms, MB)\n");
row("Rounds", "Ticks kept", "Time", "Memory", "KB per tick");
const match = compile(readFileSync(new URL("match.floor", import.meta.url), "utf8"));
const inputs = (rounds: number): Input[] => [
  { to: "@alice", message: "begin", args: ["copy", "C"] }, { to: "@bob", message: "begin", args: ["copy", "C"] },
  { after: 1, to: "@alice", message: "play", args: [new Ref("bob"), rounds] }, { after: 1, to: "@bob", message: "play", args: [new Ref("alice"), rounds] },
];
for (const rounds of [50, 200, 800]) {
  const before = heap();
  let held: Runtime | undefined;
  const ms = time(() => { held = play(match, inputs(rounds), { until: "unprovoked(_, _)", maxTicks: 2000 }).rt; });
  const mb = heap() - before;
  row(rounds, held!.history.length, ms, mb, (mb * 1000) / held!.history.length);
}

console.log("\nMany separate runs of 6 rounds, one compiled program\n");
row("Runs", "Time", "Per run");
const ms = time(() => { for (let i = 0; i < 1000; i++) play(match, inputs(6), { until: "unprovoked(_, _)", maxTicks: 50 }); });
row("1,000", ms, ms / 1000);

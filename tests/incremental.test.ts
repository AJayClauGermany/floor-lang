import { describe, expect, it } from "vitest";
import { Floor, show, type Runtime } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";

// The engine updates rules from what changed: re-deriving only affected keys and
// groups, and keeping running aggregates. Whatever it does, every tick must match
// evaluating the rules from scratch. These tests drive random changes through
// programs that use not, grouped and global aggregates, and recursion.

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const RULES = `
rule deg(a, n) if node(a), n = len([b for e(a, b)])
rule sink(a) if node(a), not e(a, _)
rule sink(a) if node(a), a > 4
rule tot(t) if t = sum([v for w(_, v)])
rule gsum(x, t) if node(x), t = sum([v for w(x, v)])
rule top(x) if w(x, v), v == max([u for w(_, u)])
rule lo(x, m) if e(x, _), m = min([b for e(x, b)])
rule avgw(x, a) if w(x, _), a = avg([v for w(x, v)])
rule cnt(n) if n = count([b for e(_, b)])
rule pair(a, c) if e(a, b), e(b, c), not e(a, c)
rule dbl(a, n * 2) if deg(a, n)
rule busiest(a) if deg(a, n), n == max([m for deg(_, m)])
rule path(a, b) if e(a, b)
rule path(a, c) if path(a, b), e(b, c)
rule unreach(a) if node(a), not path(0, a)
rule tagged(a) if node(a), len([t for tag(a, t)]) > 1
rule anytag(a) if node(a), tag(a, _), not w(a, _)
`;

function program(seed: number, ticks: number): string {
  const r = rng(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const val = () => (r() < 0.15 ? pick(10) + 0.5 : pick(6));
  const e = () => `e(${pick(6)}, ${pick(6)})`;
  const w = () => `w(${pick(6)}, ${val()})`;
  const tag = () => `tag(${pick(6)}, ${pick(3)})`;
  let src = `fact ${Array.from({ length: 6 }, (_, i) => `node(${i})`).join(", ")}\n`;
  src += `relation e(a, b)\nrelation w(x, v)\nrelation tag(a, t)\n`;
  const init = [...Array.from({ length: 5 }, e), ...Array.from({ length: 4 }, w), ...Array.from({ length: 3 }, tag)];
  src += `fact ${init.join(", ")}\n` + RULES;
  for (let t = 1; t <= ticks; t++) {
    const ops: string[] = [];
    for (let k = 0, n = 1 + pick(3); k < n; k++) {
      const what = pick(3) === 0 ? w() : pick(2) ? e() : tag();
      if (r() < 0.45) ops.push(`insert ${what}`);
      else if (r() < 0.5) ops.push(`delete ${what.replace(/, [^,)]+\)$/, ", _)")}`);
      else ops.push(`delete ${what}`);
    }
    src += `at ${t} { ${ops.join("  ")} }\n`;
  }
  return src;
}

function mismatches(rt: Runtime): string[] {
  const out: string[] = [];
  for (const rec of rt.history) {
    const scratch = evaluate(rt.prog, rec.base, null, new Map());
    for (const [rel, set] of scratch.derived) {
      const want = set.sorted().map((t) => t.map(show).join(",")).join(" ");
      const got = rec.derived.get(rel)!.sorted().map((t) => t.map(show).join(",")).join(" ");
      if (want !== got) out.push(`tick ${rec.tick} ${rel}: got [${got}] want [${want}]`);
    }
  }
  return out;
}

describe("incremental evaluation", () => {
  it("matches evaluation from scratch after every random change", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rt = Floor.run(program(seed, 14));
      expect(rt.history.flatMap((r) => r.errors.map((e) => e.message)), `seed ${seed}`).toEqual([]);
      expect(mismatches(rt), `seed ${seed}`).toEqual([]);
    }
  });

  it("updates non-recursive rules without recomputing them", () => {
    const rt = Floor.run(program(7, 14));
    const modes = new Map<string, Set<string>>();
    for (const rec of rt.history.slice(1)) {
      for (const s of rec.stats) for (const r of s.rels) {
        if (!modes.has(r)) modes.set(r, new Set());
        modes.get(r)!.add(s.mode);
      }
    }
    for (const rel of ["deg", "sink", "tot", "gsum", "top", "lo", "avgw", "cnt", "pair", "dbl", "busiest", "unreach", "tagged", "anytag"]) {
      expect(modes.get(rel)?.has("recomputed"), rel).toBeFalsy();
    }
  });

  it("keeps an element while another solution still gives it", () => {
    const rt = Floor.start(`
      relation w(x, v)
      fact w(1, 100), w(2, 100), w(3, 50)
      rule top(x) if w(x, v), v == max([u for w(_, u)])
      rule n(c) if c = len([u for w(_, u)])
      actor A() { on drop(x) { delete w(x, _) } }
      spawn @a = A()
    `);
    rt.send("@a", "drop", [1]);
    rt.step();
    expect(rt.query("top(x)").rows.map((r) => show(r[0]))).toEqual(["2"]);
    expect(rt.query("n(c)").rows.map((r) => show(r[0]))).toEqual(["2"]);
  });

  it("falls back to ordinary evaluation where a running total would not be exact", () => {
    const rt = Floor.start(`
      relation w(x, v)
      fact w(1, 0.1), w(2, 0.2), w(3, 0.3)
      rule tot(t) if t = sum([v for w(_, v)])
      actor A() { on add(x, v) { insert w(x, v) } }
      spawn @a = A()
    `);
    rt.send("@a", "add", [4, 0.4]);
    rt.step();
    expect(mismatches(rt)).toEqual([]);
  });
});

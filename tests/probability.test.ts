import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Runtime, compile, runTests, show, type Value } from "../src/lang/index.ts";
import { Elimination } from "../src/lang/semantics/eliminate.ts";

// Joint distributions (roadmap, stage 5b): factors are relations from assignments to weights,
// and large sums of their products are worked out one variable at a time (semantics/eliminate.ts).
// Every large answer is compared with a calculation made here, and small ones with adding up.

const start = (src: string, opts: { all?: true; first?: number; limit?: number } = {}) => {
  const rt = new Runtime(compile(src), { searchLimit: opts.limit });
  if (opts.all) rt.prog.interp.exhaustive = true;
  if (opts.first !== undefined) rt.prog.interp.addFirst = opts.first;
  rt.init();
  return rt;
};
const errors = (rt: Runtime) => rt.history.flatMap((r) => r.errors.map((e) => e.message));
const value = (rt: Runtime, rel: string, tick?: number) => {
  expect(errors(rt)).toEqual([]);
  return rt.relation(rel, tick)[0].at(-1) as number;
};
const near = (a: number, b: number) => expect(Math.abs(a / b - 1)).toBeLessThan(1e-12);
const list = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i));

/** sum over x0..x(n-1) of start(x0) * step(x0, x1) * ..., for a relation `step` of rows and one for `start` */
const chain = (n: number) => `[p0${list(n - 1, (i) => ` * p${i + 1}`).join("")} for start(x0, p0)${list(n - 1, (i) => `, step(x${i}, x${i + 1}, p${i + 1})`).join("")}]`;

describe("a joint distribution", () => {
  it("lets one observation change what is believed about someone else", () => {
    const rt = start(`fact ben("harbour", 0.5), ben("lighthouse", 0.5), cara("harbour", 0.5), cara("lighthouse", 0.5)
      relation seen(place)\nrelation together(yes)
      rule joint(b, c, p * q) if ben(b, p), cara(c, q), (b = c or not together(true)), forall seen(s) { b = s }
      rule cara_weight(c, sum([w for joint(b, c, w)])) if cara(c, _)
      rule joint_is(b, c, p) if normalize(by_pair, [b, c], p)\nrule by_pair([b, c], w) if joint(b, c, w)
      rule cara_is(c, p) if normalize(cara_weight, c, p)
      at 1 { insert together(true) }\nat 2 { insert seen("harbour") }\nat 3 { delete together(true) }`);
    for (let i = 0; i < 3; i++) rt.step();
    expect([0, 1, 2, 3].map((t) => rt.relation("joint_is", t).map((r) => r[2]))).toEqual([[0.25, 0.25, 0.25, 0.25], [0.5, 0.5], [1], [0.5, 0.5]]);
    expect([0, 1, 2, 3].map((t) => rt.relation("cara_is", t).map((r) => r[1]))).toEqual([[0.5, 0.5], [0.5, 0.5], [1, 0], [0.5, 0.5]]);
  });

  it("the example: causes that compete, something that moves, much evidence", () => {
    const rt = start(readFileSync(new URL("../examples/15-probability.floor", import.meta.url), "utf8"));
    for (let i = 0; i < 5; i++) rt.step();
    expect(runTests(rt.prog).map((t) => t.passed)).toEqual([true, true, true, true]);
    // the alarm: all 32 combinations
    const P = (t: boolean, p: number) => (t ? p : 1 - p), both = [true, false];
    const rings = (b: boolean, e: boolean) => (b ? (e ? 0.95 : 0.94) : e ? 0.29 : 0.001);
    const calls = both.map((b) => both.flatMap((e) => both.map((a) => P(b, 0.001) * P(e, 0.002) * P(a, rings(b, e)) * (a ? 0.9 : 0.05) * (a ? 0.7 : 0.01))).reduce((x, y) => x + y));
    rt.relation("after_calls").forEach(([b, w]) => near(w as number, calls[b ? 0 : 1]));
    // the boat: the forward algorithm
    let p = list(5, () => "").map(() => 0.2);
    const seen: Record<number, number> = { 2: 4, 3: 3 };
    for (let t = 0; t <= 5; t++) {
      if (t) {
        const w = (x: number, y: number) => (x === y ? 2 : Math.abs(x - y) === 1 ? 1 : 0);
        p = p.map((_, y) => p.reduce((s, q, x) => s + (q * w(x, y)) / p.reduce((z, _, o) => z + w(x, o), 0), 0));
      }
      if (t in seen) p = p.map((q, x) => q * (x === seen[t] ? 0.8 : 0.05));
      const z = p.reduce((a, b) => a + b);
      p = p.map((q) => q / z);
      rt.relation("boat", t).forEach(([x, q]) => near(q as number, p[x as number]));
    }
    // the coin
    const heads = list(3000, String).filter((n) => Number(n) % 9 < 5).length;
    const odds = Math.exp(heads * Math.log(0.6 / 0.5) + (3000 - heads) * Math.log(0.4 / 0.5));
    expect(heads).toBe(1668);
    expect(Math.abs((rt.relation("coin")[0][1] as number) - odds / (1 + odds))).toBeLessThan(1e-9);
  });

  it("logarithms: weights too small to be numbers, and what can't be", () => {
    const rt = start(`from unstable_probability use normalize_log, normalize_log_by, log
      fact w("a", 0.2), w("b", 0.6), tiny("a", 0 - 5000), tiny("b", 0 - 5001)
      rule l(h, log(x)) if w(h, x)\nrule by(g, h, x) if l(h, x), g in ["one", "two"]
      rule out(h, p) if normalize_log(l, h, p)\nrule by_out(g, h, p) if normalize_log_by(by, g, h, p)\nrule tiny_out(h, p) if normalize_log(tiny, h, p)`);
    rt.relation("out").forEach(([, p], i) => near(p as number, [0.25, 0.75][i]));
    rt.relation("by_out").forEach((r, i) => near(r[2] as number, [0.25, 0.75, 0.25, 0.75][i]));
    rt.relation("tiny_out").forEach(([, p], i) => near(p as number, [Math.E / (1 + Math.E), 1 / (1 + Math.E)][i]));
    expect(errors(start("from unstable_probability use log\nfact w(0)\nrule l(log(x)) if w(x)"))[0]).toContain("0 has no logarithm");
    expect(() => compile("rule l(1) if now(_), log(2) > 0")).toThrow("from unstable_probability use log"); // no new name unless asked for
  });

  it("distribution_gap finds a table whose rows don't add up", () => {
    const rt = start(`from unstable_probability use distribution_gap
      fact t("wet", "slip", 0.3), t("wet", "stay", 0.7), t("dry", "slip", 0.1), t("dry", "stay", 0.8), t("ice", "slip", 0.1), t("ice", "stay", 0.2), t("ice", "fall", 0.7)
      rule gap(g, z) if distribution_gap(t, g, z)`);
    expect(rt.relation("gap").map((r) => r[0])).toEqual(["dry"]);
  });
});

describe("a large sum of products is worked out one variable at a time", () => {
  const STEP = [[0.7, 0.3], [0.2, 0.8]];
  const facts = "fact start(0, 0.6), start(1, 0.4), step(0, 0, 0.7), step(0, 1, 0.3), step(1, 0, 0.2), step(1, 1, 0.8)\n";
  const forward = (n: number) => { let v = [0.6, 0.4]; for (let i = 1; i < n; i++) v = [0, 1].map((y) => v[0] * STEP[0][y] + v[1] * STEP[1][y]); return v; };

  it.each([20, 60])("a chain of %i variables, for each value of the last", (n) => {
    const rt = start(`${facts}rule last(x${n - 1}, sum(${chain(n)})) if start(x${n - 1}, _)`);
    expect(errors(rt)).toEqual([]);
    rt.relation("last").forEach(([x, p]) => near(p as number, forward(n)[x as number]));
    expect(rt.history[0].tried).toBeLessThan(20_000);
  });

  it("a grid, which has cycles", () => {
    const at = (i: number, j: number) => `x${i}${j}`, pairs: [number, number, number, number][] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { if (i < 3) pairs.push([i, j, i + 1, j]); if (j < 3) pairs.push([i, j, i, j + 1]); }
    const rt = start(`fact f(0, 0, 2), f(1, 1, 2), f(0, 1, 1), f(1, 0, 1)
      rule z(sum([${pairs.map((_, k) => `w${k}`).join(" * ")} for ${pairs.map(([a, b, c, d], k) => `f(${at(a, b)}, ${at(c, d)}, w${k})`).join(", ")}])) if f(0, 0, _)`);
    let z = 0;
    for (let m = 0; m < 65536; m++) z += pairs.reduce((w, [a, b, c, d]) => (((m >> (a * 4 + b)) ^ (m >> (c * 4 + d))) & 1 ? w : w * 2), 1);
    expect(value(rt, "z")).toBe(z); // whole numbers: exactly
  });

  it.each<[string, string, number]>([
    ["ways to colour a ring of 14", `fact col("r"), col("g"), col("b")\nrule n(len([0 for ${list(14, (i) => `col(c${i})`).join(", ")}, ${list(14, (i) => `c${i} != c${(i + 1) % 14}`).join(", ")}])) if col("r")`, 2 ** 14 + 2],
    ["numbers in order", "rule n(len([[a, b, c, d] for a in range(0, 200), b in range(0, 200), c in range(0, 200), d in range(0, 200), a < b, b < c, c < d])) if now(_)", (200 * 199 * 198 * 197) / 24],
    ["parts with nothing in common", "rule n(sum([x * y * z for x in range(0, 500), y in range(0, 500), z in [1, 1, 2]])) if now(_)", 124750 ** 2 * 4],
    ["paths through a relation too large to list", "rule pair(x, y) if x in range(0, 501), y in range(0, 501)\nrule n(count([0 for pair(x, y), pair(y, z)])) if now(_)", 501 ** 3],
    ["repeats in a list, but not in facts", "fact e(1, 5), e(1, 6), e(2, 5)\nrule n(sum([a * b * c for a in range(1, 101), b in [1, 1, 2], b < 3, e(b, _), c in range(1, 101), b in [1, 2, 2]])) if now(_)", 5050 ** 2 * 4],
  ])("counts %s", (_, src, want) => expect(value(start(src), "n")).toBe(want));

  it("a weight with a name, a division, and a condition on two of them", () => {
    const src = `rule n(sum([w for a in range(1, 60), b in range(1, 60), c in range(1, 60), a <= b, b != c, w = a * (b + 1) / c])) if now(_)`;
    let want = 0;
    for (let a = 1; a < 60; a++) for (let b = a; b < 60; b++) for (let c = 1; c < 60; c++) if (b !== c) want += (a * (b + 1)) / c;
    near(value(start(src), "n"), want);
  });

  it("doesn't take a small number for 0 on the way", () => {
    const n = 30, rt = start(`fact start(0, 1), start(1, 1), end(0, 1${"0".repeat(50)}), end(1, 1${"0".repeat(50)})
      rule step(x, y, w) if x in [0, 1], y in [0, 1], w = 1 / pow(10, 14)
      rule z(sum([a * b * c * ${chain(n).slice(1, -1)}, end(x${n - 1}, a), end(x${n - 1}, b), end(x${n - 1}, c)])) if start(0, _)`);
    near(value(rt, "z"), 2 ** n * 1e-14 ** 14 * 1e150 * 1e-14 ** 15); // 1e-406 before the three large weights
  });

  it("fails only where adding up would", () => {
    // 1 / x fails for x = 0, which `keep` leaves out: seen only when all the factors meet
    const src = (keep: string) => `rule n(sum([a * (1 / x) * b for a in range(0, 60), x in range(0, 60), a + x > 3, b in range(0, 9), x + b > 0, keep(b, x)])) if now(_)
      rule keep(b, x) if b in range(0, 9), x in range(${keep}, 60)`;
    let want = 0;
    for (let a = 0; a < 60; a++) for (let x = 1; x < 60; x++) if (a + x > 3) want += (a / x) * 36;
    near(value(start(src("1")), "n"), want);
    expect(errors(start(src("0")))[0]).toContain("Division by zero");
  });

  it("keeps to the limit, and names it", () => {
    const src = `${facts}rule last(sum(${chain(20)})) if start(0, _)`;
    expect(start(src).relation("last")).toHaveLength(1);
    expect(errors(start(src, { limit: 5_050 }))[0]).toContain("after trying 5,050 candidates");
  });

  it("follows its facts, and matches starting afresh", () => {
    const n = 16, rules = `rule last(x${n - 1}, sum(${chain(n)})) if start(x${n - 1}, _)\nrule ways(len(${chain(n).replace(/^\[.* for/, "[0 for")})) if start(_, _)\n`;
    const rt = start(`${facts}${rules}at 1 { delete step(0, 1, 0.3) }\nat 2 { insert step(0, 1, 0.5) insert start(2, 0.1) insert step(2, 1, 0.9) }`);
    rt.step(); rt.step(); rt.step();
    expect(errors(rt)).toEqual([]);
    const again = (f: string) => start(f + "\n" + rules);
    const without = facts.replace("step(0, 1, 0.3), ", "");
    expect(rt.relation("last", 1)).toEqual(again(without).relation("last"));
    expect(rt.relation("last", 2)).toEqual(again(`${without.trim()}, step(0, 1, 0.5), start(2, 0.1), step(2, 1, 0.9)`).relation("last"));
    expect([0, 1, 2].map((t) => value(rt, "ways", t))).toEqual([2 ** n, n + 1, 2 ** n + 2 ** (n - 2)]);
    expect(rt.history[3].tried).toBe(0);
  });

  it("explains the fact it gives", () => {
    const rt = start(`${facts}rule last(sum(${chain(20)})) if start(0, _)`);
    expect(rt.why("last(p)")[0].how.k).toBe("rule");
  });

  it("isn't used for a small sum, whose digits stay as they were", () => {
    const run = Elimination.prototype.run;
    let used = 0;
    Elimination.prototype.run = function (...a) { used++; return run.apply(this, a); };
    try {
      start(`${facts}rule last(sum(${chain(8)})) if start(0, _)`);
      expect(used).toBe(0);
      start(`${facts}rule last(sum(${chain(20)})) if start(0, _)`);
      expect(used).toBe(1);
    } finally { Elimination.prototype.run = run; }
  });
});

it("gives what adding up gives on random programs, as facts change", () => {
  let seed = 0;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)];
  const program = (fractions: boolean) => {
    const weight = () => (fractions ? pick(["0.1", "0.25", "0.7", "0", "1.5", "0.3"]) : String(rnd(5) - (rnd(4) ? 0 : 2)));
    const row = () => pick([() => `f(${rnd(4)}, ${rnd(4)}, ${weight()})`, () => `e(${rnd(4)}, ${rnd(4)})`, () => `u(${rnd(4)}, ${weight()})`, () => `used(${rnd(4)})`])();
    const facts = [...new Set(["used(1)", "g(0)", "g(1)", "g(2)", ...list(8, () => `f(${rnd(4)}, ${rnd(4)}, ${weight()})`), ...list(5, () => `u(${rnd(4)}, ${weight()})`), ...list(7, () => `e(${rnd(4)}, ${rnd(4)})`)])];
    const total = (group?: string) => {
      const vs = ["a", "b", "c", "d", "e"].slice(0, 2 + rnd(4)), any = () => (group && !rnd(6) ? group : pick(vs));
      const items: string[] = [], weights: string[] = [], known = new Set<string>();
      let k = 0;
      const table = (rel: string, args: string) => { const w = `p${k++}`; items.push(`${rel}(${args}, ${w})`); weights.push(w); };
      for (let i = 1; i < vs.length; i++) if (rnd(6)) {
        known.add(vs[i - 1]).add(vs[i]);
        if (rnd(5)) table("f", `${vs[i - 1]}, ${vs[i]}`); else items.push(`e(${vs[i - 1]}, ${vs[i]})`);
      }
      for (const v of vs) if (!known.has(v)) items.push(pick([`${v} in range(0, ${1 + rnd(4)})`, `${v} in [2, 1, 2]`, `u(${v}, _)`, `e(${v}, _)`, `e(_, ${v})`]));
      for (let j = rnd(4); j > 0; j--) pick([
        () => table("u", any()), () => table("f", `${any()}, ${any()}`), () => { items.push(`z${++k} = ${any()} + ${any()}`); if (rnd(2)) weights.push(`z${k}`); },
        ...[() => `not e(${any()}, ${any()})`, () => `${any()} ${pick(["<", "!=", "<="])} ${any()}`, () => `not used(${any()})`, () => `u(${any()} + 1, _)`, () => `${any()} in ${pick(["[1, 1, 2]", "range(0, 3)"])}`,
          () => `len([0 for e(${any()}, q)]) > ${rnd(2)}`, () => `${any()} + ${any()} = ${rnd(5)}`, () => `(${any()} = 1 or ${any()} = 2)`].map((f) => () => { items.push(f()); }),
      ])();
      if (!rnd(4)) weights.push(`(if ${any()} == ${any()} then 2 else 1)`);
      if (!rnd(5)) weights.push(`(${any()} + 1)`);
      if (group && !items.some((i) => new RegExp(`\\b${group}\\b`).test(i))) items.push(`e(${group}, ${pick(vs)})`);
      let head = weights.length ? weights.join(" * ") : "1";
      if (!rnd(12)) head += ` / ${any()}`;
      if (weights.length && !rnd(4)) { items.push(`w = ${head}`); head = pick(["w", "w", "w * w"]); }
      for (let i = items.length - 1; i > 0; i--) { const j = rnd(i + 1); [items[i], items[j]] = [items[j], items[i]]; }
      return rnd(4) ? `sum([${head} for ${items.join(", ")}])` : `${pick(["len", "count"])}([${pick(["0", vs[0], `[${vs.join(", ")}]`])} for ${items.join(", ")}])`;
    };
    return ["relation used(x)", "relation f(x, y, w)", "relation u(x, w)", "relation e(x, y)", "relation g(x)", `fact ${facts.join(", ")}`,
      `rule o1(${total()}) if g(0)`, `rule o2(x, ${total("x")}) if g(x)`, `rule o3(x, k) if g(x), k = ${total("x")}`, `rule o4(x) if g(x), ${total("x")} > 2`, `rule o5([[x, ${total("x")}] for g(x)]) if g(_)`,
      `at 1 { insert ${row()} insert ${row()} delete ${pick(facts)} }`, `at 2 { delete ${pick(facts)} insert ${row()} }`].join("\n");
  };
  const run = (src: string, opts: Parameters<typeof start>[1]) => {
    try {
      const rt = start(src, opts);
      rt.step(); rt.step();
      return rt.history.map((r) => [r.rejected, r.errors.length, ["o1", "o2", "o3", "o4", "o5"].map((n) => r.derived.get(n)!.sorted())] as unknown as Value);
    } catch (e) { return (e as Error).message.replace(/, where .*/s, ""); }
  };
  const same = (a: Value, b: Value, i: number): boolean =>
    typeof a === "number" && typeof b === "number" ? a === b || (!(Number.isInteger(a) && i % 2 === 0) && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a)))
      : Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, j) => same(x, b[j], i)) : a === b;

  const eliminate = Elimination.prototype.run;
  let used = 0, compared = 0;
  Elimination.prototype.run = function (...a) { const v = eliminate.apply(this, a); if (v !== undefined) used++; return v; };
  try {
    for (let i = 0; i < 160; i++) {
      seed = i * 7919 + 1;
      const src = program(i % 2 === 1);
      const all = run(src, { all: true }), one = run(src, { first: 0 });
      expect(same(all, one, i), `${src}\nadded up: ${show(all)}\none at a time: ${show(one)}`).toBe(true);
      if (typeof all !== "string") compared++;
    }
  } finally { Elimination.prototype.run = eliminate; }
  expect(compared).toBeGreaterThan(80);
  expect(used).toBeGreaterThan(3_000);
}, 30_000);

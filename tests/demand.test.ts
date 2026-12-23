import { describe, expect, it } from "vitest";
import { Runtime, compile, runTests, show } from "../src/lang/index.ts";
import { formatWhyNot } from "../src/lang/semantics/explain.ts";
import { LazySet } from "../src/lang/semantics/tuples.ts";

// A relation with too many facts to list is worked out where it is used, together with the
// conditions there (src/lang/semantics/demand.ts). It must give what listing it would.

const start = (src: string, most?: number) => { const rt = new Runtime(compile(src, { most })); rt.init(); return rt; };
const rows = (rt: Runtime, rel: string, tick?: number) => rt.relation(rel, tick).map((t) => t.map(show).join(" ")).join("; ");
const onDemand = (rt: Runtime) => [...rt.history[0].derived].filter(([, s]) => s instanceof LazySet).map(([n]) => n);
const errors = (rt: Runtime) => rt.history.flatMap((r) => r.errors.map((e) => e.message));

const PAIR = "rule pair(x, y) if x in range(0, 1000), y in range(0, 1000)\n";

describe("conditions narrow a search in another rule", () => {
  it("finds the triple that sums to 1000 without listing the candidates", () => {
    const rt = start(`rule candidate(a, b, c) if a in range(1, 1000), b in range(a, 1000), c in range(b, 1000)
      rule triple(a, b, c) if candidate(a, b, c), a + b + c = 1000, a * a + b * b = c * c`);
    expect(rows(rt, "triple")).toBe("200 375 425");
    expect(onDemand(rt)).toEqual(["candidate"]);
    expect(rt.history[0].tried).toBeLessThan(70_000);
    expect(rt.prog.hints.map((h) => h.message)).toEqual(["'candidate' has too many facts to list (more than 200,000), so they are worked out where they are used, together with the conditions there."]);
  });
  it.each<[string, string, string, number]>([
    ["two equations", "rule out(x, y) if pair(x, y), x + y = 10, x - y = 2", "6 4", 20],
    ["a rule in between", "rule more(x, y, z) if pair(x, y), z in range(0, 1000), x < y, y < z\nrule out(x, y, z) if more(x, y, z), x + y + z = 9, x > 1", "2 3 4", 20],
    ["not", "fact want(3, 4), want(2000, 1)\nrule out(a, b) if want(a, b), not pair(a, b)", "2000 1", 10],
    ["not, with any value", "fact n(5), n(5000)\nrule out(a) if n(a), not pair(a, _)", "5000", 10],
    ["a count", "rule out(k) if k = len([0 for pair(x, y), x + y = 50])", "51", 200],
    ["a count for each fact", "fact n(3), n(4)\nrule out(n, k) if n(n), k = len([0 for pair(x, y), x + y = n])", "3 4; 4 5", 100],
    ["forall", "fact n(3), n(1500)\nrule out(a) if n(a), forall n(b) { pair(a, b) or b > 1000 }", "3", 40],
    ["an argument worked out", "fact n(3), n(999)\nrule out(a, y) if n(a), pair(a + 1, y), y < 2", "3 0; 3 1", 20],
    ["the same variable twice", "rule out(x) if pair(x, x), x * x = 49", "7", 20],
    ["a recursive rule", "rule out(1) if now(_)\nrule out(y) if out(x), pair(x, y), y = 3 * x", "1; 3; 9; 27; 81; 243; 729", 40],
    ["a rule that names a variable range", "rule out(range) if pair(range, 3), range < 2", "0; 1", 20],
  ])("%s", (_, src, want, most) => {
    const rt = start(PAIR + src);
    expect(errors(rt)).toEqual([]);
    expect(rows(rt, "out")).toBe(want);
    expect(onDemand(rt)).toContain("pair");
    expect(rt.history[0].tried).toBeLessThanOrEqual(most);
  });
  it("follows the facts it reads", () => {
    const rt = start(`relation task(t)\nrelation limit(n)\nrelation taken(x)\nfact task("a"), limit(4), taken(0)
      rule slot(t, x, y) if task(t), x in range(0, 1000), y in range(0, 1000), not taken(x)
      rule out(t, x, y) if slot(t, x, y), limit(n), x + y < n, x > y
      at 1 { insert task("b") }\nat 2 { insert taken(2) delete task("a") }\nat 3 { insert limit(6) delete taken(2) }`);
    for (let i = 0; i < 3; i++) rt.step();
    expect(onDemand(rt)).toEqual(["slot"]);
    expect([0, 1, 2].map((t) => rows(rt, "out", t))).toEqual(['"a" 1 0; "a" 2 0; "a" 2 1; "a" 3 0', '"a" 1 0; "a" 2 0; "a" 2 1; "a" 3 0; "b" 1 0; "b" 2 0; "b" 2 1; "b" 3 0', '"b" 1 0; "b" 3 0']);
    expect(rt.relation("out", 3)).toHaveLength(9);
    expect(rt.history[2].stats.find((s) => s.rels.includes("out"))!.mode).toBe("incremental");
  });
  it("in checks, reactions, watches, handlers and tests", () => {
    const rt = start(`${PAIR}relation n(x)\nfact n(7)
      warn "{x} and {y}" if n(k), pair(x, y), x + y = k, x > y + 4
      when n(k), pair(x, y), x * y = k { emit product(x, y) }
      show n(k), pair(x, y), x + y = k, x = 2
      actor A() { pub relation more(k)  pub on go(k) { insert more(k) for pair(x, y), x + y = k, x < 2 { emit sum(x, y) } if pair(k, 3) { emit yes(k) } } }
      spawn @a is A()
      at 1 { @a <- go(6) @a <- go(6007) insert n(6) insert n(6007) }
      test "t" { expect pair(3, 4)  expect not pair(3, 4000) }`);
    rt.step();
    const said = (t: number) => [rt.history[t].violations.map((v) => v.message), rt.history[t].effects.map((e) => `${e.name} ${e.args.map(show).join(" ")}`)];
    expect(said(0)).toEqual([["6 and 1", "7 and 0"], ["product 1 7", "product 7 1"]]);
    expect(said(1)[1]).toEqual(["sum 0 6", "sum 1 5", "yes 6", "product 1 6", "product 2 3", "product 3 2", "product 6 1"]);
    expect(rt.watchRows(rt.prog.watches[0], 0).rows).toEqual([[7, 2, 5]]);
    expect(runTests(rt.prog).map((t) => t.passed)).toEqual([true]);
  });
  it("answers a host, which can't have them all", () => {
    const rt = start(PAIR);
    expect(rt.query("pair(x, y), x + y = 1").rows).toEqual([[0, 1], [1, 0]]);
    expect(rt.select("pair", [3, 4])).toEqual([[3, 4]]);
    expect(rt.select("pair", [3, null])).toHaveLength(1000);
    expect(rt.select("pair", [3, 1000])).toEqual([]);
    expect(() => rt.relation("pair")).toThrow("'pair' has more than 200,000 facts, so they can't be listed. Ask for some of them");
  });
  it("explains answers with the rules as they are written", () => {
    const rt = start(`${PAIR}rule out(x, y) if pair(x, y), x + y = 10, x - y = 2`);
    const why = rt.why("out(6, 4)")[0];
    if (why.how.k !== "rule") throw new Error(why.how.k);
    expect(why.how.premises.map((p) => (p.k === "fact" ? p.text : p.k))).toEqual(["pair(6, 4)", "test", "test"]);
    expect(formatWhyNot(rt.whyNot("out(5, 4)"))).toContain("x + y");
    expect(formatWhyNot(rt.whyNot("out(6, 4000)"))).toContain("No pair row matches pair(6, 4000)");
    expect(formatWhyNot(rt.whyNot("pair(x, y), x + y = 5000"))).toContain("x + y");
  });
});

describe("a relation is listed as before", () => {
  it.each<[string, string]>([
    ["if it can be", "rule pair(x, y) if x in range(0, 40), y in range(0, 40)"],
    ["if it searches a lot for a few facts", "rule pair(x, y) if x in range(0, 1000), y in range(0, 1000), x * y = 500"],
  ])("%s", (_, src) => {
    const rt = start(`${src}\nrule out(x, y) if pair(x, y), x + y = 45`);
    expect(errors(rt)).toEqual([]);
    expect([onDemand(rt), rt.prog.hints]).toEqual([[], []]);
    expect(rt.relation("pair").length).toBeGreaterThan(0);
  });
  it.each<[string, string]>([
    ["with two rules", PAIR + "rule pair(x, x) if x in [-1]"],
    ["when prev needs its facts", PAIR + "rule out(x) if prev pair(x, 3)"],
    ["when a function reads it", PAIR + "fn has(x) ! reads = pair(x, 3)\nfact n(5)\nrule out(x, has(x)) if n(x)"],
  ])("and still too large %s", (_, src) => {
    const rt = start(src);
    expect(onDemand(rt)).toEqual([]);
    expect(errors(rt)[0]).toContain("'pair' has more than 200,000 facts, so they can't be listed");
  });
  it("if its rule can fail, which must be reported", () => {
    const rt = start("rule pair(x, y) if x in range(0, 1000), y in range(0, 1000), x % y = 0\nrule out(x) if pair(x, 3), x < 9");
    expect(errors(rt)[0]).toContain("Division by zero");
  });
});

it("reports a watch or a reaction that asks for all of them", () => {
  const rt = start(`${PAIR}show pair(x, y)\nwhen pair(x, y) { emit a(x) }`);
  expect(rt.history[0].errors.map((e) => e.from).sort()).toEqual(["show #1", "when #1"]);
  expect(errors(rt)[0]).toContain("has more than 200,000 facts, so they can't be listed. Give its query fewer values to try");
});

it("gives what listing gives on random programs, as facts change", () => {
  let seed = 0;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)];
  const mix = <T>(xs: T[]) => { for (let i = xs.length - 1; i > 0; i--) { const j = rnd(i + 1); [xs[i], xs[j]] = [xs[j], xs[i]]; } return xs; };
  const lit = () => String(rnd(7) - 1);
  const num = (vs: string[]) => pick([() => pick(vs), () => pick(vs), lit, () => `${pick(vs)} + ${pick(vs)}`, () => `${pick(vs)} * ${pick(vs)}`, () => `${pick(vs)} - ${lit()}`, () => `abs(${pick(vs)} - 3)`, () => `${pick(vs)} % 3`, () => `-${pick(vs)}`])();
  const cond = (vs: string[]) => `${num(vs)} ${pick(["=", "<", "<=", ">", "!=", ">="])} ${num(vs)}`;
  const range = (vs: string[]) => `range(${vs.length && !rnd(3) ? pick(vs) : rnd(3) - 1}, ${vs.length && !rnd(4) ? `${pick(vs)} + 3` : 3 + rnd(4)})`;

  const program = () => {
    const lines = ["relation task(t)", "relation used(x, y)", "fact task(1), task(3), used(1, 2), used(2, 2), used(4, 0)"];
    const big: { name: string; arity: number }[] = [];
    for (let k = 0, n = 1 + rnd(3); k < n; k++) {
      const vs = ["a", "b", "c"].slice(0, 2 + rnd(2)), known: string[] = [], body: string[] = [];
      if (big.length && rnd(2)) {
        const b = pick(big), args = Array.from({ length: b.arity }, (_, i) => vs[i] ?? "_");
        body.push(`${b.name}(${args.join(", ")})`);
        known.push(...args.filter((a) => a !== "_"));
      }
      for (const v of vs) if (!known.includes(v)) { body.push(rnd(6) ? `${v} in ${range(known)}` : `${v} in [${pick(["2", "3, 1", "5, 2, 3"])}]`); known.push(v); }
      if (!rnd(4)) { body.push(`d = ${num(vs)}`); vs.push("d"); }
      const args = vs.filter(() => rnd(6)).map((v) => (rnd(6) ? v : num(vs)));
      if (!args.length) args.push(vs[0]);
      if (!rnd(4)) { body.push("task(t)"); args.push("t"); }
      if (!rnd(3)) body.push(`not used(${pick(vs)}, ${pick([...vs, "_"])})`);
      if (!rnd(3)) body.push(cond(vs));
      big.push({ name: `big${k}`, arity: args.length });
      lines.push(`rule big${k}(${args.join(", ")}) if ${mix(body).join(", ")}`);
    }
    const use = (vs: string[]) => { const b = pick(big); return `${b.name}(${Array.from({ length: b.arity }, () => (!rnd(7) ? "_" : !rnd(7) ? lit() : !rnd(14) ? "x + 1" : pick(vs))).join(", ")})`; };
    const query = () => {
      const first = use(["x", "y", "z", "b"]);
      const vs = [...new Set(["x", ...first.slice(first.indexOf("(")).match(/[xyzb]/g) ?? []])];
      const q = [pick(["task(x)", "x in range(0, 5)", "used(x, _)", "used(_, x)"]), first];
      for (let n = rnd(4); n > 0; n--) q.push(pick([() => cond(vs), () => cond(vs), () => (rnd(6) ? cond(vs) : `10 / ${pick(vs)} > 2`), () => `not ${use(vs)}`, () => `used(${pick(vs)}, ${pick(vs)})`, () => `len([0 for ${use(["x", "y", "z", "b"])}, ${cond(["x"])}]) > ${rnd(3)}`])());
      return { q: mix(q).join(", "), vs: vs.join(", ") };
    };
    for (let k = 0; k < 2; k++) { const { q, vs } = query(); lines.push(`rule out${k}(${vs}) if ${q}`); }
    lines.push(`rule n(x, ${pick(["len", "sum"])}([x for ${query().q}])) if task(x)`);
    { const { q, vs } = query(); lines.push(`rule all(xs) if task(_), xs = [[${vs}] for ${q}]`); }
    const step = big.find((b) => b.arity > 1);
    if (step) lines.push("rule reach(x) if task(x), x < 3", `rule reach(y) if reach(x), ${step.name}(${["x", "y", ...Array<string>(step.arity - 2).fill("_")].join(", ")}), y > x`);
    { const { q, vs } = query(); lines.push(`when ${q} { emit saw(${vs}) }`); }
    lines.push(`warn "w {x}" if ${query().q}`);
    { const { q, vs } = query(); lines.push(`actor A() { pub on go() { for ${q} { emit went(${vs}) } } }\nspawn @a is A()`); }
    lines.push("at 1 { insert task(2) insert used(3, 3) @a <- go() }", "at 2 { delete task(1) delete used(1, 2) insert used(0, 1) }", "at 3 { insert task(1) delete used(2, 2) @a <- go() }");
    return { src: lines.join("\n"), queries: [query().q, query().q] };
  };

  // which row a failure names depends on the order they are looked at, listed or not
  const said = (m: string) => m.replace(/, where .*/s, "");
  const run = (src: string, queries: string[], most: number | undefined, exhaustive: boolean) => {
    const rt = new Runtime(compile(src, { most }), { searchLimit: Infinity });
    rt.prog.interp.exhaustive = exhaustive;
    rt.prog.interp.demand!.candidates.clear(); // those found while it runs may fail less: tests/probability.test.ts
    rt.init();
    try { for (let t = 0; t < 4; t++) rt.step(); } catch (e) { return { out: [said((e as Error).message)], lazy: 0 }; }
    const out = rt.history.flatMap((r) => [
      JSON.stringify([r.rejected, r.effects.map((e) => [e.name, ...e.args.map(show)]), r.errors.map((e) => said(e.message)), r.violations.map((v) => said(v.message))]),
      ...[...r.derived].map(([n, s]) => `${r.tick} ${n}: ${s.sorted().map((t) => t.map(show).join(" ")).join("; ")}`),
    ]);
    for (const q of queries) try { out.push(JSON.stringify(rt.query(q).rows)); } catch (e) { out.push(said((e as Error).message)); }
    return { out, lazy: onDemand(rt).length };
  };
  let lazy = 0;
  for (let i = 1; i <= 90; i++) {
    seed = i * 7919;
    const { src, queries } = program();
    const listed = run(src, queries, undefined, false), narrowed = run(src, queries, 4, false);
    expect(narrowed.out, src).toEqual(listed.out);
    if (i % 3 === 0) expect(run(src, queries, 4, true).out, src).toEqual(listed.out);
    lazy += narrowed.lazy;
  }
  expect(lazy).toBeGreaterThan(50);
}, 30_000);

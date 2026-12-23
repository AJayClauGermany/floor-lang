import { describe, expect, it } from "vitest";
import { Floor, Runtime, compile, show } from "../src/lang/index.ts";

// Narrowing (src/lang/semantics/search.ts) only leaves out candidates that some condition
// certainly rejects: the answers, their order and the errors are those of trying them all.

/** What evaluating a program gives, with and without narrowing, and how many candidates each tries. */
function both(src: string, ticks = 0) {
  const run = (exhaustive: boolean) => {
    const prog = compile(src);
    prog.interp.exhaustive = exhaustive;
    const rt = new Runtime(prog, { searchLimit: Infinity });
    rt.init();
    for (let t = 0; t < ticks; t++) rt.step();
    const facts = rt.history.map((r) => [...r.derived].map(([n, s]) => `${n}: ${s.sorted().map((t) => t.map(show).join(" ")).join("; ")}`).join("\n")
      + r.effects.map((e) => `\n! ${e.name} ${e.args.map(show).join(" ")}`).join(""));
    return { tried: rt.history.map((r) => r.tried).reduce((a, b) => a + b, 0), facts, errors: rt.history.map((r) => r.errors.map((e) => e.message)) };
  };
  const [all, some] = [run(true), run(false)];
  expect(some.facts, src).toEqual(all.facts);
  expect(some.errors, src).toEqual(all.errors);
  expect(some.tried, src).toBeLessThanOrEqual(all.tried);
  return { all: all.tried, some: some.tried, out: some.facts[0], errors: some.errors.flat() };
}
const query = (q: string, vars: string, extra = "") => both(`${extra}\nrule out(${vars}) if ${q}`);

describe("a search over whole numbers tries fewer candidates for the same answers", () => {
  it.each<[string, string, string, string, number, number]>([
    ["two equations", "x, y", "x in range(0, 200), y in range(0, 200), x + y = 10, x - y = 2", "6 4", 40200, 20],
    ["the same, conditions first", "x, y", "x - y = 2, x + y = 10, y in range(0, 200), x in range(0, 200)", "6 4", 40200, 20],
    ["ten pairs", "x, y", "x in range(1, 11), y in range(1, 11), x + y = 10", "1 9; 2 8; 3 7; 4 6; 5 5; 6 4; 7 3; 8 2; 9 1", 110, 18],
    ["a small corner", "x, y", "x in range(0, 200), y in range(0, 200), x < y, y < 3", "0 1; 0 2; 1 2", 40200, 5],
    ["a sum of three", "x, y, z", "x in range(1, 40), y in range(1, 40), z in range(1, 40), x + y + z = 4", "1 1 2; 1 2 1; 2 1 1", 60879, 10],
    ["a value worked out", "x, y, z", "x in range(1, 100), y in range(1, 100), z = x * y, z < 4", "1 1 1; 1 2 2; 1 3 3; 2 1 2; 3 1 3", 9900, 10],
    ["squares", "a, b, c", "a in range(1, 30), b in range(a, 30), c in range(b, 30), a * a + b * b = c * c, c < 14", "3 4 5; 5 12 13; 6 8 10", 4959, 110],
    ["impossible", "x, y", "x in range(0, 200), y in range(0, 200), x < y, y < x", "", 40200, 60],
    ["lists out of order", "x, y", "x in [90, 3, 50, 1], y in [70, 2, 40, 2], x + y < 5", "1 2", 20, 6],
  ])("%s", (_, vars, q, want, all, some) => {
    const r = query(q, vars);
    expect(r.out).toBe(`out: ${want}`);
    expect(r.all).toBe(all);
    expect(r.some).toBeLessThanOrEqual(some);
  });
  it("narrows rows of facts too", () => {
    const facts = `fact ${Array.from({ length: 40 }, (_, i) => `n(${i})`).join(", ")}`;
    const r = query("n(x), n(y), n(z), x + y + z = 2", "x, y, z", facts);
    expect(r.out).toContain("out: 0 0 2; 0 1 1; 0 2 0; 1 0 1; 1 1 0; 2 0 0");
    expect([r.all, r.some]).toEqual([65640, 15]);
  });
  it("finds the ten ways to place five queens", () => {
    const q = (n: number) => Array.from({ length: n }, (_, i) => `q${i}`);
    const safe = q(5).flatMap((a, i) => q(5).slice(i + 1).map((b, k) => `${a} != ${b}, abs(${a} - ${b}) != ${k + 1}`));
    const r = query([...q(5).map((v) => `${v} in range(1, 6)`), ...safe].join(", "), q(5).join(", "));
    expect(r.out.split(";")).toHaveLength(10);
    expect(r.some).toBeLessThan(r.all);
  });
  it("keeps every optimum that ties", () => {
    const r = both(`rule pick(x, y, x + y) if x in range(0, 8), y in range(0, 8), 2 * x + 2 * y <= 6
      rule best(x, y) if pick(x, y, v), v = max([w for pick(_, _, w)])`);
    expect(r.out).toContain("best: 0 3; 1 2; 2 1; 3 0");
  });
  it("gives possibilities back when a condition goes away", () => {
    const src = `relation limit(n)\nfact limit(3)\nrule out(x, y) if x in range(0, 50), y in range(0, 50), x + y = 6, forall limit(n) { x < n }
      rule tight(x, y) if limit(n), x in range(0, 50), y in range(0, 50), x + y = 6, x < n
      at 1 { delete limit(3) }\nat 2 { insert limit(1) }`;
    both(src, 2);
    const rt = Floor.run(src);
    expect([0, 1, 2].map((t) => [rt.relation("out", t).length, rt.relation("tight", t).length])).toEqual([[3, 3], [7, 0], [1, 1]]);
  });
});

describe("narrowing doesn't change what a program means", () => {
  it("leaves numbers that aren't whole, or are too large to be exact, to the query's own steps", () => {
    expect(query("x in [0, 1], y in range(0, 3), x + 10000000000000000 = 10000000000000000 + y", "x, y").out).toBe("out: 0 0; 0 1; 1 0; 1 1");
    expect(query("x in [0.5, 1, 2], y in [0.5, 1], x + y = 1.5", "x, y").out).toBe("out: 0.5 1; 1 0.5");
    expect(query('x in ["a", "b"], y in ["a", "b"], x < y', "x, y").out).toBe('out: "a" "b"');
  });
  it("still reports a condition that fails where the others hold, and only there", () => {
    const at = (q: string) => query(q, "x, y").errors;
    expect(at("x in range(0, 9), y in range(0, 9), x + y = 3, 6 / x > 1")).toEqual(["Division by zero, where x = 0"]);
    expect(at("x in range(0, 9), y in range(0, 9), x + y = 3, x > 0, 6 / x > 1")).toEqual([]);
    expect(at("x in range(0, 9), y in range(0, 200000), x + y = 3")).toEqual(["range is too large"]);
    expect(at("x in range(0, 9), y in range(0, 10 / x), x + y = 3").length).toBe(1);
    expect(at('x in range(0, 9), y in [1, "a"], x < y').length).toBe(1);
  });
  it("keeps a list's order and repeats", () => {
    const v = (e: string) => show(Floor.run(`rule out(v) if v = ${e}`).query("out(v)").rows[0][0]);
    expect(v("[[x, y] for x in [3, 1, 3, 9], y in [2, 1, 2], x + y < 5]")).toBe("[[3, 1], [1, 2], [1, 1], [1, 2], [3, 1]]");
    expect(v("[[x, y] for x in range(5, 9), y in range(5, 9), x + y = 12]")).toBe("[[5, 7], [6, 6], [7, 5]]");
    expect(v("len([1 for x in range(0, 5), x in [3, 3, 9], x < 4])")).toBe("1");
  });
  it("agrees with trying everything on random queries", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
    const pick = <T>(xs: readonly T[]) => xs[rnd(xs.length)];
    const saved = { all: 0, some: 0, failed: 0, answered: 0 };
    for (let i = 0; i < 600; i++) {
      const vars = ["x", "y", "z", "w"].slice(0, 2 + rnd(3));
      const num = (d: number): string => {
        if (d === 0 || rnd(3) === 0) return rnd(4) ? pick(vars) : String(rnd(12) - 4);
        const [a, b] = [num(d - 1), num(d - 1)];
        return pick([`(${a} + ${b})`, `(${a} - ${b})`, `(${a} * ${b})`, `(${a} % ${rnd(4) ? 1 + rnd(4) : b})`, `abs(${a})`, `(-${a})`, `(${a} / ${b})`, `min(${a}, ${b})`]);
      };
      const from = (v: string, k: number) => pick([
        `${v} in range(${rnd(6) - 3}, ${rnd(6) + 1})`,
        `${v} in range(${rnd(6) - 3}, ${rnd(6) + 1})`,
        `${v} in [${Array.from({ length: rnd(5) }, () => pick([0, 1, 2, 3, -2, 5, 0.5, 7])).join(", ")}]`,
        `n(${v})`,
        k ? `${v} in range(${vars[k - 1]}, 4)` : `n(${v})`,
        k ? `e(${vars[k - 1]}, ${v})` : `e(${v}, _)`,
      ]);
      const items = vars.map(from);
      for (let c = 1 + rnd(3); c; c--) items.push(`${num(2)} ${pick(["=", "=", "!=", "<", ">", "<=", ">="])} ${num(2)}`);
      if (!rnd(4)) items.push(`v = ${num(1)}`, `v ${pick(["<", ">", "="])} ${rnd(5)}`);
      for (let k = items.length - 1; k > 0; k--) { const j = rnd(k + 1); [items[k], items[j]] = [items[j], items[k]]; }
      const src = `fact n(0), n(2), n(3), n(-1), e(0, 1), e(1, 3), e(2, 2), e(3, "a"), e(-1, 0.5)\nrule out(${vars.join(", ")}) if ${items.join(", ")}`;
      try { compile(src); } catch { continue; } // a variable with nothing to give it a value
      const r = both(src);
      saved.all += r.all; saved.some += r.some;
      if (r.errors.length) saved.failed++; else if (r.out !== "out: ") saved.answered++;
    }
    expect(saved.failed).toBeGreaterThan(40);
    expect(saved.answered).toBeGreaterThan(100);
    expect(saved.some).toBeLessThan(saved.all * 0.9);
  }, 30_000);
  it("agrees as facts change, rule by rule", () => {
    const src = `actor S() { pub relation n(x)  pub on add(x) { insert n(x) }  pub on drop(x) { delete n(x) } }\nspawn @s is S()\nfact S.n(@s, 1), S.n(@s, 4), S.n(@s, 9)
      rule n(x) if S.n(_, x)
      rule sum(x, y, x + y) if n(x), n(y), x < y, x + y < 12
      rule more(x) if n(x)\nrule more(y) if more(x), y in range(0, 20), y > x, y < x + 3, y * y < 100
      rule many(x, k) if n(x), k = len([y for n(y), z in range(0, 9), y + z = x])
      ${Array.from({ length: 24 }, (_, t) => `at ${t + 1} { @s <- ${t % 3 === 1 ? "drop" : "add"}(${(t * 7) % 11}) }`).join("\n")}`;
    both(src, 25);
  });
});

it("history is the same where the search is under a negation, a sum, a check, a watch and a reaction", () => {
  const r = both(`relation top(n)\nfact top(12)
    rule pair(x, y) if top(n), x in range(0, 40), y in range(0, 40), x + y = n, x - y = 2
    rule alone(n) if top(n), not pair(_, _)
    rule ways(n, k) if top(n), k = len([1 for x in range(0, 40), y in range(x, 40), x + y = n])
    show top(n), x in range(0, 40), y in range(0, 40), x * y = n
    warn "both small" if pair(x, y), x < 5, y < 5
    never "too many" if ways(_, k), k > 6
    when pair(x, y) { emit found(x, y) }\nwhen alone(n) { emit none(n) }
    at 1 { delete top(_)  insert top(7) }\nat 2 { insert top(13) }\nat 3 { delete top(7)  insert top(6) }`, 4);
  expect(r.some).toBeLessThan(r.all / 10);
});

describe("a search that is too large", () => {
  const big = "x in range(0, 300), y in range(0, 300), x * y % 7.5 = 1";
  it("rejects the tick, whichever part of the program was searching", () => {
    const uses: [string, string][] = [
      ["a rule", `rule out(x, y) if A.on(_, _), ${big}`],
      ["a check", `warn "found" if A.on(_, _), ${big}`],
      ["a watch", `show A.on(_, _), ${big}`],
      ["an inner query that others hide", `rule out(1) if A.on(_, k), len([x for ${big}, y >= k]) > 0`],
    ];
    for (const [what, rule] of uses) {
      const rt = new Runtime(compile(`actor A() { pub relation on(x)  pub on go(x) { insert on(x) } }\nspawn @a is A()\n${rule}`), { searchLimit: 5000 });
      rt.init();
      const rec = rt.perform("@a <- go(1)");
      expect(rec.rejected, what).toBe(true);
      expect(rec.errors[0].message, what).toMatch(/^The search stopped after trying 5,000 candidates, before it was finished.*\(tick rolled back\)$/);
      expect(rt.query("A.on(_, x)").rows, what).toEqual([]);
      // and the program goes on
      expect(rt.stopped, what).toBeUndefined();
      expect(rt.step().rejected, what).toBe(false);
    }
  });
  it("rejects the whole tick when a handler was searching", () => {
    const rt = new Runtime(compile(`actor A() { pub relation on(x)  pub on go(x) { insert on(x) }  pub on seek() { for ${big} { insert on(x) } } }
spawn @a is A()
spawn @b is A()`), { searchLimit: 5000 });
    rt.init();
    rt.send("a", "go", [1]); rt.send("b", "seek"); rt.send("a", "go", [2]);
    expect(rt.step().rejected).toBe(true);
    expect(rt.query("A.on(_, x)").rows).toEqual([]);
  });
  it("doesn't count work done ahead for an answer that no rule asks for", () => {
    const rt = new Runtime(compile(`relation on(x)\nrule out(1) if on(k), len([x for ${big}, y >= k]) > 0`), { searchLimit: 5000 });
    expect(rt.init()).toMatchObject({ rejected: false, tried: 0 });
  });
  it("stops a program that needs it to start", () => {
    const rt = new Runtime(compile(`rule out(x, y) if ${big}`), { searchLimit: 5000 });
    rt.init();
    expect(rt.stopped).toMatch(/^The program can't start: The search stopped/);
  });
  it("each tick, and each query from the host, has the whole limit", () => {
    const rt = new Runtime(compile("rule out(x, y) if now(t), x in range(0, 60), y in range(0, 60), x * y % 7.5 = t"), { searchLimit: 8000 });
    for (let t = 0; t < 4; t++) expect(rt.step().rejected).toBe(false);
    for (let k = 0; k < 4; k++) expect(rt.query("x in range(0, 60), y in range(0, 60), x + y = 118 / 1").rows).toEqual([[59, 59]]);
  });
  it("only the host can ask for the answers found so far, and is told that they aren't all", () => {
    const rt = new Runtime(compile("fact a(1)"), { searchLimit: 5000 });
    rt.init();
    const q = "x in range(0, 300), y in range(0, 300), x * y / 1 = 12";
    expect(() => rt.query(q)).toThrow(/before it was finished/);
    const some = rt.search(q, { limit: 1000 });
    expect(some.complete).toBe(false);
    expect(some.tried).toBe(1000);
    expect(some.rows).toEqual([[1, 12], [2, 6], [3, 4]]);
    const all = rt.search(q, { limit: 1_000_000 });
    expect([all.complete, all.rows.length]).toEqual([true, 6]);
    // an unfinished search says nothing: one inside a condition doesn't turn into an answer
    expect(rt.search(`a(z), len([x for ${q}]) < 6`, { limit: 1000 })).toMatchObject({ complete: false, rows: [] });
  });
  it("counts what each tick tried", () => {
    const rt = Floor.run("fact a(1), a(2)\nrule b(x) if a(x)");
    expect(rt.history[0].tried).toBe(2);
  });
});

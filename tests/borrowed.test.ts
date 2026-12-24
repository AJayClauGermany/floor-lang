import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, FloorError, PRESETS, Syntax, compile, runTests, samePrograms, show, stdNames, type Runtime } from "../src/lang/index.ts";

// Notation and names that come from mathematics and from languages for specifications
// (docs/borrowed-words.md): `x in xs` as a condition, `0 < x < 9`, failures of a table of
// cases, errors that know the other word, and unstable_numbers.

const rows = (rt: Runtime, q: string) => rt.query(q).rows.map((r) => r.map(show).join(",")).sort();
const shows = (src: string) => Floor.run(src).shows.map((s) => s.text);
const problem = (src: string): string => {
  try { compile(src); return ""; } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n");
    if (e instanceof FloorError) return e.message;
    throw e;
  }
};
const reports = (src: string) => runTests(compile(src)).flatMap((t) => t.expects.map((e) => `${e.src} — ${e.detail}`));

describe("x in xs, as a condition", () => {
  it("is true or false in functions, branches and guards", () => {
    expect(shows(`
      fn days(m) is if m in [4, 6, 9, 11] then 30 else 31
      fn kind(x) if not x in [1, 2] is "other"
      fn kind(x) is "small"
      fn has(xs, x) is x in xs and x > 0
      show [days(4), days(5)]
      show [kind(1), kind(3)]
      show [has([1, -1], 1), has([1, -1], -1), has([], 1)]
      show [1, 2, 3, 4].filter(n => n in [2, 4])
      show [[1, 2] in [[1, 2]], 2 in [1, 2].map(n => n + 1)]
    `)).toEqual(["[30, 31]", '["small", "other"]', "[true, false, false]", "[2, 4]", "[true, true]"]);
  });
  it("still finds x in a query, wherever it stands with and, or and not", () => {
    const rt = Floor.run(`
      fact p(1), p(2), p(5)
      rule a(x) if x in [1, 2, 3], not x in [2]
      rule b(x) if p(x) and x in [5, 5, 9]
      rule c(x) if x in [1, 2] or x in [7]
      rule d(x) if p(x), (x in [5, 6] or x = 1)
      rule e(x) if p(x), not (x in [1] or x in [5])
      relation n(k)
      rule n(k) if k = len([1 for p(x) and x in [5, 5]])
    `);
    expect(rows(rt, "a(x)")).toEqual(["1", "3"]);
    expect(rows(rt, "b(x)")).toEqual(["5"]);
    expect(rows(rt, "c(x)")).toEqual(["1", "2", "7"]);
    expect(rows(rt, "d(x)")).toEqual(["1", "5"]);
    expect(rows(rt, "e(x)")).toEqual(["2"]);
    expect(rows(rt, "n(k)")).toEqual(["1"]); // a condition holds once, however often x is there
  });
  it("can ask about a value that reads facts", () => {
    const rt = Floor.run("fact p(1), p(2)\nrule two(1) if len([1 for p(x)]) in [2, 3]\nrule nine(1) if len([1 for p(x)]) in [9]");
    expect([rows(rt, "two(x)"), rows(rt, "nine(x)")]).toEqual([["1"], []]);
  });
  it("needs a list, and says how to search a text", () => {
    expect(problem('show "a" in "abc"')).toBe('\'in\' needs a list but got string. For a part of a text, write "abc".contains("a")');
    expect(problem("fn f(n: Number) is 1 in n")).toBe("'in' needs a list but got number");
    expect(shows('fn f(x, y) is x in y\nshow f("a", "abc")')[0]).toMatch(/'in' needs a list but got string "abc"\. For a part/);
    expect(problem("rule q(x) if not x in [1]")).toMatch(/Unknown name 'x'/);
  });
  it("doesn't build a range to look in", () => {
    // 300 lists of 100,000 numbers would take seconds
    expect(shows("fn f(n) is n in range(5, 100000)\nshow len([n for n in range(0, 300) if f(n)])\nshow [f(1.5), f(\"a\")]")).toEqual(["295", "[false, false]"]);
  });
  it("ends the value of a let, unless it is in brackets", () => {
    expect(shows(`
      fn f(x) is let y is x in y + 1
      fn g(x) is let y is (x in [1]) in not y
      fn h(x) is let y is [x in [1]] in y
      show [f(1), g(1), h(1)]
    `)).toEqual(["[2, false, [true]]"]);
  });
  it("shows a value when nothing is asked for", () => {
    expect(shows("show 2 in [1, 2]\nshow 3 in [1, 2]\nshow 0 < 1 < 2\nshow 0 < 3 < 2\nshow 1 < 2, 2 in [1]")).toEqual(["true", "false", "true", "false", "false"]);
  });
});

describe("chained comparisons", () => {
  it("compares each with the next", () => {
    expect(shows(`
      fn ok(p) is 0 <= p <= 1
      fn down(a, b, c) is a > b >= c
      show [ok(0), ok(0.5), ok(1), ok(1.1), ok(-1)]
      show [down(3, 2, 2), down(3, 3, 2)]
      show [1 < 2 < 3 < 4, 1 < 2 < 2 < 4]
    `)).toEqual(["[true, true, true, false, false]", "[true, false]", "[true, false]"]);
  });
  it("goes one way, and equality isn't part of it", () => {
    for (const c of ["1 < x > 2", "1 = x = 1", "0 < x = 1", "x in [1] = true", "x != 1 != 2"]) expect(problem(`fn f(x) is ${c}`), c).toMatch(/^Only comparisons that go the same way can be chained, like 0 < x <= 9\. Use 'and'/);
    expect(problem("fn f(x) is (x > 0) = true")).toBe("");
  });
  it("is used in a query one comparison at a time", () => {
    // as `a < b, b < c` narrows the search: as one condition, all three numbers would be tried
    const rt = Floor.start("show 1", { searchLimit: 20_000 });
    const q = (cond: string) => rt.query(`a in range(1, 200), b in range(1, 200), c in range(1, 200), ${cond}`).rows.length;
    expect(q("197 <= a < b < c")).toBe(1);
    expect(rows(rt, "t in range(0, 9), t <= u <= t + 1, u in range(3, 5), t = 3")).toEqual(["3,3", "3,4"]);
  });
  it("sets a deadline in a test", () => {
    const src = (n: number) => `at 1 { insert asked("a") }\nat 3 { insert answered("a") }
      test "t" { expect forall asked(x) at t, not asked(x) at t - 1 { answered(x) at u, t <= u <= t + ${n} } }`;
    expect(runTests(compile(src(2)))[0].passed).toBe(true);
    expect(runTests(compile(src(1)))[0].passed).toBe(false);
  });
});

describe("printing them", () => {
  const src = `
    fact p(1)
    fn a(x) is not x in [1] and 0 <= x < 5
    fn b(x) is let y is (x in [1]) in (y = true)
    fn c(x) is let y is match x { 1 => x in [1], _ => false } in y
    fn d(x) is (x in [1]) = true
    fn e(x, y) is 9 > x + 1 >= y > 0
    rule f(x) if p(x), not (x in [2]), (x in [1] or x = 3)
    rule g(x) if x in [1, 2] and p(x), 0 < x < 2
    fn h(xs) is [x in [1] for x in xs if (x in [1, 2])]
    rule i(x) if p(y), x in if y = 1 then [1] else [2]
    rule j(x) if p(y), x in let z is [y] in z
    fn k(x, c) is x in (if c then [1] else [2]) and not (x in [3] or x in [4])
    test "t" { expect not (p(2) and p(3)) }
  `;
  const core = DEFAULT_SYNTAX.parse(src);
  it.each(PRESETS.map((p) => [p.id, p.options] as const))("%s reads back what it writes", (_, options) => {
    const syn = new Syntax(options);
    const text = syn.print(core);
    expect(samePrograms(syn.parse(text), core), text).toBe(true);
    expect(syn.print(syn.parse(text))).toBe(text);
  });
  it("keeps them as they are written", () => {
    const text = DEFAULT_SYNTAX.print(core);
    for (const part of ["not x in [1] and 0 <= x < 5", "let y is (x in [1]) in", "9 > x + 1 >= y > 0", "x in [1, 2] and p(x), 0 < x < 2", "expect not (p(2) and p(3))"]) expect(text).toContain(part);
  });
});

describe("a failure of a test", () => {
  const src = `
    fact a(1), a(2), b(1)
    fn dbl(x) is x + x
    test "t" {
      expect forall a(x) { b(x) }
      expect forall [x, y] in [[1, 2], [3, 7]] { dbl(x) = y }
      expect always forall a(x) { x < 2, b(x) }
      expect not (a(1) and b(1))
      expect a(3) or b(2)
      expect a(x), x in [5]
      expect a(1), 1 < 2 < 2
      expect b(2)
    }`;
  it("shows the query as it is written, and what it isn't so for", () => {
    expect(reports(src)).toEqual([
      "expect forall a(x) { b(x) } — it doesn't hold at tick 0, for x = 2",
      "expect forall [x, y] in [[1, 2], [3, 7]] { dbl(x) = y } — it doesn't hold at tick 0, for x = 3, y = 7",
      "expect always forall a(x) { x < 2, b(x) } — it doesn't hold at tick 0, for x = 2",
      "expect not (a(1) and b(1)) — it holds at tick 0",
      "expect a(3) or b(2) — it doesn't hold at tick 0",
      "expect a(x), x in [5] — it doesn't hold at tick 0: x in [5] — No element matches (for any of the 2 candidates; the first is shown)",
      "expect a(1), 1 < 2 < 2 — it doesn't hold at tick 0: 2 < 2 — It is false",
      "expect b(2) — it doesn't hold at tick 0: b(2) is not there: it is not a fact, and nothing has inserted it",
    ]);
  });
});

describe("what to write instead", () => {
  it.each([
    ["show 3 ≤ 4", "Unexpected character '≤'. Write '<='"],
    ["show 3 × 4", "Unexpected character '×'. Write '*'"],
    ["show 3 − 4", "Unexpected character '−'. Write '-'"],
    ["show 1 ∉ [1]", "Unexpected character '∉'. Write 'not x in xs'"],
    ["rule q(x) if p(x) ∧ r(x)", "Unexpected character '∧'. Write 'and'"],
    ["rule q(x) if ∃ p(x)", "Unexpected character '∃'. Leave it out: a query asks whether there is an answer"],
    ["fact p(1) ⇒ q(1)", "Unexpected character '⇒'. If it means 'implies', write 'forall p(x) { q(x) }'"],
    ["show ☃", "Unexpected character '☃'"],
    ["show 7 mod 3", "There is no 'mod' here. Write 'x % 3'"],
    ["fn f(x) is (x mod 3)", "There is no 'mod' here. Write 'x % 3'"],
    ["show 2^3", "There is no '^' here. Write 'pow(x, 2)'"],
    ["show 2 ** 3", "There is no '**' here. Write 'pow(x, 2)'"],
    ["show 3 <> 4", "There is no '<>' here. Write '!='"],
    ["show true && false", "There is no '&&' here. Write 'and'"],
    ["show !true", "There is no '!' here. Write 'not'"],
    ["show |3|", "There is no '|' here. For the size of a number, write 'abs(x)'"],
    ["show 3 not in [1]", "There is no 'not in' here. Write 'not x in xs'"],
    ["fn f(x) := 3", "There is no ':=' here. It changes an actor's state. For a definition, write 'is'"],
    ["rule q(x) where p(x)", "There is no 'where' here. Write 'if'"],
    ['test "t" { expect never p(x) }', "There is no 'never' here. Write 'expect always not p(x)'"],
    ['test "t" { expect exists p(x) }', "There is no 'exists' here. Leave it out: a query asks whether there is an answer"],
    ["show mod(7, 3)", "Unknown function or relation 'mod'. Write 'a % b'"],
    ["show gcd(12, 18)", "Unknown function or relation 'gcd'. It is in unstable_numbers. To import it: from unstable_numbers use gcd"],
  ])("%s", (src, message) => { expect(problem(src)).toBe(message); });
  it("knows the words of requirements", () => {
    expect(problem('must "shut" if moving(l)')).toBe(`There is no 'must' here. For what has to be so, say what must never be: never "…" if p(x), not q(x)`);
    expect(problem('should "shut" if moving(l)')).toContain('warn "…" if p(x), not q(x)');
    expect(problem("while cold(r) { }")).toMatch(/^There is no 'while' here\. .*rule q\(x\) if p\(x\)/);
    expect(problem("Scenario: heating")).toContain('test "…" { … expect q(x) }');
  });
  it("leaves the words free as names", () => {
    expect(shows("fn mod(a, b) is a % b\nfn must(x) is x\nfact exists(1), while(2)\nshow [mod(7, 3), must(1)]\nshow [x for exists(x)]")[0]).toBe("[1, 1]");
  });
});

describe("ln and log", () => {
  it("are the natural logarithm and the one to base ten, without an import", () => {
    expect(shows("show [log(1000), log(0.01), log(1), ln(1), ln(2)]")).toEqual(["[3, -2, 0, 0, 0.693147]"]);
    expect(shows("show log(0)\nshow ln(-1)")).toEqual(["0 has no logarithm: only numbers above 0 do", "-1 has no logarithm: only numbers above 0 do"]);
    expect(shows("from unstable_probability use exp\nshow exp(0) = 1 and ln(exp(1)) = 1")).toEqual(["true"]);
  });
  it("leave their names to a program that has its own", () => {
    const rt = Floor.run(`
      actor A(pub log) { pub relation ln(x)  pub on go() { insert ln(1) } }
      spawn @log is A("k")
      at 1 { @log <- go() }
      fact p(1), log("ana", "hi")
      rule a(log) if p(log)
      rule b(x, ln) if p(x), ln = x + 1
      rule c(x) if A.ln(@log, x)
      fn f(log) is log + 1
      rule d(f(1), [ln for p(ln)]) if now(_)
    `);
    expect([rows(rt, "a(x)"), rows(rt, "b(x, y)"), rows(rt, "c(x)"), rows(rt, "log(x, y)")]).toEqual([["1"], ["1,2"], ["1"], ['"ana","hi"']]);
    expect(rows(rt, "d(x, y)")).toEqual(["2,[1]"]);
  });
});

describe("unstable_numbers", () => {
  const using = "from unstable_numbers use product, gcd, lcm, factorial, binomial\n";
  it("has to be imported, so a program's own names win", () => {
    expect(stdNames("unstable_numbers").sort()).toEqual(["binomial", "factorial", "gcd", "lcm", "product"]);
    expect(rows(Floor.run("fact product(8)"), "product(x)")).toEqual(["8"]);
    expect(compile(`${using}show gcd(1, 2)`).warnings).toEqual([]);
  });
  it("works them out", () => {
    expect(shows(`${using}
      show [product([]), product([2, 3, 4]), [[1, 2], [3, 4]].map(product)]
      show [gcd(12, 18), gcd(-12, 18), gcd(0, -5), gcd(0, 0)]
      show [lcm(4, 6), lcm(-4, 6), lcm(0, 3)]
      show [factorial(0), factorial(5)]
      show [binomial(5, k) for k in range(0, 7)]
      show binomial(50, 25)
    `)).toEqual(["[1, 24, [2, 12]]", "[6, 6, 5, 0]", "[12, 12, 0]", "[1, 120]", "[1, 5, 10, 10, 5, 1, 0]", "126410606437752"]);
  });
  it("refuses what isn't a whole number", () => {
    for (const call of ["gcd(1.5, 2)", "lcm(0, 1.5)", "factorial(-1)", "factorial(2.5)", "binomial(-1, 1)"]) expect(shows(`${using}show ${call}`)[0]).toMatch(new RegExp(`^No clause of '${call.split("(")[0]}' handles`));
  });
  it("can be called by code with types and by code without", () => {
    expect(shows(`${using}fn a(xs): Number is product(xs)\nfn b(x: Number): Number is gcd(x, 4)\nshow [a([2, 3]), b(6)]`)).toEqual(["[6, 2]"]);
  });
});

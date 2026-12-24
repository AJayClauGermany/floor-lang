import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX, Floor, PRESETS, RECOMMENDED, Syntax, convert, readSource, samePrograms, show, validate, type SyntaxOptions } from "../src/lang/index.ts";

// Forms that versions 1 to 3 of the default syntax have and version 4 doesn't
// (syntax/older.ts). A file that names an older version still runs, and means what it did.
// In a new file each says what to write in its place.

const v3 = (src: string) => `---\nsyntax: 3\n---\n${src}`;
const tests = (src: string) => Floor.test(src).map((r) => r.expects.map((e) => e.passed));

/** An older program, and the same one now. */
const PAIRS: [what: string, older: string, now: string][] = [
  ["rules as relations", "fact r(1)\nrelation s(x) if r(x)", "fact r(1)\nrule s(x) if r(x)"],
  ["functions as relations", "relation sq(x: Number): Number => x * x\nrelation sign(x) if x < 0 => -1\nrelation sign(_) => 1", "fn sq(x: Number): Number is x * x\nfn sign(x) if x < 0 is -1\nfn sign(_) is 1"],
  ["scenes", 'scene "One" { }\ntest "t" { expect now(1) at "One" }', 'at "One" { }\ntest "t" { expect now(1) at "One" }'],
  ["types with one constructor", "type P is P(x: Number)\nshow P(1).x", "record P(x: Number)\nshow P(1).x"],
  ["watches", "fact r(1)\nwatch r(x)", "fact r(1)\nshow r(x)"],
  ["next states", "actor A() {\n  pub state n is 0\n  state log is []\n  pub on add(x) => { n: n + x, log: [x] }\n}", "actor A() {\n  pub state n is 0\n  state log is []\n  pub on add(x) { n := n + x, log := [x] }\n}"],
  ["next states that swap", "actor A() {\n  state a is 1\n  state b is 2\n  pub on swap() => { a: b, b: a }\n}", "actor A() {\n  state a is 1\n  state b is 2\n  pub on swap() { let next_b is a, a := b, b := next_b }\n}"],
  ["deadlines", 'fact r(1)\ntest "t" { expect r(1) by 3 }', 'fact r(1)\ntest "t" { expect r(1) at t, t <= 3 }'],
  ["responses", 'fact p(1), q(1)\ntest "t" { expect p(x) leads to q(x) within 2 }', 'fact p(1), q(1)\ntest "t" { expect forall p(x) at t, not p(x) at t - 1 { q(x) at u, u >= t, u <= t + 2 } }'],
  ["precedence", 'fact p(1), q(1)\ntest "t" { expect q(x) only after p(x) }', 'fact p(1), q(1)\ntest "t" { expect forall q(x) at t { p(x) at u, u <= t } }'],
];

describe("older forms", () => {
  it.each(PAIRS)("%s: mean what replaces them, and are converted to it", (_, older, now) => {
    const { body, syntax } = readSource(v3(older));
    const was = syntax.parse(body), is = DEFAULT_SYNTAX.parse(now);
    expect(DEFAULT_SYNTAX.print(was)).toBe(DEFAULT_SYNTAX.print(is));
    expect(samePrograms(was, is)).toBe(true);
    // with front matter or without: conversion reads both
    expect(convert(v3(older), DEFAULT_SYNTAX, DEFAULT_SYNTAX, { frontMatter: false })).toBe(DEFAULT_SYNTAX.print(is));
    expect(convert(older, DEFAULT_SYNTAX, DEFAULT_SYNTAX, { frontMatter: false })).toBe(DEFAULT_SYNTAX.print(is));
  });

  it.each(PAIRS)("%s: say in a new file what to write", (_, older) => {
    expect(() => DEFAULT_SYNTAX.parse(older)).toThrow(/is written another way now: .*A file that starts with 'syntax: 3'/);
  });

  it("can be converted to every preset", () => {
    const old = PAIRS.map(([, o], i) => o.replace(/\b(r|s|p|q)\(/g, `$1${i}(`).replace(/\bA\(\)/, `A${i}()`).replace('"t"', `"t${i}"`).replace("expect now(1)", "expect eventually now(1)").replace(' at "One"', "").replace(/scene "One" \{ \}\n/, "")).join("\n");
    const core = readSource(v3(old)).syntax.parse(readSource(v3(old)).body);
    for (const p of PRESETS) {
      const syntax = new Syntax(p.options);
      const text = convert(v3(old), DEFAULT_SYNTAX, syntax, { frontMatter: false });
      expect(samePrograms(syntax.parse(text), core), p.id).toBe(true);
    }
  });

  it("are not among a preset's words", () => {
    expect(() => readSource("---\nwords:\n  leads_to: followed by\n---\n")).toThrow(/only up to 'syntax: 3'/);
    const src = v3("").replace("syntax: 3", "syntax: 3\nwords:\n  leads_to: followed by\n  within: in_at_most\n  only_after: \"only once\"")
      + 'fact p(1), q(1)\ntest "t" { expect p(x) followed by q(x) in_at_most 1  expect q(x) only once p(x) }';
    expect(tests(src)).toEqual([[true, true]]);
  });

  it("can't be respelled to a word that would continue the query", () => {
    const bad = (words: Partial<SyntaxOptions["words"]>) => validate({ ...RECOMMENDED, older: true, words: { ...RECOMMENDED.words, ...words } });
    expect(bad({ leads_to: "and then" })).toEqual([`'and then' can't spell leads_to: 'and' could continue the query before it`]);
    expect(bad({ within: "by" })).toEqual([`'by' can't spell within: 'by' could continue the query before it`]);
    expect(bad({ only_after: "after", leads_to: "after all" })).toEqual([`'after' starts both leads_to and only_after`]);
    expect(bad({ leads_to: "Leads To" })).toEqual([`'Leads To' is not one to three lowercase words`]);
  });
});

const DESK = `
relation asked(who, q)
relation answered(who, q)
at 1 { insert asked("ana", "hours") }
at 2 { insert answered("ana", "hours")  insert asked("ben", "price")  insert asked("cy", "parking") }
at 3 { insert asked("dee", "lost")  insert answered("ben", "price") }
at 4 { insert answered("cy", "parking") }
`;

describe("older expectations about the whole run", () => {
  it("leads to: each answer that becomes true is followed, in time", () => {
    const res = Floor.test(v3(`${DESK}test "response" {
  expect asked(c, q) leads to answered(c, q)
  expect asked(c, q) leads to answered(c, q) within 1
  without at 3 {
    expect asked("ana", q) leads to answered("ana", q) within 1
    expect asked("cy", q) leads to answered("cy", q) within 1
    expect asked("cy", q) leads to answered("cy", q) within 2
  }
  expect answered(c, "refund") leads to asked(c, "refund") within 0
}`))[0].expects;
    expect(res.map((e) => e.passed)).toEqual([false, false, true, false, true, true]);
    expect(res[0].detail).toContain('it isn\'t so for c = "dee", q = "lost", t = 3');
  });
  it("only after: nothing holds before what it needs", () => {
    expect(tests(v3(`${DESK}test "precedence" {
  expect answered(c, q) only after asked(c, q)
  expect answered(c, _) only after asked("dee", _)
}`))).toEqual([[true, false]]);
  });
  it("by: at some tick up to it, it holds or doesn't", () => {
    expect(tests(v3(`${DESK}test "by" {
  expect answered("ben", _) by 3
  expect answered("ben", _) by 2
  expect not answered("ben", _) by 2
  expect not answered("ben", _) by 3
}`))).toEqual([[true, false, true, true]]);
  });
  it("are about whole queries", () => {
    const old = readSource(v3("")).syntax;
    expect(() => old.parse(`test "a" { expect always r(1) leads to r(2) }`)).toThrow(/'leads to' compares two queries/);
    expect(() => old.parse(`test "a" { expect not r(1) only after r(2) }`)).toThrow(/'only after' compares two queries/);
  });
});

it("a next state is worked out before any field changes", () => {
  const src = "actor A() { pub state a is 1  pub state b is 2  pub state sum is 0  pub on swap() => { a: b, b: a, sum: a + b * 10 } }\nspawn @a is A()\nat 1 { @a <- swap() }";
  const rt = Floor.run(v3(src));
  expect(["a", "b", "sum"].map((f) => show(rt.query(`A.${f}(@a, v)`).rows[0][0]))).toEqual(["2", "1", "21"]);
  expect(() => Floor.compile(v3(src.replace("b: a,", "a: a,")))).toThrow(/twice/);
});

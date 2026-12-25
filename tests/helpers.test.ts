// Text as characters, the list helpers, Option and Result, and the order of constructors.
import { describe, expect, it } from "vitest";
import { CompileErrors, convert, Ctor, Floor, preset, show, Syntax } from "../src/lang/index.ts";

const value = (src: string, program = "") => show(Floor.run(program).evalExpr(src));
const problems = (src: string): string => {
  try { Floor.compile(src); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n"); throw e; }
  return "";
};
const rows = (src: string, q: string) => Floor.run(src).query(q).rows.map((r) => r.map(show).join(" "));

describe("text is a list of characters, as its reader sees them", () => {
  const family = "👨‍👩‍👧", thumb = "👍🏽", accent = "e\u0301", flag = "🇳🇱";
  it("counts and takes apart whole ones", () => {
    expect(value(`[len("${thumb}"), len("${family}"), len("${accent}"), len("${flag}${flag}"), len("abc"), len("")]`)).toBe("[1, 1, 1, 2, 3, 0]");
    expect(value(`"a${thumb}${accent}".chars()`)).toBe(`["a", "${thumb}", "${accent}"]`);
    expect(value(`"a${thumb}".split("") = "a${thumb}".chars()`)).toBe("true");
    expect(value(`"no${accent}l".chars().reverse().join()`)).toBe(`"l${accent}on"`);
  });
  it("finds only whole ones", () => {
    expect(value(`["${accent}".contains("e"), "x${accent}".startsWith("xe"), "👍🏽".contains("👍"), "${accent}e".contains("e")]`)).toBe("[false, false, false, true]");
    expect(value(`["${accent}e".replace("e", "-"), "${accent}|e|".split("|"), "${accent}e".split("e")]`)).toBe(`["${accent}-", ["${accent}", "e", ""], ["${accent}", ""]]`);
  });
  it("has two characters at the end of a line that ends in \\r\\n", () => {
    expect(value(String.raw`[len("a\r\nb"), "é\r\n👍".split("\n"), len("👍\r\n")]`)).toBe(String.raw`[4, ["é\r", "👍"], 3]`);
  });
  it("reads a number as a program writes it, and nothing else", () => {
    expect(value('["7", "007", "-2.5", "1e3", "2E-1"].map(number)')).toBe("[Some(7), Some(7), Some(-2.5), Some(1000), Some(0.2)]");
    expect(value('["", " 7", "7 ", "7\\n", "x", "+7", ".5", "5.", "0x10", "1e999", "Infinity", "NaN", "\u0663"].map(number).unique()')).toBe("[None]");
    expect(problems('show number("3") + 1')).toMatch(/Can't add Some or None and number/);
    expect(problems("show number(3)")).toMatch(/number expects a string but got number/);
  });
  it("has helpers for the usual", () => {
    expect(value(`["7".digit(), "x".digit(), "12".digit(), "".digit()]`)).toBe("[Some(7), None, None, None]");
    expect(value(`["a-b-c".replace("-", " "), "ab".repeat(3), "ab".repeat(0), "7".pad_left(3), "ab".pad_right(4), "abc".pad_left(2), str(5).pad_left(2, "0"), "${thumb}".pad_left(2)]`))
      .toBe(`["a b c", "ababab", "", "  7", "ab  ", "abc", "05", " ${thumb}"]`);
    expect(() => value(`"a".replace("", "b")`)).toThrow(/some text to look for/);
    expect(() => value(`"a".repeat(1.5)`)).toThrow(/whole number/);
    expect(() => value(`"a".pad_left(3, "ab")`)).toThrow(/one character/);
  });
});

it("numbered and windows", () => {
  expect(value(`["a", "b"].numbered(1)`)).toBe('[[1, "a"], [2, "b"]]');
  expect(value(`[[1, 2, 3].windows(2), [1].windows(2), [].windows(1)]`)).toBe("[[[1, 2], [2, 3]], [], []]");
  expect(() => value("[1].windows(0)")).toThrow(/size of 1 or more/);
  // the types say how long the parts are, so no arm for [] is missing
  expect(Floor.compile("fn f(xs) is xs.windows(2).map(w => match w {\n [a, b] => b - a\n})\nfn g(xs) is xs.numbered(0).map(p => match p {\n [i, x] => i\n})").warnings).toEqual([]);
});

describe("a value that may be missing, and a step that may fail", () => {
  it("maps and goes on with what is there", () => {
    expect(value("[Some(3).map(n => n + 1), (None).map(n => n + 1), Ok(3).map(n => n + 1), Error(\"x\").map(n => n + 1)]")).toBe('[Some(4), None, Ok(4), Error("x")]');
    expect(value("[Some(3).and_then(n => if n > 2 then None else Some(n)), Ok(3).and_then(n => Error(n)), Error(1).and_then(n => Ok(2))]")).toBe("[None, Error(3), Error(1)]");
    expect(value("[Ok(1).getOr(0), Error(\"no\").getOr(0), Some(1).getOr(0), (None).getOr(0)]")).toBe("[1, 0, 1, 0]");
    expect(() => value("Some(1).and_then(n => n)")).toThrow(/must return Some\(x\) or None too, got 1. To change the value inside, use map/);
    expect(() => value("Some(1).and_then(n => Ok(n))")).toThrow(/must return Some/);
  });
  it("gives a reason for what is missing", () => {
    expect(value('[Some(3).or_error("no"), (None).or_error("no"), [].first().or_error(1).getOr(0)]')).toBe('[Ok(3), Error("no"), 0]');
    expect(value('[price["tea"].or_error(NoPrice("tea")), price["jam"].or_error(NoPrice("jam"))]', 'relation price(item: String key, cents: Number)\nfact price("tea", 300)\ntype Fault is NoPrice(item) | Sold(item)'))
      .toBe('[Ok(300), Error(NoPrice("jam"))]');
    expect(() => value('Ok(3).or_error("no")')).toThrow(/or_error expects an Option but got Ok\(3\), which is a Result already/);
    expect(problems('show (3).or_error("no")')).toMatch(/or_error expects an Option but got number/);
    expect(problems('fn f(x: Option(Number)): Result(Number, String) is x.or_error(3)')).toMatch(/declared Result\(Number, String\), but this could be Result\(Number, Number\)/);
    expect(problems('fn f(x: Option(Number)): Result(Number, String) is x.or_error("no")')).toBe("");
    // the type says which cases are left
    expect(Floor.compile("fn f(x: Option(Number)) is match x.or_error(0) {\n Ok(n) => n\n}").warnings.map((w) => w.message)).toEqual(["This match doesn't handle Error(_)"]);
  });
  it("has a type", () => {
    const f = "fn half(n: Number): Result(Number, String) is if n % 2 = 0 then Ok(n / 2) else Error(\"odd\")\n";
    expect(value("half(4).and_then(half).and_then(half)", f)).toBe('Error("odd")');
    expect(problems(`${f}fn g(): Result(String, String) is half(2)`)).toMatch(/declared Result\(String, String\), but half\(2\) (is|could be) Result\(Number, String\)|declared Result/);
    expect(problems("show 3.and_then(n => Some(n))".replace("3.", "(3)."))).toMatch(/and_then expects an Option or a Result but got number/);
    expect(problems("fn f(x: Result(Number)) is 1")).toMatch(/Result needs 2 type arguments, like Result\(Number, String\)/);
    expect(problems("type T is Ok(x) | Bad")).toMatch(/Ok is built in: it is a constructor of Result/);
    expect(Floor.compile(`${f}fn say(n: Number) is match half(n) {\n Ok(x) => x\n}`).warnings.map((w) => w.message)).toEqual(["This match doesn't handle Error(_)"]);
  });
});

describe("constructors have the order of their declaration", () => {
  const P = "type Level is Low | Medium | High\n";
  it("in sort, min, max and <", () => {
    expect(value("[[High, Low, Medium].sort(), [High, Low, Medium].max(), [Medium, High].min()]", P)).toBe("[[Low, Medium, High], High, Medium]");
    expect(value("[Low < High, High < Medium, Low <= Low]", P)).toBe("[true, false, true]");
    expect(rows(`${P}fact alarm("a", High), alarm("b", Low), alarm("c", Medium)\nrule urgent(x) if alarm(x, l), l >= Medium`, "urgent(x)")).toEqual(['"a"', '"c"']);
    expect(problems(`${P}type Size is Small | Big\nshow Low < Big`)).toMatch(/Can't compare Low with Big/);
  });
  it("whoever made the value", () => {
    const rt = Floor.run(`${P}actor A() { pub relation got(x)  pub on hear(x) { insert got(x) } }\nspawn @a is A()\nrule top(m) if A.got(_, _), m = max([x for A.got(_, x)])`);
    for (const l of ["High", "Low", "Medium"]) rt.send("@a", "hear", [new Ctor(l, [])]);
    rt.step(); rt.step();
    expect(rt.query("top(m)").rows.map((r) => show(r[0]))).toEqual(["High"]);
    expect(rt.relation("A.got").map((r) => show(r[1]))).toEqual(["Low", "Medium", "High"]);
  });
  it("by constructor first, then by what they hold", () => {
    expect(value("[Circle(2), Square(9), Dot, Circle(1)].sort()", "type Shape is Square(s) | Circle(r) | Dot")).toBe("[Square(9), Circle(1), Circle(2), Dot]");
  });
});

describe("a function that ends by calling another", () => {
  const LOOPS = `
fn total([], sum) is sum
fn total([x, ...rest], sum) if x < 0 is total(rest, sum)
fn total([x, ...rest], sum) is let next is sum + x in total(rest, next)
fn count(n, seen) is match n { 0 => seen, _ => count(n - 1, seen + 1) }
fn all_small(n) is n = 0 or n < 100000 and all_small(n - 1)
fn forever(n) is forever(n + 1)
fn odd_end(n) is n > 0 and (if n = 1 then 5 else odd_end(n - 1))
fn deep(n) is if n = 0 then 0 else 1 + deep(n - 1)
`;
  it("needs no room, whatever way it ends", () => {
    expect(value("[count(50000, 0), all_small(50000), total(range(0, 3000), 0)]", LOOPS)).toBe("[50000, true, 4498500]");
    expect(value("count(5000, 0) + [1, 2].map(n => count(n * 5000, 0)).sum()", LOOPS)).toBe("20000");
  });
  it("still says that the right side of and must be true or false", () => {
    expect(() => Floor.run(LOOPS).evalExpr("odd_end(3)")).toThrow(/and needs true or false but got number 5/);
  });
  it("is stopped at the host's limit, or the file's", () => {
    const told = (src: string, stepLimit?: number) => { try { return show(Floor.start(src, { stepLimit }).evalExpr("count(5000, 0)")); } catch (e) { return (e as Error).message; } };
    expect(told(LOOPS)).toBe("5000");
    expect(told(LOOPS, 5000)).toMatch(/^count was stopped after 5,000 calls: does something in it call itself forever/);
    expect(told(`---\nsteps: 1_000\n---\n${LOOPS}`)).toMatch(/^count was stopped after 1,000 calls/);
    expect(told(`---\nsteps: 1_000\n---\n${LOOPS}`, 1e6)).toBe("5000");
    expect(problems("---\nsteps: many\n---\nshow 1")).toMatch(/'steps' is how many calls one call may make/);
    expect(convert("---\nsteps: 1000\n---\nshow 1", new Syntax(), new Syntax(preset("python")))).toContain("steps: 1000\n---");
  });
  it("gives the next call a new allowance, so one that loops stops nothing else", () => {
    const rt = Floor.start(`${LOOPS}actor A() { pub relation done(x)  pub on a() { insert done(forever(1)) }  pub on b() { insert done(count(500, 0)) } }\nspawn @a is A()`, { stepLimit: 1000 });
    rt.send("@a", "a"); rt.send("@a", "b");
    expect(rt.step().errors.map((e) => e.message)).toEqual([expect.stringMatching(/^A handling a: forever was stopped/)]);
    expect(rt.query("A.done(@a, x)").rows).toEqual([[500]]);
  });
  it("says what to do when calls wait for each other", () => {
    expect(() => Floor.run(LOOPS).evalExpr("deep(100000)")).toThrow(/Recursion too deep in deep: .* pass the result so far along as an argument/);
  });
});

it("looks up only the fields a record was given", () => {
  expect(value('[{a: 1}.has("a"), {a: 1}.has("toString"), {__proto__: 1}.has("__proto__")]')).toBe("[true, false, true]");
  expect(value('{a: 1}.get("valueOf", "none")')).toBe('"none"');
  expect(value("{...{__proto__: 1}, b: 2}.keys()")).toBe('["__proto__", "b"]');
});

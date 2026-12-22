import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, show, type Runtime } from "../src/lang/index.ts";

// Functions are relations (docs/equations.md): a query can use a function in any
// direction its body can be solved in, and `==` in a query is the same equation as `=`.

const rows = (rt: Runtime, q: string) => rt.query(q).rows.map((r) => r.map(show).join(" "));
const compileError = (src: string): string => {
  try {
    compile(src);
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n");
    throw e;
  }
  throw new Error("expected a compile error");
};

const FNS = `
  fn square(x) = x * x
  fn celsius(f) = (f - 32) * 5 / 9
  fn email(user, host) = user ++ "@" ++ host
  fn reversed(xs) = match xs { [] => [], [h, ...t] => reversed(t) ++ [h] }
  type Shape = Circle(r) | Rect(w, h)
  fn wrap(s) = Rect(s, s + 1)
  fn tenfold(n) = if n == 0 then 1 else n * 10
`;

describe("a function is a relation", () => {
  it("f(a, r) is r = f(a), forwards", () => {
    const rt = Floor.run(`${FNS}\nrule sq(n, s) if n in [1, 2, 3], square(n, s)`);
    expect(rows(rt, "sq(n, s)")).toEqual(["1 1", "2 4", "3 9"]);
  });

  it("runs backwards when the result is known, with every answer", () => {
    const rt = Floor.run(FNS);
    expect(rows(rt, "square(x) = 16")).toEqual(["-4", "4"]);
    expect(rows(rt, "square(x, 16)")).toEqual(["-4", "4"]);
    expect(rows(rt, "square(x) = -1")).toEqual([]);
    expect(rows(rt, "celsius(f) = 100")).toEqual(["212"]);
    expect(rows(rt, "x * x - 5 * x + 6 = 0")).toEqual(["2", "3"]);
  });

  it("checks every answer forwards: float rounding gives no answer, not a wrong one", () => {
    const rt = Floor.run(FNS);
    expect(rows(rt, "square(x) = 2")).toEqual([]);
  });

  it("splits lists and strings every way (Prolog's append), and runs pattern matching backwards", () => {
    const rt = Floor.run(FNS);
    expect(rows(rt, "xs ++ ys = [1, 2]")).toEqual(["[] [1, 2]", "[1] [2]", "[1, 2] []"]);
    expect(rows(rt, `email(u, h) = "ana@example.org"`)).toEqual(['"ana" "example.org"']);
    expect(rows(rt, `email(u, _) = "ana@example.org"`)).toEqual(['"ana"']);
    expect(rows(rt, "reversed(xs) = [1, 2, 3]")).toEqual(["[3, 2, 1]"]);
    expect(rows(rt, "wrap(s) = Rect(2, 3)")).toEqual(["2"]);
    expect(rows(rt, "wrap(s) = Rect(2, 4)")).toEqual([]);
  });

  it("solves conditions that are equations", () => {
    const rt = Floor.run(FNS);
    // the then-branch says n == 0; the else-branch solves n * 10 = 1, and checks n != 0
    expect(rows(rt, "tenfold(n) = 1")).toEqual(["0", "0.1"]);
    expect(rows(rt, "tenfold(n) = 0")).toEqual([]);
  });

  it("works in rules, comprehensions, negation and handlers", () => {
    const rt = Floor.run(`${FNS}
      fact area(16), area(9), area(-1)
      rule side(a, s) if area(a), square(s) = a
      rule no_root(a) if area(a), not square(_, a)
      rule roots(a, [s for square(s) = a]) if area(a)
      actor Asker() {
        pub state got = []
        pub on ask(a) { for square(s) = a { got := got ++ [s] } }
      }
      spawn @q = Asker()
      at 1 { @q <- ask(25) }`);
    expect(rows(rt, "side(16, s)")).toEqual(["-4", "4"]);
    expect(rows(rt, "no_root(a)")).toEqual(["-1"]);
    expect(rows(rt, "roots(9, r)")).toEqual(["[-3, 3]"]);
    expect(rows(rt, "Asker.got(@q, g)")).toEqual(["[-5, 5]"]);
  });

  it("explains a missing answer by the equation", () => {
    const rt = Floor.run(`${FNS}\nfact area(2)\nrule side(a, s) if area(a), square(s) = a`);
    expect(JSON.stringify(rt.whyNot("side(2, s)"))).toMatch(/No value of s makes square\(s\) equal 2/);
  });
});

describe("what can't run backwards is an error before the program runs", () => {
  it("endless answers", () => {
    expect(compileError(`rule r(x, y) if x + y = 10`)).toMatch(/more than one unknown \(x, y\), so it has endless answers/);
    expect(compileError(`fn sign(x) = if x > 0 then 1 else 0\nrule r(x) if sign(x) = 1`)).toMatch(/'x > 0' holding doesn't say what x is/);
    expect(compileError(`fn first(xs) = match xs { [h, ..._] => h }\nrule r(xs) if first(xs) = 1`)).toMatch(/doesn't say what _/);
  });

  it("a branch that a known result could pick without saying what the argument is", () => {
    expect(compileError(`fn pick(n) = if n == 0 then "zero" else "many"\nrule r(n) if pick(n) = "zero"`))
      .toMatch(/when 'n = 0' is false, that doesn't say what n is/);
  });

  it("answers that might never stop", () => {
    expect(compileError(`fn count(n) = if n == 0 then 0 else 1 + count(n - 1)\nrule r(n) if count(n) = 3`))
      .toMatch(/calls itself on a value that isn't smaller/);
  });

  it("built-ins and string templates run forwards only", () => {
    expect(compileError(`rule r(xs) if len(xs) = 3`)).toMatch(/'len' is built in/);
    expect(compileError(`fn label(n) = "n{n}"\nrule r(n) if label(n) = "n3"`)).toMatch(/Join strings with \+\+ instead/);
  });

  it("a function's rows can't be listed", () => {
    expect(compileError(`fn square(x) = x * x\nrule r(x, y) if square(x, y)`)).toMatch(/'square' is a function: it has a row for every possible argument/);
  });
});

describe("one equality in a query", () => {
  it("`==` binds like `=`, and still tests when both sides are known", () => {
    const rt = Floor.run(`
      fact n(1), n(2)
      rule seven(x) if x == 7
      rule two(x) if n(x), x == 2
      rule not_two(x) if n(x), x != 2`);
    expect(rows(rt, "seven(x)")).toEqual(["7"]);
    expect(rows(rt, "two(x)")).toEqual(["2"]);
    expect(rows(rt, "not_two(x)")).toEqual(["1"]);
  });
});

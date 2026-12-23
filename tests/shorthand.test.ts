// Shorter ways to write things the language has already (semantics/lower.ts), and the
// fixed-length list type.
import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, PRESETS, Syntax, samePrograms, show, type Runtime } from "../src/lang/index.ts";

const compile = (src: string) => Floor.compile(src);
const run = (src: string) => Floor.run(src);
const problems = (src: string): string => {
  try { compile(src); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n"); return (e as Error).message; }
  return "";
};
const warnings = (src: string) => compile(src).warnings.map((w) => w.message);
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" "));
const value = (src: string) => show(run(`${src.includes("\n") ? src.slice(0, src.lastIndexOf("\n")) : ""}`).evalExpr(src.slice(src.lastIndexOf("\n") + 1)));

/** A program means the same after it is written in every other syntax and read back. */
function roundTrips(src: string) {
  const from = DEFAULT_SYNTAX;
  const ast = from.parse(src);
  for (const { id: name, options } of PRESETS) {
    const to = new Syntax(options);
    const text = to.print(ast);
    let again;
    try { again = to.parse(text); } catch (e) { throw new Error(`${name}: ${(e as Error).message}\n${text}`); }
    if (!samePrograms(ast, again)) throw new Error(`${name} changes the program:\n${text}\n${JSON.stringify(ast.decls)}\n${JSON.stringify(again.decls)}`);
  }
}

describe("numbers and text", () => {
  it("reads exponents and escapes", () => {
    expect(value("[1e3, 1.5e-3, 2E+2]")).toBe("[1000, 0.0015, 200]");
    expect(value(String.raw`"\u{48}\u{1F44D}" == "H👍"`)).toBe("true");
    expect(value(String.raw`"a\r\n"`)).toBe(String.raw`"a\r\n"`);
    expect(problems("show 1e999")).toMatch(/too large a number/);
    expect(problems(String.raw`show "\u{110000}"`)).toMatch(/u\{/);
    roundTrips(String.raw`show ["a\rb\u{7}\u{200B}", 1e21, 1e-7]`);
  });
});

describe("either-patterns", () => {
  const codons = `fn protein(c) is match c {
  "UUU" | "UUC" => "Phe"
  "UAA" | "UAG" | "UGA" => "STOP"
  _ => "?"
}`;
  it("takes an arm for any of them", () => {
    expect(value(`${codons}\n["UUU", "UUC", "UAG", "x"].map(protein)`)).toBe('["Phe", "Phe", "STOP", "?"]');
    roundTrips(codons);
  });
  it("works inside constructors and lists, and binds the same names", () => {
    const src = `type Shape is Square(side) | Circle(radius) | Dot
fn size(s) is match s {
  Some(Square(x) | Circle(x)) if x > 1 => x
  Some(Square(_) | Circle(_)) => 1
  Some(Dot) | None => 0
}`;
    expect(value(`${src}\n[Some(Square(3)), Some(Circle(1)), Some(Dot), None].map(size)`)).toBe("[3, 1, 0, 0]");
    expect(warnings(src)).toEqual([]);
    roundTrips(src);
    expect(value(`fn f(xs) is match xs {\n [1 | 2, x] => x\n _ => 0\n}\n[f([1, 7]), f([2, 8]), f([3, 9])]`)).toBe("[7, 8, 0]");
    expect(problems(`type S is A(x) | B(y)\nfn f(s) is match s {\n A(x) | B(y) => 1\n}`)).toMatch(/must name the same things: this one has no 'x'|this one has no 'y'/);
  });
  it("works in the clauses of functions and handlers", () => {
    const src = `type Dir is Up | Down | Left | Right
fn vertical(Up | Down) is true
fn vertical(Left | Right) is false
actor Lift() {
  pub state floor = 0
  pub on go(Up | Right) { floor := floor + 1 }
  pub on go(Down | Left) { floor := floor - 1 }
}
spawn @lift is Lift()
at 1 { @lift <- go(Right) }`;
    const rt = run(src);
    expect(show(rt.evalExpr("[vertical(Down), vertical(Left)]"))).toBe("[true, false]");
    rt.step();
    expect(rows(rt, "Lift.floor(@lift, x)")).toEqual(["1"]);
    expect(warnings(src)).toEqual([]);
    roundTrips(src);
  });
  it("still reports what no arm handles, once", () => {
    expect(warnings(`type C is Red | Green | Blue\nfn f(c) is match c {\n Red | Green => 1\n}`)).toEqual(["This match doesn't handle Blue"]);
  });
  it("is an error anywhere else", () => {
    expect(problems(`relation p(x)\nrule q(x) if p(x), x = 1 | 2`)).not.toBe("");
    expect(problems(`fn f(x) is let Some(1 | 2) = x in 3`)).not.toBe("");
  });
});

describe("patterns in lambdas", () => {
  it("opens pairs and ignores values", () => {
    expect(value("[[1, 2], [3, 4]].map(([x, y]) => x * y)")).toBe("[2, 12]");
    expect(value("[1, 2].map(_ => 0)")).toBe("[0, 0]");
    expect(value("[[1, 2], [3, 4]].fold(0, (sum, [x, _]) => sum + x)")).toBe("4");
    expect(value("[Some(2)].map((Some(x)) => x)")).toBe("[2]");
    roundTrips("show [[1, 2]].map(([x, y]) => x * y)\nshow [1].map(_ => 0)\nshow [[1, 2]].fold(0, (s, [x, _]) => s + x)\nshow [1].map(x => x)");
  });
  it("fails when the value doesn't fit", () => {
    expect(() => value("[[1]].map(([x, y]) => x)")).toThrow(/match/);
  });
});

describe("constants", () => {
  const src = `let limit is 3
let limits is range(0, limit)
relation score(who, points)
fact score("ann", 3), score("ben", 5)
rule high(w) if score(w, p), p > limit
rule exactly(w) if score(w, limit)
fn capped(n) is min(n, limit)
fn hides(limit) is limit + 1
actor A() { pub state n: Number = limit  pub on add(x: Number) { n := n + x + limit } }
spawn @a is A()
at 1 { @a <- add(1) }`;
  it("is a value every part of a program can name", () => {
    const rt = run(src);
    expect(rows(rt, "high(w)")).toEqual(['"ben"']);
    expect(rows(rt, "exactly(w)")).toEqual(['"ann"']);
    expect(show(rt.evalExpr("[capped(9), hides(9), limit]"))).toBe("[3, 10, 3]");
    expect(show(rt.evalExpr("limits"))).toBe("[0, 1, 2]");
    expect(rows(rt, "score(w, p), p > limit")).toEqual(['"ben" 5']);
    rt.step();
    expect(rows(rt, "A.n(@a, n)")).toEqual(["7"]);
    roundTrips(src);
  });
  it("can have a type, and is checked", () => {
    expect(problems(`let limit: Number is "x"`)).toMatch(/declared Number/);
    expect(problems("let a is b\nlet b is a\nshow a")).toMatch(/in terms of itself/);
    expect(problems("let a is 1\nlet a is 2")).toMatch(/'a' is defined twice/);
    expect(problems("relation p(x)\nlet n is count([x for p(x)])")).toMatch(/pure/);
  });
  it("can be imported, under another name too", () => {
    const files: Record<string, string> = { "c.floor": `pub let top is 10\nlet low is 2\npub fn between(x) is x > low and x < top` };
    const rt = Floor.run(`from "c.floor" use top as most, between\nrelation p(x)\nfact p(10), p(3)\nrule q(x) if p(x), x = most\nrule r(x) if p(x), between(x)`, { read: (p) => files[p] ?? null });
    expect(rows(rt, "q(x)")).toEqual(["10"]);
    expect(rows(rt, "r(x)")).toEqual(["3"]);
  });
  it("is compared, not bound, inside an imported file's rules", () => {
    const files: Record<string, string> = { "c.floor": `let top is 10\npub relation p(x)\nfact p(10), p(3)\npub rule q(n) if p(top), n = top` };
    expect(rows(Floor.run(`from "c.floor" use q`, { read: (p) => files[p] ?? null }), "q(x)")).toEqual(["10"]);
  });
});

describe("now in a rule", () => {
  it("is the tick, like now(t)", () => {
    const rt = run(`relation born(who, at)\nfact born("ann", 0)\nrule age(w, now - t) if born(w, t)\nrule older(w) if born(w, t), now > t + 1\nat 3 { emit print("x") }`);
    expect([0, 1, 2].map((t) => { while (rt.tick < t) rt.step(); return [rows(rt, "age(w, n)", t), rows(rt, "older(w)", t)]; }))
      .toEqual([[['"ann" 0'], []], [['"ann" 1'], []], [['"ann" 2'], ['"ann"']]]);
    roundTrips("relation born(who, at)\nrule age(w, now - t) if born(w, t)");
  });
});

describe("fixed-length lists", () => {
  it("is a type of its own", () => {
    roundTrips("relation at_place(who, pos: [Number, Number])\nfn f(p: [Number, String]): [String, Number] is let [n, s] = p in [s, n]");
    expect(problems("fn f(p: [Number, String]) is 1\nshow f([1, 2])")).toMatch(/declared \[Number, String\], but \[1, 2\] is \[Number, Number\]/);
    expect(problems("fn f(p: [Number, Number]) is 1\nshow f([1, 2, 3])")).toMatch(/declared \[Number, Number\], but \[1, 2, 3\] is \[Number, Number, Number\]/);
    expect(problems("fn f(p: [Number, Number]) is let [a, b] = p in a + b\nshow f([1, 2])")).toBe("");
  });
  it("ends warnings about lists that can't be", () => {
    expect(warnings("fn f(p: [Number, Number]) is match p {\n [a, b] => a + b\n}")).toEqual([]);
    expect(warnings("fn f(xs, ys) is zip(xs, ys).map(p => match p {\n [a, b] => a + b\n})")).toEqual([]);
    expect(warnings("fn f(p: [Number]) is match p {\n [a, b] => a + b\n}")).toEqual(["This match doesn't handle []"]);
  });
  it("is checked at the boundary", () => {
    const rt = run("relation pos(who key, xy: [Number, Number])\nactor A() { pub on put(p: [Number, Number]) { insert pos(self, p) } }\nspawn @a is A()");
    rt.send("@a", "put", [[1, 2, 3]]);
    expect(rt.step().errors.map((e) => e.message).join()).toMatch(/expects a \[Number, Number\] for p, but got \[1, 2, 3\] \(it has 3 elements, not 2\)/);
  });
});

it("forall goes through lists of pairs", () => {
  const rt = run(`relation g(xs)\nfact g([[1, 2], [3, 4]])\nrule up(xs) if g(xs), forall [a, b] in xs { a < b }`);
  expect(rows(rt, "up(xs)")).toEqual(["[[1, 2], [3, 4]]"]);
});

describe("passing on an import", () => {
  const files: Record<string, string> = {
    "dice.floor": "pub fn roll(n) is n + 1\npub fn half(n) is n / 2\nfn secret() is 1\npub type Die is Six | Other(n)",
    "all.floor": `pub from "dice.floor" use roll, Die\nfrom "dice.floor" use half\npub fn twice(n) is roll(roll(n))`,
    "more.floor": `pub from "all.floor" use roll as throw, twice`,
    "loop.floor": `pub from "loop2.floor" use x`, "loop2.floor": `pub from "loop.floor" use x`,
  };
  const read = (p: string) => files[p] ?? null;
  it("follows it to the definition", () => {
    expect(show(Floor.run(`from "more.floor" use throw, twice\nfrom "all.floor" use Die`, { read }).evalExpr("[throw(1), twice(1), Six]"))).toBe("[2, 3, Six]");
  });
  it("says what isn't passed on", () => {
    const err = (src: string) => { try { Floor.compile(src, { read }); return ""; } catch (e) { return (e as Error).message; } };
    expect(err(`from "all.floor" use half`)).toMatch(/or let all.floor pass it on: write 'pub' before its import there/);
    expect(err(`from "loop.floor" use x`)).toMatch(/doesn't define 'x'|isn't defined/);
    roundTrips(`pub from "dice.floor" use roll`);
  });
});

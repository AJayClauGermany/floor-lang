// Functions in rows: `fact strategy(copy)`. One with a name can be stored, compared, sorted and
// printed by it. A lambda can't be stored, though two of them can be compared.
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, convert, DEFAULT_SYNTAX, Floor, PRESETS, Runtime, runTests, samePrograms, show, Syntax } from "../src/lang/index.ts";
import { compare, equals, type Value } from "../src/lang/semantics/values.ts";
import { compileFunctions, useWasm, WasmFunctions } from "../src/lang/wasm/functions.ts";
import { indexProgram } from "../src/tools/symbols.ts";

const FNS = `fn copy(xs) is 1
fn sly(xs) is 2
fn sq(x) is x * x
fn pos(x) is x > 0
let double is x => x * 2
`;
const rows = (src: string, q: string, files: Record<string, string> = {}) => {
  const rt = Floor.run(FNS + src, { read: (p) => files[p] ?? null });
  expect(rt.history.flatMap((r) => r.errors.map((e) => e.message))).toEqual([]);
  return rt.query(q).rows.map((r) => r.map(show).join(" ")).sort();
};
const value = (src: string) => show(Floor.run(FNS).evalExpr(src));
const problems = (src: string): string => {
  try { Floor.compile(FNS + src); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n"); throw e; }
  return "";
};
const errors = (src: string) => { const rt = Floor.run(FNS + src); return [rt.stopped ?? "", ...rt.history.flatMap((r) => r.errors.map((e) => e.message))].join("\n"); };

describe("a function with a name in a row", () => {
  it("is stored in facts, derived rows, actors' tables and what they show", () => {
    expect(rows("fact strategy(copy), strategy(sly)", "strategy(s)")).toEqual(["copy", "sly"]);
    expect(rows("rule known(f) if f in [sq, copy, sq, abs]", "known(f)")).toEqual(["abs", "copy", "sq"]);
    expect(rows("fact pair([copy, Some(sly)])", "pair(p)")).toEqual(["[copy, Some(sly)]"]);
    expect(rows("actor P(pub how) {}\nspawn @a is P(copy)\nspawn @b is P(sly)", "P.how(p, copy)")).toEqual(["@a"]);
    expect(rows(`actor P() {
  pub state how is copy
  pub relation tried(f)
  pub on go() { insert tried(how), how := sly }
}
spawn @a is P()
at 1 { @a <- go() }
at 2 { @a <- go() }`, "P.tried(_, f), P.how(_, g)")).toEqual(["copy sly", "sly sly"]);
  });
  it("is the one row it is, whoever adds it, and can be taken out again", () => {
    expect(rows("actor P() {\n  pub relation has(f)\n  pub on go() { insert has(sq), insert has(sq), insert has(copy) }\n  pub on no() { delete has(copy) }\n}\nspawn @a is P()\nat 1 { @a <- go() }\nat 2 { @a <- no() }", "P.has(_, f)")).toEqual(["sq"]);
    expect(rows("relation op(f key, n: String)\nfact op(sq, \"square\"), op(copy, \"copy\")\nrule name(n) if Some(n) = op[sq]", "name(n)")).toEqual(['"square"']);
  });
  it("can be called, also as a condition", () => {
    const ops = 'fact op("square", sq), op("double", double), op("abs", abs), test(pos)\n';
    expect(rows(`${ops}rule r(n, y) if op(n, f), y = f(-3)`, "r(n, y)")).toEqual(['"abs" 3', '"double" -6', '"square" 9']);
    expect(rows(`${ops}rule r(f, y) if op(_, f), y = f(-3)`, "r(f, y)")).toEqual(["abs 3", "double -6", "sq 9"]);
    expect(rows(`${ops}rule r(x) if test(f), x in [1, -1], f(x)\nrule no(x) if test(f), x in [1, -1], not f(x)`, "r(x), no(y)")).toEqual(["1 -1"]);
    expect(rows(`${ops}fn keep(xs, f) is [x for x in xs, f(x)]\nfact kept(keep([1, -1], pos))`, "kept(x)")).toEqual(["[1]"]);
    expect(rows(`${ops}rule r(n) if n = len([x for test(f), x in [1, 2, -1], f(x)])`, "r(n)")).toEqual(["2"]);
  });
  it("is written as its name", () => {
    expect(value("[copy, abs, double, x => x]")).toBe("[copy, abs, double, <fn lambda>]");
    expect(value('"{sq}"')).toBe('"sq"');
    expect(value("[sq, x => x, copy, abs].sort()")).toBe("[abs, copy, sq, <fn lambda>]");
  });
  it("can be a type's: Fn", () => {
    expect(problems("relation op(f: Fn)\nfact op(copy)")).toBe("");
    expect(problems("relation op(f: Fn)\nfact op(1)")).toMatch(/op.*Fn/);
  });
});

describe("a function that a row can't hold", () => {
  it("is one without a name, wherever in the value it is", () => {
    const why = "A row can't hold a function without a name, since nothing could be compared with it. Give it one: fn name(x)";
    expect(problems("fact op(x => x)")).toBe(why);
    expect(problems("fact op([1, Some({f: x => x})])")).toBe(why);
    expect(errors("rule op(f) if f in [x => x]")).toContain(why);
    expect(errors("actor P() {\n  pub relation has(f)\n  pub on go() { insert has(x => x) }\n}\nspawn @a is P()\nat 1 { @a <- go() }")).toContain(why);
    expect(errors("actor P() {\n  pub state f is copy\n  pub on go() { f := [x => x] }\n}\nspawn @a is P()\nat 1 { @a <- go() }")).toContain("'f' is public state, a row that rules can read, and a row can't hold a function without a name");
  });
  it("is one that reads facts or the clock, which a rule reading the row wouldn't see", () => {
    expect(errors("fact n(1)\nfn many() ! reads is len([x for n(x)])\nrule op(f) if f in [many]")).toContain("A row can't hold 'many', which reads facts or the clock: a rule that reads the row wouldn't see that");
  });
  it("can still be kept to oneself", () => {
    expect(rows("actor P() {\n  state f is x => x\n  pub state n is 0\n  pub on go() { f := x => x + 5 }\n  pub on use() { n := f(1) }\n}\nspawn @a is P()\nat 1 { @a <- go() }\nat 3 { @a <- use() }", "P.n(_, n)")).toEqual(["6"]);
  });
});

describe("two lambdas", () => {
  it("are equal if they are written the same and hold the same values", () => {
    expect(value("[(x => x) = (x => x + 1), (x => x) = (x => x), (x => x) = copy]")).toBe("[false, true, false]");
    expect(value("[x => 1, x => 2, x => 1].unique().map(f => f(0))")).toBe("[1, 2]");
    expect(value("[1, 2, 1].map(n => (x => x + n)).unique().map(f => f(0))")).toBe("[1, 2]");
  });
  it("called lambda is no way to be one", () => {
    expect(show(Floor.run("fn lambda(x) is x").evalExpr("[lambda, x => x, lambda].unique()"))).toBe("[lambda, <fn lambda>]");
  });
  it("are told apart by the actor they were written in, if they use it", () => {
    const src = (body: string) => `actor P() {\n  pub on go() { @c <- got(x => ${body}) }\n}\nactor C() {\n  state fs is []\n  pub state n is 0\n  pub on got(f) { fs := (fs ++ [f]).unique(), n := len(fs) }\n  pub on count() { n := len(fs) }\n}\nspawn @a is P()\nspawn @b is P()\nspawn @c is C()\nat 1 { @a <- go(), @b <- go() }\nat 4 { @c <- count() }`;
    expect(rows(src("[x, self]"), "C.n(_, n)")).toEqual(["2"]);
    expect(rows(src("x"), "C.n(_, n)")).toEqual(["1"]);
  });
});

describe("a function's name in a query", () => {
  const facts = "fact strategy(copy), strategy(sly), n(1)\n";
  it("is that function", () => {
    expect(rows(`${facts}rule ok(1) if strategy(copy)\nrule ok(2) if strategy(sq)\nrule ok(3) if not strategy(sq)\nrule ok(4) if f in [copy], f = copy\nrule ok(5) if f in [copy], f != sly`, "ok(n)")).toEqual(["1", "3", "4", "5"]);
    expect(Floor.run(FNS + facts).query("strategy(sq)").rows).toEqual([]);
    expect(Floor.run(FNS + facts).query("strategy(sly)").rows).toHaveLength(1);
  });
  it("is it inside a pattern too, as a constant is its value", () => {
    expect(rows("fact p([copy, 1]), p([sly, 2]), q(Some(sly))\nrule ok(x) if p([copy, x])\nrule ok(5) if q(Some(sly))\nrule ok(6) if q(Some(copy))", "ok(x)")).toEqual(["1", "5"]);
    expect(rows("let limit is 5\nfact p([5, 1]), p([6, 2])\nrule ok(x) if p([limit, x])\nrule in_list(x) if [limit, x] in [[5, 3], [6, 4]]", "ok(x), in_list(y)")).toEqual(["1 3"]);
  });
  it("is hidden by a parameter, a let or a match, and what a query finds is compared with those", () => {
    expect(rows(`${facts}fn has(copy) ! reads is [1 for strategy(copy)]\nrule a(len(has(sly)), len(has(sq))) if n(1)\nrule b(x) if n(1), x = (let copy is sq in len([1 for strategy(copy)]))`, "a(x, y), b(z)")).toEqual(["1 0 0"]);
  });
  it("means the function in tests, and in what they add and leave out", () => {
    const results = runTests(compile(`${FNS}${facts}rule many(len([s for strategy(s)])) if n(1)
test "a" {
  expect strategy(copy), not strategy(sq)
  expect (strategy(sq) and many(3)) given { fact strategy(sq) }
  expect (many(1) and not strategy(copy)) given { without strategy(copy) }
  expect [s for strategy(s), many(1) given { without strategy(s) }].sort() = [copy, sly]
  expect strategy(s), s = sly given { without strategy(copy) }
}`));
    expect(results.flatMap((t) => t.expects.map((e) => [e.src, e.passed]))).toEqual(results.flatMap((t) => t.expects.map((e) => [e.src, true])));
  });
  it("is in a failure as the name it has, to paste", () => {
    const [t] = runTests(compile(`${FNS}${facts}test "a" { expect forall strategy(s) { strategy(sq) given { without strategy(s) } } }`));
    expect(t.expects[0].detail).toContain("without strategy(copy)");
  });
  it("stays a variable's if it is only a name of the library's", () => {
    expect(rows("fact p(1, 2)\nrule r(first, rest) if p(first, rest)", "r(round, last)")).toEqual(["1 2"]);
    expect(rows("from unstable_random use roll\nrule r(roll) if roll in [1, 2]", "r(roll)")).toEqual(["1", "2"]);
    // a warning, where that is likely not what was meant
    const warned = (q: string) => Floor.compile(`${FNS}fact op(abs), op(sq)\nrule r(1) if ${q}`).warnings.map((w) => w.message).join();
    expect(warned("op(abs)")).toContain("'abs' is a variable here, as the library's names are in a query, so this holds for any function. To ask for that one, write f here and 'f = abs' after it");
    expect(warned("op(f), f = abs")).toBe("");
    // it still means the function where nothing binds it
    expect(rows("fact op(abs), op(sq)\nrule r(f) if op(f), f = abs", "r(f)")).toEqual(["abs"]);
  });
  it("is an error that says so where the column holds no functions", () => {
    const hint = "'sq' is a function here, so give the variable another name";
    for (const q of ["place(sq)", "place(x), not place(sq)", "[n, sq] in [[1, 2]]"]) expect(problems(`fact place("a")\nrule r(1) if ${q}`), q).toContain(hint);
  });
});

describe("across files", () => {
  const read = { "a.floor": "pub fn twice(x) is 2 * x\nfn pos(x) is x > 0\nlet low is 1\npub fact op(twice)\nfact t(pos), n(1), n(2)\npub rule r(x, y) if op(twice), op(f), y = f(4), t(g), x in [1, -1], g(x)\npub rule big(line, sq) if n(line), n(sq), line > low\npub rule least(low) if n(low)" };
  it("is one function under any name, printed without its file", () => {
    expect(rows('from "a.floor" use op, twice as two\nrule same(1) if op(two)\nfact mine(two)', "same(x), mine(f)", read).length).toBe(1);
    expect(rows('from "a.floor" use r', "r(x, y)", read)).toEqual(["1 8"]);
    expect(rows('from "a.floor" use op', "op(f)", read)).toEqual(["twice"]);
  });
  it("doesn't change what another file's variables are", () => {
    // `line` and `sq` are functions of the main file, and variables of a.floor's rule
    expect(rows('from "a.floor" use big, least\nfn line(x) is x\nlet low is 9', "big(x, y), least(z)", read)).toEqual(["2 1 1", "2 2 1"]);
  });
});

describe("in every notation", () => {
  const src = `${FNS}fact strategy(copy), p([sly, 1])
rule ok(x) if p([sly, x]), strategy(copy), not strategy(sq)
rule each(f, y) if strategy(f), y = f(2)
actor A(how) { pub relation has(f)
  pub on go(x) { insert has(sq), delete has(copy), for has(sq), has(g) { emit print(g(x)) } } }
test "a" { expect ok(1), not ok(1) given { without p([sly, _]) } }`;
  it.each(PRESETS.map((p) => [p.id, p] as const))("%s keeps it", (_, p) => {
    const to = new Syntax(p.options), ast = DEFAULT_SYNTAX.parse(src), text = to.print(ast);
    expect(samePrograms(ast, to.parse(text)), text).toBe(true);
    expect(convert(convert(src, DEFAULT_SYNTAX, to), to, DEFAULT_SYNTAX)).toBe(convert(src, DEFAULT_SYNTAX, DEFAULT_SYNTAX));
    expect(runTests(compile(text, { syntax: to })).every((t) => t.passed), text).toBe(true);
  });
  it("is a use of the function for an editor", () => {
    const main = "fn copy(x) is x\nlet top is 1\nfact strategy(copy)\nrule r(x) if strategy(copy), x = top, n(top)\nfact n(1)";
    const at = (name: string) => [...indexProgram(DEFAULT_SYNTAX.parse(main), main, DEFAULT_SYNTAX).symbols.values()].filter((s) => s.name === name).map((s) => [s.kind, s.uses.length]);
    expect(at("copy")).toEqual([["function", 3]]);
    expect(at("top")).toHaveLength(1);
  });
});

describe("WebAssembly", () => {
  const src = `${FNS}let half is x => x / 2
fn all(n) is [x => x, x => x + 1, x => x, sq, copy, abs, half, x => x + n, sq]
fn same(n, m) is [f = g for f in all(n), g in all(m)]
fn sorted(n) is all(n).sort()
fn text(n) is "{all(n)}"
fn choose(n) is if n > 1 then sq else half
fn eq(f: Fn, g: Fn) is [f] = [g]`;
  it("compares, sorts and shows functions as the interpreter does", () => {
    const prog = compile(src), wasm = new WasmFunctions(compileFunctions(prog)), fns = prog.interp.globals;
    const both = (name: string, ...args: Value[]) => {
      const want = prog.interp.call(fns.get(name)!, args), got = wasm.call(name, args, {});
      if (got !== undefined) expect(show(got), name).toBe(show(want));
      return got === undefined ? undefined : want;
    };
    expect(both("text", 3)).toBe("[<fn lambda>, <fn lambda>, <fn lambda>, sq, copy, abs, half, <fn lambda>, sq]");
    expect(both("choose", 1)).toBeDefined();
    for (const n of [1, 2]) {
      const [a, b] = [wasm.call("all", [n], {}), prog.interp.call(fns.get("all")!, [n])] as Value[][];
      expect(a.map((x) => b.map((y) => equals(x, y)))).toEqual(b.map((x) => b.map((y) => equals(x, y))));
      expect(a.map((x) => a.map((y) => compare(x, y)))).toEqual(b.map((x) => b.map((y) => compare(x, y))));
      // the module's own answers
      a.forEach((x, i) => a.forEach((y, j) => { const r = wasm.call("eq", [x, y], {}); if (r !== undefined) expect(r, `${i} ${j}`).toBe(equals(b[i], b[j])); }));
    }
    const w = wasm.call("eq", (wasm.call("all", [1], {}) as Value[]).slice(0, 2), {});
    expect(w).toBe(false);
  });
  it("runs a program with functions in its rows the same", () => {
    const program = `${src}\nfact op(sq), op(half), op(abs), op(double)\nrule r(f, y) if op(f), y = f(-4)\nrule c(choose(n)) if n in [1, 2]\nrule both(f) if op(f), c(f)`;
    const prog = compile(program), wasm = useWasm(prog), fast = new Runtime(prog), plain = new Runtime(compile(program));
    fast.run(); plain.run();
    for (const q of ["r(f, y)", "c(f)", "both(f)"]) expect(fast.query(q).rows.map((r) => r.map(show))).toEqual(plain.query(q).rows.map((r) => r.map(show)));
    expect(plain.query("both(f)").rows.map((r) => r.map(show)).flat().sort()).toEqual(["half", "sq"]);
    expect(wasm.stats.calls).toBeGreaterThan(0);
  });
});

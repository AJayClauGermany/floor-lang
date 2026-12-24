import { describe, expect, it } from "vitest";
import {
  BUILTIN_NAMES, compile, CompileErrors, DEFAULT_SYNTAX, Floor, hostContract, JS_ENV, PRELUDE, PRESETS, samePrograms, show, STD, stdNames, Syntax, useWasm, validate, CLASSIC,
} from "../src/lang/index.ts";

// Two questions about names: what a program has without asking (the prelude and the
// environment), and what a file or an actor lets others use (`pub`).

type Files = Record<string, string>;
const opts = (files: Files = {}, env?: string[]) => ({ file: "main.floor", read: (p: string) => files[p] ?? null, ...(env ? { env } : {}) });
const problems = (src: string, files: Files = {}, env?: string[]): string => {
  try { compile(src, opts(files, env)); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.describe()).join("\n"); throw e; }
  return "";
};
const shows = (src: string, files: Files = {}, env?: string[]) => Floor.run(src, opts(files, env)).shows.map((s) => s.text);
const rows = (src: string, q: string, files: Files = {}, env?: string[]) => Floor.run(src, opts(files, env)).query(q).rows.map((r) => r.map(show).join(" ")).sort();
const ROADS = "relation road(a, b)\nfact road(1, 2), road(2, 3)\n";

describe("the prelude and the environment", () => {
  it("puts every built-in function in the prelude or in exactly one library", () => {
    const placed = [...PRELUDE, ...Object.values(STD).flatMap((m) => m.builtins ?? [])];
    expect([...placed].sort()).toEqual([...BUILTIN_NAMES].sort());
    expect(new Set(placed).size).toBe(placed.length);
    expect([...PRELUDE].sort()).toEqual(["all", "and_then", "any", "contains", "count", "empty", "filter", "fold", "getOr", "len", "map", "max", "min", "or_error", "range", "show", "str", "sum"]);
  });

  it("gives a bare program only the prelude, and says where the rest is", () => {
    expect(shows("show [1, 2].map(x => x + 1).sum()", {}, [])).toEqual(["5"]);
    expect(problems("show sqrt(4)", {}, [])).toContain("It is in unstable_math. To import it: from unstable_math use sqrt");
    expect(problems(`${ROADS}show closure(road, a, b)`, {}, [])).toContain("from unstable_relations use closure");
    expect(shows("fn sqrt(x) is x\nshow sqrt(4)", {}, [])).toEqual(["4"]);
  });

  it("imports built-in functions, under other names too", () => {
    expect(shows("from unstable_math use sqrt as root, ceil as floor\nshow [root(9), floor(1.2)]\nshow [4, 9].map(root)", {}, [])).toEqual(["[3, 2]", "[2, 3]"]);
    expect(problems(`from unstable_math use sqrt as root\nshow root("a")\nfn f() is root(1, 2)`, {}, [])).toMatch(/2:11: root expects a number[^]*3:\d+: root takes 1 argument/);
  });

  it("compiles to WebAssembly what an import gives another builtin's name", () => {
    const prog = compile("from unstable_math use ceil as floor\nfn f(x: Number) is floor(x)\nshow f(1.5)");
    useWasm(prog);
    expect(show(prog.interp.call(prog.interp.globals.get("f") as never, [1.5]))).toBe("2");
  });

  it("imports relations, which bring what they need and no more names", () => {
    const src = `from unstable_relations use closure, transitive as chained\n${ROADS}fact road(1, 3)\nrule ok(1) if chained(road)\nshow closure(road, a, b)`;
    expect(rows(src, "closure(road, a, b)", {}, [])).toEqual(["1 2", "1 3", "2 3"]);
    expect(rows(src, "ok(x)", {}, [])).toEqual(["1"]);
    expect(problems(`${src}\nshow transitivity_gap(road, a, b, c)`, {}, [])).toContain("Unknown function or relation 'transitivity_gap'. It is in unstable_relations");
    expect(() => rows(src, "chained(road)", {}, [])).not.toThrow();
    expect(() => rows(src, "closure(ok, a, b)", {}, [])).toThrow("The program never uses closure(ok)");
    expect(problems(`${src}\nshow transitive(road)`, {}, [])).toContain("It is in unstable_relations");
  });

  it("says where a missing relation is when it takes, or is, another's argument", () => {
    const reach = `${ROADS}rule reach(r, x, y) if r(x, y)\n`;
    expect(problems(`${reach}rule q(a, b) if closure(reach(road), a, b)`, {}, [])).toBe("4:17: Unknown relation 'closure'. It is in unstable_relations. To import it: from unstable_relations use closure");
    expect(problems(`${reach}rule q(a, b) if reach(inverse(road), a, b)`, {}, [])).toContain("there is no relation 'inverse'. It is in unstable_relations");
    expect(problems(`${reach}rule q(a, b) if reach(inverse, a, b)`, {}, [])).toContain("there is no relation 'inverse'. It is in unstable_relations");
  });

  it("changes nothing when a program imports what it already has, or imports it twice", () => {
    const body = `${ROADS}show [sqrt(4), first([1])]\nshow closure(road, a, b)`;
    const imports = "from unstable_math use sqrt\nfrom unstable_lists use first, first\nfrom unstable_relations use closure\nfrom unstable_relations use closure\n";
    expect(shows(imports + body)).toEqual(shows(body));
    expect(rows(imports + body, "closure(road, a, b)")).toEqual(rows(body, "closure(road, a, b)"));
    expect(shows(imports + body, {}, [])).toEqual(shows(body));
  });

  it("holds for every file, each with its own imports", () => {
    const lib = "pub fn big(xs) is xs.sort().last()";
    const main = `from "lib.floor" use big\nfrom unstable_lists use sort\nshow big([1])`;
    expect(shows(main, { "lib.floor": lib })).toEqual(["Some(1)"]);
    expect(problems(main, { "lib.floor": lib }, [])).toMatch(/To import it: from unstable_lists use sort[^]*To import it: from unstable_lists use last/);
    expect(shows(main, { "lib.floor": `from unstable_lists use sort, last\n${lib}` }, [])).toEqual(["Some(1)"]);
  });

  it("can have any library in it, which the program's own names come before", () => {
    const env = ["unstable_random", "unstable_math"];
    expect(shows(`show [roll(1, "a"), floor(1.5)]`, {}, env)).toEqual(["[1, 1]"]);
    expect(shows(`fn roll(a, b) is "mine"\nshow [roll(6, "a"), chance(1, 2)]`, {}, env)).toEqual([`["mine", true]`]);
    expect(rows("rule r(roll) if roll in [1, 2]", "r(x)", {}, env)).toEqual(["1", "2"]);
    expect(shows(`from "a.floor" use f\nshow f(1)`, { "a.floor": "pub fn f(x) is roll(1, x)" }, env)).toEqual(["1"]);
    expect(problems("show 1", {}, ["unstable_nope"])).toContain("'unstable_nope', which is not a library");
    expect(JS_ENV).not.toContain("unstable_random");
  });

  it("is the same when a test runs the program again without a scene", () => {
    const src = `from unstable_math use sqrt as root
actor A() { pub relation p(x)  pub on go(x) { insert p(root(x)) } }
spawn @a is A()
at 1 { @a <- go(4) }
at 2 { @a <- go(9) }
test "t" { expect A.p(_, 2)
 expect not A.p(_, 2) given { without at 1 }
 expect A.p(_, 3) given { without at 1 } }`;
    expect(Floor.test(src, opts({}, [])).map((t) => t.passed)).toEqual([true]);
  });

  it("says that a prelude name needs no import", () => {
    expect(problems("from unstable_lists use map")).toContain("'map' is in the prelude");
  });
});

describe("what a file makes public", () => {
  it("is what it marks, however a relation or function is defined", () => {
    const file = "relation a(x)\npub fact a(1)\nrule b(x) if a(x)\npub rule b(2) if a(1)\npub fn c(0) is 1\nfn c(n) is n\npub relation d = a\nfn e(x) is x\nrule f(x) if a(x)";
    expect(rows(`from "m.floor" use a, b, c, d\nrule all(x) if a(x)\nrule all(x) if b(x)\nrule all(c(0) + 9) if d(1)`, "all(x)", { "m.floor": file })).toEqual(["1", "10", "2"]);
    expect(problems(`from "m.floor" use e, f`, { "m.floor": file })).toBe(
      "1:20: 'e' is private to m.floor. To let other files import it, write 'pub' before its definition there.\n1:23: 'f' is private to m.floor. To let other files import it, write 'pub' before its definition there.");
    expect(problems(`from "m.floor" use zzzz`, { "m.floor": "fn e(x) is x" })).toContain("It makes nothing public");
  });

  it("says the word the file's own syntax has for it", () => {
    expect(problems(`from "m.floor" use e`, { "m.floor": "---\nsyntax: javascript\n---\nfunction e(x) = x" })).toContain("write 'public' before");
  });

  it("can be no particular actor, tick or check", () => {
    for (const d of ["spawn @a is A()", `at 1 { emit x() }`, `never "no" if p(1)`, "show 1", "show p(x)"]) expect(problems(`pub ${d}`)).toContain("There is nothing here to import");
  });

  it("is what a library's stdNames lists", () => {
    expect(stdNames("unstable_math")).toContain("sqrt");
    expect(stdNames("unstable_relations")).toContain("closure");
  });

  it("is what a host can call", () => {
    const c = hostContract(compile("pub fn f(x: Number) is g(x)\nfn g(x: Number) is x\nactor A() { pub on go() { self <- step() }  on step() { } }\nactor B() { on step() { } }\nspawn @a is A()"));
    expect(c.functions.map((f) => f.name)).toEqual(["f"]);
    expect(c.inputs).toMatchObject([{ actor: "a", messages: [{ name: "go" }] }]);
    expect(c.inputs.length).toBe(1);
  });
});

describe("what an actor makes public", () => {
  const BOX = `interface Fillable { fill(n) }
actor Box(size, pub label) : Fillable {
  state inside is 0
  pub state seen is 0
  on fill(n) { inside := inside + n, self <- tally() }
  on tally() { seen := inside }
  pub on ask(other) { other <- tally() }
}
spawn @a is Box(3, "A")
spawn @b is Box(4, "B")
`;
  it("is its pub parameters and state: rules can't read the rest", () => {
    expect(rows(`${BOX}rule r(l, n) if Box.label(b, l), Box.seen(b, n)`, "r(l, n)")).toEqual(['"A" 0', '"B" 0']);
    expect(problems(`${BOX}rule r(n) if Box.inside(b, n)`)).toContain("'inside' is private to Box: only the actor itself can read it. To let rules and queries read it, write pub before it: pub state inside");
    expect(problems(`${BOX}rule r(n) if Box.size(b, n)`)).toContain("actor Box(pub size)");
    const rt = Floor.run(BOX);
    expect(() => rt.query("Box.inside(b, n)")).toThrow("'inside' is private to Box");
    expect(rt.prog.rels.has("Box.inside")).toBe(false);
  });

  it("is its pub messages, and those of its interfaces", () => {
    const rt = Floor.run(`${BOX}at 1 { @a <- fill(2) }`);
    expect(rt.query("Box.seen(@a, n)").rows).toEqual([[2]]); // a private message, to itself
    rt.send("@a", "tally", []);
    expect(rt.step().messages[0]).toMatchObject({ status: "refused", error: "Box.tally is private: only @a itself can send it. To let others, write 'pub' before its handler" });
    rt.send("@a", "ask", [rt.evalExpr("@b")]);
    rt.step();
    expect(rt.step().messages[0]).toMatchObject({ from: "@a", status: "refused" }); // another actor of its class is still another
    rt.send("@a", "ask", [rt.evalExpr("@a")]);
    rt.step();
    expect(rt.step().messages[0]).toMatchObject({ from: "@a", status: "handled" });
  });

  it("warns when a message will certainly be refused", () => {
    expect(compile(`${BOX}at 1 { @a <- tally() }`).warnings.map((w) => w.message).join()).toContain("Box.tally is private");
    expect(compile(BOX).warnings).toEqual([]);
  });

  it("can keep a function in private state, but not a public one that reads facts", () => {
    const src = (pub: string) => `fact p(1)\nactor A() { ${pub}state f is 0\n on keep() { f := (y => len([x for p(x)])), emit made(f(0)) }\n pub on go() { self <- keep() } }\nspawn @a is A()\nat 1 { @a <- go() }`;
    expect(Floor.run(src("")).history.flatMap((r) => r.errors)).toEqual([]);
    expect(Floor.run(src("pub ")).history.flatMap((r) => r.errors.map((e) => e.message)).join()).toContain("Leave out 'pub'");
  });

  it("needs one clause of a handler to say so", () => {
    const rt = Floor.run(`actor A() { on go(1) { emit one() }\n pub on go(n) { emit many() } }\nspawn @a is A()\nat 1 { @a <- go(1) }`);
    expect(rt.history[1].effects.map((e) => e.name)).toEqual(["one"]);
  });

  it("no longer has a word for private, and says so", () => {
    expect(problems("actor A() { private state x is 1 }")).toContain("private unless it says 'pub', so leave out 'private'");
  });
});

describe("pub in every syntax", () => {
  const SRC = `pub fn pub(pub) is pub + 1
pub relation r(x)
pub rule q(x, y) if r(x), r(y)
pub relation again = r
pub fact r(1)
pub rule r(x) if x = 2
pub type T is A | B(n: Number)
pub record P(x: Number)
pub interface I { go(n) }
fact pub(1)
pub actor C(pub a: Number, b, pub) : I {
  pub state n: Number is 0
  state public is 1
  pub on go(n) { emit x(n) }
  on stop() { n := 1 }
  pub on step() { n := n + 1 }
}
`.replace("fact pub(1)\n", "");
  it.each(PRESETS.map((p) => [p.id, p] as const))("is written and read back in %s", (_, p) => {
    const ast = DEFAULT_SYNTAX.parse(SRC);
    expect(ast.decls.every((d) => d.pub)).toBe(true);
    for (const sigils of p.options.lisp ? ["current"] as const : ["current", "minimal", "explicit"] as const) {
      const s = new Syntax({ ...p.options, sigils });
      expect(samePrograms(s.parse(s.print(ast)), ast), s.print(ast)).toBe(true);
    }
  });

  it("makes a difference to what a program is", () => {
    expect(samePrograms(DEFAULT_SYNTAX.parse("pub fn f(x) is x"), DEFAULT_SYNTAX.parse("fn f(x) is x"))).toBe(false);
  });

  it("can be spelled another way, but not like another declaration", () => {
    const words = (w: object) => validate({ ...CLASSIC, words: { ...CLASSIC.words, ...w } });
    expect(words({ pub: "export" })).toEqual([]);
    expect(words({ pub: "fn" }).length).toBeGreaterThan(0);
    expect(words({ pub: "use" }).length).toBeGreaterThan(0);
  });
});

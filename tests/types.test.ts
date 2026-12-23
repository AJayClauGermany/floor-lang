import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { columnTypes, compile, CompileErrors, Floor } from "../src/lang/index.ts";

// Type inference reports only errors that will certainly happen. These tests are
// written in the default syntax.

const errors = (src: string): string[] => {
  try {
    compile(src);
    return [];
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message);
    throw e;
  }
};
const warnings = (src: string) => compile(src).warnings.map((w) => w.message);

const story = `
actor Character(pub name) {
  pub state place = "village"
  pub relation knows(secret)
  pub on go(to) { place := to }
  pub on learn(secret) { insert knows(secret) }
}
spawn @ana = Character("Ana")
spawn @ben = Character("Ben")
relation born(who, year)
fact born("Ada", 1950)
at 1 { @ana <- learn("x") }
`;

describe("certain errors", () => {
  it("finds joins that can never match", () => {
    expect(errors(story + `rule told(n, s) if Character.name(c, n), Character.knows(n, s)`)).toEqual([
      "This query can never match: 'n' holds strings (from column 'name' of Character.name), but column 'character' of Character.knows holds Character actors",
    ]);
    expect(errors(story + `show born(p, "1950")`)).toEqual([
      `This query can never match: column 'year' of born holds numbers, never "1950"`,
    ]);
    // the same join on the right column is fine
    expect(errors(story + `rule told(n, s) if Character.name(c, n), Character.knows(c, s)`)).toEqual([]);
  });

  it("finds operators applied to the wrong kinds of value", () => {
    expect(errors(story + `rule adult(p) if born(p, y), y >= "18"`)).toEqual(["Can't compare number with string"]);
    expect(errors(story + `rule r(x) if born(p, y), x = y - p`)).toEqual(["'-' needs numbers, not number and string"]);
    expect(errors(`show sqrt("x")`)).toEqual(["sqrt expects a number but got string"]);
    expect(errors(`show if 1 then 2 else 3`)).toEqual(["if needs true or false but got number"]);
    expect(errors(`show [x for x in 5]`)).toEqual(["'in' needs a list but got number"]);
    expect(errors(`show {a: 1}.b`)).toEqual(["These records never have a field 'b' (they have a)"]);
    expect(errors(`fn g(a, b) = a + b\nshow g(1)`)).toEqual(["g takes 2 arguments but got 1"]);
    expect(errors(`fn f(x) = x\nshow f.y`)).toEqual(["Can't read field 'y' of function"]);
  });

  it("follows types through functions, records, options and actor state", () => {
    expect(errors(`fn mk(n) = {n: n, label: "x"}\nshow mk(1).label - 1`)).toEqual(["'-' needs numbers, not string and number"]);
    expect(errors(`show getOr(first([1, 2]), 0) ++ "a"`)).toEqual(["'++' joins two strings or two lists, not number and string"]);
    expect(errors(story + `rule named(c) if Character.name(c, n), n > 3`)).toEqual(["Can't compare string with number"]);
  });

  it("never complains about values it can't be sure of", () => {
    // a column holding numbers and strings
    expect(errors(`fact v(1)\nfact v("a")\nrule small(x) if v(x), x < 3`)).toEqual([]);
    // message arguments can come from the host, so they could be anything
    expect(errors(`actor A() { pub relation got(x)  pub on put(x) { insert got(x) } }
rule big(x) if A.got(_, x), x > 1`)).toEqual([]);
    // a relation nothing ever fills: the code never runs, so nothing is reported
    expect(errors(`relation r(x)\nrule s(y) if r(x), y = x - "a"`)).toEqual([]);
    // sum of a list of strings is fine when the list is empty
    expect(errors(`fact w("a")\nshow 1\nrule t(n) if n = sum([x for w(x)])`)).toEqual([]);
    // the lambda is never called on an empty list
    expect(errors(`show map([], 5)`)).toEqual([]);
  });

  it("terminates on recursive data and recursive rules", () => {
    const p = compile(`
      fn nest(n) = if n == 0 then [] else [nest(n - 1)]
      show nest(3)
      fact edge(1, 2)
      rule path(a, [a, b]) if edge(a, b)
      rule path(a, [a, ...p]) if edge(a, b), path(b, p)
    `);
    expect(columnTypes(p, "path")).toEqual(["Number", "[Number]"]);
  });
});

describe("recursive declared types", () => {
  const tree = "type Tree = Leaf | Node(l: Tree, r: Tree)\n";
  const list = "type L = Nil | Cons(h: Number, t: L)\n";

  it("a part of a value fits the declaration of the whole", () => {
    expect(errors(tree + "fn mirror(t: Tree): Tree = match t { Leaf => Leaf, Node(l, r) => Node(mirror(r), mirror(l)) }")).toEqual([]);
    expect(errors(tree + "fn mirror(t) = match t { Leaf => Leaf, Node(l, r) => Node(mirror(r), mirror(l)) }")).toEqual([]);
    expect(errors(list + "fn up(l: L): L = match l { Nil => Nil, Cons(h, t) => Cons(h + 1, up(t)) }\nfn sum(l: L): Number = match l { Nil => 0, Cons(h, t) => h + sum(t) }")).toEqual([]);
    expect(Floor.start(list + "fn up(l: L): L = match l { Nil => Nil, Cons(h, t) => Cons(h + 1, up(t)) }\nfn sum(l: L): Number = match l { Nil => 0, Cons(h, t) => h + sum(t) }\nshow sum(up(Cons(1, Cons(2, Nil))))").shows.map((s) => s.text)).toEqual(["5"]);
  });

  it("still finds what doesn't fit, once", () => {
    expect(errors(tree + "fn bad(t: Tree): Tree = Node(t, 3)")).toEqual(["Field 'r' of Node is declared Tree, but 3 is Number"]);
    expect(errors(list + "fn wrong(l: L): L = Cons(\"x\", l)")).toEqual(["Field 'h' of Cons is declared Number, but \"x\" is String"]);
  });

  it("stays precise however deep a pattern goes", () => {
    const deep = "match l { Cons(_, Cons(_, Cons(_, Cons(_, Cons(_, Cons(h, _)))))) => h";
    expect(errors(list + `fn ok(l: L): Number = ${deep} + 1, _ => 0 }`)).toEqual([]);
    expect(errors(list + `fn bad(l: L) = ${deep} ++ "x", _ => "" }`)).toEqual(["'++' joins two strings or two lists, not number and string"]);
  });
});

describe("warnings", () => {
  it("finds matches that miss a case", () => {
    expect(warnings(`type Ev = Storm | Calm\nfn f(e) = match e { Storm => 1 }`)).toEqual(["This match doesn't handle Calm"]);
    expect(warnings(`type Ev = Storm | Calm\nfn f(e) = match e { Storm => 1, Calm => 2 }`)).toEqual([]);
    expect(warnings(`type Ev = Storm | Calm\nfn f(o) = match o { Some(Storm) => 1, None => 0 }`)).toEqual(["This match doesn't handle Some(Calm)"]);
    expect(warnings(`fn f(xs) = match xs { [] => 0, [x] => 1 }`)).toEqual(["This match doesn't handle [_, _, ..._]"]);
    expect(warnings(`fn f(xs) = match xs { [] => 0, [x, ...r] => 1 }`)).toEqual([]);
    expect(warnings(`fn f(b) = match b { true => 0 }`)).toEqual(["This match doesn't handle false"]);
    expect(warnings(`fn f(n) = match n { 0 => "zero", 1 => "one" }`)).toEqual(["This match doesn't handle every value: add an arm for _"]);
    // a guarded arm might not apply, so it doesn't count
    expect(warnings(`fn f(n) = match n { x if x > 0 => 1 }`)).toEqual(["This match doesn't handle every value: add an arm for _"]);
  });

  it("finds messages nobody handles", () => {
    expect(warnings(story + `at 2 { @ben <- lern("x") }`)).toEqual(["Character has no handler for 'lern'. Did you mean 'learn'?"]);
    expect(warnings(story + `at 2 { @ben <- learn("x", 2) }`)).toEqual(["Character.learn takes 1 argument but this sends 2"]);
    // an actor of unknown class might understand it
    expect(warnings(story + `at 2 { @zed <- lern("x") }`)).toEqual([]);
  });

  it("are not errors: the program still runs", () => {
    const rt = Floor.run(story + `at 2 { @ben <- lern("x") }`);
    expect(rt.history[2].messages.map((m) => m.status)).toEqual(["not understood"]);
  });
});

describe("inferred types", () => {
  it("are known for every relation column", () => {
    const p = compile(story + `rule told(c, s) if Character.knows(c, s)`);
    expect(columnTypes(p, "born")).toEqual(["String", "Number"]);
    expect(columnTypes(p, "Character.knows")).toEqual(["Character", "Any"]);
    // go(to) can be sent anything by the host
    expect(columnTypes(p, "Character.place")).toEqual(["Character", "Any"]);
    expect(columnTypes(p, "Character.name")).toEqual(["Character", "String"]);
    expect(columnTypes(p, "now")).toEqual(["Number"]);
  });

  it("raise no errors in the examples", () => {
    const dir = new URL("../examples/", import.meta.url);
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".floor"))) {
      const p = compile(readFileSync(new URL(f, dir), "utf8"));
      for (const r of p.rels.keys()) expect(columnTypes(p, r).length).toBe(p.rels.get(r)!.arity);
    }
  });
});

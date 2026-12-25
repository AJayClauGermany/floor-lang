import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLASSIC, compile, CompileErrors, convert, DEFAULT_SYNTAX, Floor, formatWhy, hostContract, PRESETS, resolvePath, Runtime, samePrograms, show, STD, stdNames, Syntax, useWasm, validate, type Value,
} from "../src/lang/index.ts";

type Files = Record<string, string>;
/** Options that read imports from `files`, for a program called main.floor. */
const from = (files: Files) => ({ file: "main.floor", read: (p: string) => files[p] ?? null });
const run = (src: string, files: Files = {}) => Floor.run(src, from({ "main.floor": src, ...files }));
const shows = (src: string, files: Files = {}) => run(src, files).shows.map((s) => s.text);
const rows = (src: string, q: string, files: Files = {}) => run(src, files).query(q).rows.map((r) => r.map(show).join(" ")).sort();
const problems = (src: string, files: Files = {}): string => {
  try { compile(src, from({ "main.floor": src, ...files })); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.describe()).join("\n"); throw e; }
  return "";
};

const DICE = `fn side(seed) is 3
pub fn roll(seed) is side(seed) + 1
fn first(xs) is "dice's own"
pub fn lucky(xs) is first(xs)
pub fn ends(xs) is [last(xs), len(xs)]`;

describe("a constant that holds a function", () => {
  const files = { "big.floor": `pub let big is x => x > 2\nlet small is x => x < 2\npub fn odd(x) is small(x)\nfact r(1), r(5)\npub rule q(x) if r(x), big(x)\npub rule n(x) if r(x), not big(x)` };
  it("is called in the file that has it, and in the one that imports it", () => {
    expect(rows("from \"big.floor\" use q", "q(x)", files)).toEqual(["5"]);
    expect(rows("from \"big.floor\" use n", "n(x)", files)).toEqual(["1"]);
    expect(rows("from \"big.floor\" use big as large\nfact p(1), p(3)", "p(x), large(x)", files)).toEqual(["3"]);
    expect(shows("from \"big.floor\" use odd, big\nshow odd(1)\nshow big(1)", files)).toEqual(["true", "false"]);
  });
  it("is hidden by a parameter of the same name, as a function is", () => {
    for (const f of ["let f is x => x > 2", "fn f(x) is x > 2"]) expect(shows(`${f}\nfn use(f, x) is [y for y in [x], f(y)]\nshow use(y => y < 2, 1)`)).toEqual(["[1]"]);
    const files = { "a.floor": "let f is x => x > 2\npub fn use(f, x) is [y for y in [x], f(y)]" };
    expect(shows("from \"a.floor\" use use\nshow use(y => y < 2, 1)", files)).toEqual(["[1]"]);
  });
});

describe("import syntax", () => {
  const SRC = `from unstable_random use roll, shuffle as mix
from "lib/dice.floor" use Throw, Player as Thrower
`;
  it("reads both orders in every syntax, and prints the one chosen", () => {
    const ast = DEFAULT_SYNTAX.parse(SRC);
    expect(ast.decls[0]).toMatchObject({ k: "import", from: "unstable_random", lib: true, items: [{ name: "roll" }, { name: "shuffle", as: "mix" }] });
    expect(ast.decls[1]).toMatchObject({ k: "import", from: "lib/dice.floor", items: [{ name: "Throw" }, { name: "Player", as: "Thrower" }] });
    expect(DEFAULT_SYNTAX.print(ast)).toBe(SRC);
    for (const p of PRESETS) {
      const printed = [new Syntax(p.options), ...(p.options.lisp ? [] : [new Syntax({ ...p.options, imports: "from" }), new Syntax({ ...p.options, imports: "names" })])];
      const texts = printed.map((s) => s.print(ast));
      for (const s of printed) for (const t of texts) expect(samePrograms(s.parse(t), ast), `${p.id}: ${t}`).toBe(true);
    }
  });

  it("looks like the language a preset is named after", () => {
    const as = (id: string) => convert(SRC, DEFAULT_SYNTAX, new Syntax(PRESETS.find((p) => p.id === id)!.options)).split("\n")[1];
    expect(as("python")).toBe('from "lib/dice.floor" import Throw, Player as Thrower');
    expect(as("javascript")).toBe('import Throw, Player as Thrower from "lib/dice.floor"');
    expect(as("lisp")).toBe('(use "lib/dice.floor" Throw (as Player Thrower))');
  });

  it("leaves from and use free as names", () => {
    expect(shows(`relation route(from, to)
fact route(1, 2)
fn use(from) is from + 1
rule back(from, to) if route(to, from)
show use(1)
show back(from, to)`)).toEqual(["2"]);
    expect(rows(`relation use(x)\nrelation from(x)\nfact use(1)\nrule from(use) if use(use)`, "from(x)")).toEqual(["1"]);
  });

  it.each(PRESETS.map((p) => [p.id, p] as const))("reads from and use as names in %s too", (_, p) => {
    const ast = DEFAULT_SYNTAX.parse(`relation route(from, to)
relation from(x)
fact route(1, 2), A.use(@a, 1), from(2)
fn import(from) is from + 1
fn fr(use) is use + 1
rule back(from, use) if route(use, from), not A.use(_, from), from(from)
rule us(use) if A.use(_, use)
relation also = use
relation use_of(from, use) = route(use, from)
actor A(from) { state use is from
 pub relation use(x)
 pub on from(use) { self <- use(from), let from is use, insert use(from) } }
when A.use(_, from) { @a <- from(from) }
spawn @a is A(1)
never "{from}" if A.use(_, from), from(from)
show A.use(_, from)`);
    for (const sigils of p.options.lisp ? ["current"] as const : ["current", "explicit"] as const) {
      const s = new Syntax({ ...p.options, sigils });
      if (s.clashes(ast).length) { expect(s.clashes(ast)).toEqual(["import"]); continue; }
      expect(samePrograms(s.parse(s.print(ast)), ast), s.print(ast)).toBe(true);
    }
  });

  it("can spell both words another way, but not like each other or another declaration", () => {
    const words = (w: object) => validate({ ...CLASSIC, words: { ...CLASSIC.words, ...w } });
    expect(words({ use: "import" })).toEqual([]);
    expect(words({ use: "from" }).length).toBeGreaterThan(0);
    expect(words({ use: "spawn" }).length).toBeGreaterThan(0);
    expect(words({ from: "" }).length).toBeGreaterThan(0);
  });

  it("says what is wrong", () => {
    expect(problems(`from "a.floor" roll`)).toContain("Expected 'use' and the names to import");
    expect(problems(`use roll, x`)).toContain("Expected 'from'");
    expect(problems(`from "a.floor" use @ana`)).toContain("Import its class and spawn one here");
    expect(problems(`from "a.floor" use roll as Roll`)).toContain("must both start with a capital");
    expect(problems(`from "a{1}.floor" use roll`)).toContain("plain string");
    expect(problems(`from "a.floor" use`)).toContain("the name of a definition to import");
  });
});

describe("importing from files", () => {
  it("brings the names listed, under the names given, with what they need", () => {
    expect(shows(`from "dice.floor" use roll, ends as edges\nshow [roll(1), edges([1, 2])]`, { "dice.floor": DICE })).toEqual(["[4, [Some(2), 2]]"]);
  });

  it("brings nothing else into the program's names, and says where it is", () => {
    expect(problems(`from "dice.floor" use roll\nshow side(1)`, { "dice.floor": DICE })).toContain(`'side' is private to dice.floor. To let other files import it, write 'pub' before its definition there`);
    const prog = compile(`from "dice.floor" use roll`, from({ "dice.floor": DICE }));
    expect(prog.fns.sort()).toEqual(["dice/side", "roll"]);
  });

  it("keeps the meaning of names inside a file, whatever the program calls its own", () => {
    const main = `from "dice.floor" use roll, lucky, ends
fn side(x) is 100
fn last(xs) is "main's"
fn len(xs) is "main's"
show [roll(1), lucky([1]), ends([1]), side(1), last([1])]`;
    expect(shows(main, { "dice.floor": DICE })).toEqual([`[4, "dice's own", [Some(1), 1], 100, "main's"]`]);
  });

  it("does not confuse local names with definitions", () => {
    const file = `pub fn n(x) is 1000
pub fn item(x) is 1000
pub relation has(item: Number, n: Number)
pub fact has(1, 10), has(2, 20)
pub fn f(n) is [n, n + 1].map(item => item * n)
pub fn g(x) is let n = x + 1 in match [n] { [item] => item + n, _ => 0 }
pub rule big(thing, m) if has(thing, m), m > 10
pub rule sums(s) if s = sum([m for has(thing, m)])
pub rule either(thing) if has(thing, 10) or has(thing, 20)
pub fn h(x) is n(x) + item(x)
pub actor Box(item) {
  state n is 0
  pub on add(x) { n := n + x + item, emit out(n) }
}`;
    const main = `from "m.floor" use f, g, h, big, sums, either, Box\nfn thing(x) is 5\nlet m is 3\nshow [f(2), g(1), h(0)]\nspawn @b is Box(5)\nat 1 { @b <- add(1) }\nat 2 { @b <- add(1) }`;
    const rt = run(main, { "m.floor": file });
    expect(rt.shows[0].text).toBe("[[4, 6], 4, 2000]");
    const q = (s: string) => rt.query(s).rows.map((r) => r.map(show).join(" ")).sort();
    expect(q("big(a, b)")).toEqual(["2 20"]);
    expect(q("sums(a)")).toEqual(["30"]);
    expect(q("either(a)")).toEqual(["1", "2"]);
    expect(rt.history.flatMap((r) => r.effects.map((e) => show(e.args[0])))).toEqual(["6", "12"]);
  });

  it("imports types with their constructors, interfaces and actor classes", () => {
    const file = `pub type Mood is Calm | Angry(at: Critter)
pub record Note(text: String)
pub interface Critter { poke(n) }
pub actor Cat(name: String) : Critter {
  pub state mood: Mood is Calm
  pub on poke(n) { mood := Angry(self), emit note(Note("ow {n}").text) }
}`;
    const main = `from "zoo.floor" use Mood, Note as Memo, Cat as Pet, Critter
fn calm(m: Mood) is match m { Calm => true, Angry(_) => false }
show [calm(Calm), Memo("x").text]
spawn @tom is Pet("Tom")
rule critter(c) if Critter(c)
rule cross(c) if Pet.mood(c, Angry(c))
at 1 { @tom <- poke(2) }`;
    const rt = run(main, { "zoo.floor": file });
    expect(rt.shows[0].text).toBe('[true, "x"]');
    expect(rt.query("cross(c)").rows.length).toBe(1);
    expect(rt.query("critter(c)").rows.length).toBe(1);
    expect(rt.history.flatMap((r) => r.effects.map((e) => e.args[0]))).toEqual(["ow 2"]);
  });

  it("keeps constructors of types it didn't list private, shown by their own name", () => {
    const file = `pub type Face is Heads | Tails\npub fn flip(x) is if x then Heads else Tails\npub fn heads(f) is f = Heads`;
    const main = `from "coin.floor" use flip, heads\ntype Side is Heads | Edge\nshow [flip(true), heads(flip(true)), flip(true) = Heads]`;
    expect(shows(main, { "coin.floor": file })).toEqual(["[Heads, true, false]"]);
    expect(problems(`from "coin.floor" use Heads`, { "coin.floor": file })).toContain(`Heads is a constructor of Face. Import the type, and its constructors come with it: from "coin.floor" use Face`);
    expect(problems(`from "coin.floor" use Face\ntype Side is Heads | Edge`, { "coin.floor": file })).toContain("has a constructor Heads, but so does this file's type 'Side'");
  });

  it("is one relation wherever it is imported: facts, rules and inserts add to it", () => {
    const files = {
      "map.floor": `pub relation road(a: String, b: String)\npub fact road("A", "B")\npub rule route(a, b) if road(a, b)\npub rule route(a, c) if route(a, b), road(b, c)`,
      "more.floor": `from "map.floor" use road\npub fact road("B", "C")\npub fn unrelated(x) is x`,
    };
    const main = `from "map.floor" use road, route as way\nfrom "more.floor" use unrelated\nfact road("C", "D")\nrule way(a, a) if road(a, _)\nat 1 { insert road("D", "E") }`;
    expect(rows(main, `way("A", x)`, files)).toEqual(['"A"', '"B"', '"C"', '"D"', '"E"'].map((x) => x));
  });

  it("brings facts that share a declaration with others, but only the ones asked for", () => {
    const prog = compile(`from "a.floor" use p`, from({ "a.floor": "pub fact p(1), q(2), p(3)" }));
    expect(prog.facts.map((f) => [f.rel, f.tuple[0]])).toEqual([["p", 1], ["p", 3]]);
  });

  it("links aliases, keyed relations, lookups and relation parameters", () => {
    const file = `pub relation price(item: String key, p: Number)
pub fact price("pie", 3)
pub fn cost(i) ! reads is price[i]
pub relation edge(a, b)
pub fact edge(1, 2), edge(2, 3)
pub relation link = edge
pub relation back(b, a) = edge(a, b)
pub rule reach(r: Relation, x, y) if r(x, y)
pub rule reach(r, x, z) if reach(r, x, y), r(y, z)
pub rule far(edge, y) if reach(link, edge, y)
pub rule closed(a, b) if closure(edge, a, b)`;
    const main = `from "g.floor" use price, reach, back, far, closed
rule closure(x) if own(x)
fact own(1), own(2)
relation next(a, b)
fact next(7, 8), next(8, 9)
rule chain(a, b) if reach(next, a, b)`;
    const rt = run(main, { "g.floor": file });
    const q = (s: string) => rt.query(s).rows.map((r) => r.map(show).join(" ")).sort();
    expect(q("chain(7, b)")).toEqual(["8", "9"]);
    expect(q("far(1, y)")).toEqual(["2", "3"]);
    expect(q("closed(1, y)")).toEqual(["2", "3"]);
    expect(q("closure(x)")).toEqual(["1", "2"]);
    expect(q("back(3, a)")).toEqual(["2"]);
    expect(show(rt.query('p = price["pie"]').rows[0][0] as Value)).toBe("Some(3)");
  });

  it("follows imports of imports, circles and files in folders", () => {
    const files = {
      "lib/a.floor": `from "b.floor" use odd\nfrom "../top.floor" use base\npub fn even(n) is if n = base() then true else odd(n - 1)`,
      "lib/b.floor": `from "./a.floor" use even\npub fn odd(n) is if n = 0 then false else even(n - 1)`,
      "top.floor": `from "main.floor" use zero\npub fn base() is zero()`,
    };
    const main = `from "./lib/a.floor" use even\nfrom "lib/b.floor" use odd\npub fn zero() is 0\nshow [even(10), odd(7), even(3)]`;
    expect(shows(main, files)).toEqual(["[true, true, false]"]);
    expect([resolvePath("./x.floor", "a/b.floor"), resolvePath("../x.floor", "a/b.floor"), resolvePath("../x.floor", "/a/b.floor"), resolvePath("../x.floor")])
      .toEqual(["a/x.floor", "x.floor", "/x.floor", "../x.floor"]);
  });

  it("gives two files with the same name different private names", () => {
    const files = { "a/u.floor": "pub fn h(x) is 1\npub fn f(x) is h(x)", "b/u.floor": "pub fn h(x) is 2\npub fn g(x) is h(x)" };
    expect(shows(`from "a/u.floor" use f\nfrom "b/u.floor" use g\nshow [f(0), g(0)]`, files)).toEqual(["[1, 2]"]);
  });

  it("reads each file in its own syntax", () => {
    const python = convert(DICE, DEFAULT_SYNTAX, new Syntax(PRESETS.find((p) => p.id === "python")!.options), { frontMatter: true });
    expect(python).toContain("syntax: python");
    expect(shows(`from "dice.floor" use roll\nshow roll(1)`, { "dice.floor": python })).toEqual(["4"]);
  });

  it("runs only the program: an import never brings actors, ticks, reactions, checks or tests", () => {
    const file = `pub fn f(x) is x\npub actor A() { pub on go() { emit print("no") } }\nspawn @a is A()\nat 1 { @a <- go() }\nshow 1\npub relation p(x)\npub fact p(1)\nnever "no" if p(1)\nwhen p(x) { emit print("no") }\nshow p(x)\ntest "t" { expect p(2) }`;
    const rt = run(`from "a.floor" use f, A, p`, { "a.floor": file });
    expect(rt.shows).toEqual([]);
    expect(rt.history.flatMap((r) => [...r.effects, ...r.violations])).toEqual([]);
    expect([rt.prog.checks.length, rt.prog.whens.length, rt.prog.watches.length, rt.prog.tests.length, rt.prog.spawns.length]).toEqual([0, 0, 0, 0, 0]);
  });

  it("leaves a program without imports as it is", () => {
    const prog = compile("fact p(1)", from({}));
    expect(prog.source.decls.length).toBe(1);
    expect(prog.ast).toBe(prog.source);
  });
});

describe("problems with imports", () => {
  const files = { "dice.floor": DICE, "via.floor": `from "dice.floor" use roll\npub fn twice(x) is roll(x) * 2`, "cast.floor": `pub actor A(n) {}\nspawn @ana is A(1)\npub relation likes(a, b)\npub fact likes(@ana, 1)\npub fn f(x) is x` };
  it.each([
    [`from "nope.floor" use x`, "1:1: There is no file nope.floor"],
    [`from "dice" use roll`, `Did you mean "dice.floor"?`],
    [`from random use roll`, "Did you mean unstable_random?"],
    [`from "unstable_random" use roll`, "A library's name has no quotes: from unstable_random use roll"],
    [`from dice use roll`, `A file's name goes in quotes: from "dice.floor" use roll`],
    [`from "dice.floor" use rol`, "dice.floor doesn't define 'rol'. Did you mean 'roll'?"],
    [`from "dice.floor" use zzzzzz`, "What it makes public is roll, lucky, ends."],
    [`from "via.floor" use roll`, "'roll' isn't defined in via.floor, which imports it itself. Import it from dice.floor"],
    [`from "dice.floor" use roll\nfn roll(x) is x`, `2:1: 'roll' is imported from dice.floor on line 1, so it can't be defined here too. Import it under another name: from "dice.floor" use roll as other_roll`],
    [`from "dice.floor" use roll\nfact roll(1)`, "can't be defined here too"],
    [`from "dice.floor" use roll, lucky as roll`, "'roll' is imported twice, as different things (the other is on line 1)"],
    [`from "dice.floor" use roll\nfrom "dice.floor" use ends as roll`, "Give one of them another name"],
    [`from "dice.floor" use roll, roll as r`, "already imported, as 'roll'"],
    [`from "main.floor" use f\nfn f(x) is x`, "A file can't import from itself"],
    [`from "cast.floor" use likes`, "cast.floor:4:16: This mentions @ana, a particular actor"],
    [`from "cast.floor" use ana`, "'ana' is a particular actor"],
  ])("%s", (src, message) => expect(problems(src, files)).toContain(message));

  it("needs a way to read files, except for libraries", () => {
    expect(() => compile(`from "a.floor" use f`)).toThrow("started without a way to read other files");
    expect(Floor.run(`from unstable_random use roll\nshow roll(1, 1)`).shows[0].text).toBe("1");
  });

  it("places an error in the file it is in, in that file's words", () => {
    const bad = { "bad.floor": "pub fn f(x) is helper(x)\npub fn helper(x) is 1 * \"a\"\n" };
    const main = `from "bad.floor" use f\nshow 1`;
    expect(problems(main, bad)).toMatch(/^bad\.floor:2:\d+: /);
    expect(problems(main, bad)).not.toContain("bad/");
    expect(problems(`from "syn.floor" use f`, { "syn.floor": "\npub fn f(x is 1" })).toMatch(/^syn\.floor:2:/);
    // the same place in two files is two errors
    expect(problems(`from "one.floor" use f\nfrom "two.floor" use g`, { "one.floor": `pub fn f(x) is 1 * "a"`, "two.floor": `pub fn g(x) is 1 * "a"` }).split("\n").length).toBe(2);
  });

  it("names a file in explanations", () => {
    const rt = run(`from "m.floor" use r`, { "m.floor": "pub fact p(1)\npub rule r(x) if p(x)" });
    expect(rt.why("r(1)").map((w) => formatWhy(w)).join("\n")).toContain("by the rule at line 2 of m.floor");
  });

  it("says where a library's name is when a program uses it without importing it", () => {
    expect(problems("show roll(6, 1)")).toContain("It is in unstable_random. To import it: from unstable_random use roll");
    expect(problems("rule r(x) if x = roll(6, 1), chance(1, y)")).toContain("To import it: from unstable_random use");
  });
});

describe("unstable_random", () => {
  const R = "from unstable_random use uniform, chance, between, roll, pick, shuffle\n";

  it("marks every library that may change, and is only there when imported", () => {
    for (const name of Object.keys(STD)) expect(name).toMatch(/^unstable_/);
    expect(stdNames("unstable_random").sort()).toEqual(["between", "chance", "pick", "roll", "shuffle", "uniform"]);
    expect(shows("fn roll(x) is x\nshow roll(1)")).toEqual(["1"]);
  });

  it("gives the same answers for the same seeds, on every machine", () => {
    // these are part of what programs mean: a change here changes every program that uses them
    expect(shows(`${R}show uniform(1)\nshow [roll(6, "a"), roll(6, "b"), roll(20, [1, "x"])]\nshow [1, 2, 3, 4, 5].shuffle("s")\nshow pick(["a", "b", "c"], 9)\nshow [between(-3, 3, k) for k in range(0, 8)]\nshow [chance(0.5, [k]) for k in [1, 2, 3]]`))
      .toMatchInlineSnapshot(`
        [
          "0.516",
          "[2, 4, 16]",
          "[3, 4, 2, 5, 1]",
          "Some("a")",
          "[-2, -1, 3, 1, 3, -2, 3, 1]",
          "[false, false, true]",
        ]
      `);
  });

  it("stays in range, evenly", () => {
    const rt = run(`${R}fn rolls(n) is range(0, n).map(i => roll(6, [i, "t"]))
rule count_of(k, c) if k in range(-1, 9), c = rolls(12000).filter(r => r = k).len()
rule rate(p, r) if p in [0, 0.25, 1], r = range(0, 8000).filter(i => chance(p, i)).len() / 8000
rule mean(m) if m = range(0, 8000).map(i => uniform(i)).avg()`);
    for (const [k, c] of rt.query("count_of(k, c)").rows as [number, number][]) {
      if (k < 1 || k > 6) expect(c).toBe(0); else expect(Math.abs(c - 2000)).toBeLessThan(200);
    }
    const rate = Object.fromEntries(rt.query("rate(p, r)").rows as [number, number][]);
    expect(rate[0]).toBe(0);
    expect(rate[1]).toBe(1);
    expect(Math.abs(rate[0.25] - 0.25)).toBeLessThan(0.02);
    expect(Math.abs((rt.query("mean(m)").rows[0][0] as number) - 0.5)).toBeLessThan(0.02);
  });

  it("shuffles without losing or adding anything, and picks from what is there", () => {
    expect(shows(`${R}show [1, 1, 2, 2, 3].shuffle(4).sort()\nshow shuffle([], 1)\nshow pick([], 1)\nshow unique(range(0, 200).map(i => [1, 2, 3].shuffle(i))).len()`))
      .toEqual(["[1, 1, 2, 2, 3]", "[]", "None", "6"]);
  });

  it("does not tie one function's draws to another's", () => {
    const [same] = shows(`${R}show range(0, 1000).filter(i => (roll(2, i) = 1) = (between(1, 2, i) = 1)).len()`);
    expect(Math.abs(Number(same) - 500)).toBeLessThan(80);
  });

  it("works in rules, and doesn't depend on order", () => {
    const src = (order: string) => `${R}rule wet(d) if d in ${order}, chance(0.5, ["rain", d])`;
    expect(rows(src("range(0, 20)"), "wet(d)")).toEqual(rows(src("range(0, 20).reverse()"), "wet(d)"));
  });

  it("takes any value as a seed but a function, whatever its file was called", () => {
    const file = `${R}pub type Coin is | Penny\npub fn toss(x) is roll(1000000, Penny)`;
    expect(shows(`from "a.floor" use toss\nshow toss(1)`, { "a.floor": file })).toEqual(shows(`from "b.floor" use toss, Coin\nshow toss(1)`, { "b.floor": file }));
    expect(shows(`${R}show roll(6, [1, x => x])`)[0]).toContain("A seed can't be or hold a function");
  });
});

describe("the examples and tools", () => {
  const root = new URL("../", import.meta.url).pathname;
  const cli = (...args: string[]) => {
    try { return execFileSync("node", ["--experimental-transform-types", "--no-warnings", "src/cli.ts", ...args], { cwd: root, encoding: "utf8", stdio: "pipe" }); }
    catch (e) { return String((e as { stderr: string }).stderr); }
  };

  it("runs the three-file game from any folder, and each file by itself", () => {
    const out = cli("examples/14-imports/main.floor");
    expect(out).toContain("print: Ana throws");
    expect(out).toContain('name="Cy"');
    expect(out).not.toContain("Tester");
    expect(cli("examples/14-imports/players.floor")).toContain("Tester throws");
  });

  // one process each: starting the command line takes about a second on a slow machine
  it.each([
    [["examples/14-imports/main.floor", "--env", "none"], 'name="Cy" n=31'],
    [["examples/11-relations.floor", "--env", "none"], "To import it: from unstable_relations use"],
    [["--env", "unstable_relations,unstable_lists,unstable_math", "examples/11-relations.floor"], "show "],
    [["examples/14-imports/main.floor", "--env", "nope"], "which is not a library"],
  ])("runs with the libraries --env names in scope: %j", (args, out) => {
    expect(cli(...args)).toContain(out);
  });

  it("gives the same answers whether the libraries a program uses are in scope or imported", () => {
    const outcome = (file: string, env?: string[]) => {
      const rt = Floor.run(readFileSync(`${root}examples/${file}`, "utf8"), {
        file, env, read: (p) => { try { return readFileSync(`${root}examples/${p}`, "utf8"); } catch { return null; } },
      });
      return [rt.shows.map((s) => s.text), rt.history.map((r) => r.effects.map((e) => e.args)), rt.prog.watches.map((w) => rt.watchRows(w).rows)];
    };
    expect(outcome("14-imports/main.floor", [])).toEqual(outcome("14-imports/main.floor"));
    expect(outcome("11-relations.floor", ["unstable_relations", "unstable_lists", "unstable_math"])).toEqual(outcome("11-relations.floor"));
  });

  it.each(PRESETS.map((p) => [p.id, p] as const))("plays the same game written in %s", (_, p) => {
    const read = (f: string) => readFileSync(`${root}examples/14-imports/${f}`, "utf8");
    const seen = (src: string, files: Files, syntax?: Syntax) => {
      const rt = Floor.run(src, { ...from(files), syntax });
      return [rt.shows.map((s) => s.text), rt.history.map((r) => r.effects.map((e) => e.args)), rt.prog.watches.map((w) => rt.watchRows(w).rows)];
    };
    const original = seen(read("main.floor"), { "dice.floor": read("dice.floor"), "players.floor": read("players.floor") });
    for (const sigils of p.options.lisp ? ["current"] as const : ["current", "explicit"] as const) {
      const s = new Syntax({ ...p.options, sigils });
      const as = (f: string) => convert(read(f), DEFAULT_SYNTAX, s);
      expect(seen(as("main.floor"), { "dice.floor": as("dice.floor"), "players.floor": as("players.floor") }, s)).toEqual(original);
    }
  });

  it("prints a file's own path with its errors", () => {
    expect(cli("tests/fixtures/broken-import.floor")).toMatch(/^tests\/fixtures\/broken\.floor:2:\d+: /);
  });

  it("offers a host what the program itself makes public, not what it imports", () => {
    const c = hostContract(compile(`from "dice.floor" use roll\npub fn twice(x) is roll(x) * 2\nfn own(x) is x`, from({ "dice.floor": DICE })));
    expect(c.functions.map((f) => f.name)).toEqual(["twice"]);
  });

  it("does the same with functions compiled to WebAssembly", () => {
    const src = readFileSync(`${root}examples/13-random.floor`, "utf8");
    const prog = compile(src);
    const plain = Floor.run(src).history.map((r) => r.effects.map((e) => e.args));
    useWasm(prog);
    const rt = new Runtime(prog);
    rt.run();
    expect(rt.history.map((r) => r.effects.map((e) => e.args))).toEqual(plain);
  });
});

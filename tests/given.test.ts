import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, convert, DEFAULT_SYNTAX, Floor, FloorError, PRESETS, Runtime, runTests, samePrograms, show, Syntax, type TestOptions, type Value } from "../src/lang/index.ts";
import { worldsOf } from "../src/lang/semantics/worlds.ts";
import { indexProgram } from "../src/tools/symbols.ts";

// `q given { … }`: a test's query asked in another world, one for each value of the names in the
// setup (docs/try-many.md). The page's own tests run with the other docs (tools.test.ts). Here
// their answers are found another way, and the rest of what the reference says is checked.

const root = new URL("..", import.meta.url);
const text = (path: string) => readFileSync(new URL(path, root), "utf8");
const page = text("docs/try-many.md"), flat = page.replace(/\s+/g, " ");
/** The program under a heading of the page. */
const program = (heading: string) => /```floor\n([\s\S]*?)```/.exec(page.slice(page.indexOf(`### ${heading}`)))![1];

interface Asked { cases: string; setup: string; query: string }
interface Tried { setup: string; values: Value[]; answers: Value[][] }
/** The slow way: the values are written into the setup as text, and each world is compiled and run by itself. */
function tryMany(source: string, { cases, setup, query }: Asked): Tried[] {
  const here = new Runtime(compile(source));
  here.run();
  const { cols, rows } = here.query(cases);
  return rows.map((values) => {
    const known = new Map(cols.map((c, i) => [c, show(values[i])]));
    // texts are left as they are, so that a name isn't found in a scene's title
    const now = setup.replace(/"(?:[^"\\]|\\.)*"|[a-z_]\w*/g, (w) => known.get(w) ?? w);
    const prog = compile(`${source}\ntest "%world" {\n${now}\nexpect true\n}`);
    const rt = new Runtime(prog.world(worldsOf(prog.source).find((w) => w.test.name === "%world")!));
    rt.run();
    if (rt.stopped !== undefined) throw new Error(rt.stopped);
    return { setup: now, values, answers: rt.query(query).rows };
  });
}
/** The same for a setup and query that the page has too. */
const ask = (src: string, asked: Asked) => {
  expect(flat).toContain(`${asked.query} given { ${asked.setup.replace(/\s+/g, " ")} }`);
  return tryMany(src, asked);
};
const works = (tried: Tried[]) => tried.filter((t) => t.answers.length).map((t) => t.values.map(show).join(" "));

describe("the page's answers, one world at a time", () => {
  it("finds the clue that isn't needed", () => {
    const tried = tryMany(program("Puzzle"), { cases: "clue(r, c, v)", setup: "without clue(r, c, v)", query: "answers(n)" });
    expect(tried).toHaveLength(6);
    expect(tried.filter(({ answers: [[n]] }) => !((n as number) > 1)).map((t) => t.setup)).toEqual(["without clue(0, 1, 2)"]);
  });

  it("finds the scenes that get the secret to Dov", () => {
    const tried = ask(text("examples/05-story.floor"), {
      cases: 'Character(who), to in ["village", "harbour", "lighthouse"]',
      setup: 'at "Ben comes to help" { who <- go(to) }', query: "knows(@dov, _)",
    });
    expect(tried).toHaveLength(12);
    expect(works(tried).sort()).toEqual(['@ana "harbour"', '@ben "lighthouse"', '@cara "harbour"', '@cara "village"', '@dov "lighthouse"']);
  });

  it("plays the tournament with the match there is, and gets the totals that the rules get", () => {
    const src = program("Dilemma"), setup = "spawn @a is Player(s)  spawn @b is Player(t)";
    const totals = new Map<string, number>();
    for (const { values: [s], answers: [[n]] } of ask(src, { cases: "strategy(s), strategy(t)", setup, query: "Player.score(@a, n)" })) {
      totals.set(show(s), (totals.get(show(s)) ?? 0) + (n as number));
    }
    expect(Object.fromEntries(totals)).toEqual({ copy: 95, grudge: 86, sly: 66, mean: 52 });
    const rules = /```floor\n([\s\S]*?)```/.exec(text("docs/experiments.md").split("### A tournament")[1])![1];
    expect(new Map(Floor.run(rules).query("total(s, n)").rows.map(([s, n]) => [show(s), n]))).toEqual(totals);
  });

  it("finds the voters who would do better with another ballot", () => {
    const tried = ask(program("Elections"), {
      cases: 'ballot(voter, honest), other in orders(["Ash", "Bea", "Cy"])',
      setup: "without ballot(voter, _)  fact ballot(voter, other)", query: "elected(would_win)",
    });
    expect(tried).toHaveLength(42);
    const better = tried.filter(({ values: [, honest], answers: [[w]] }) => (honest as string[]).indexOf(w as string) < (honest as string[]).indexOf("Bea"));
    expect([...new Set(better.map((t) => t.values[0]))]).toEqual([6, 7]);
  });

  it.each([[20, 8], [25, 31], [30, 61]])("counts the games that a tank with %i armour wins", (armour, wins) => {
    const tried = ask(program("Game"), { cases: `s in range(0, 100), armour = ${armour}`, setup: 'spawn @tank is Unit("red", 10, armour)  fact seed(s)', query: 'won("red")' });
    expect([tried.length, works(tried).length]).toEqual([100, wins]);
  });
});

const BASE = `fact clue(1), clue(2), clue(3)
rule total(n) if n = sum([x for clue(x)])
relation item(name: String key, cents: Number)
fact item("tea", 1), item("rum", 2)
actor Buffer(size) {
  pub state items is []
  pub on write(x) if len(items) < size { items := items ++ [x] }
}
spawn @log is Buffer(9)
at "One" { @log <- write("tea") }
at "Two" { @log <- write("soup") }
never "too big" if total(n), n > 100
rule bad(1 / 0) if clue(13)
`;
const results = (expectation: string, opts: TestOptions = {}) => Floor.test(`${BASE}test "t" {\n${expectation}\n}`, opts)[0].expects;
/** What one expectation says: "" if it passes. */
const fails = (query: string, opts?: TestOptions) => { const [e] = results(`expect ${query}`, opts); return e.passed ? "" : e.detail; };
const errors = (query: string) => {
  try { results(`expect ${query}`); } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n");
    if (e instanceof FloorError) return e.message;
    throw e;
  }
  return "";
};

describe("a query in another world", () => {
  it.each([
    "total(4) given { without clue(2) }",
    "not clue(2) given { without clue(2) }",
    "clue(2), not clue(2) given { without clue(2) }",
    "(total(4) and clue(3)) given { without clue(2) }",
    'Buffer.items(@log, ["x"]) at "One" given { at "One" { @log <- write("x") } }',
    'Buffer.items(@log, ["x"]) at 1 given { at "One" { @log <- write("x") } }',
    'Buffer.items(@log, [_]) at t given { without "One" }, t = 2',
    "always total(4) given { without clue(2) }",
    'eventually Buffer.items(@log, ["soup"]) given { without "One" }',
    'Buffer.items(@log, ["tea", "soup", "x"]) given { at "Three" { @log <- write("x") } }',
  ])("%s", (q) => expect(fails(q)).toBe(""));

  it("is on top of the test's own setup, and changes nothing else", () => {
    const es = results("without clue(1)\nexpect total(3) given { without clue(2) }\nexpect total(5)\nexpect total(9) given { fact clue(4) }");
    expect(es.map((e) => [e.passed, e.without])).toEqual([[true, ["clue(1)"]], [true, ["clue(1)"]], [true, ["clue(1)"]]]);
  });

  it("belongs to the one part before it", () => {
    expect(fails("clue(x), total(n) given { without clue(x) }, x = 2, n = 4")).toBe("");
    expect(fails("clue(x), x = 2, clue(x) given { without clue(2) }")).toMatch(/doesn't hold in that world/);
    // `at` covers what is before it, and `given` only the last of those
    expect(fails('Buffer.items(@log, ["tea"]), Buffer.items(@log, []) at 1 given { without "One" }')).toBe("");
  });

  it("is a word only before its braces, after a part of a test's query", () => {
    expect(Floor.test('relation given(x)\nfact given(1)\ntest "a" { expect given(1) }')[0].passed).toBe(true);
  });
});

describe("a world for each value", () => {
  it.each([
    "clue(x), total(n) given { without clue(x) }, n = 6 - x",
    "forall clue(x) { total(6 - x) given { without clue(x) } }",
    "[n for clue(x), total(n) given { without clue(x) }] = [5, 4, 3]",
    "len([x for clue(x), total(n) given { without clue(x) }, n > 3]) = 2",
    "clue(x), total(n) given { without clue(x)  fact clue(x * 10) }, n = 33",
    'n in [1, 2], Buffer.items(@b, xs) given { spawn @b is Buffer(n)  at "One" { @b <- write(1), @b <- write(2) } }, len(xs) = 2',
    'clue(x), Buffer.items(@log, [y, _]) given { at "One" { @log <- write([1, 2].map(z => z + x)) } }, y = [2, 3]',
    // a name inside the setup that is its own
    'clue(x), Buffer.items(@log, [y, _]) given { at "One" { @log <- write([1, 2].map(x => x + 6)) } }, y = [7, 8]',
    // two worlds, the second for what was found in the first
    "clue(x), total(n) given { without clue(x) }, total(m) given { fact clue(n) }, x = 2, m = 6 + 4",
    // a list in a list
    "[[x, len([y for clue(y), total(n) given { without clue(x) }, n > 3])] for clue(x)] = [[1, 3], [2, 3], [3, 0]]",
  ])("%s", (q) => expect(fails(q)).toBe(""));

  it("keeps the order and the repeats of a list, like any comprehension", () => {
    const q = (cond: string) => `[t for t in ["b", "a", "b"]${cond}] = ["b", "a", "b"]`;
    expect(fails(q(""))).toBe("");
    expect(fails(q(', Buffer.items(@log, [t, "soup"]) given { at "One" { @log <- write(t) } }'))).toBe("");
  });

  it("compares a list, and never takes it to be what it is compared with", () => {
    expect(fails("[n for clue(x), total(n) given { without clue(x) }] = [1, 2]")).toBe("the list is [5, 4, 3]");
    expect(fails("[1, 2] = [n for clue(x), total(n) given { without clue(x) }]")).toBe("the list is [5, 4, 3]");
    expect(fails("xs = [n for clue(x), total(n) given { without clue(x) }], xs = [1, 2]")).not.toBe("");
    expect(fails("[x for clue(x) at 0] = [1]")).toBe("the list is [1, 2, 3]");
  });

  it("checks keys in every world", () => {
    expect(fails("item(i, c), item(i, n) given { without item(i, _)  fact item(i, c + 1) }, n = c + 1")).toBe("");
    expect(fails("item(i, c), item(i, _) given { fact item(i, c + 1) }")).toMatch(/given \{ fact item\("rum", 2 \+ 1\) \} can't be answered: .*key/);
  });

  it("says which case it fails for, and how to replay it", () => {
    const why = fails("forall clue(x) { total(n) given { without clue(x) }, n > 3 }");
    expect(why).toBe("it isn't so for x = 3: total(n) given { without clue(3) }");
    expect(fails(`${why.split(": ")[1]}, n = 3`)).toBe("");
    expect(fails("clue(x), total(99) given { without clue(x) }")).toBe("it holds in none of the 3 worlds");
    expect(fails("clue(y), not (clue(x) and x > 9), total(5) given { without clue(y) }")).toBe("");
  });

  it("doesn't take a world that breaks for a no", () => {
    expect(fails("[x for x in [12, 13], total(_) given { fact clue(x) }] = [12]")).toMatch(/^total\(_\) given \{ fact clue\(13\) \} can't be answered: .*Division by zero/);
    expect(fails("x in [13], not total(99) given { fact clue(x) }")).toMatch(/can't be answered/);
  });

  it("counts the worlds of a test before it tries any, and equal ones once", () => {
    const q = "a in range(0, 20), b in range(0, 100), total(_) given { fact clue(a), clue(b) }";
    expect(fails(q)).toBe("This test asks about 2,000 worlds, and it may ask about 1,000. None of these were tried");
    expect(fails("clue(x), total(_) given { without clue(x) }", { worldLimit: 2 })).toMatch(/about 3 worlds, and it may ask about 2/);
    expect(fails("clue(x), clue(y), total(_) given { without clue(x) }", { worldLimit: 3 })).toBe("");
    // each test has its own
    const two = `test "a" { expect clue(x), total(_) given { without clue(x) } }\ntest "b" { expect clue(x), total(_) given { fact clue(x + 1) } }`;
    expect(runTests(compile(BASE + two), { worldLimit: 3 }).map((t) => t.passed)).toEqual([true, true]);
    const both = 'test "a" { expect clue(x), total(_) given { without clue(x) }  expect clue(x), total(_) given { fact clue(x + 1) } }';
    expect(runTests(compile(BASE + both), { worldLimit: 3 })[0].expects.map((e) => e.passed)).toEqual([true, false]);
  });
});

describe("what is wrong with it", () => {
  it.each([
    ["total(n) given { without clue(y) }", /gives 'y' a value.*Write '_'/],
    ["total(n) given { fact clue(y) }", /'y'/],
    ["clue(x) at t given { fact clue(t) }", /Unknown name 't'.*a name needs a value from the rest of the query/],
    ["total(6) given { }", /says nothing/],
    ["total(6) given { without clue(9) }", /no fact like this one/],
    ["total(6) given { without at 9 }", /no 'at 9' block/],
    ["total(6) given { rule clue(4) if true }", /goes at the top|test/],
    ["total(6) given { expect clue(1) }", /What to expect there goes before it/],
    ["total(6) given { without clue(1) } given { without clue(2) }", /Put both setups in one/],
    ["total(6) given { without clue(1) } at 2", /Say when before 'given'/],
    ["not (total(6) given { without clue(1) })", /right after that part/],
    ["always clue(x), total(6) given { without clue(1) }", /has to be about the whole query/],
    ["clue(x), (y => [z for clue(z) at y])(1) = [1]", /can't use 'y'/],
  ])("%s", (q, why) => expect(errors(q)).toMatch(why));

  it("is an error outside a test", () => {
    for (const src of ["rule q(n) if total(n) given { without clue(1) }", "show total(n) given { without clue(1) }"]) expect(() => compile(BASE + src)).toThrow(/outside a test/);
  });

  it("says how to write a 'without' with braces, and still reads one in an older file", () => {
    const old = `${BASE}test "t" {\n  without clue(1) {\n    expect total(5)\n    without clue(2) { expect total(3) }\n  }\n}`;
    expect(() => compile(old)).toThrow(/expect q given \{ without … \}/);
    const pinned = `---\nsyntax: 3\n---\n${old}`;
    expect(Floor.test(pinned)[0].expects.map((e) => e.passed)).toEqual([true, true]);
    const now = convert(pinned, DEFAULT_SYNTAX, DEFAULT_SYNTAX);
    expect(now).toContain("expect total(5) given { without clue(1) }");
    expect(now).toMatch(/expect total\(3\) given \{ without clue\(1\)\s+without clue\(2\) \}/);
    expect(Floor.test(now)[0].passed).toBe(true);
  });
});

describe("writing it", () => {
  const SRC = `${BASE}test "all" {
  expect total(4) given { without clue(2) }
  expect (total(4) and clue(3)) given { without clue(2) }
  expect clue(x), total(n) at "Two" given { without clue(x)  fact clue(x * 10) }, n = 33
  expect forall clue(x) { total(6 - x) given { without clue(x) } }
  expect [n for clue(x), total(n) at 1 given { without clue(x) }] = [5, 4, 3]
  expect always total(4) given { without clue(2) }
  expect Buffer.items(@b, [_, _]) given {
    // a buffer that is large enough
    spawn @b is Buffer(5)
    at "One" { @b <- write("a very long first line"), @b <- write("a very long second line") }
  }
}`;
  it("prints and reads back in every notation", () => {
    const core = DEFAULT_SYNTAX.parse(SRC);
    expect(DEFAULT_SYNTAX.print(core)).toContain("// a buffer that is large enough");
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      const out = syn.print(core), back = syn.parse(out);
      expect(samePrograms(core, back), p.id).toBe(true);
      expect(syn.print(back), p.id).toBe(out);
      expect(Floor.test(out, { syntax: syn })[0].passed, p.id).toBe(true);
    }
  });

  it("knows which name in the braces is the query's", () => {
    const src = 'fact clue(1)\ntest "t" {\n  expect clue(which), clue(n) given { without clue(which)  fact clue(which + 1) }\n}\n';
    const index = indexProgram(DEFAULT_SYNTAX.parse(src), src, DEFAULT_SYNTAX);
    expect(index.at(src.lastIndexOf("which"))!.symbol.uses).toHaveLength(3);
  });
});

describe("what was rejected", () => {
  const SRC = `rule big(n) if A.n(_, n), n > 3
actor A() { pub state n is 0  pub on add(x) { n := n + x }  pub on split(x) { n := n / x } }
spawn @a is A()
at 1 { @a <- add(5) }
at 2 { @a <- add(1) }
at 3 { @a <- split(0) }
never "{n} is too much" if big(n)
`;
  const passes = (q: string) => Floor.test(`${SRC}test "t" { expect ${q} }`)[0].expects[0].passed;
  it("can be seen at the tick it happened, and nothing else of it can", () => {
    expect(passes('rejected("5 is too much") at 1')).toBe(true);
    expect(passes("not big(_) at t")).toBe(true);
    expect(passes("not received(@a, add(5)) at t")).toBe(true);
    expect(passes("not rejected(_) at 2")).toBe(true);
    expect(passes("always not rejected(_)")).toBe(false);
    expect(passes("[t for rejected(_) at t] = [1]")).toBe(true);
    expect(passes("x in range(0, 9), rejected(_) at 2 given { at 2 { @a <- add(x) } }, x = 4")).toBe(true);
  });

  it("is there for a question from outside", () => {
    const rt = Floor.run(SRC);
    expect(rt.query("rejected(m)", 1).rows).toEqual([["5 is too much"]]);
  });

  it("isn't there for the program, unless it has one of its own", () => {
    expect(() => compile(`${SRC}rule oh(m) if rejected(m)`)).toThrow(/never happened/);
    expect(Floor.test('fact rejected("x")\nrule oh(m) if rejected(m)\ntest "t" { expect oh("x") }')[0].passed).toBe(true);
  });
});

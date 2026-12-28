// Questions from outside that a test could ask as well: `q at t` and `q given { … }`.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { Floor, formatWhy, formatWhyNot, PRESETS, show, Syntax, convert, DEFAULT_SYNTAX, whereAsked, type AskOptions, type Runtime } from "../src/lang/index.ts";

const SRC = `
relation bonus(n)
fact bonus(5), open(1)
actor Till() {
  pub state n is 0
  pub on add(k) { n := n + k  emit print("n {n}") }
  pub on more() { self <- add(100) }
}
spawn @t is Till()
rule rich(x) if Till.n(@t, x), bonus(b), x > b
rule was(x) if prev Till.n(@t, x)
at 1 { @t <- add(1) }
at 2 { @t <- add(2) }
fn many() ! reads is len([b for bonus(b)])
fn twice(x) is x * 2
test "a test of its own" { expect Till.n(@t, 3) }
`;
const text = (rt: Runtime, q: string, opts?: AskOptions) => {
  const a = rt.ask(q, opts);
  return a.value !== undefined ? show(a.value) : a.cols.length ? a.rows.map((r) => a.cols.map((c, i) => `${c}=${show(r[i])}`).join(" ")).join("; ") || "none" : String(a.rows.length > 0);
};
const fails = (rt: Runtime, q: string) => { try { return `gave ${text(rt, q)}`; } catch (e) { return (e as Error).message; } };

describe("asking", () => {
  const rt = Floor.run(SRC);
  it.each([
    // as before: a query, an expression, a function called with a name for its result
    ["Till.n(@t, x)", "x=3"], ["open(1)", "true"], ["open(2)", "false"], ["1 + 2", "3"], ["twice(4)", "8"], ["twice(4, y)", "y=8"], ["many()", "1"], ["open(x), x > 1", "none"],
    // when
    ["Till.n(@t, x) at 1", "x=1"], ["Till.n(@t, x) at t", "x=0 t=0; x=1 t=1; x=3 t=2"], ["Till.n(@t, x) at t, x > 0, t < 2", "x=1 t=1"], ["open(1) at 9", "false"],
    ["forall Till.n(@t, x) at t { x = 0 or received(@t, _) at t }", "true"],
    // in which world
    ["Till.n(@t, x) given { without at 1 }", "x=2"], ["Till.n(@t, x) at 1 given { without at 1 }", "x=0"], ["Till.n(@t, x) given { at 5 { @t <- add(10) } }", "x=13"],
    ["rich(_) given { without bonus(5)  fact bonus(1) }", "true"], ["rich(_)", "false"],
    // one for each value the rest of the question gives
    ["b in [1, 2, 3], rich(x) given { without bonus(_)  fact bonus(b) }", "b=1 x=3; b=2 x=3"],
    ["[b for b in range(0, 6), rich(_) given { without bonus(5)  fact bonus(b) }]", "[0, 1, 2]"],
    // what an expression is there
    ["many() given { fact bonus(6) }", "2"], ["many() at 1 given { fact bonus(6) }", "2"], ["many() + 1 given { fact bonus(6) }", "3"],
    ["len([x for bonus(x)]) at t given { fact bonus(7) }", "t=0 value=2; t=1 value=2; t=2 value=2"],
  ])("%s", (q, is) => expect(text(rt, q)).toBe(is));

  it("says where, and how many worlds it took", () => {
    expect(rt.ask("Till.n(@t, x)", { tick: 1 })).toMatchObject({ rows: [[1]], tick: 1, worlds: 0 });
    expect(whereAsked(rt.ask("Till.n(@t, x)"))).toBe("at tick 2");
    expect(whereAsked(rt.ask("Till.n(@t, x) at t"))).toBe("in the whole run");
    expect(whereAsked(rt.ask("Till.n(@t, x) given { without at 2 }"))).toBe("in another world, which ended at tick 1");
    expect(whereAsked(rt.ask("b in [1, 2], rich(_) given { fact bonus(b) }"))).toBe("at tick 2, and in 2 other worlds");
    // what has no 'given' is about the tick it is asked at
    expect(text(rt, "Till.n(@t, x), Till.n(@t, y) given { without at 1 }", { tick: 1 })).toBe("x=1 y=2");
  });

  it("means what it does in a test", () => {
    for (const q of ["was(1) given { without at 1 }", "was(0) given { without at 2 }", "forall b in [1, 2] { rich(_) given { without bonus(5)  fact bonus(b) } }"]) {
      const [t] = Floor.test(`${SRC.replace(/^test.*$/m, "")}test "it" { expect ${q} }`);
      expect(text(rt, q), q).toBe(String(t.passed));
    }
  });

  it("changes nothing in the run, and nothing leaves the other world", () => {
    const out: string[] = [];
    const rt = Floor.start(SRC, { effects: { print: ([m]) => out.push(m as string) } });
    rt.run();
    expect(text(rt, "Till.n(@t, x) given { at 5 { @t <- add(10) } }")).toBe("x=13");
    expect(out).toEqual(["n 1", "n 3"]);
    expect([rt.tick, text(rt, "Till.n(@t, x)")]).toEqual([2, "x=3"]);
  });
});

describe("the other world gets the same input", () => {
  it("messages, statements and ticks with nothing in them, at the same ticks", () => {
    const rt = Floor.run(SRC);
    rt.send("@t", "add", [4]);
    rt.step();
    rt.perform("@t <- more()");
    rt.run();
    rt.step();
    expect(text(rt, "Till.n(@t, x)")).toBe("x=107");
    expect(rt.ask("Till.n(@t, x) given { without at 1 }")).toMatchObject({ rows: [[106]], ended: rt.tick });
    expect(text(rt, "Till.n(@t, x) at t given { without at 1 }")).toBe("x=0 t=0; x=0 t=1; x=2 t=2; x=6 t=3; x=6 t=4; x=106 t=5; x=106 t=6");
    expect(text(rt, "received(@t, m) at 3 given { without at 1 }")).toBe("m=add(4)");
  });
  it("goes as far as a run that isn't done", () => {
    const rt = Floor.start(SRC);
    rt.step();
    expect(rt.ask("Till.n(@t, x) given { fact bonus(0) }")).toMatchObject({ rows: [[1]], ended: 1 });
  });
  it("before the first tick too, and not what was refused", () => {
    const rt = Floor.start(SRC);
    rt.send("@t", "add", [50]);
    expect(() => rt.perform("insert open(2)")).toThrow();
    rt.run();
    expect(text(rt, "Till.n(@t, x) given { without at 1 }")).toBe("x=52");
  });
});

describe("why, in another world or at a tick", () => {
  const rt = Floor.run(SRC);
  it("explains what holds there, and what doesn't", () => {
    expect(rt.why("rich(_) given { fact bonus(1) }").map((w) => formatWhy(w)).join()).toMatch(/rich\(3\) .* by the rule at line 10, with b = 1, x = 3[^]*bonus\(1\) .* a fact \(given in the question\)/);
    expect(formatWhyNot(rt.whyNot("rich(_) given { without bonus(5) }"))).toMatch(/No bonus row|bonus\(b\)/);
    expect(rt.why("Till.n(@t, _) at 1")[0].text).toBe("Till.n(@t, 1)");
  });
  it("says which run, for tools that show it", () => {
    expect(rt.elsewhere("rich(_)")).toBeNull();
    expect(rt.elsewhere("rich(_) at 1")).toMatchObject({ rt, tick: 1, src: "rich(_)" });
    const there = rt.elsewhere("rich(_) at 1 given { without at 2 }")!;
    expect(there.rt).not.toBe(rt);
    expect([there.tick, there.rt.tick]).toEqual([1, 1]);
  });
  it.each([
    ["rich(_) at t", /one tick of one world/],
    ["bonus(b), rich(_) given { without bonus(b) }", /one tick of one world/],
    ["rich(_) at 9", /No tick 9 \(the program is at tick 2\)/],
    ["rich(_) at 9 given { without at 1 }", /No tick 9 \(that world is at tick 2\)/],
  ])("%s", (q, why) => expect(() => rt.whyNot(q)).toThrow(why));
});

describe("what is wrong with a question", () => {
  const rt = Floor.run(SRC);
  it.each([
    ["rich(_) given { without at 9 }", /There is no 'at 9' block to leave out/],
    ["rich(_) given { without bonus(9) }", /no fact like this one to leave out/],
    ["rich(_) given { fact bonus(q) }", /Unknown name 'q'. In the setup of another world/],
    ["rich(_) given { fact bonus(1, 2) }", /bonus/],
    ["rich(_) given { rule bonus(1) }", /Everything else belongs to the program/],
    ["rich(_) given { }", /says nothing/],
    ["rihc(_) given { without at 1 }", /Unknown relation 'rihc'/],
    ["b in range(0, 2000), rich(_) given { fact bonus(b) }", /This question asks about 2,000 worlds, and it may ask about 1,000/],
    // it would change nothing, so the name is more likely wrong
    ["rich(_) given { fact bonsu(1) }", /Unknown relation 'bonsu'. Nothing reads 'bonsu', so this fact would change nothing/],
  ])("%s", (q, why) => expect(fails(rt, q)).toMatch(why));

  it("says where in the question it is", () => {
    try { rt.ask("rich(_) given { fact bonus(q) }"); expect.unreachable(); } catch (e) { expect((e as { loc: unknown }).loc).toMatchObject({ line: 1, col: 28, offset: 27, end: 28 }); }
  });
  it("has the host's limit of worlds", () => {
    expect(() => rt.ask("b in [1, 2, 3], rich(_) given { fact bonus(b) }", { worldLimit: 2 })).toThrow(/3 worlds, and it may ask about 2/);
  });
  it("finds the same mistake in a test, but not a fact that only the test reads", () => {
    const test = (t: string) => () => Floor.test(`${SRC}test "t" { ${t} }`);
    expect(test("expect rich(_) given { fact bonsu(1) }")).toThrow(/Nothing reads 'bonsu'/);
    expect(test("fact bonsu(1)  expect open(1)")).toThrow(/Nothing reads 'bonsu'/);
    expect(test("fact extra(1)  expect extra(1)")()[1].passed).toBe(true);
  });
  it("is for questions: a program's own query can't ask it", () => {
    expect(() => rt.query("rich(_) given { without at 1 }")).toThrow(/outside a test/);
  });
});

it("is asked in the program's notation", () => {
  for (const p of PRESETS) {
    const syntax = new Syntax(p.options), rt = Floor.run(convert(SRC, DEFAULT_SYNTAX, syntax, { frontMatter: false }), { syntax });
    for (const [q, is] of [["Till.n(@t, x) at 1 given { without at 1 }", "x=0"], ["b in [1, 9], rich(x) given { without bonus(_)  fact bonus(b) }", "b=1 x=3"]]) {
      expect(text(rt, syntax.printQuery(DEFAULT_SYNTAX.parseQuestion(q))), `${p.id}: ${q}`).toBe(is);
    }
  }
});

it("knows imported names, and those of definitions", () => {
  const files: Record<string, string> = { "d.floor": "pub fact die(6)\npub rule big(x) if die(x), x > lim\nlet lim is 3\npub fn roll(x) is x + lim" };
  const rt = Floor.run(`from "d.floor" use die as d, big, roll as r\nfact road(1, 2)\nrule route(a, b) if closure(road, a, b)`, { read: (p) => files[p] ?? null, file: "m.floor" });
  expect(text(rt, "big(x) given { fact d(9), d(2) }")).toBe("x=6; x=9");
  expect(text(rt, "r(1) given { fact d(9) }")).toBe("4");
  expect(text(rt, "closure(road, 1, x) given { fact road(2, 3) }")).toBe("x=2; x=3");
  expect(text(rt, "closure(road, 7, x) given { fact road(2, 3) }")).toBe("none");
});

it("shows a yes on the command line", () => {
  const out = execFileSync("node", ["--experimental-transform-types", "--no-warnings", "src/cli.ts", "examples/wtf/pink-unicorns.floor"], { encoding: "utf8" });
  expect(out).toMatch(/show all_pink\(\)\n {2}true\n/);
});

it("can be asked on the command line", () => {
  const run = (...args: string[]) => execFileSync("node", ["--experimental-transform-types", "--no-warnings", "src/cli.ts", "examples/05-story.floor", ...args], { encoding: "utf8" });
  const out = run("--ask", "knows(@dov, s) given { without at 3 }", "--why", "knows(@dov, _) given { without at 3 }");
  expect(out).toMatch(/ask knows\(@dov, s\) given \{ without at 3 \}, in another world, which ended at tick 8:\n {2}\(no results\)/);
  expect(out).toMatch(/at tick 8 of that world:\nknows\(@dov, _\) does not hold/);
});

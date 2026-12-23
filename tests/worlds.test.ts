import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, PRESETS, Syntax, compile, formatTests, samePrograms } from "../src/lang/index.ts";

// A test's own setup: what it adds and leaves out, for that test only (semantics/worlds.ts),
// and queries that say when (semantics/moments.ts).

const problems = (src: string) => {
  try { compile(src); return []; } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => `${x.loc?.line}: ${x.message}`); throw e; }
};
const results = (src: string) => Floor.test(src).flatMap((t) => t.expects.map((e) => [e.passed, e.detail] as const));
const passed = (src: string) => results(src).map(([p]) => p);

const BUFFER = `
actor Buffer(size) {
  pub state items = []
  pub on write(x) if len(items) < size { items := items ++ [x] }
  pub on write(x) { emit refused(x) }
}
`;

describe("a test's own setup", () => {
  it("adds actors and input that the program doesn't have", () => {
    const src = `${BUFFER}
test "a full buffer refuses" {
  spawn @b is Buffer(1)
  at 1 { @b <- write("a"), @b <- write("b") }
  expect Buffer.items(@b, ["a"])
  expect emitted(refused("b")) at 1
}
test "a larger one takes both" {
  spawn @b is Buffer(2)
  at 1 { @b <- write("a"), @b <- write("b") }
  expect Buffer.items(@b, ["a", "b"])
}`;
    expect(passed(src)).toEqual([true, true, true]);
    // nothing of it is in the program
    const rt = Floor.run(src);
    expect([rt.tick, rt.actors.size, rt.prog.spawns.length, rt.prog.ats.length]).toEqual([0, 0, 0, 0]);
  });

  it("adds facts, and to the program's own ticks", () => {
    const src = `fact price("tea", 3)
relation sold(item)
rule income(sum([p for sold(i), price(i, p)])) if now(_)
at 1 { insert sold("tea") }
test "as it is" { expect income(3) }
test "with cake" {
  fact price("cake", 5)
  at 1 { insert sold("cake") }
  expect income(8)
}
test "still as it is" { expect income(3) and not price("cake", _) }`;
    expect(passed(src)).toEqual([true, true, true]);
  });

  it("counts for the whole block, in any order, and for what is in a 'without' as well", () => {
    const src = `relation r(x)
fact r(1)
at 1 { insert r(2) }
test "all" {
  expect r(1), r(2), r(3)
  without at 1 {
    fact r(4)
    expect r(3), r(4), not r(2)
  }
  expect not r(4)
  fact r(3)
}`;
    expect(passed(src)).toEqual([true, true, true]);
  });

  it("leaves out facts that match, for the rest of the block or for one of its own", () => {
    const src = `fact clue(0, 0, 5), clue(0, 1, 3)
fact clue(1, 1, 4)
rule count(n) if n = len([x for clue(x, y, _)])
test "without" {
  without clue(0, 0, _)
  expect count(2)
  without clue(0, _, 3) { expect count(1) }
  without clue(_, _, _) { expect count(0) }
}
test "with all" { expect count(3) }`;
    expect(passed(src)).toEqual([true, true, true, true]);
    expect(Floor.test(src)[0].expects.map((e) => e.without)).toEqual([["clue(0, 0, _)"], ["clue(0, 0, _)", "clue(0, _, 3)"], ["clue(0, 0, _)", "clue(_, _, _)"]]);
    expect(formatTests(Floor.test(src))).toContain("✓ expect count(1) (without clue(0, 0, _), clue(0, _, 3))");
  });

  it("replaces a fact, by leaving it out and adding another", () => {
    const src = `relation limit(key: String key, n: Number)
fact limit("day", 10)
test "less" { without limit("day", _)  fact limit("day", 2)  expect limit("day", 2) and not limit("day", 10) }
test "the same" { without limit(_, _)  fact limit("day", 10)  expect limit("day", 10) }`;
    expect(passed(src)).toEqual([true, true]);
    expect(problems(src.replace('without limit("day", _)', ""))[0]).toMatch(/^3: .*one row per key/);
  });

  it("puts its own block in the place of one with the same name, and new ones after the last", () => {
    const src = `actor A() { pub state said = []  pub on say(x) { said := said ++ [[x, now]] } }
spawn @a is A()
at "First" { @a <- say("one") }
at "Second" { @a <- say("two") }
at "Third" { @a <- say("three") }
test "as written" { expect A.said(@a, [["one", 1], ["two", 2], ["three", 3]]) }
test "another second" {
  at "Second" { @a <- say("deux") }
  at "Fourth" { @a <- say("four") }
  expect A.said(@a, [["one", 1], ["deux", 2], ["three", 3], ["four", 4]])
  expect A.said(@a, [["one", 1], ["deux", 2]]) at "Second"
  expect now(4) at "Fourth"
}
test "no second" { without "Second"  expect A.said(@a, [["one", 1], ["three", 3]]) }`;
    expect(passed(src)).toEqual([true, true, true, true, true]);
  });

  it("doesn't change who may change what in the program", () => {
    // 'at' blocks are the author's, in a program and in a test, and may set anything up; an actor may not
    const src = `actor A() { pub relation r(x)  pub on go() { insert r(1) } }
test "t" { spawn @a is A()  at "Go" { @a <- go() }  expect A.r(_, 1) }`;
    expect(passed(src)).toEqual([true]);
    expect(passed(`relation r(x)\nat "Go" { }\ntest "t" { at "Next" { insert r(1) }  expect r(1) }`)).toEqual([true]);
    expect(problems(`relation r(x)\nactor A() { pub on go() { insert r(1) } }`)[0]).toMatch(/^2: 'r' belongs to the world/);
  });

  it("is checked with the program, before anything runs", () => {
    expect(problems(`fact r(1)\ntest "t" {\n  spawn @b is Nobody()\n  expect r(1)\n}`)[0]).toMatch(/^3: Unknown actor class 'Nobody'/);
    expect(problems(`fact r(1)\ntest "t" {\n  fact r(1, 2)\n  expect r(1)\n}`)[0]).toMatch(/column/);
    expect(problems(`fact r(1)\ntest "t" {\n  fact s(1)\n  expect q(1)\n}`)[0]).toMatch(/^4: Unknown relation 'q'/);
    expect(problems(`fact r(1)\ntest "t" {\n  without r(2)\n  expect r(1)\n}`)).toEqual(["3: The program has no fact like this one to leave out"]);
    expect(problems(`fact r(1)\nrule s(x) if r(x)\ntest "t" {\n  without s(1)\n  expect r(1)\n}`)).toEqual(["4: The program has no fact like this one to leave out: 's' comes from rules"]);
    expect(problems(`fact r(1)\ntest "t" {\n  without r(1, 2)\n  expect r(1)\n}`)[0]).toMatch(/^3: Relation 'r' has 1 column but here it has 2/);
    expect(problems(`fact r(1)\ntest "t" { without at 3  expect r(1) }`)[0]).toMatch(/no 'at 3' block to leave out/);
    expect(problems(`at "One" { }\ntest "t" { without "Two"  expect now(1) }`)[0]).toMatch(/no 'at' block called "Two"/);
  });

  it("can add facts, spawns and 'at' blocks, and nothing else", () => {
    for (const d of ["rule s(x) if r(x)", "fn f(x) is x", "when r(1) { emit a() }", "never \"no\" if r(1)", "relation q(x)"]) {
      expect(() => DEFAULT_SYNTAX.parse(`fact r(1)\ntest "t" { ${d}  expect r(1) }`), d).toThrow(/test/);
    }
  });

  it("fails, and doesn't stop the program, if the program breaks without a block", () => {
    const [r] = Floor.test(`relation r(x)\nat 1 { insert r(1) }\nnever "none" if now(3), r(1)\ntest "t" { at 4 { insert r(2) }  expect r(2) }`);
    expect(r.passed).toBe(true);
  });

  it("runs once for tests that change the same", () => {
    let runs = 0;
    const src = `fact r(1)\nat 1 { }\ntest "a" { without at 1  expect r(1) }\ntest "b" { without at 1  expect r(1) }\ntest "c" { expect r(1) }`;
    const prog = compile(src), world = prog.world;
    prog.world = (w) => { runs++; return world(w); };
    Floor.test(src);
    expect(prog.tests.length).toBe(3);
    expect(runs).toBe(0);
  });

  it("round-trips in every preset", () => {
    const src = `${BUFFER}
relation clue(x, y, v)
fact clue(0, 0, 5), clue(1, 1, 2)
at "One" { }
at "Two" { }
test "setup" {
  // a comment
  spawn @b is Buffer(1)
  fact clue(2, 2, 2), clue(3, 3, 3)
  at "Two" { @b <- write("a") }
  without clue(0, 0, _), clue(1, 1, _)
  without "One"
  expect Buffer.items(@b, ["a"]) at t, t <= 3
  expect forall clue(x, _, v) at t { clue(x, _, v) at u, u >= t }
  without "Two" { expect not clue(9, _, _) }
}`;
    const core = DEFAULT_SYNTAX.parse(src);
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      const text = syn.print(core), back = syn.parse(text);
      expect(samePrograms(core, back), p.id).toBe(true);
      expect(syn.print(back), p.id).toBe(text);
      expect(Floor.test(text, { syntax: syn })[0].passed, p.id).toBe(true);
    }
  });
});

const ASK = `
relation asked(c)
relation answered(c)
at 1 { insert asked("ana") }
at 2 { insert answered("ana")  insert asked("ben") }
at 5 { insert answered("ben") }
`;
const ask = (q: string) => results(`${ASK}test "t" { expect ${q} }`)[0];

describe("queries that say when", () => {
  it("find a tick, and say which", () => {
    expect(ask(`asked("ben") at t`)).toEqual([true, "t = 2"]);
    expect(ask(`asked("ben") at t, t < 2`)).toEqual([false, "no tick from 0 to 5 fits"]);
    expect(ask(`asked("ben") at t, not asked("ben") at t - 1`)).toEqual([true, "t = 2"]);
    expect(ask(`asked(c) at t, not answered(c) at t + 2`)).toEqual([true, 'c = "ben", t = 2']);
  });

  it("compare ticks", () => {
    expect(ask(`asked("ana") at t, asked("ben") at u, t < u`)[0]).toBe(true);
    expect(ask(`answered("ana") at t, not asked("ben") at t`)[0]).toBe(false);
    expect(ask(`t = 1, asked("ana") at t + 1`)[0]).toBe(true);
    // the order they are written in doesn't matter
    expect(ask(`asked("ana") at t + 1, t = 1`)[0]).toBe(true);
    expect(ask(`t < u, asked("ben") at u, asked("ana") at t`)[0]).toBe(true);
  });

  it("say that one thing follows another, and what it fails for", () => {
    const soon = (n: number) => `forall asked(c) at t, not asked(c) at t - 1 { answered(c) at u, u >= t, u <= t + ${n} }`;
    expect(ask(soon(3))[0]).toBe(true);
    expect(ask(soon(1))).toEqual([false, 'it isn\'t so for c = "ben", t = 2, and the program stopped at tick 5']);
    expect(ask(`forall answered(c) at t { asked(c) at u, u < t }`)[0]).toBe(true);
    expect(ask(`forall asked(c) at t { answered(c) at u, u < t }`)[0]).toBe(false);
  });

  it("say what holds at every tick, through 'now(t)'", () => {
    expect(ask(`forall now(t) at t { answered(c) at u, u >= t }`)[0]).toBe(true);
    expect(ask(`asked("ben") at u, forall now(t) at t, t < u { not asked("ben") at t }`)[0]).toBe(true);
    expect(ask(`forall now(t) at t { asked("ben") at t }`)[0]).toBe(false);
  });

  it("can be negated: no tick fits", () => {
    expect(ask(`not answered("ben") at t, t < 5`)).toEqual([true, "it has no answer, from tick 0 to 5"]);
    expect(ask(`not answered("ben") at t`)).toEqual([false, "it holds: t = 5"]);
  });

  it("cover every item since the last 'at'", () => {
    expect(ask(`asked(c), not answered(c) at t, answered(c) at u, u - t = 3, c != "ana"`)).toEqual([true, 'c = "ben", t = 2, u = 5']);
    // what has no 'at' is about the last tick
    expect(ask(`t = 1, not asked("ben") at t, asked("ben")`)[0]).toBe(true);
  });

  it("find nothing at a tick the run doesn't have", () => {
    expect(ask(`asked("ana") at 9`)).toEqual([false, "the program stopped at tick 5"]);
    expect(ask(`t = 0, not asked("ana") at t - 1`)[0]).toBe(true);
    expect(ask(`t = 9, asked("ana") at t`)[0]).toBe(false);
  });

  it("are checked", () => {
    expect(problems(`${ASK}test "t" { expect asked(c) at t, answred(c) at u }`)[0]).toMatch(/'answred'.*Did you mean 'answered'/);
    expect(problems(`${ASK}test "t" { expect asked(c) at t + u }`)[0]).toMatch(/in 'at …' isn't known yet/);
    expect(ask(`asked(c) at t, answered(c) at t / 2`)).toEqual([false, "'at' needs a whole tick number, not 0.5"]);
  });

  it("are only for tests", () => {
    expect(() => DEFAULT_SYNTAX.parse(`rule late(c) if asked(c) at t, t > 2`)).toThrow();
  });
});

describe("show", () => {
  it("takes a value, worked out once, or a query, followed over time", () => {
    const rt = Floor.run(`fn sq(x) is x * x
relation r(x)
rule total(sum([x for r(x)])) if now(_)
at 1 { insert r(2) }
at 2 { insert r(3) }
show sq(3)
show sq(2) = 4
show r(x)
show sq(x) = 9
show len([x for r(x)])
show now > 1`);
    expect(rt.shows.map((s) => s.text)).toEqual(["9", "true"]);
    const seen = (t: number) => rt.prog.watches.map((w) => rt.watchRows(w, t).rows.map((r) => r.join()).join(" "));
    expect(rt.prog.watches.map((w) => w.src)).toEqual(["r(x)", "sq(x) = 9", "len([x for r(x)])", "now > 1"]);
    expect(seen(0)).toEqual(["", "-3 3", "0", "false"]);
    expect(seen(2)).toEqual(["2 3", "-3 3", "2", "true"]);
  });
});

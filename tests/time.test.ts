import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, RECOMMENDED, validate, formatTests, formatWhy, formatWhyNot, PRESETS, samePrograms, show, Syntax } from "../src/lang/index.ts";

// Step 9: `prev` reads the last tick, `test` blocks check a timeline, and min/max
// columns let a recursive rule keep only the best value.

const rows = (rt: ReturnType<typeof Floor.run>, rel: string, t?: number) => rt.relation(rel, t).map((r) => r.map(show).join(","));

function errorsOf(src: string): string[] {
  try {
    Floor.compile(src);
    return [];
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message);
    throw e;
  }
}

const LAMP = `
relation lamp(lit)
fact lamp(false)
rule turned_on() if lamp(true), not prev lamp(true)
rule counter(0) if not prev counter(_)
rule counter(n + 1) if prev counter(n), n < 10
at 1 { delete lamp(false)  insert lamp(true) }
at 2 { delete lamp(true)  insert lamp(false) }
at 4 { delete lamp(false)  insert lamp(true) }
`;

describe("prev", () => {
  it("reads a relation as it was at the end of the last tick", () => {
    const rt = Floor.run(LAMP, { maxTicks: 6 });
    const on = [0, 1, 2, 3, 4].filter((t) => rows(rt, "turned_on", t).length);
    expect(on).toEqual([1, 4]);
    expect([0, 1, 2, 3].map((t) => rows(rt, "counter", t))).toEqual([["0"], ["1"], ["2"], ["3"]]);
  });

  it("is empty at tick 0", () => {
    const rt = Floor.start(`relation r(x)\nfact r(1)\nrule seen(x) if prev r(x)`);
    expect(rows(rt, "seen", 0)).toEqual([]);
  });

  it("explains a fact through the tick before", () => {
    const rt = Floor.run(LAMP, { maxTicks: 4 });
    const text = formatWhy(rt.why("counter(3)", 3)[0]);
    expect(text).toContain("prev counter(2)");
    expect(text).toContain("it held at the end of tick 2");
    expect(formatWhyNot(rt.whyNot("turned_on()", 2))).toMatch(/not prev lamp\(true\) — prev lamp\(true\) holds/);
  });

  it("can be queried and round-trips in every preset", () => {
    const rt = Floor.run(LAMP, { maxTicks: 3 });
    expect(rt.query("prev lamp(x)", 2).rows.map((r) => show(r[0]))).toEqual(["true"]);
    const core = DEFAULT_SYNTAX.parse(LAMP);
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      expect(samePrograms(core, syn.parse(syn.print(core))), p.id).toBe(true);
    }
  });

  it("must name a relation that is not itself a query", () => {
    expect(errorsOf(`rule a(x) if prev nothing(x)`)[0]).toMatch(/nothing/);
    expect(() => DEFAULT_SYNTAX.parse(`rule a(x) if r(x), prev x > 1`)).toThrow(/'prev' must be followed by a relation/);
  });
});

const STORY = `
relation seen(who)
at 1 { insert seen("ann") }
at 3 { insert seen("bob") }
test "both are seen" {
  expect seen("ann") at 1
  expect not seen("bob") at 2
  expect seen("bob") by 5
  expect seen(who)
}
test "without ann" {
  without at 1 {
    expect not seen("ann")
    expect seen("bob")
  }
}
test "wrong" {
  expect seen("cid")
  expect not seen(who) at 3
  expect seen("ann") at 50
  expect seen("bob") by 2
}
`;

describe("test blocks", () => {
  it("checks a timeline, with and without at blocks", () => {
    const res = Floor.test(STORY);
    expect(res.map((r) => [r.name, r.passed])).toEqual([["both are seen", true], ["without ann", true], ["wrong", false]]);
    expect(res[1].expects.every((e) => e.without.join() === "1")).toBe(true);
    const wrong = res[2].expects.map((e) => e.detail);
    expect(wrong[0]).toMatch(/doesn't hold at tick 3/);
    expect(wrong[1]).toMatch(/holds at tick 3 \(who = "ann", and 1 more\)/);
    expect(wrong[2]).toBe("the program stopped at tick 3");
    expect(wrong[3]).toMatch(/doesn't hold at any tick up to 2/);
  });

  it("formats results for the command line", () => {
    const text = formatTests(Floor.test(STORY));
    expect(text).toContain("✓ both are seen");
    expect(text).toContain("✗ wrong");
    expect(text).toContain("(without at 1)");
    expect(text.split("\n").at(-1)).toBe("2 of 3 tests passed");
    expect(formatTests([])).toBe("No tests");
  });

  it("does not change how the program runs", () => {
    const plain = STORY.replace(/\ntest "[\s\S]*$/, "");
    expect(rows(Floor.run(STORY), "seen")).toEqual(rows(Floor.run(plain), "seen"));
  });

  it("rejects a missing at block, a bad query and a repeated name", () => {
    const errs = errorsOf(`relation r(x)\ntest "a" { without at 7 { expect r(1) } }\ntest "a" { expect q(1) }`);
    expect(errs.some((e) => /no 'at 7' block/.test(e))).toBe(true);
    expect(errs.some((e) => /q/.test(e))).toBe(true);
    expect(errs.some((e) => /"a"|twice|same name/.test(e))).toBe(true);
  });

  it("round-trips in every preset", () => {
    const core = DEFAULT_SYNTAX.parse(STORY);
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      const back = syn.parse(syn.print(core));
      expect(samePrograms(core, back), p.id).toBe(true);
    }
  });
});

const DESK = `
// customers ask; the clerk answers one question per tick, the next one after
actor Clerk() {
  state queue = []
  pub on ask(who, q) {
    if empty(queue) { self <- work() }
    queue := queue ++ [[who, q]]
  }
  pub on work() {
    match queue {
      [[who, q], ...rest] => {
        queue := rest
        insert answered(who, q)
        if not empty(rest) { self <- work() }
      }
      _ => { }
    }
  }
}
spawn @clerk = Clerk()
relation asked(who, q)
relation answered(who, q)
at 1 { insert asked("ana", "hours")  @clerk <- ask("ana", "hours") }
at 2 { insert asked("ben", "price")  insert asked("cy", "parking")  @clerk <- ask("ben", "price")  @clerk <- ask("cy", "parking") }
at 3 { insert asked("dee", "lost") }

test "response" {
  expect asked(c, q) leads to answered(c, q)
  expect asked(c, q) leads to answered(c, q) within 1
  without at 3 {
    expect asked(c, q) leads to answered(c, q)
    expect asked(c, q) leads to answered(c, q) within 1
    expect asked(c, q) leads to answered(c, q) within 2
  }
}
test "precedence" {
  expect answered(c, q) only after asked(c, q)
  expect answered(c, _) only after asked("dee", _)
}
test "always and eventually" {
  expect always Clerk(@clerk)
  expect always not answered(_, "lost")
  expect eventually answered("cy", _)
  expect always answered(_, _)
  expect eventually not Clerk(@clerk)
}
test "vacuous" {
  expect answered(c, "refund") leads to asked(c, "refund") within 0
  expect asked(c, "refund") only after answered(c, "refund")
}
`;

describe("future-time temporal logic in tests", () => {
  const results = () => Object.fromEntries(Floor.test(DESK).map((r) => [r.name, r.expects.map((e) => [e.passed, e.detail])]));

  it("checks the response pattern: leads to, within N ticks", () => {
    const r = results().response;
    expect(r[0][0]).toBe(false);
    expect(r[0][1]).toMatch(/asked\(c, q\) became true at tick 3 \(c = "dee", q = "lost"\), and answered\(c, q\) never held after it/);
    expect(r[1][0]).toBe(false);
    expect(r[1][1]).toMatch(/became true at tick 2 \(c = "(ben|cy)".*didn't hold by tick 3/);
    expect(r[2]).toEqual([true, "3 answers of asked(c, q), each followed; the longest wait was 2 ticks"]);
    expect(r[3][0]).toBe(false);
    expect(r[4][0]).toBe(true);
  });

  it("checks the precedence pattern: only after", () => {
    const r = results().precedence;
    expect(r[0]).toEqual([true, "answered(c, q) first held at tick 2"]);
    expect(r[1]).toEqual([false, `answered(c, _) held at tick 2 (c = "ana"), but asked("dee", _) hadn't held yet`]);
  });

  it("checks always and eventually over the whole run", () => {
    const r = results()["always and eventually"];
    expect(r.map(([p]) => p)).toEqual([true, true, true, false, false]);
    expect(r[0][1]).toBe("at every tick, 0 to 4");
    expect(r[2][1]).toBe("at tick 4");
    expect(r[3][1]).toMatch(/doesn't hold at tick 0/);
    expect(r[4][1]).toBe("it holds at every tick, 0 to 4");
  });

  it("passes when the first query never holds, and says so", () => {
    expect(results().vacuous).toEqual([[true, `answered(c, "refund") never held, so nothing was owed`], [true, `asked(c, "refund") never held`]]);
  });

  it("are checked, and the second query sees the first one's variables", () => {
    expect(errorsOf(`relation r(x)\ntest "a" { expect r(x) leads to s(x) }`).join()).toMatch(/s/);
    expect(errorsOf(`relation r(x)\nrelation s(x)\ntest "a" { expect r(x) leads to s(y), y > x }`)).toEqual([]);
    expect(() => DEFAULT_SYNTAX.parse(`test "a" { expect always r(1) leads to r(2) }`)).toThrow(/'leads to' compares two queries/);
    expect(() => DEFAULT_SYNTAX.parse(`test "a" { expect not r(1) only after r(2) }`)).toThrow(/'only after' compares two queries/);
  });

  it("are respelled like any other keyword", () => {
    const fm = `---\nwords:\n  always: globally\n  eventually: finally\n  leads_to: followed by\n  within: in_at_most\n  only_after: "only once"\n---\n`;
    const src = fm + DESK.replace(/leads to/g, "followed by").replace(/ within /g, " in_at_most ").replace(/only after/g, "only once")
      .replace(/expect always/g, "expect globally").replace(/expect eventually/g, "expect finally");
    const same = (r: ReturnType<typeof Floor.test>) => r.map((t) => [t.name, t.expects.map((e) => e.passed)]);
    const res = Floor.test(src);
    expect(same(res)).toEqual(same(Floor.test(DESK)));
    expect(res[0].expects[1].src).toBe("expect asked(c, q) followed by answered(c, q) in_at_most 1");
    expect(res[2].expects[0].src).toBe("expect globally Clerk(@clerk)");
    // the old spellings are now just names
    expect(() => Floor.test(fm + `test "a" { expect r(1) leads to r(2) }`)).toThrow();
    expect(() => Floor.test(fm + `test "a" { expect globally r(1) followed by r(2) }`)).toThrow(/'followed by' compares two queries: write 'expect p followed by q', without 'globally'/);
  });

  it("can't be respelled to a word that would continue the query", () => {
    const bad = (words: string) => validate({ ...RECOMMENDED, words: { ...RECOMMENDED.words, ...JSON.parse(words) } });
    expect(bad(`{"leads_to": "and then"}`)).toEqual([`'and then' can't spell leads_to: 'and' could continue the query before it`]);
    expect(bad(`{"within": "by"}`)).toEqual([`'by' can't spell within: 'by' could continue the query before it`]);
    expect(bad(`{"only_after": "after", "leads_to": "after all"}`)).toEqual([`'after' starts both leads_to and only_after`]);
    expect(bad(`{"leads_to": "Leads To"}`)).toEqual([`'Leads To' is not one to three lowercase words`]);
    expect(bad(`{"always": "for all time"}`)).toEqual([`'for all time' is not a lowercase word`]);
  });

  it("leaves always and eventually free as relation names", () => {
    const res = Floor.test(`fact always(1), eventually(2)\ntest "a" { expect always(1)\n expect eventually eventually(2) }`);
    expect(res[0].expects.map((e) => e.passed)).toEqual([true, true]);
  });

  it("round-trips in every preset", () => {
    const core = DEFAULT_SYNTAX.parse(DESK);
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      const text = syn.print(core);
      const w = p.options.words;
      expect(text, p.id).toContain(p.options.lisp ? "leads-to (answered c q) within 2" : `${w.leads_to} answered(c, q) ${w.within} 2`);
      expect(text, p.id).toContain(p.options.lisp ? '(expect always not (answered _ "lost"))' : `${w.expect} ${w.always} ${p.options.logicOps === "words" ? "not " : "!"}answered(_, "lost")`);
      expect(samePrograms(core, syn.parse(text)), p.id).toBe(true);
    }
  });
});

const ROADS = `
relation road(a, b, km)
relation dist(to, d: min)
relation widest(to, cap: max)
fact road("a", "b", 4), road("a", "c", 1), road("c", "b", 2), road("b", "d", 5)
fact home("a")
rule dist(n, 0) if home(n)
rule dist(b, d + km) if dist(a, d), road(a, b, km)
rule widest(n, 100) if home(n)
rule widest(b, min(c, km)) if widest(a, c), road(a, b, km)
rule far(n) if dist(n, d), d > 5
at 1 { insert road("a", "d", 3) }
at 2 { delete road("a", "d", 3) }
`;

describe("min and max columns", () => {
  it("keep the best value per group, through recursion", () => {
    const rt = Floor.run(ROADS);
    expect(rows(rt, "dist", 0)).toEqual(["\"a\",0", "\"b\",3", "\"c\",1", "\"d\",8"]);
    expect(rows(rt, "widest", 0)).toEqual(["\"a\",100", "\"b\",4", "\"c\",1", "\"d\",4"]);
    expect(rows(rt, "far", 0)).toEqual(["\"d\""]);
  });

  it("extend the last answer when inputs gain facts, and recompute when they lose some", () => {
    const rt = Floor.run(ROADS);
    expect(rows(rt, "dist", 1)).toContain("\"d\",3");
    expect(rows(rt, "dist", 2)).toContain("\"d\",8");
    const mode = (t: number) => rt.history[t].stats.find((s) => s.rels.includes("dist"))!;
    expect(mode(1).mode).toBe("incremental");
    expect(mode(2).mode).toBe("recomputed");
    expect(mode(2).reason).toBe("'road' lost facts, and 'dist' keeps only its smallest values");
  });

  it("explain why a worse value is missing, and can be looked up", () => {
    const rt = Floor.run(ROADS);
    expect(formatWhyNot(rt.whyNot(`dist("b", 4)`))).toBe(`dist("b", 4) does not hold: dist keeps the smallest d, and dist("b", 3) has a smaller one`);
    expect(formatWhy(rt.why(`dist("b", d)`)[0])).toContain(`dist("c", 1)`);
    expect(rt.query(`dist["b"] = Some(d)`).rows).toEqual([[3]]);
  });

  it("report a cycle that keeps improving", () => {
    const rt = Floor.start(`relation e(a, b, w)\nfact e(1, 2, -1), e(2, 1, -1), s(1)\nrelation r(a, b: min)\nrule r(a, 0) if s(a)\nrule r(y, d + w) if r(x, d), e(x, y, w)`);
    expect(rt.history[0].errors[0].message).toMatch(/did not settle .* Does a cycle keep improving a min column/);
  });

  it("are checked", () => {
    expect(errorsOf(`relation r(a, b: min)\nfact r(1, 2)`).join()).toMatch(/so rules must compute it/);
    expect(errorsOf(`relation r(a key, b: min)\nrule r(a, b) if s(a, b)\nfact s(1, 2)`).join()).toMatch(/Leave out 'key'/);
    expect(() => DEFAULT_SYNTAX.parse(`relation r(a: min, b: max)`)).toThrow(/only one min or max column/);
    expect(errorsOf(`relation r(a, b: min)\nrule r(a, b) if s(a, b)\nrule s(a, b) if r(a, b)\nrule s(a, b) if t(a, b)\nfact t(1, 1)`).join()).toMatch(/'s' and 'r' depend on each other/);
  });

  it("round-trip in every preset, and min stays a function elsewhere", () => {
    const core = DEFAULT_SYNTAX.parse(ROADS);
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      const text = syn.print(core);
      expect(text, p.id).toMatch(p.options.lisp ? /\(rel dist \[to d\] \(min d\)\)/ : /dist\(to, d: min\)/);
      expect(samePrograms(core, syn.parse(text)), p.id).toBe(true);
    }
  });
});

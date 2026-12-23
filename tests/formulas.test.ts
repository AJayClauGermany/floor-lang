import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, PRESETS, Syntax, compile, convert, formatWhy, formatWhyNot, preset, samePrograms, show, type Runtime } from "../src/lang/index.ts";

// First-order queries (semantics/formulas.ts): `forall q { r }`, and `or`, `and` and
// `not` over relations, compiled to ordinary queries by the Lloyd–Topor transformation.

const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(",")).sort();
const timeline = (rt: Runtime, q: string) => rt.history.map((r) => rows(rt, q, r.tick).join(" "));
const errors = (src: string) => {
  try { compile(src); return []; } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message); throw e; }
};

const school = `
  fact course(1)  fact course(2)
  fact student(@a)  fact student(@b)  fact student(@c)
  fact took(@a, 1)  fact took(@a, 2)  fact took(@b, 1)
`;

describe("or", () => {
  it("at the top of a rule body, gives the rule once per side", () => {
    const rt = Floor.run(`fact p(1)  fact p(2)  fact q(3)\nrule c(x) if p(x) or q(x)`);
    expect(rows(rt, "c(x)")).toEqual(["1", "2", "3"]);
    expect(rt.prog.rules.length).toBe(2);
  });
  it("can recurse, as two rules can", () => {
    const rt = Floor.run(`
      fact e(1, 2)  fact f(2, 3)  fact e(3, 4)
      rule r(x, y) if e(x, y) or f(x, y)
      rule r(x, z) if r(x, y), (e(y, z) or f(y, z))
    `);
    expect(rows(rt, "r(1, y)")).toEqual(["2", "3", "4"]);
  });
  it("anywhere else, keeps the variables both sides bind", () => {
    const rt = Floor.run(`
      fact p(1)  fact q(2)  fact q(3)  fact s(2, "b")  fact s(9, "z")
      rule n(k) if k = len([x for p(x) or q(x)])
      watch s(x, l), (p(x) or q(x))
    `);
    expect(rows(rt, "n(k)")).toEqual(["3"]);
    expect(rt.prog.watches.length).toBe(1);
    expect(rows(rt, "s(x, l), (p(x) or q(x))")).toEqual(['2,"b"']);
  });
  it("mixes with conditions on variables bound outside it", () => {
    const rt = Floor.run(`
      fact p(1)  fact p(2)  fact p(5)  fact q(1)
      rule c(x) if p(x), (x > 3 or q(x))
      rule d(x) if p(x), not (x > 3 or q(x))
    `);
    expect(rows(rt, "c(x)")).toEqual(["1", "5"]);
    expect(rows(rt, "d(x)")).toEqual(["2"]);
  });
  it("works on actor state and kinds", () => {
    const rt = Floor.run(`
      actor A() { pub state n = 0  pub on inc() { n := n + 1 } }
      actor B() { }
      spawn @a = A()  spawn @b = B()
      fact named(@b)
      rule odd(x) if A.n(x, 1) or (B(x) and named(x))
      at 1 { @a <- inc() }
    `);
    expect(timeline(rt, "odd(x)")).toEqual(["@b", "@a @b"]);
  });
});

describe("not over a formula", () => {
  it("holds when the formula has no solution", () => {
    const rt = Floor.run(`${school}\nrule partial(s) if student(s), not (took(s, 1) and took(s, 2))`);
    expect(rows(rt, "partial(s)")).toEqual(["@b", "@c"]);
  });
  it("needs its outside variables bound, like any not", () => {
    expect(errors(`fact p(1)\nrule r(x) if not (p(x) and p(x))`)[0]).toMatch(/'x'/);
  });
});

describe("forall", () => {
  it("holds when every solution of the query satisfies the block", () => {
    const rt = Floor.run(`${school}\nrule done(s) if student(s), forall course(c) { took(s, c) }`);
    expect(rows(rt, "done(s)")).toEqual(["@a"]);
  });
  it("is true when the query has no solutions", () => {
    const rt = Floor.run(`fact student(@a)\nrelation course(c)\nrelation took(s, c)\nrule done(s) if student(s), forall course(c) { took(s, c) }`);
    expect(rows(rt, "done(s)")).toEqual(["@a"]);
  });
  it("takes a whole query on both sides", () => {
    const rt = Floor.run(`
      fact team(1, @a)  fact team(1, @b)  fact team(2, @c)  fact team(2, @d)
      fact ready(@a)  fact ready(@b)  fact ready(@c)  fact ready(@d)
      fact here(@a)  fact here(@b)  fact here(@c)
      fact age(@a, 30)  fact age(@b, 40)  fact age(@c, 20)  fact age(@d, 15)
      rule go(t) if team(t, _), forall team(t, m) { ready(m), here(m) }
      rule adults(t) if team(t, _), forall team(t, m), age(m, n) { n >= 18 }
    `);
    expect(rows(rt, "go(t)")).toEqual(["1"]);
    expect(rows(rt, "adults(t)")).toEqual(["1"]);
  });
  it("nests", () => {
    const rt = Floor.run(`
      ${school}
      rule everyone_done() if forall student(s) { forall course(c) { took(s, c) } }
      rule someone_done() if student(s), forall course(c) { took(s, c) }
    `);
    expect(rows(rt, "everyone_done()")).toEqual([]);
    expect(rows(rt, "someone_done()")).toEqual([""]);
  });
  it("updates as facts change", () => {
    const rt = Floor.run(`
      ${school}
      rule done(s) if student(s), forall course(c) { took(s, c) }
      at 1 { insert took(@b, 2) }
      at 2 { insert course(3) }
      at 3 { insert took(@a, 3) }
    `);
    expect(timeline(rt, "done(s)")).toEqual(["@a", "@a @b", "", "@a"]);
  });
  it("works in checks, reactions and the console", () => {
    const rt = Floor.run(`
      ${school}
      warn "{s} has taken every course" if student(s), forall course(c) { took(s, c) }
      when student(s), forall course(c) { took(s, c) } { emit graduated(s) }
    `);
    expect(rt.history[0].violations.map((v) => v.message)).toEqual(["@a has taken every course"]);
    expect(rt.history[0].effects.map((e) => `${e.name}(${e.args.map(show)})`)).toEqual(["graduated(@a)"]);
    expect(rows(rt, "student(s), forall course(c) { took(s, c) }")).toEqual(["@a"]);
  });
  it("reports variables nothing binds", () => {
    expect(errors(`fact p(1)\nrule r(x) if forall p(y) { y == x }`)[0]).toMatch(/'x'/);
  });
});

describe("explaining", () => {
  const rt = Floor.run(`
    ${school}
    fact q(3)
    rule done(s) if student(s), forall course(c) { took(s, c) }
    rule partial(s) if student(s), not (took(s, 1) and took(s, 2))
    rule c(x) if course(x) or q(x)
    watch student(s), (took(s, 2) or took(s, 3))
  `);
  it("shows each formula as written", () => {
    expect(formatWhy(rt.why("done(@a)")[0])).toMatch(/forall course\(c\) \{ took\(s, c\) \}  \(s = @a\)/);
    expect(formatWhy(rt.why("partial(@b)")[0])).toMatch(/not \(took\(s, 1\) and took\(s, 2\)\)/);
    const not = formatWhyNot(rt.whyNot("done(@b)"));
    expect(not).toMatch(/forall course\(c\) \{ took\(s, c\) \} — It is false for s = @b/);
    expect(not).not.toMatch(/%empty/);
  });
  it("names a counterexample, and what to ask next", () => {
    const rt = Floor.run(`
      fact friend("ann", "bob"), friend("ann", "cy"), saw("bob", 3), saw("cy", 1), quiet("eve")
      rule knows(p) if saw(p, n), n > 2
      rule all_know(a) if friend(a, _), forall friend(a, f) { knows(f) }
      rule all_saw(a) if friend(a, _), forall friend(a, f) { saw(f, n), n > 2 }
      rule alone(a) if friend(a, _), not (friend(a, f) and saw(f, _))
      rule silent(a) if friend(a, _), not (quiet("eve") and saw(_, 3))
    `);
    const miss = (q: string) => rt.whyNot(q).rules[0];
    expect(miss('all_know("ann")').reason).toMatch(/^It is false for a = "ann".*\. A counterexample: f = "cy"$/);
    expect(miss('all_know("ann")').next).toMatchObject({ k: "whyNot", text: 'knows("cy")' });
    expect(miss('all_saw("ann")').reason).toMatch(/A counterexample: f = "cy"$/);
    expect(miss('alone("ann")').reason).toMatch(/A counterexample: f = "cy"$/);
    expect(miss('silent("ann")').reason).not.toMatch(/counterexample/);
  });
  it("names the side of an or that gave a fact", () => {
    expect(formatWhy(rt.why("c(3)")[0])).toMatch(/q\(3\)  — a fact/);
    expect(formatWhyNot(rt.whyNot("c(4)")).split("\n").length).toBe(3);
  });
  it("keeps the program as written", () => {
    expect(rt.prog.source.decls.filter((d) => d.k === "rule").length).toBe(3);
    expect(rt.prog.effects.rows.map((r) => r.label).filter((l) => l.startsWith("rule"))).toEqual(["rule done", "rule partial", "rule c"]);
  });
});

describe("notation", () => {
  const src = `${school}
rule done(s) if student(s), forall course(c), not took(s, 3) { took(s, c), c > 0 }
rule some(s) if student(s), (took(s, 1) or not (took(s, 2) and course(2)))`;
  for (const p of PRESETS) {
    it(`reads and prints in ${p.label}`, () => {
      const syntax = new Syntax(preset(p.id));
      const text = convert(src, DEFAULT_SYNTAX, syntax);
      expect(text).toContain(`${syntax.options.words.forall} `);
      expect(samePrograms(syntax.parse(text), DEFAULT_SYNTAX.parse(src))).toBe(true);
      const rt = Floor.run(text, { syntax });
      expect(rows(rt, syntax.printQuery(DEFAULT_SYNTAX.parseQuery("done(s)")))).toEqual(["@a"]);
      expect(rows(rt, syntax.printQuery(DEFAULT_SYNTAX.parseQuery("some(s)")))).toEqual(["@a", "@b", "@c"]);
    });
  }
  it("leaves the word free as a name elsewhere", () => {
    const rt = Floor.run(`fn forall(x) = x + 1\nfact p(1)\nrule r(y) if p(x), y = forall(x)`);
    expect(rows(rt, "r(y)")).toEqual(["2"]);
  });
});

// Subject-first atoms: `a.knows(b)` is the atom knows(a, b), wherever an atom can go.
import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX, Floor, PRESETS, samePrograms, show, Syntax, type Runtime } from "../src/lang/index.ts";

const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" ")).sort();

const dotted = `
relation friends = Person.likes
fact @ana.friends(@cara), friends(@ben, @ana)
rule a.friend(b) if a.friends(b)
rule friend(a, b) if b.friends(a)
rule lonely(a) if a.friends_with_nobody()
rule a.friends_with_nobody() if Person(a), not a.friend(_)
actor Person(pub name) {
  pub relation likes(other)
  pub on befriend(other) { insert self.friends(other) }
  pub on unfriend(other) { delete self.friends(other) }
}
spawn @ana = Person("Ana")
spawn @ben = Person("Ben")
spawn @cara = Person("Cara")
spawn @dov = Person("Dov")
when a.friend(b), not prev a.friend(b), Person.name(a, n) { emit met(n) }
at 1 { @dov <- befriend(@ben) }
at 2 { @ana <- unfriend(@cara) }
show x.friend(y)
`;

const prefix = `
relation friends = Person.likes
fact friends(@ana, @cara), friends(@ben, @ana)
rule friend(a, b) if friends(a, b)
rule friend(a, b) if friends(b, a)
rule lonely(a) if friends_with_nobody(a)
rule friends_with_nobody(a) if Person(a), not friend(a, _)
actor Person(pub name) {
  pub relation likes(other)
  pub on befriend(other) { insert friends(self, other) }
  pub on unfriend(other) { delete friends(self, other) }
}
spawn @ana = Person("Ana")
spawn @ben = Person("Ben")
spawn @cara = Person("Cara")
spawn @dov = Person("Dov")
when friend(a, b), not prev friend(a, b), Person.name(a, n) { emit met(n) }
at 1 { @dov <- befriend(@ben) }
at 2 { @ana <- unfriend(@cara) }
show friend(x, y)
`;

describe("subject-first atoms", () => {
  it("mean the same as prefix atoms", () => {
    expect(samePrograms(DEFAULT_SYNTAX.parse(dotted), DEFAULT_SYNTAX.parse(prefix))).toBe(true);
  });

  it("work in facts, rule heads and bodies, not, prev, insert and delete", () => {
    const rt = Floor.run(dotted);
    expect(rows(rt, "x.friend(y)", 0)).toEqual(["@ana @ben", "@ana @cara", "@ben @ana", "@cara @ana"]);
    expect(rows(rt, "lonely(x)", 0)).toEqual(["@dov"]);
    expect(rows(rt, "@dov.friend(y)", 2)).toEqual(["@ben"]);
    expect(rows(rt, "not @ana.friends(@cara), @ana.friends(x)", 2)).toEqual([]);
    expect(rt.history[1].effects.map((e) => e.args.map(show).join())).toEqual(['"Ben"', '"Dov"']);
  });

  it("still call functions, so method chains in queries work as before", () => {
    const rt = Floor.run(`
      fact n([1, 2, 3])
      show n(xs), xs.contains(2), not xs.contains(5), xs.map(x => x * 2).sum() > 10
    `);
    expect(rows(rt, "n(xs), xs.contains(2), not xs.contains(5), xs.map(x => x * 2).sum() > 10")).toEqual(["[1, 2, 3]"]);
  });

  it("can be mixed with prefix atoms, and keep how they were written", () => {
    const src = "fact @ana.friends(@cara), friends(@ben, @ana)\nrule friend(a, b) if a.friends(b), not friends(b, a)\n";
    expect(DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse(src))).toBe(src);
  });

  it("print subjects that would read as something else in brackets", () => {
    const src = "rule odd(x) if (3).friends(x), (Calm).likes(x), Angry(x).likes(x)\ntype Mood = Calm | Angry(at)\n";
    const back = DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse(src));
    expect(back).toContain("(3).friends(x), (Calm).likes(x), Angry(x).likes(x)");
  });

  it("a parenthesised method call is a condition, as before", () => {
    const it = DEFAULT_SYNTAX.parse("rule r(x) if n(x), (x.contains(1))").decls[0];
    expect(it.k === "rule" && it.body[1].k).toBe("guard");
  });

  for (const p of PRESETS) {
    it(`round-trip through the ${p.id} preset`, () => {
      const syn = new Syntax(p.options);
      const core = DEFAULT_SYNTAX.parse(dotted);
      const text = syn.print(core);
      const back = syn.parse(text);
      expect(samePrograms(core, back)).toBe(true);
      expect(syn.print(back)).toBe(text);
      if (p.options.chains === "method" && p.options.clauseKeywords) expect(text).toContain(".friends(");
    });
  }
});

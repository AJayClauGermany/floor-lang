// Relation aliases: `relation friends_with = friends` is a second name for the same rows.
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, DEFAULT_SYNTAX, Floor, formatWhy, formatTests, PRESETS, samePrograms, show, Syntax, type Runtime } from "../src/lang/index.ts";

const errors = (src: string): string[] => {
  try {
    compile(src);
    return [];
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message);
    throw e;
  }
};
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" ")).sort();

const src = `
relation friends(a, b)
relation friends_with = friends
relation pals = friends_with
relation in_cart(item key, qty)
relation basket = in_cart
fact @ana.friends_with(@cara), friends(@ben, @ana)
rule a.knows_of(c) if a.pals(b), b.friends_with(c), a != c
actor P() {
  on befriend(o) {
    if self.friends_with(o) { emit already(o) } else { insert self.friends_with(o) }
  }
  on unfriend(o) { delete pals(self, o) }
  on add(item) { insert basket(item, basket[item].getOr(0) + 1) }
}
spawn @cara = P()
at 1 { @cara <- befriend(@dov)  @cara <- add("pear") }
at 2 { @cara <- befriend(@dov)  @cara <- add("pear") }
at 3 { @cara <- unfriend(@dov) }
watch a.friends_with(b)
test "aliases" {
  expect @cara.pals(@dov) at 2
  expect not friends(@cara, _)
}
`;

describe("relation aliases", () => {
  const rt = Floor.run(src);

  it("read, write and look up the same rows through every name", () => {
    expect(rows(rt, "a.friends(b)", 0)).toEqual(["@ana @cara", "@ben @ana"]);
    expect(rows(rt, "a.pals(b)", 2)).toEqual(["@ana @cara", "@ben @ana", "@cara @dov"]);
    expect(rows(rt, "knows_of(a, c)", 2)).toEqual(["@ana @dov", "@ben @cara"]);
    expect(rows(rt, "friends_with(@cara, x)", 3)).toEqual([]);
    expect(rows(rt, "basket(i, n)", 2)).toEqual(['"pear" 2']);
    expect(rt.history[2].effects.map((e) => e.name)).toEqual(["already"]);
    expect(rt.relation("friends", 1).length).toBe(3);
  });

  it("work in the console, why, watches and tests", () => {
    expect(show(rt.evalExpr("basket[\"pear\"]", 2))).toBe('Some(2)');
    expect(formatWhy(rt.why("@cara.pals(x)", 2)[0])).toContain("inserted at tick 1 by @cara");
    expect(rt.prog.watches[0].src).toBe("a.friends_with(b)");
    expect(formatTests(Floor.test(src))).not.toMatch(/fail/i);
  });

  it("print as written, in every preset", () => {
    for (const p of PRESETS) {
      const syn = new Syntax(p.options);
      const core = DEFAULT_SYNTAX.parse(src);
      const text = syn.print(core);
      expect(text, p.id).toMatch(/ friends_with = friends\b/);
      expect(samePrograms(core, syn.parse(text)), p.id).toBe(true);
    }
  });

  it("report names that are taken, repeated or circular", () => {
    expect(errors("relation f(a)\nrelation f = g\nfact g(1)")).toEqual(["'f' is already a relation, so it can't also be an alias"]);
    expect(errors("fn f(x) = x\nrelation g = f")).toEqual(["'f' is a function; only a relation can have an alias"]);
    expect(errors("relation g = f\nrelation g = h\nfact f(1)")).toEqual(["'g' is made an alias twice"]);
    expect(errors("relation a = b\nrelation b = a\nfact a(1)")[0]).toMatch(/^Aliases go round in a circle: a = b = a/);
    expect(errors("relation f(a, b)\nrelation friends_with = f\nwatch frends_with(x, y)")).toEqual(["Unknown relation 'frends_with'. Did you mean 'friends_with'?"]);
  });
});

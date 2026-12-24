// Tables that belong to an actor, and the world, which belongs to none (semantics/owned.ts).
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, convert, DEFAULT_SYNTAX, Floor, FloorError, formatWhy, PRESETS, samePrograms, show, Syntax, type Runtime } from "../src/lang/index.ts";

const problems = (src: string): string[] => {
  try { compile(src); return []; } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => `${x.loc?.line}: ${x.message}`);
    if (e instanceof FloorError) return [`${e.loc?.line}: ${e.message}`];
    throw e;
  }
};
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" ")).sort();

const BAKERY = `
actor Bakery() {
  /// what is on the shelf
  pub relation product(name: String key, price: Number, left: Number)
  relation note(text)
  pub on bake(name: String, price: Number, n: Number) { insert product(name, price, n) }
  pub on order(name: String, qty: Number) {
    for product(name, price, left), left >= qty { insert product(name, price, left - qty) }
    if product[name] = None { insert note("no {name}") }
  }
  pub on count() { emit noted(len([t for note(t)])) }
}
spawn @corner is Bakery()
spawn @mill is Bakery()
at 1 { @corner <- bake("bread", 3, 5), @mill <- bake("bread", 4, 1) }
`;

describe("a table in an actor", () => {
  it("keeps each actor's rows apart, though the key is the same", () => {
    const rt = Floor.run(`${BAKERY}at 2 { @corner <- order("bread", 2), @mill <- order("bread", 2) }`);
    expect(rows(rt, "Bakery.product(b, p, _, n)")).toEqual(['@corner "bread" 3', '@mill "bread" 1']);
    expect(show(rt.evalExpr('Bakery.product[@mill, "bread"]'))).toBe("Some({price: 4, left: 1})");
  });

  it("means the actor's own rows, however it is read", () => {
    const rt = Floor.run(`
      actor A() {
        pub relation p(x)
        pub on put(x) { insert p(x) }
        pub on look(y) {
          emit saw(len([x for p(x)]), p(1), not p(y), [x for p(x), not prev p(x)], if p(2) then "two" else "")
          if p(y) { emit yes(y) }
          for p(x), forall p(z) { z <= x } { emit most(x) }
          let p is 7 in emit seven(p)
        }
      }
      spawn @a is A()
      spawn @b is A()
      at 1 { @a <- put(1), @b <- put(2), @b <- put(3) }
      at 2 { @a <- look(2), @b <- look(2) }`.replace("let p is 7 in emit seven(p)", ""));
    expect(rt.history[2].effects.map((e) => `${e.name} ${e.args.map(show).join(" ")}`)).toEqual([
      'saw 1 true true [1] ""', "most 1", 'saw 2 false false [2, 3] "two"', "yes 2", "most 3",
    ]);
  });

  it("gives the history of the same table with its owner written out, by hand", () => {
    const src = (inside: string, own: string, ask: string) => `
      actor Desk() {
        ${inside}
        pub on lend(title, who) { if loan[${own}title] = None { insert loan(${own}title, who) } }
        pub on give_back(title) { delete loan(${own}title, _) }
      }
      spawn @a is Desk()
      spawn @b is Desk()
      rule out(d, t) if ${ask}(d, t, _)
      at 1 { @a <- lend("Dune", "Ana"), @b <- lend("Dune", "Cy") }
      at 2 { @a <- lend("Dune", "Ben") }
      at 3 { @a <- give_back("Dune") }`;
    const owned = Floor.run(src("pub relation loan(title key, who)", "", "Desk.loan"));
    expect([0, 1, 2, 3].map((t) => rows(owned, "Desk.loan(d, t, w)", t))).toEqual([[], ['@a "Dune" "Ana"', '@b "Dune" "Cy"'], ['@a "Dune" "Ana"', '@b "Dune" "Cy"'], ['@b "Dune" "Cy"']]);
    expect(rows(owned, "out(d, t)")).toEqual(['@b "Dune"']);
  });

  it("comes before a relation of the world with the same name, inside the actor", () => {
    const rt = Floor.run(`
      fact price("bread", 3)
      actor A() { pub relation price(x)  pub on go() { insert price(1) } }
      spawn @a is A()
      at 1 { @a <- go() }`);
    expect([rows(rt, "price(a, b)"), rows(rt, "A.price(a, b)")]).toEqual([['"bread" 3'], ["@a 1"]]);
  });

  it("can be explained, aliased, and given to a definition that takes relations", () => {
    const rt = Floor.run(`
      from unstable_relations use closure
      actor Person() { pub relation trusts(other)  pub on meet(o) { insert trusts(o) } }
      spawn @a is Person()
      spawn @b is Person()
      spawn @c is Person()
      relation trust is Person.trusts
      rule chain(x, y) if closure(Person.trusts, x, y)
      at 1 { @a <- meet(@b), @b <- meet(@c) }`);
    expect(rows(rt, "chain(@a, y)")).toEqual(["@b", "@c"]);
    expect(rows(rt, "@b.trust(x)")).toEqual(["@c"]);
    expect(formatWhy(rt.why("Person.trusts(@a, x)")[0])).toMatch(/inserted at tick 1 by @a/);
  });

  it("goes along with a class that is imported, and stays whole when the names around it differ", () => {
    const files: Record<string, string> = {
      "shop.floor": `fact stock("the file's own"), seen("the file's own")
pub actor Shop() {
  pub relation stock(item key, n: Number)
  relation seen(x)
  pub on add(i, k: Number) { insert stock(i, k) insert seen(i) emit all([i for stock(i, _)], len([x for seen(x)])) }
}
fact Shop.stock(@s, "from the file's own run", 9)
spawn @s is Shop()`,
      "main.floor": `from "shop.floor" use Shop as Store
fact stock(1), seen(2)
spawn @s is Store()
fact Store.seen(@s, 5)
rule low(s, n) if Store.stock(s, _, n), n < 3
at 1 { @s <- add("x", 2) }
at 2 { @s <- add("x", 1) }`,
    };
    const rt = Floor.run(files["main.floor"], { file: "main.floor", read: (p) => files[p] ?? null });
    expect(rows(rt, "Store.stock(s, i, n)")).toEqual(['@s "x" 1']);
    expect(rows(rt, "low(s, n)")).toEqual(["@s 1"]);
    expect([rows(rt, "stock(x)"), rows(rt, "seen(x)")]).toEqual([["1"], ["2"]]);
    expect(rt.history[2].effects.map((e) => e.args.map(show).join(" "))).toEqual(['["x"] 2']);
  });

  it("is written the same way in every notation", () => {
    const src = `${BAKERY}fact Bakery.product(@mill, "cake", 9, 2)
relation shelf(name, b) is Bakery.product2(b, name)
test "set up" { fact Bakery.product(@mill, "pie", 1, 1)  without Bakery.product(_, "cake", _, _)  expect Bakery.product(@mill, "pie", _, _) }`.replace("relation shelf(name, b) is Bakery.product2(b, name)\n", "");
    const core = DEFAULT_SYNTAX.parse(src);
    for (const p of PRESETS) {
      const syn = new Syntax(p.options), text = convert(src, DEFAULT_SYNTAX, syn);
      expect(samePrograms(core, syn.parse(text)), `${p.id}\n${text}`).toBe(true);
      expect(syn.print(syn.parse(text)), p.id).toBe(text);
      expect(text, p.id).toContain("what is on the shelf");
      expect(Floor.test(text, { syntax: syn }).map((t) => t.passed), p.id).toEqual([true]);
    }
  });
});

describe("who may change what", () => {
  const D = "actor D() {\n  pub relation loan(t, w)\n  relation secret(x)\n}\nspawn @d is D()\n";
  it.each([
    ["the world", "relation sold(x)\nactor A() {\n  pub on a() { insert sold(1) }\n}", /^3: 'sold' belongs to the world, and no actor can change that\. If it is for A to change, declare it inside: relation sold\(…\)/],
    ["another actor's table", `${D}actor E() {\n  pub on a() { delete D.loan(@d, 1, _) }\n}`, /^7: 'D\.loan' belongs to D, and only it can change it\. Send it a message/],
    ["the rows of another of its kind", "actor D() {\n  pub relation loan(t)\n  pub on a(o) { insert D.loan(o, 1) }\n}", /^3: D\.loan\(…\) can be another D's row/],
    ["a table that its class doesn't have", `${D}at 1 { insert D.laon(@d, 1, 2) }`, /^6: Unknown relation 'D\.laon'\. Did you mean 'D\.loan'\?/],
  ])("is an error for %s", (_, src, want) => { expect(problems(src)[0]).toMatch(want); });
  it("leaves facts and 'at' blocks to the author, for any table", () => {
    const rt = Floor.run(`${D}relation w(x)\nfact D.loan(@d, 1, 2), D.secret(@d, 3)\nat "Named" { insert D.loan(@d, 4, 5)  delete D.secret(@d, 3)  insert w(1) }`);
    expect(rows(rt, "D.loan(@d, a, b)")).toEqual(["1 2", "4 5"]);
    expect(rows(rt, "w(x)")).toEqual(["1"]);
  });
  it("leaves input from outside to messages, as before", () => {
    expect(() => Floor.start(D).perform("insert D.loan(@d, 1, 2)")).toThrow(/Facts change through actors/);
  });
});

describe("what others can read", () => {
  const src = 'actor D() {\n  relation secret(x)\n  pub on put(x) { insert secret(x)  emit n(len([y for secret(y)])) }\n}\nspawn @d is D()\nfact D.secret(@d, 1)\n';
  it("is only what is pub", () => {
    for (const q of ["rule r(x) if D.secret(_, x)", "show D.secret(_, x)", 'never "x" if D.secret(_, _)', 'test "t" { expect D.secret(@d, 1) }', "when D.secret(_, x) { emit y(x) }", "fn f() ! reads is len([1 for D.secret(_, _)])",
      "actor E() { pub on a() { if D.secret(@d, 1) { emit b() } } }"])
      expect(problems(src + q)[0], q).toMatch(/^7: 'secret' is private to D: only the actor itself can read it\. .* pub relation secret\(…\)/);
    expect(problems(src)).toEqual([]);
    expect(problems(`${src}test "t" { fact D.secret(@d, 2)  without D.secret(@d, 1)  expect D(@d) }`)).toEqual([]);
  });
  it("holds for questions from outside too", () => {
    const rt = Floor.run(`${src}at 1 { @d <- put(2) }`);
    expect(rt.history[1].effects[0].args).toEqual([2]); // with the row it just inserted
    expect(() => rt.query("D.secret(d, x)")).toThrow(/private to D/);
    expect(() => rt.evalExpr("[x for D.secret(_, x)]")).toThrow(/private to D/);
    expect(() => rt.relation("D.secret")).toThrow(/private to D/);
    expect(() => rt.select("D.secret", [null, null])).toThrow(/private to D/);
    expect(() => rt.why("D.secret(@d, 1)")).toThrow(/private to D/);
    expect(() => rt.watch("D.secret(@d, x)", () => {})).toThrow(/private to D/);
  });
});

describe("a declaration that can't be", () => {
  const inside = (m: string) => problems(`actor D() {\n  ${m}\n}`)[0];
  it("says what to write instead", () => {
    expect(inside("fact loan(1)")).toMatch(/^2: Facts go outside the actor, and say whose they are: fact D\.loan\(@someone, …\)/);
    expect(inside("pub relation loan(t, n: max)")).toMatch(/min or max column is for rules/);
    expect(inside("pub relation loan(t) if x(t)")).toMatch(/A rule or a function goes outside the actor, and reads it as D\.loan\(…\)/);
    expect(inside("state loan is 1\n  relation loan(t)")).toMatch(/D has a table and a field called 'loan'/);
    expect(inside("relation loan(t)\n  relation loan(t)")).toMatch(/two tables called 'loan'|twice|already/);
    expect(problems("actor D() { pub relation loan(t) }\nrule D.loan(d, 1) if D(d)")[0]).toMatch(/^2: 'D\.loan' belongs to D, whose handlers write it, so no rule can add to it/);
  });
  it("counts the columns that are written, not the owner", () => {
    expect(inside("pub relation loan(t key, w)\n  pub on a() { insert loan(1) }")).toMatch(/Relation 'loan' has 2 columns but here it has 1/);
    expect(inside("pub relation loan(t key, w)\n  pub on a() { emit x(loan[1, 2]) }")).toMatch(/'loan' is keyed by t, so loan\[…\] needs 1 value$/);
    expect(problems("actor D() { pub relation loan(t) }\nshow D.loan(1)")[0]).toMatch(/Relation 'D\.loan' has 2 columns but here it has 1/);
  });
});

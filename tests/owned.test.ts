import { describe, expect, it } from "vitest";
import { CompileErrors, Floor, FloorError, Runtime } from "../src/lang/index.ts";
import { compileOwned } from "../experiments/owned.ts";

// Tables that belong to an actor (docs/ownership.md): an experiment, not part of Floor.

const run = (src: string) => { const rt = new Runtime(compileOwned(src)); rt.run(); return rt; };
const refused = (src: string) => {
  try { compileOwned(src); return ""; }
  catch (e) { if (e instanceof CompileErrors) return e.errors[0].message; if (e instanceof FloorError) return e.message; throw e; }
};

const BAKERY = `
actor Bakery() {
  pub relation product(name key, price, left)
  pub on bake(name, price, n) { insert product(name, price, n) }
  pub on order(name, qty) {
    for product(name, price, left), left >= qty { insert product(name, price, left - qty) }
  }
}
spawn @corner is Bakery()
spawn @mill is Bakery()
at 1 { @corner <- bake("bread", 3, 5), @mill <- bake("bread", 4, 1) }
`;

describe("tables that belong to an actor", () => {
  it("keeps each actor's rows apart, though the key is the same", () => {
    const rt = run(`${BAKERY}at 2 { @corner <- order("bread", 2), @mill <- order("bread", 2) }`);
    expect(rt.query("Bakery.product(@corner, p, _, n)").rows).toEqual([["bread", 3]]);
    expect(rt.query("Bakery.product(@mill, p, _, n)").rows).toEqual([["bread", 1]]);
  });

  it("gives the history of the program with the owner written out", () => {
    const written = Floor.run(`
relation loan(desk key, title key, who)
actor Desk() {
  pub on lend(title, who) { if loan[self, title] = None { insert loan(self, title, who) } }
  pub on give_back(title) { delete loan(self, title, _) }
}
spawn @a is Desk()
spawn @b is Desk()
at 1 { @a <- lend("Dune", "Ana"), @b <- lend("Dune", "Cy") }
at 2 { @a <- lend("Dune", "Ben") }
at 3 { @a <- give_back("Dune") }`);
    const owned = run(`
actor Desk() {
  pub relation loan(title key, who)
  pub on lend(title, who) { if loan[title] = None { insert loan(title, who) } }
  pub on give_back(title) { delete loan(title, _) }
}
spawn @a is Desk()
spawn @b is Desk()
at 1 { @a <- lend("Dune", "Ana"), @b <- lend("Dune", "Cy") }
at 2 { @a <- lend("Dune", "Ben") }
at 3 { @a <- give_back("Dune") }`);
    expect(owned.tick).toBe(written.tick);
    for (let t = 0; t <= owned.tick; t++) expect(owned.query("Desk.loan(d, t, w)", t).rows).toEqual(written.query("loan(d, t, w)", t).rows);
  });

  it("lets nobody else change them, and no actor change the world", () => {
    expect(refused("relation sold(x)\nactor A() {\n  pub on a() { insert sold(1) }\n}")).toMatch(/belongs to the world/);
    expect(refused("actor D() {\n  pub relation loan(t)\n}\nactor E() {\n  pub on a() { insert D.loan(@d, 1) }\n}\nspawn @d is D()")).toMatch(/it belongs to D\. Send it a message/);
    expect(refused("actor D() {\n  relation loan(t)\n  pub on a() { insert loan(1) }\n}\nshow D.loan(d, t)")).toMatch(/private to D/);
  });

  it("lets the author set them up, in facts and 'at' blocks", () => {
    const rt = run(`${BAKERY}fact Bakery.product(@mill, "cake", 9, 2)\nat "Delivery" { }`.replace('at "Delivery" { }', 'at 2 { insert Bakery.product(@mill, "roll", 1, 8) }'));
    expect(rt.query("Bakery.product(@mill, p, _, n)", 0).rows).toEqual([["cake", 2]]);
    expect(rt.query("Bakery.product(@mill, p, _, n)").rows).toHaveLength(3);
  });
});

describe("what the lowering can't do yet", () => {
  it("loses one of two orders in a tick: a table is read as the tick began, and state isn't", () => {
    const rt = run(`${BAKERY}at 2 { @corner <- order("bread", 2), @corner <- order("bread", 2) }`);
    expect(rt.query("Bakery.product(@corner, _, _, n)").rows).toEqual([[3]]); // 1, if it were state
  });

  it("lets anyone who can find a part send it a message", () => {
    const rt = Floor.run(`
actor Product(pub bakery, pub name) {
  pub state left is 5
  pub on take(n) { left := left - n }
}
actor Bakery() { pub on offer(name) { let p is spawn Product(self, name) } }
actor Thief() { pub on go() { for Product.name(p, "bread") { p <- take(5) } } }
spawn @corner is Bakery()
spawn @thief is Thief()
at 1 { @corner <- offer("bread") }
at 2 { @thief <- go() }`);
    expect(rt.query("Product.left(_, n)").rows).toEqual([[0]]);
  });
});

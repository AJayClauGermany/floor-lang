import { describe, expect, it } from "vitest";
import { Floor, PRESETS, Syntax, samePrograms, show } from "../src/lang/index.ts";

describe("one relation interface", () => {
  it("selects and looks up stored, derived and computed rows", () => {
    const rt = Floor.run(`
      relation stored(n key, y)
      fact stored(4, 16), stored(-4, 16)
      fn square(n: Number): Number is n * n
      relation derived(n key, y)
      rule derived(n, y) if stored(n, _), square(n, y)
      fn pure(n: Number) = square[n]
    `);
    for (const name of ["stored", "derived", "square"]) {
      expect(rt.relInfo(name)?.keys).toEqual([0]);
      expect(rt.select(name, [4, null])).toEqual([[4, 16]]);
      expect(rt.select(name, [null, 16])).toEqual([[-4, 16], [4, 16]]);
      expect(show(rt.evalExpr(`${name}[4]`))).toBe("Some(16)");
    }
    expect(show(rt.evalExpr("pure(4)"))).toBe("Some(16)");
    expect(() => rt.select("square", [null, null])).toThrow(/can't be listed/);
    expect(() => rt.relation("square")).toThrow(/computed on demand/);
    expect(rt.base.has("square")).toBe(false);
  });

  it("tracks reads through computed lookups, even at historical ticks", () => {
    const src = `
      actor Meter() { pub state n = 0  pub on set(x) { n := x } }
      spawn @m = Meter()
      fn level(m) ! reads is getOr(Meter.n[m], 0)
      rule current(n) if Some(n) = level[@m]
      at 1 { @m <- set(9) }
    `;
    const rt = Floor.run(src);
    expect(rt.select("current", [null], 0)).toEqual([[0]]);
    expect(rt.select("current", [null])).toEqual([[9]]);
    expect(() => Floor.compile(src + "fn bad() = level[@m]")).toThrow(/functions are pure/);
  });
});

describe("records, actors and scenes", () => {
  const src = `
    record Pair(left: Number, right: Number)
    fn flip(p: Pair): Pair is Pair(p.right, p.left)
    actor Switch() {
      pub state a = 1
      pub state b = 2
      pub on swap() { let was = a, a := b, b := was }
    }
    spawn @s = Switch()
    rule setting(p) if Switch.a(@s, x), Switch.b(@s, y), p = Pair(x, y)
    at "Before" {}
    at "Swap" { @s <- swap() }
    at "After" {}
    test "simultaneous" {
      expect setting(Pair(2, 1)) at "Swap"
      without "Swap" { expect setting(Pair(1, 2)) at "After" }
      without "After" { expect now(3) at "After" }
    }
  `;

  it("distinguishes named records from anonymous records and actor identities", () => {
    const rt = Floor.start(src);
    expect(rt.evalExpr("Pair(1, 2).left")).toBe(1);
    expect(rt.evalExpr("Pair(1, 2) == Pair(1, 2)")).toBe(true);
    expect(rt.evalExpr("Pair(1, 2) == {left: 1, right: 2}")).toBe(false);
    expect(() => Floor.compile("record Pair(x, x)")).toThrow(/Duplicate field in record 'Pair'/);
    expect(() => Floor.compile(src + "spawn @x = Pair(1, 2)")).toThrow(/Unknown actor class/);
  });

  it("changes only the receiving actor's next fields", () => {
    const rt = Floor.run(src);
    expect(rt.prog.actorOnly).toBe(true);
    expect(rt.actors.size).toBe(1);
    expect(show(rt.evalExpr("flip(Pair(1, 2))"))).toBe("Pair(2, 1)");
    expect(rt.history.map(t => t.labels[0])).toEqual(["initial state", "Before", "Swap", "After"]);
    expect(Floor.test(src)[0].passed).toBe(true);
    expect(() => Floor.compile("---\nsyntax: 3\n---\n" + src.replace("swap() { let was = a, a := b, b := was }", "swap() => { a: b, a: a }"))).toThrow(/twice/);
    expect(() => Floor.compile(src.replace("a := b", "other := b"))).toThrow(/no state field/);
  });

  it("guards scene ownership and scheduling", () => {
    expect(() => Floor.compile(src + 'at "Test" { insert p(1) }')).toThrow(/through actors/);
    expect(() => Floor.compile(src + 'actor X() { pub on steal() { delete p(@s) } }')).toThrow(/Only the owner/);
    expect(() => Floor.compile(src + 'at "Before" {}')).toThrow(/two 'at' blocks called "Before"/);
    expect(() => Floor.compile(src + 'at 4 {}')).toThrow(/not both/);
    expect(() => Floor.compile(src.replace('without "Swap"', 'without "Missing"'))).toThrow(/no 'at' block called "Missing"/);
  });

  it("round trips the same model in every preset", () => {
    const model = Floor.compile(src).source;
    for (const p of PRESETS) {
      const syntax = new Syntax(p.options);
      const text = syntax.print(model);
      expect(samePrograms(model, syntax.parse(text)), p.id).toBe(true);
      expect(Floor.test(text, { syntax })[0].passed, p.id).toBe(true);
    }
  });
});

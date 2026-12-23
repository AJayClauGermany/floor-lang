import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, show } from "../src/lang/index.ts";

const actorOnly = { actorOnly: true };

describe("actor-only transitions", () => {
  it("checks ownership after alias expansion, including deletes and nested writes", () => {
    const program = (body: string) => `
      relation knows(who, what)
      relation known_by(what, who) = knows(who, what)
      actor Person() { pub on hear(x) { ${body} } }
    `;
    for (const body of ["insert knows(@other, x)", "if true { delete knows(_, x) }", "insert known_by(self, x)"]) {
      expect(() => Floor.compile(program(body), actorOnly)).toThrow(/Only the owner/);
    }
    expect(() => Floor.compile(program("insert known_by(x, self)  delete knows(self, _)"), actorOnly)).not.toThrow();
    expect(() => Floor.compile(`relation slot(who, k key, v)
      actor A() { pub on save() { insert slot(self, 1, 2) } }`, actorOnly)).toThrow(/key .* must include its owner/);
  });

  it("lets scenes request changes but not perform them", () => {
    for (const stmt of ["insert p(1)", "delete p(_)", "let a = spawn A() "]) {
      const src = `actor A() {}\nrelation p(x)\nat 1 { ${stmt} }`;
      expect(() => Floor.compile(src, actorOnly)).toThrow(/Facts change through actors/);
      expect(() => Floor.compile(src)).not.toThrow();
    }
  });

  it("infers local changes without hiding them or permitting undeclared sends", () => {
    const src = `actor A() {
      pub state n = 0
      pub on bump() ! emits { n := n + 1  insert count_at(self, n)  emit saw(n) }
    }`;
    const prog = Floor.compile(src, actorOnly);
    expect(prog.effects.rows.find(r => r.label === "on A.bump")?.effects).toEqual(["state", "writes", "emits"]);
    expect(() => Floor.compile(src.replace("emit saw(n)", "self <- bump()"), actorOnly)).toThrow(/sends 'bump'/);
  });

  it("reads fields as keyed snapshot relations even while the owner edits its draft", () => {
    const rt = Floor.run(`
      actor Counter(pub label) {
        state hidden = 42
        pub state n = 0
        pub on bump() { n := n + 1  emit saw(n, Counter.n[self]) }
      }
      spawn @a = Counter("A")
      rule doubled(c, n * 2) if Counter(c), Some(n) = Counter.n[c]
      at 1 { @a <- bump()  @a <- bump() }
    `, actorOnly);
    expect(rt.history[1].effects.map(e => e.args.map(show))).toEqual([["1", "Some(0)"], ["2", "Some(0)"]]);
    expect(rt.query("doubled(@a, x)").rows).toEqual([[4]]);
    expect(show(rt.evalExpr("Counter.n[@a]", 0))).toBe("Some(0)");
    expect(show(rt.evalExpr("Counter.label[@a]"))).toBe('Some("A")');
    expect(show(rt.evalExpr("Counter.n[@missing]"))).toBe("None");
    expect(() => rt.evalExpr("Counter.hidden[@a]")).toThrow(/private to Counter/);
    expect(() => Floor.compile("actor A() { pub state n = 1 }\nfn bad(a) = A.n[a]", actorOnly)).toThrow(/functions are pure/);
  });

  it("publishes input, handler and reaction effects together, or none on rejection", () => {
    const seen: string[] = [];
    const rt = Floor.start(`
      actor Child() {}
      actor Parent() {
        pub state n = 0
        pub on set(x) {
          n := x
          let child = spawn Child()
          insert adopted(self, child)
          emit changed(x)
        }
      }
      spawn @p = Parent()
      never "negative" if Parent.n(_, n), n < 0
      when now(t), t > 0 { emit clock(t)  @p <- set(t) }
    `, { ...actorOnly, onEffect: e => seen.push(`${e.tick}:${e.name}:${show(rt.evalExpr("Parent.n[@p]"))}`) });
    const bad = rt.perform("emit input()  @p <- set(-1)");
    expect(bad).toMatchObject({ rejected: true, effects: [], spawned: [], reactions: [], sent: 0 });
    expect(rt.relation("adopted")).toEqual([]);
    expect(seen).toEqual([]);
    const good = rt.perform("emit input()  @p <- set(3)");
    expect(good.spawned).toEqual(["child1"]);
    expect(good.effects.map(e => e.name)).toEqual(["input", "changed", "clock"]);
    expect(seen).toEqual(["2:input:Some(3)", "2:changed:Some(3)", "2:clock:Some(3)"]);
  });

  it("propagates only credible reports and rejects invalid evidence in The Lighthouse", () => {
    const src = readFileSync(new URL("../examples/05-story.floor", import.meta.url), "utf8");
    expect(Floor.test(src, actorOnly).map(t => t.passed)).toEqual([true, true, true]);
    const rt = Floor.run(src, actorOnly);
    const strongest = 0.75 / (1 + 1 / 64);
    expect(rt.query("report(@ben, _, p)", 4).rows).toEqual([[0.5625], [strongest]]);
    expect(rt.query("confidence(@ben, _, p)", 5).rows).toEqual([[strongest / (1 + 1 / 64)]]);
    rt.send("@ben", "learn", ["rumour", "Ana", 0.4]);
    expect(rt.step().sent).toBe(0);
    expect(rt.query('knows(@ben, "rumour")').rows).toEqual([]);
    rt.send("@ben", "learn", ["rumour", "Ana", 1.2]);
    rt.send("@ben", "go", ["village"]);
    expect(rt.step()).toMatchObject({ rejected: true, effects: [], sent: 0 });
    // The invalid input rolled back, but one tick of time passed.
    expect(rt.query('report(@ben, "rumour", p)').rows).toEqual([[0.4]]);
    expect(rt.query('confidence(@ben, "rumour", p)').rows).toEqual([[0.4 / (1 + 1 / 64)]]);
    expect(show(rt.evalExpr("Character.place[@ben]"))).toBe('Some("harbour")');
  });

  it("isolates queued inputs and historical values from host edits", () => {
    const rt = Floor.start(`
      actor Box() {
        pub state items = []
        pub on put(xs) { items := xs  emit saved(items) }
      }
      spawn @box = Box()
    `, { ...actorOnly, onEffect: e => (e.args[0] as number[]).push(99) });
    const removed: string[] = [];
    rt.watch("Box.items(@box, xs)", (result, _, change) => {
      removed.push(...change.removed.map(row => show(row[0])));
      (result.rows[0][0] as number[]).push(88);
    });
    const items = [1];
    rt.send("@box", "put", [items]);
    items.push(2);
    expect(rt.step().effects[0].args).toEqual([[1]]);
    items.push(3);
    rt.send("@box", "put", [[4]]);
    rt.step();
    expect(removed).toEqual(["[]", "[1]"]);
    expect(rt.query("Box.items(@box, xs)", 1).rows).toEqual([[[1]]]);
  });
});

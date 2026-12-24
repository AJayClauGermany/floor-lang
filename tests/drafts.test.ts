// What an actor sees of its own tables during a tick (semantics/drafts.ts).
import { describe, expect, it } from "vitest";
import { compile, Floor, PRESETS, show, Syntax, DEFAULT_SYNTAX, convert, type Runtime } from "../src/lang/index.ts";

const BAKERY = `actor Bakery() {
  pub relation product(name key, price, left)
  pub relation sold(to, name)
  pub on bake(name, price, n) { insert product(name, price, n) }
  pub on order(name, who) {
    for product(name, price, left), left > 0 {
      insert product(name, price, left - 1)
      insert sold(who, name)
    }
    if product[name] = None { emit unknown(name) }
  }
}
spawn @corner is Bakery()
spawn @mill is Bakery()
`;
const rows = (rt: Runtime, rel: string) => rt.relation(rel).map((r) => r.map(show).join(" ")).sort();
const effects = (rt: Runtime, tick = 1) => rt.history[tick].effects.map((e) => e.args.map(show).join(" "));
/** What a handler of one actor emits, message by message. */
const said = (body: string, rest = "", more = "") => effects(Floor.run(`actor A() {\n  pub relation t(k key, v)\n  pub relation log(x)\n  state n is 0\n  pub on go(k, v) { ${body} }\n  ${more}\n}\nspawn @a is A()\nspawn @b is A()\n${rest}`));

describe("messages in one tick", () => {
  it("each find the actor's tables as the last one left them", () => {
    const rt = Floor.run(`${BAKERY}fact Bakery.product(@corner, "bread", 3, 1)
at 1 { @corner <- order("bread", "Ana"), @corner <- order("bread", "Ben") }`);
    expect(rows(rt, "Bakery.sold")).toEqual(['@corner "Ana" "bread"']);
    expect(rows(rt, "Bakery.product")).toEqual(['@corner "bread" 3 0']);
  });

  it("find what an earlier message put there, and what this one did", () => {
    const rt = Floor.run(`${BAKERY}at 1 { @corner <- order("cake", "Ana"), @corner <- bake("cake", 9, 2), @corner <- order("cake", "Ben"), @mill <- order("cake", "Cy") }`);
    expect(effects(rt)).toEqual(['"cake"', '"cake"']); // before it was baked, and at the mill
    expect(rows(rt, "Bakery.sold")).toEqual(['@corner "Ben" "cake"']);
  });

  it("see nothing of one that failed", () => {
    expect(said("insert t(k, v) insert log(1 / v) emit x(t[k], len([y for log(y)]))", "at 1 { @a <- go(1, 0), @a <- go(2, 1), @a <- go(1, 0), @a <- see() }", "pub on see() { emit x([k for t(k, _)]) }"))
      .toEqual(["Some(1) 1", "[2]"]);
    // the table had been read, with the change, before the message failed
    expect(said("insert t(k, v) let was is t[k] insert log(1 / v)", "at 1 { @a <- go(1, 0), @a <- see() }", "pub on see() { emit x(t[1]) }")).toEqual(["None"]);
  });

  it("start from what an at block set up in the same tick", () => {
    const rt = Floor.run(`${BAKERY}fact Bakery.product(@corner, "tart", 5, 4)
at 1 {
  insert Bakery.product(@corner, "bread", 3, 1)
  delete Bakery.product(_, "tart", _, _)
  insert Bakery.product(@mill, "rye", 3, 1)
  @corner <- order("bread", "Ana"), @corner <- order("bread", "Ben"), @corner <- order("tart", "Ana"), @corner <- order("rye", "Ana")
}`);
    expect(effects(rt)).toEqual(['"tart"', '"rye"']);
    expect(rows(rt, "Bakery.product")).toEqual(['@corner "bread" 3 0', '@mill "rye" 3 1']);
  });
});

describe("the actor's own name for a table", () => {
  const twice = "at 1 { @a <- go(1, 10), @a <- go(2, 20) }";
  it.each([
    ["a lookup", "insert t(k, v) emit x(t[1], t[2])", ["Some(10) None", "Some(10) Some(20)"]],
    ["a comprehension", "emit x([w for t(_, w)]) insert t(k, v) emit x([w for t(_, w)])", ["[]", "[10]", "[10]", "[10, 20]"]],
    ["a condition", "insert t(k, v) emit x(t(1, 10), not t(2, _))", ["true true", "true false"]],
    ["a loop", "insert t(k, v) for t(j, w) { emit x(j, w) }", ["1 10", "1 10", "2 20"]],
    ["what was deleted", "insert t(k, v) delete t(1, _) emit x(t[1], t[k])", ["None None", "None Some(20)"]],
    ["a row replaced", "insert t(1, v) emit x([w for t(1, w)])", ["[10]", "[20]"]],
    ["a sum", "insert t(k, v) emit x(sum([w for t(_, w)]), len([j for t(j, _)]))", ["10 1", "30 2"]],
    ["a lambda", "insert t(k, v) let f is (j => t[j]) emit x([1, 2].map(f))", ["[Some(10), None]", "[Some(10), Some(20)]"]],
    ["forall", "insert t(k, v) emit x([0 for now(_), forall t(_, w) { w < 15 }])", ["[0]", "[]"]],
  ])("reads it as it is now: %s", (_, body, out) => {
    expect(said(body, twice)).toEqual(out);
  });

  it("goes through every guard", () => {
    const rt = Floor.run(`actor Desk() {
  pub relation seat(n key, who)
  pub on book(n, who) if seat[n] = None { insert seat(n, who) }
  pub on book(n, who) { emit taken(n, who) }
}
spawn @desk is Desk()
at 1 { @desk <- book(1, "Ann"), @desk <- book(1, "Ben") }`);
    expect(rows(rt, "Desk.seat")).toEqual(['@desk 1 "Ann"']);
    expect(effects(rt)).toEqual(['1 "Ben"']);
  });

  it("leaves nothing to warn about", () => {
    expect(compile("actor Desk() {\n  pub relation seat(n key, who)\n  pub on book(n, who) { if seat[n] = None { insert seat(n, who) } }\n}\nspawn @desk is Desk()").warnings).toEqual([]);
  });

  it("loops over the rows there were when the loop began", () => {
    expect(said("insert t(k, v) for t(j, w), w < 50 { insert t(j + 1, w + 10) } emit x([j for t(j, _)])", "at 1 { @a <- go(1, 10) }")).toEqual(["[1, 2]"]);
  });
});

describe("what everyone sees", () => {
  it("is the table as it was when the tick began, by its full name, in functions and in rules", () => {
    const src = `rule any(k) if A.t(_, k, _)
fn all() ! reads is [k for A.t(_, k, _)]
fact A.t(@a, 0, 0)
at 1 { @a <- go(1, 10), @b <- go(5, 50) }`;
    expect(said("insert t(k, v) emit x([j for t(j, _)], [j for A.t(self, j, _)], A.t[self, 1], all(), [j for any(j)])", src))
      .toEqual(["[0, 1] [0] None [0] [0]", "[5] [] None [0] [0]"]);
  });

  it("changes when the tick ends, for the same history in either order of the actors", () => {
    const src = `${BAKERY}fact Bakery.product(@corner, "bread", 3, 1), Bakery.product(@mill, "bread", 4, 1)
at 1 { @corner <- order("bread", "Ana"), @mill <- order("bread", "Ben"), @corner <- order("bread", "Cy"), @mill <- order("bread", "Dov") }`;
    const run = (back: boolean) => {
      const rt = Floor.start(src, { deliveryOrder: (ms) => (back ? [...ms].sort((x, y) => y.to.id.localeCompare(x.to.id)) : [...ms]) });
      rt.step(); rt.step();
      return [rows(rt, "Bakery.sold"), rows(rt, "Bakery.product")];
    };
    expect(run(true)).toEqual(run(false));
    expect(run(false)[0]).toEqual(['@corner "Ana" "bread"', '@mill "Ben" "bread"']);
  });

  it("is untouched when the tick is rejected", () => {
    const rt = Floor.run(`${BAKERY}fact Bakery.product(@corner, "bread", 3, 2)
never "sold out" if Bakery.product(_, _, _, 0)
at 1 { @corner <- order("bread", "Ana"), @corner <- order("bread", "Ben") }
at 2 { @corner <- order("bread", "Cy") }`);
    expect(rt.history.map((r) => r.rejected)).toEqual([false, true, false]);
    expect(rows(rt, "Bakery.product")).toEqual(['@corner "bread" 3 1']);
  });
});

describe("many changes in one tick", () => {
  it("give what one message a tick gives, for random messages", () => {
    // Every handler reads only by the actor's own names, so when a message comes makes no difference to it.
    const src = `actor A() {
  pub relation t(k key, v)
  pub relation u(x, y)
  pub on put(k, v) { insert t(k, t[k].getOr(0) + v)  if t[k].getOr(0) > 9 { delete t(k, _) insert u(k, len([1 for u(_, _)])) } }
  pub on drop(k) { for t(j, v), j >= k { delete t(j, _) insert u(j, v) }  delete u(k, _) }
  pub on fold(k) { let s is sum([v for t(_, v)])  if s > 0 and not u(k, s) { insert u(k, s) insert t(k, 1) } }
}
spawn @a is A()`;
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let round = 0; round < 40; round++) {
      const msgs = Array.from({ length: 30 }, (): [string, number[]] => { const k = rnd(5); return ([["put", [k, 1 + rnd(5)]], ["put", [k, 1 + rnd(5)]], ["drop", [k]], ["fold", [k]]] as [string, number[]][])[rnd(4)]; });
      const once = Floor.start(src), each = Floor.start(src);
      once.step(); each.step();
      for (const [m, args] of msgs) { once.send("@a", m, args); each.send("@a", m, args); each.step(); }
      once.step();
      expect([rows(once, "A.t"), rows(once, "A.u")], `round ${round}`).toEqual([rows(each, "A.t"), rows(each, "A.u")]);
    }
  });

  it("are all there in a count that is too large to list", () => {
    // worked out one variable at a time (eliminate.ts): 70 ** 3 solutions
    expect(said("for i in range(0, 70) { insert t(i, v) } emit x(len([0 for t(a, w), t(b, w), t(c, w)]), len([0 for A.t(_, a, w), A.t(_, b, w)]))", "at 1 { @a <- go(1, 1) }")).toEqual(["343000 0"]);
  });

  it("take time for each change, not for each pair", () => {
    const rt = Floor.start(`actor A() {
  pub relation t(k key, v)
  pub relation other(x)
  pub on go(n) { if n > 0 { insert t(n, len([x for other(x)]))  self <- done() } }
  pub on fill(n) { for i in range(0, n) { insert t(i, t[i - 1].getOr(0) + 1) } }
  on done() { }
}
spawn @a is A()`);
    rt.step();
    rt.send("@a", "fill", [5000]);
    for (let i = 0; i < 5000; i++) rt.send("@a", "go", [5000 + i]);
    const t0 = performance.now();
    rt.step();
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(rt.select("A.t", [null, 4999, null]).map((r) => r.map(show).join(" "))).toEqual(["@a 4999 5000"]);
  });
});

it("reads the same in every notation", () => {
  const src = `${BAKERY}fact Bakery.product(@corner, "bread", 3, 1)
at 1 { @corner <- order("bread", "Ana"), @corner <- order("bread", "Ben") }`;
  for (const p of PRESETS) {
    const syntax = new Syntax(p.options);
    expect(rows(Floor.run(convert(src, DEFAULT_SYNTAX, syntax), { syntax }), "Bakery.sold"), p.id).toHaveLength(1);
  }
});

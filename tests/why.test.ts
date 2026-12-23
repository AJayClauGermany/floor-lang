import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, formatWhy, formatWhyNot, show, type Runtime, type Why } from "../src/lang/index.ts";

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Every rule step of the explanation is a real derivation, and it reaches input facts. */
function checkTree(rt: Runtime, w: Why, tick: number, seen = 0): number {
  const rec = rt.history[tick];
  const set = rec.derived.get(w.rel) ?? rec.base.get(w.rel);
  expect(set?.has(w.tuple), `${w.text} holds`).toBe(true);
  expect(w.how.k, w.text).not.toBe("unknown");
  if (w.how.k !== "rule") return seen + 1;
  for (const p of w.how.premises) {
    if (p.k !== "fact") continue;
    expect(p.why, `${p.text} is explained`).toBeDefined();
    seen = checkTree(rt, p.why!, tick, seen);
  }
  return seen + 1;
}

describe("why", () => {
  it("follows rules down to the facts the program started with", () => {
    const rt = Floor.run(readFileSync(new URL("../examples/02-logic.floor", import.meta.url), "utf8"));
    const [w] = rt.why(`generation("Finn", g)`);
    expect(w.text).toBe(`generation("Finn", 3)`);
    expect(w.how.k).toBe("rule");
    checkTree(rt, w, rt.tick);
    const text = formatWhy(w);
    expect(text).toContain(`generation("Ada", 0)`);
    expect(text).toContain(`born("Ada", 1950)  — a fact (line 10)`);
    expect(text).toContain(`not parent(_, p): no parent(_, "Ada")`);
  });

  it("gives finite explanations for recursive rules, even around cycles", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed);
      const n = 3 + Math.floor(r() * 5);
      const edges = new Set<string>();
      for (let i = 0; i < n * 2; i++) edges.add(`edge(${Math.floor(r() * n)}, ${Math.floor(r() * n)})`);
      const rt = Floor.run(`relation edge(a, b)
        fact ${[...edges].join(", ")}
        rule reach(a, b) if edge(a, b)
        rule reach(a, c) if reach(a, b), reach(b, c)
        rule far(a, c) if reach(a, c), not edge(a, c)`);
      for (const rel of ["reach", "far"]) {
        for (const t of rt.history[0].derived.get(rel)!.sorted()) {
          const w = rt.whyFact(rel, t, 0, { depth: 10_000, nodes: 100_000 });
          checkTree(rt, w, 0);
        }
      }
    }
  });

  it("names the message that inserted a fact or changed an actor's state", () => {
    const rt = Floor.run(`
      actor Eye(name) {
        pub state looks = 0
        pub relation seen(who, what)
        pub on see(x) { insert seen(name, x)  looks := looks + 1 }
      }
      spawn @e = Eye("eve")
      at 2 { @e <- see("owl") }
    `);
    const [w] = rt.why(`Eye.seen(@e, "eve", "owl")`);
    expect(w.how).toMatchObject({ k: "input", since: 2, by: { from: "@e", message: 0 } });
    expect(rt.history[2].messages[0].name).toBe("see");
    const [s] = rt.why(`Eye.looks(@e, n)`);
    expect(s.how).toMatchObject({ k: "state", since: 2, actor: "e", messages: [0] });
    const [k] = rt.why(`Eye(@e)`);
    expect(k.how).toMatchObject({ k: "spawned", since: 0 });
  });

  it("explains a reaction's answers through its view", () => {
    const rt = Floor.run(readFileSync(new URL("../examples/05-story.floor", import.meta.url), "utf8"));
    const rec = rt.history.find((r) => r.reactions.length)!;
    const r = rec.reactions[0];
    const w = rt.prog.whens[r.when];
    const tuple = w.plan.locals.map((n) => r.bindings.find(([k]) => k === n)![1]);
    const why = rt.whyFact(w.view!, tuple, rec.tick);
    expect(why.text).toBe("when #1");
    expect(why.how).toMatchObject({ k: "rule", view: true });
    checkTree(rt, why, rec.tick);
    expect(formatWhy(why)).toContain("its query holds");
  });

  it("explains every derived fact of every example at every tick", () => {
    const dir = new URL("../examples/", import.meta.url);
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".floor"))) {
      const rt = Floor.run(readFileSync(new URL(f, dir), "utf8"));
      for (const rec of rt.history) {
        for (const [rel, set] of rec.derived) {
          for (const t of set.sorted()) expect(rt.whyFact(rel, t, rec.tick, { depth: 0 }).how.k, `${f} t${rec.tick} ${rel}`).toBe("rule");
          // and every derived fact that went away is ruled out by each of its rules
          for (const t of rec.changes.get(rel)?.removed ?? []) {
            const n = rt.whyNotFact(rel, t, rec.tick);
            expect(n.present).toEqual([]);
            expect(n.rules.length).toBeGreaterThan(0);
            for (const m of n.rules) expect(m.reason, `${f} t${rec.tick} ${rel}(${t.map(show)})`).not.toBe("");
          }
        }
      }
    }
  });
});

describe("why not", () => {
  const src = `
    type Mood = Calm | Angry
    relation friends(a, b)
    relation mood(who, m)
    fact friends(@ann, @bob), mood(@bob, Angry)
    actor P() { pub on hi() { } }
    spawn @ann = P()
    spawn @bob = P()
    spawn @cy = P()
    rule friend(a, b) if friends(a, b)
    rule friend(a, b) if friends(b, a)
    rule calm(x) if friend(x, _), not mood(x, Angry)
    rule score(x, s) if friend(x, y), s = len([z for friend(y, z)]), s > 1
    rule vip("boss") if friends(@ann, _)
  `;
  const rt = Floor.run(src);

  it("shows, for each rule, the first item that rules everything out", () => {
    const w = rt.whyNot("friend(@cy, x)");
    expect(w.present).toEqual([]);
    expect(w.rules.map((m) => [m.item, m.reason])).toEqual([
      ["friends(a, b)", "No friends row matches friends(@cy, _): no row has @cy in 'a'"],
      ["friends(b, a)", "No friends row matches friends(_, @cy): no row has @cy in 'b'"],
    ]);
    expect(formatWhyNot(w)).toContain("rule at line 10: friends(a, b) — No friends row");
  });

  it("points at the fact that blocks a not, and at the missing fact behind a failed atom", () => {
    const w = rt.whyNot("calm(@bob)");
    expect(w.rules[0].item).toBe("not mood(x, Angry)");
    expect(w.rules[0].reason).toBe("mood(@bob, Angry) holds");
    expect(w.rules[0].next).toBeUndefined(); // mood is an input: nothing further to ask
    const c = rt.whyNot("calm(@cy)");
    expect(c.rules[0].next).toMatchObject({ k: "whyNot", rel: "friend", text: "friend(@cy, _)" });
  });

  it("reports false conditions, values that differ and rule heads that can't match", () => {
    expect(rt.whyNot("score(@ann, s)").rules[0]).toMatchObject({ item: "s > 1", reason: "It is false for s = 1" });
    expect(rt.whyNot("score(@ann, 5)").rules[0]).toMatchObject({ reason: "It gives 1, but s = 5" });
    expect(rt.whyNot(`vip("me")`).rules[0].reason).toBe(`This rule's c1 is "boss", never "me"`);
  });

  it("says when a value can't be in a column at all", () => {
    const w = rt.whyNot(`friend("ann", x)`);
    expect(w.rules[0].reason).toContain(`no row has "ann" in 'a' (a string; the column holds P)`);
  });

  it("says when an input fact was deleted, and by whom", () => {
    const r = Floor.run(`
      fact K.lamp(@k, true)
      actor K() { pub relation lamp(on)  pub on off() { delete lamp(true) } }
      spawn @k = K()
      at 1 { @k <- off() }
    `);
    const w = r.whyNot("K.lamp(@k, true)");
    expect(w.removed).toMatchObject({ tick: 1, kind: "deleted", by: { from: "@k", message: 0 } });
    expect(formatWhyNot(w)).toBe("K.lamp(@k, true) is not there: it was deleted at tick 1 by @k");
    expect(formatWhyNot(r.whyNot("K.lamp(@k, false)"))).toBe("K.lamp(@k, false) is not there: it is not a fact, and nothing has inserted it");
  });

  it("explains a whole query", () => {
    const w = rt.whyNot("friend(x, y), mood(x, Angry), x != @bob");
    expect(w.rel).toBe("");
    expect(w.rules[0]).toMatchObject({ item: "x != @bob", reason: "It is false for x = @bob" });
    expect(rt.whyNot("friend(x, y), mood(y, Angry)").present.length).toBe(1);
  });
});

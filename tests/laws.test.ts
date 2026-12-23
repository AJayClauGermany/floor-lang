import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, Runtime, compile, show, type Message, type TickRecord } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";

// The laws Floor promises, one test (or group) each. docs/foundations.md (Part 5)
// says where each comes from. Several are also checked elsewhere, as a side effect
// of other tests; here each is stated once, in its own words, so that a change that
// breaks one fails a test named after it.

const dir = new URL("../examples/", import.meta.url);
const examples = readdirSync(dir).filter((f) => f.endsWith(".floor")).map((f) => [f, readFileSync(new URL(f, dir), "utf8")] as const);

const rows = (set: { sorted(): readonly (readonly unknown[])[] } | undefined) =>
  (set?.sorted() ?? []).map((t) => (t as Parameters<typeof show>[0][]).map(show).join(",")).join(" ");
const sortedText = (xs: string[]) => [...xs].sort().join("\n");
const msgText = (m: Message & { status?: string }) => `${m.from} -> @${m.to.id} ${m.name}(${m.args.map(show).join(", ")})${m.status ? ` [${m.status}]` : ""}`;

/** Everything a tick produced, as text, with lists that have no meaningful order sorted. */
function tickText(rec: TickRecord, pending: readonly Message[]): Record<string, string> {
  const rels = (m: Map<string, { sorted(): readonly (readonly unknown[])[] }>) =>
    [...m].filter(([r]) => r !== "now" && !r.startsWith("%prev.")).sort(([a], [b]) => a.localeCompare(b)).map(([r, s]) => `${r}: ${rows(s)}`).join("\n");
  return {
    rejected: String(rec.rejected),
    base: rels(rec.base),
    derived: rels(rec.derived),
    actors: [...rec.actors.values()].map((a) => `@${a.id} ${[...a.fields].map(([k, v]) => `${k}=${show(v)}`).join(" ")}`).sort().join("\n"),
    messages: sortedText(rec.messages.map(msgText)),
    effects: sortedText(rec.effects.map((e) => `${e.name}(${e.args.map(show).join(", ")}) from ${e.from}`)),
    violations: sortedText(rec.violations.map((v) => `${v.level} ${v.message}`)),
    errors: sortedText(rec.errors.map((e) => e.message)),
    sent: sortedText(pending.map(msgText)),
  };
}

/** Run to tick `upto`, with `order` applied to the messages of tick `at` only. */
function runTo(src: string, upto: number, at = -1, order?: (ms: readonly Message[]) => Message[]): Runtime {
  const rt = Floor.start(src, { deliveryOrder: (ms, t) => (t === at && order ? order(ms) : [...ms]) });
  while (rt.tick < upto) rt.step();
  return rt;
}

/** Deliver to actors in the reverse order of their first message, keeping each actor's own messages in order. */
function otherActorsFirst(ms: readonly Message[]): Message[] {
  const groups = new Map<string, Message[]>();
  for (const m of ms) {
    if (!groups.has(m.to.id)) groups.set(m.to.id, []);
    groups.get(m.to.id)!.push(m);
  }
  return [...groups.values()].reverse().flat();
}

describe("law: determinism", () => {
  // The same program with the same inputs gives the same history (synchronous languages).
  for (const [f, src] of examples) {
    it(f, () => {
      const a = Floor.run(src), b = Floor.run(src);
      expect(b.history.length).toBe(a.history.length);
      a.history.forEach((rec, i) => expect(tickText(b.history[i], []), `tick ${i}`).toEqual(tickText(rec, [])));
    });
  }
});

describe("law: each tick's derived facts are the unique model of its rules", () => {
  // Stratified Datalog has one perfect model; however the engine got there
  // (skipped, incremental, delete and re-derive), it must be that model.
  for (const [f, src] of examples) {
    it(f, () => {
      const rt = Floor.run(src);
      for (const rec of rt.history) {
        const scratch = evaluate(rt.prog, rec.base, null, new Map());
        for (const [rel, set] of scratch.derived) expect(rows(rec.derived.get(rel)), `${rel} at tick ${rec.tick}`).toBe(rows(set));
      }
    });
  }
});

describe("law: messages to different actors commute", () => {
  // Within a tick, delivering messages to different actors in another order gives the
  // same tick, as long as each actor gets its own messages in the order they were sent
  // (actors). The exceptions are writes that don't commute: below.
  for (const [f, src] of examples) {
    it(f, () => {
      const last = Floor.run(src).tick;
      let reordered = 0;
      for (let t = 1; t <= last; t++) {
        const plain = runTo(src, t);
        const msgs = plain.history[t].messages;
        if (new Set(msgs.map((m) => m.to.id)).size < 2) continue;
        reordered++;
        const other = runTo(src, t, t, otherActorsFirst);
        expect(other.history[t].messages.map((m) => m.to.id), `tick ${t} was reordered`).not.toEqual(msgs.map((m) => m.to.id));
        expect(tickText(other.history[t], other.pending), `tick ${t}`).toEqual(tickText(plain.history[t], plain.pending));
      }
      if (f.startsWith("05")) expect(reordered).toBeGreaterThan(0);
    });
  }

  const twoWriters = (body: string) => `
    relation p(x)
    relation slot(k key, v)
    actor W() { pub on go(n) { ${body} } }
    spawn @a = W()
    spawn @b = W()
    at 1 { @a <- go(1)  @b <- go(2) }
  `;
  const final = (src: string, order?: (ms: readonly Message[]) => Message[]) => tickText(runTo(src, 1, 1, order).history[1], []).base;

  it("holds for inserts and deletes of different facts", () => {
    const src = twoWriters(`insert p(n)  delete p(n + 10)`);
    expect(final(src, otherActorsFirst)).toBe(final(src));
  });
  it("does not hold when one actor inserts a fact another deletes: the last one wins", () => {
    const src = twoWriters(`if n == 1 { insert p(7) } else { delete p(7) }`);
    expect(final(src, otherActorsFirst)).not.toBe(final(src));
  });
  it("does not hold when two actors upsert the same key: the last one wins", () => {
    const src = twoWriters(`insert slot("k", n)`);
    expect(final(src, otherActorsFirst)).not.toBe(final(src));
  });
});

describe("law: a tick is atomic", () => {
  // A tick that a `never` check rejects changes nothing: no facts, no actor state,
  // no messages, no effects, no actors. Only the clock moves (transactions).
  for (const [f, src] of examples) {
    const rt = Floor.run(src);
    const rejected = rt.history.filter((r) => r.rejected);
    if (!rejected.length) continue;
    it(f, () => {
      for (const rec of rejected) {
        const before = rt.history[rec.tick - 1];
        const now = tickText(rec, []), then = tickText(before, []);
        expect(now.base, `tick ${rec.tick}`).toBe(then.base);
        expect(now.actors, `tick ${rec.tick}`).toBe(then.actors);
        expect([rec.effects, rec.sent, rec.spawned], `tick ${rec.tick}`).toEqual([[], 0, []]);
      }
    });
  }
  it("covers at least one rejected tick among the examples", () => {
    expect(examples.some(([, src]) => Floor.run(src).history.some((r) => r.rejected))).toBe(true);
  });
});

describe("law: reads see the start of the tick", () => {
  const src = `
    relation p(x)
    actor Writer() { pub on go() { insert p(1) } }
    actor Reader() {
      state n = 0
      pub on look() { emit saw(len([x for p(x)])) }
      pub on twice() { n := n + 1  n := n + 1 }
    }
    spawn @w = Writer()
    spawn @r = Reader()
    at 1 { @w <- go()  @r <- look()  @r <- twice() }
    at 2 { @r <- look() }
  `;
  const rt = Floor.run(src);
  it("a handler doesn't see another handler's writes in the same tick", () => {
    expect(rt.history[1].effects.map((e) => show(e.args[0]))).toEqual(["0"]);
    expect(rt.history[2].effects.map((e) => show(e.args[0]))).toEqual(["1"]);
  });
  it("an actor sees its own updates", () => {
    expect(show(rt.history[1].actors.get("r")!.fields.get("n")!)).toBe("2");
  });
});

describe("law: feedback is delayed", () => {
  // Nothing done in a tick reaches the same tick's handlers: a message sent by a
  // handler or a reaction arrives next tick (Lustre's rule that cycles pass through pre).
  const src = `
    relation lit(x)
    actor Lamp() {
      pub on on() { insert lit(self) }
      pub on ping(n) { if n < 3 { self <- ping(n + 1) } }
    }
    spawn @l = Lamp()
    when lit(x) { x <- ping(0) }
    at 1 { @l <- on() }
  `;
  it("a reaction's message arrives the tick after, and so does each send", () => {
    const rt = Floor.run(src);
    const handled = rt.history.map((r) => r.messages.map((m) => `${m.name}(${m.args.map(show).join(",")})`).join(" "));
    expect(handled.slice(1)).toEqual(["on()", "ping(0)", "ping(1)", "ping(2)", "ping(3)"]);
    expect(rt.history[1].reactions).toHaveLength(1);
  });
});

describe("law: rule evaluation terminates, or the tick fails", () => {
  // Datalog terminates; Floor's rules may call functions, which may not. A function
  // that recurses forever fails the rule's tick, which is rolled back like any other
  // failure, and the program carries on (see docs/foundations.md, 1.1).
  const src = `
    fn forever(x) = forever(x + 1)
    fn down(n) = if n == 0 then 0 else 1 + down(n - 1)
    relation n(x)
    actor A() { pub on go(x) { insert n(x) } }
    spawn @a = A()
    rule m(y) if n(x), x > 1, y = forever(x)
    rule ok(y) if n(x), y = down(x * 100)
    at 1 { @a <- go(1) }
    at 2 { @a <- go(2) }
    at 3 { @a <- go(1) }
  `;
  it("a looping function in a rule rolls back its tick instead of crashing", () => {
    const rt = Floor.run(src, { stepLimit: 100_000 });
    expect(rt.history.map((r) => r.rejected)).toEqual([false, false, true, false]);
    expect(rt.history[2].errors[0].message).toMatch(/forever was stopped after 100,000 calls/);
    expect(rows(rt.history[3].derived.get("ok"))).toBe("100");
  });
  it("a looping function in a handler fails that handler only", () => {
    const rt = Floor.run(`
      fn forever(x) = forever(x + 1)
      actor A() { state n = 0  pub on go() { n := forever(1) }  pub on inc() { n := n + 1 } }
      spawn @a = A()
      spawn @b = A()
      at 1 { @a <- go()  @b <- inc() }
    `, { stepLimit: 100_000 });
    expect(rt.history[1].messages.map((m) => m.status)).toEqual(["error", "handled"]);
    expect(show(rt.history[1].actors.get("b")!.fields.get("n")!)).toBe("1");
  });
  it("the depth counter recovers after a failure", () => {
    const rt = Floor.run(`
      fn forever(x) = 1 + forever(x + 1)
      fn down(n) = if n == 0 then 0 else 1 + down(n - 1)
      show forever(0)
      show down(300)
      show forever(0)
      show down(300)
    `);
    expect(rt.shows.map((s) => (s.error ? "error" : s.text))).toEqual(["error", "300", "error", "300"]);
  });
});

describe("law: pure functions mean the same everywhere", () => {
  // A pure function's result depends only on its arguments, so it is the same in a
  // rule, a handler, a reaction and the console (referential transparency).
  it("gives one answer in every context", () => {
    const rt = Floor.run(`
      fn f(x) = [x, x * 2].map(y => y + 1).sum()
      fact seed(3)
      rule r(y) if seed(x), y = f(x)
      actor A() { state v = 0  pub on go() { v := f(3) } }
      spawn @a = A()
      when r(y) { emit got(f(3), y) }
      at 1 { @a <- go() }
    `);
    const fromRule = rows(rt.history[1].derived.get("r"));
    expect(fromRule).toBe("11");
    expect(show(rt.history[1].actors.get("a")!.fields.get("v")!)).toBe("11");
    expect(rt.history[0].effects.map((e) => e.args.map(show).join(","))).toEqual(["11,11"]);
    expect(show(rt.evalExpr("f(3)"))).toBe("11");
  });
  it("can't read facts or the clock unless it says so", () => {
    expect(() => compile(`fact p(1)\nfn f() = len([x for p(x)])`)).toThrow(/functions are pure/);
    expect(() => compile(`fn f() = now`)).toThrow(/functions are pure/);
  });
});

describe("law: reactions are edge-triggered", () => {
  // A `when` fires once for each answer that becomes true, and again only after it
  // stopped being true (FRP's changes; the additions to a view's delta).
  it("fires on rising edges only", () => {
    const rt = Floor.run(`
      relation on_(x)
      actor S() { pub on set(b) { if b { insert on_(1) } else { delete on_(1) } } }
      spawn @s = S()
      when on_(x) { emit rose(x) }
      at 1 { @s <- set(true) }
      at 2 { @s <- set(true) }
      at 3 { @s <- set(false) }
      at 4 { @s <- set(true) }
    `);
    expect(rt.history.map((r) => r.effects.length)).toEqual([0, 1, 0, 0, 1]);
  });
});

describe("law: notation never changes meaning", () => {
  // tests/syntax.test.ts checks this thoroughly (every example, every preset, random
  // mixes of options, same history). One case here, so the law has its own name.
  it("the story reads back as the same program in another syntax", async () => {
    const { convert, DEFAULT_SYNTAX, Syntax, preset, samePrograms } = await import("../src/lang/index.ts");
    const src = examples.find(([f]) => f.startsWith("05"))![1];
    const python = new Syntax(preset("python"));
    expect(samePrograms(python.parse(convert(src, DEFAULT_SYNTAX, python)), DEFAULT_SYNTAX.parse(src))).toBe(true);
  });
});

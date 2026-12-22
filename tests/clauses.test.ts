import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, PRESETS, Syntax, compile, convert, preset, samePrograms, show, type Runtime } from "../src/lang/index.ts";

// Handler clauses (semantics/clauses.ts): several handlers for one message, with
// patterns and guards, tried in order as in Erlang; and `sender`, for replies.

const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(",")).sort();
const errors = (src: string) => {
  try { compile(src); return []; } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message); throw e; }
};
const statuses = (rt: Runtime) => rt.history.flatMap((r) => r.messages.map((m) => `${r.tick} ${m.name}(${m.args.map(show).join(", ")}) ${m.status}${m.error ? `: ${m.error}` : ""}`));

describe("function clauses", () => {
  it("selects the first matching head and guard, including through a function value", () => {
    const rt = Floor.run(`
      fn describe(Some(n)) if n < 0 is "negative"
      fn describe(Some(_)) is "other"
      fn describe(None) is "missing"
      fn same(x, x) is true
      fn same(_, _) is false
      show map([Some(-1), Some(0), None], describe)
      show [same(2, 2), same(2, 3)]
    `);
    expect(rt.shows.map((s) => s.text)).toEqual(['["negative", "other", "missing"]', '[true, false]']);
  });

  it("keeps bindings local and allows non-adjacent recursive clauses", () => {
    const rt = Floor.run(`
      fn size([]) is 0
      fn inc(n) is n + 1
      fn apply(0) is inc(2)
      fn apply(inc) is inc
      fn size([_, ...xs]) is 1 + size(xs)
      show [size([1, 2]), apply(0), apply(4)]
    `);
    expect(rt.shows[0].text).toBe("[2, 3, 4]");
  });

  it("falls through on a false guard, not on a failed body", () => {
    const rt = Floor.run(`
      relation choose(n) if n = 0 => 1 / n
      relation choose(_) => 42
      show choose(1)
      show choose(0)
    `);
    expect(rt.shows[0].text).toBe("42");
    expect(rt.shows[1]).toMatchObject({ error: true, text: "Division by zero" });
  });

  it("computes one ordered answer but derives all ordinary rule answers", () => {
    const rt = Floor.run(`
      relation label(0) => "zero"
      relation label(n) => "number"
      fact input(0)
      relation labels(x, y) if input(x), x = 0, y = "zero"
      relation labels(x, y) if input(x), y = "number"
      show label(0)
    `);
    expect(rt.shows[0].text).toBe('"zero"');
    expect(rows(rt, "label(0, y)")).toEqual(['"zero"']);
    expect(rows(rt, "labels(0, y)")).toEqual(['"number"', '"zero"']);
  });

  it("checks the shared signature and rejects clauses after a catch-all", () => {
    expect(errors(`fn f(n: Number, s: String): Number if n > 0 is n\nfn f(_, _) is 0`)).toEqual([]);
    expect(errors(`fn f(x) if now > 1 is x\nfn f(_) is 0`)[0]).toMatch(/functions are pure/);
    expect(errors(`fn f(0) is 1\nfn f(x, y) is y`)[0]).toMatch(/same number of arguments/);
    expect(errors(`fn f(x) is x\nfn f(0) is 0`)[0]).toMatch(/never runs/);
    expect(errors(`fn f(0): Number is 1\nfn f(x): String is "x"`)[0]).toMatch(/different return types/);
    expect(errors(`fn f(0) ! time is now\nfn f(x) is x`)[0]).toMatch(/Declare effects/);
  });

  it("warns and fails at the call when no clause matches", () => {
    expect(compile(`fn equal(x, x) is true`).warnings[0]?.message).toMatch(/No clause of 'equal'/);
    const rt = Floor.run(`type T is A | B\nfn only(A) is 1\nshow only(B)`);
    expect(rt.prog.warnings.map((w) => w.message)).toContain("No clause of 'only' handles only(B)");
    expect(rt.shows[0]).toMatchObject({ error: true, text: "No clause of 'only' handles only(B)" });
  });
});

const walker = `
  type Place = Home | Shop(name) | Cave
  actor Walker() {
    pub state at = Home
    pub state log = []
    pub on go(Home) { at := Home  log := log ++ ["home"] }
    pub on go(Shop(n)) if n != "closed" { at := Shop(n)  log := log ++ ["shop " ++ n] }
    pub on go(Shop(n)) { log := log ++ ["closed " ++ n] }
  }
  spawn @w = Walker()
`;

describe("clauses", () => {
  it("run the first clause whose patterns match and whose guard holds", () => {
    const rt = Floor.run(`${walker}
      at 1 { @w <- go(Shop("bakery")) }
      at 2 { @w <- go(Shop("closed")) }
      at 3 { @w <- go(Home) }
    `);
    expect(rows(rt, "Walker.log(@w, l)")).toEqual(['["shop bakery", "closed closed", "home"]']);
    expect(rows(rt, "Walker.at(@w, p)")).toEqual(["Home"]);
  });
  it("fail a message no clause handles, leaving the actor as it was", () => {
    const rt = Floor.run(`${walker}
      at 1 { @w <- go(Shop("bakery")) }
      at 2 { @w <- go(Cave) }
    `);
    expect(statuses(rt)).toEqual(['1 go(Shop("bakery")) handled', "2 go(Cave) error: No clause of 'go' handles go(Cave)"]);
    expect(rows(rt, "Walker.at(@w, p)")).toEqual(['Shop("bakery")']);
  });
  it("match several arguments, and guards read the actor's state", () => {
    const rt = Floor.run(`
      actor Counter() {
        pub state n = 0
        pub on add(0, _) { }
        pub on add(k, "up") if n + k <= 3 { n := n + k }
        pub on add(k, "down") { n := n - k }
        pub on add(_, _) { n := 100 }
        pub on reset() if n > 50 { n := 0 }
        pub on reset() { }
      }
      spawn @c = Counter()
      at 1 { @c <- add(2, "up") }
      at 2 { @c <- add(2, "up") }
      at 3 { @c <- add(1, "down") }
      at 4 { @c <- add(0, "down") }
      at 5 { @c <- reset() }
    `);
    expect(rt.history.map((r) => rows(rt, "Counter.n(@c, n)", r.tick)[0])).toEqual(["0", "2", "100", "99", "99", "0"]);
  });
  it("can use a typed name, and the type is checked at the boundary", () => {
    const rt = Floor.run(`
      actor A() {
        pub state seen = []
        pub on take(n: Number) if n > 10 { seen := seen ++ ["big"] }
        pub on take(n) { seen := seen ++ ["small"] }
      }
      spawn @a = A()
      at 1 { @a <- take(20)  @a <- take(3) }
    `);
    expect(rows(rt, "A.seen(@a, s)")).toEqual(['["big", "small"]']);
    expect(rt.prog.actors.get("A")!.handlers.get("take")!.params).toEqual(["n"]);
  });
  it("count as one handler for interfaces and effects", () => {
    const prog = compile(`
      interface Door { open(who) }
      actor D() : Door {
        state shut = true
        pub on open(@admin) { shut := false }
        pub on open(_) { emit refused() }
      }
    `);
    expect(prog.effects.rows.filter((r) => r.context === "handler").map((r) => `${r.label}: ${r.effects.join(", ")}`)).toEqual(["on D.open: state, emits"]);
  });
  it("report clauses that can't be merged", () => {
    expect(errors(`actor A() { pub on f(1) { } pub on f(x, y) { } }`)[0]).toMatch(/Every clause of A.f must take the same number of arguments: this one takes 2, the first takes 1/);
    expect(errors(`actor A() { pub on f(x) { } pub on f(1) { } }`)[0]).toMatch(/This clause of A.f never runs: the clause at line 1 handles every f message/);
    expect(errors(`actor A() { pub on f(_, y) { } pub on f(1, 2) { } }`)[0]).toMatch(/never runs/);
    expect(errors(`actor A() { pub on f(x, x) { } pub on f(1, 2) { } }`)).toEqual([]);
    expect(errors(`actor A() { pub on f(1) ! emits { emit a() } pub on f(x) { } }`)[0]).toMatch(/Declare effects \(!\) on every clause of A.f, or on none/);
    expect(errors(`actor A() { pub on f(x: Number) if x > 1 { } pub on f(x: String) { } }`)[0]).toMatch(/give x different types/);
  });
  it("warn about messages no clause handles", () => {
    const warnings = (src: string) => compile(src).warnings.map((w) => w.message);
    expect(warnings(walker)).toEqual(["No clause of 'go' handles go(Cave)"]);
    expect(warnings(`type T = A | B\nactor X() { pub on f(A, 1) { } pub on f(B, _) { } }`)).toEqual(["No clause of 'f' handles f(A, _)"]);
    expect(warnings(`actor X() { pub state n = 0  pub on f() if n > 1 { } }`)[0]).toMatch(/Every clause of 'f' has a guard/);
    expect(warnings(`type T = A | B\nactor X() { pub on f(A) { } pub on f(B) { } }`)).toEqual([]);
    // a clause that takes every message, after a guarded one, leaves nothing out
    expect(warnings(`actor X() { pub on f(a, n) if n > 0 { } pub on f(a, _) { } }`)).toEqual([]);
    expect(warnings(`actor X() { pub on f(n) if n > 0 { } pub on f(_) { } }`)).toEqual([]);
  });
  it("leave a single handler as it was", () => {
    const src = `actor A() { pub state n = 0  pub on f(x) { n := x } }`;
    const prog = compile(src);
    expect(prog.ast).toBe(prog.source);
  });
});

describe("sender", () => {
  it("is the actor that sent the message, so a handler can reply", () => {
    const rt = Floor.run(`
      actor Server() { pub on ping() { sender <- pong(self) } }
      actor Client() {
        pub state got = []
        pub on start(s) { s <- ping() }
        pub on pong(s) { got := got ++ [s] }
      }
      spawn @s = Server()
      spawn @c = Client()
      at 1 { @c <- start(@s) }
    `);
    expect(rows(rt, "Client.got(@c, g)")).toEqual(['[@s]']);
  });
  it("is None for a message from outside any actor, and sending to None does nothing", () => {
    const rt = Floor.run(`
      actor Server() {
        pub state asked = []
        pub on ping() { asked := asked ++ [sender]  sender <- pong() }
      }
      spawn @s = Server()
      at 1 { @s <- ping() }
      when Server.asked(s, l), len(l) == 1 { s <- ping() }
    `);
    expect(rows(rt, "Server.asked(@s, l)")).toEqual(["[None, None]"]);
    expect(statuses(rt)).toEqual(["1 ping() handled", "2 ping() handled"]);
  });
  it("is hidden by a field or parameter of that name", () => {
    const rt = Floor.run(`
      actor A() { state sender = "me"  pub state got = ""  pub on f() { got := sender } }
      actor B() { pub state got = 0  pub on f(sender) { got := sender } }
      spawn @a = A()  spawn @b = B()
      at 1 { @a <- f()  @b <- f(7) }
    `);
    expect(rows(rt, "A.got(@a, g)")).toEqual(['"me"']);
    expect(rows(rt, "B.got(@b, g)")).toEqual(["7"]);
  });
  it("is an Option to the type checker", () => {
    const prog = compile(`actor A() { state last = None  pub on f() { last := sender  sender <- f() } }`);
    expect(prog.warnings.map((w) => w.message)).toEqual([]);
    expect(errors(`actor A() { pub on f() { emit e(sender + 1) } }`)[0]).toMatch(/Can't add Some or None and number/);
  });
});

describe("notation", () => {
  const src = `${walker}
  actor Guarded() {
    state limit = 3
    pub state n = 0
    pub on bump(k) if k < limit { n := n + k }
    pub on bump(k: Number) { n := limit }
    pub on reply() { sender <- bump(1) }
  }
  spawn @g = Guarded()
  at 1 { @w <- go(Shop("bakery"))  @g <- bump(2) }
  at 2 { @g <- bump(9) }`;
  for (const p of PRESETS) {
    it(`reads and prints in ${p.label}`, () => {
      const syntax = new Syntax(preset(p.id));
      const text = convert(src, DEFAULT_SYNTAX, syntax);
      expect(samePrograms(syntax.parse(text), DEFAULT_SYNTAX.parse(src))).toBe(true);
      const rt = Floor.run(text, { syntax });
      expect(rows(rt, syntax.printQuery(DEFAULT_SYNTAX.parseQuery("Guarded.n(@g, n)")))).toEqual(["3"]);
      expect(rows(rt, syntax.printQuery(DEFAULT_SYNTAX.parseQuery("Walker.log(@w, l)")))).toEqual(['["shop bakery"]']);
    });
  }
});

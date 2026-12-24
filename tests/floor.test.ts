import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLASSIC_SYNTAX, compile, CompileErrors, Floor, Runtime, show, type Value } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";

// These tests are about meaning, so they are written in one fixed notation: classic Floor.
// The examples (below) are in the default syntax; tests/syntax.test.ts covers the others.
const classic = { syntax: CLASSIC_SYNTAX };
const run = (src: string) => Floor.run(src, classic);
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" "));
const compileError = (src: string): string => {
  try {
    compile(src, classic);
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n");
    throw e;
  }
  throw new Error("expected a compile error");
};

describe("functional core", () => {
  const shows = (src: string) => Floor.start(src, classic).shows.map((s) => s.text);
  it("evaluates pure expressions", () => {
    expect(shows(`
      fn sq(x) = x * x
      show [1, 2, 3] |> map(sq) |> sum
      show "a{1 + 1}b"
      show if 1 < 2 then "yes" else "no"
      show let [a, b] = [1, 2] in a + b
      show {...{x: 1, y: 2}, y: 3}
      show [x | x in range(0, 10), x % 3 == 0]
    `)).toEqual(["14", '"a2b"', '"yes"', "3", "{x: 1, y: 3}", "[0, 3, 6, 9]"]);
  });
  it("supports ADTs, match and constructor fields", () => {
    expect(shows(`
      type Shape = Circle(r) | Square(side)
      fn area(s) = match s { Circle(r) => 3 * r * r, Square(x) => x * x }
      show map([Circle(1), Square(2)], area)
      show Square(5).side
      show match Some(3) { Some(x) if x > 5 => "big", Some(x) => "small {x}", None => "none" }
    `)).toEqual(["[3, 4]", "5", '"small 3"']);
  });
  it("supports closures and recursion", () => {
    expect(shows(`
      fn adder(n) = x => x + n
      fn factorial(n) = if n <= 1 then 1 else n * factorial(n - 1)
      show adder(2)(40)
      show factorial(10)
      show "nested {"strings {1 + 1}"}"
    `)).toEqual(["42", "3628800", '"nested strings 2"']);
  });
  it("reports runtime errors in show without failing the program", () => {
    const rt = Floor.start(`show 1 / 0`, classic);
    expect(rt.shows[0]).toMatchObject({ error: true, text: "Division by zero" });
  });
  it("keeps functions pure", () => {
    expect(compileError(`fact p(1)\nfn bad() = len([x | p(x)])`)).toMatch(/functions are pure/);
    expect(compileError(`fn bad() = now`)).toMatch(/pure/);
  });
});

describe("logic core", () => {
  const family = `
    fact parent("a", "b"), parent("b", "c"), parent("c", "d"), parent("a", "e")
    rule anc(x, y) :- parent(x, y)
    rule anc(x, y) :- parent(x, z), anc(z, y)
  `;
  it("computes recursive rules and runs them in any direction", () => {
    const rt = run(family);
    expect(rows(rt, `anc("a", x)`)).toEqual(['"b"', '"c"', '"d"', '"e"']);
    expect(rows(rt, `anc(x, "d")`)).toEqual(['"a"', '"b"', '"c"']);
  });
  it("lets body order not matter", () => {
    const rt = run(`${family}
      rule r1(x) :- x == "a", parent(x, _)
      rule r2(n) :- n = len([y | anc("a", y)]), n > 0`);
    expect(rows(rt, `r1(x)`)).toEqual(['"a"']);
    expect(rows(rt, `r2(n)`)).toEqual(["4"]);
  });
  it("supports stratified negation and aggregates", () => {
    const rt = run(`${family}
      rule leaf(x) :- parent(_, x), not parent(x, _)
      rule kids(p, n) :- parent(p, _), n = len([c | parent(p, c)])`);
    expect(rows(rt, `leaf(x)`)).toEqual(['"d"', '"e"']);
    expect(rows(rt, `kids(p, n)`)).toEqual(['"a" 2', '"b" 1', '"c" 1']);
  });
  it("rejects aggregation through a cycle, and gives negation through one the well-founded semantics", () => {
    expect(compileError(`fact b(1)\nrule p(x) :- b(x), 0 == len([y | q(y)])\nrule q(x) :- b(x), not p(x)`)).toMatch(/no stable answer/);
    const rt = run(`fact b(1)\nrule p(x) :- b(x), not q(x)\nrule q(x) :- b(x), not p(x)`);
    expect(rows(rt, `p(x)`)).toEqual([]);
    expect(rt.undefinedFacts("p").map((t) => t.map(show).join(" "))).toEqual(["1"]);
  });
  it("rejects unsafe rules", () => {
    expect(compileError(`fact b(1)\nrule p(x) :- not b(x)`)).toMatch(/Unsafe negation/);
    expect(compileError(`fact b(1)\nrule p(x, y) :- b(x)`)).toMatch(/head is not bound/);
    expect(compileError(`fact b(1)\nrule p(x) :- b(x), y > 1`)).toMatch(/Unknown name 'y'|never bound/);
  });
  it("suggests close relation names", () => {
    expect(compileError(`fact knows(1, 2)\nrule p(x) :- knos(x, _)`)).toMatch(/Did you mean 'knows'/);
  });
  it("keeps base and derived relations apart", () => {
    expect(compileError(`fact b(1)\nrule p(x) :- b(x)\nfact p(2)`)).toMatch(/computed by rules/);
  });
  it("matches constructor patterns inside facts", () => {
    const rt = run(`type M = Calm | Angry(at)
      fact mood("a", Angry("b")), mood("c", Calm)
      rule angry(x, y) :- mood(x, Angry(y))`);
    expect(rows(rt, `angry(x, y)`)).toEqual(['"a" "b"']);
  });
  it("supports zero-column relations", () => {
    const rt = run(`fact b(1)\nrule any() :- b(_)\nrule none() :- not any()`);
    expect(rt.relation("any").length).toBe(1);
    expect(rt.relation("none").length).toBe(0);
  });
});

describe("actors and time", () => {
  const counter = `
    actor Counter() {
      pub state n = 0
      pub on inc() { n := n + 1 }
      pub on twice() { n := n + 1; n := n + 1 }
      pub on ask(who) { who <- told(n) }
    }
    actor Listener() {
      pub state heard = []
      pub on told(v) { heard := heard ++ [v] }
    }
    spawn @c = Counter()
    spawn @l = Listener()
  `;
  it("buffers changes until the end of the tick, but an actor sees its own updates", () => {
    const rt = new Runtime(compile(counter + `
      rule count(v) :- Counter.n(_, v)
      actor Probe() { pub on look() { emit saw([v | count(v)]) } }
      spawn @p = Probe()
      at 1 { @c <- twice()  @p <- look() }
      at 2 { @p <- look() }
    `, classic));
    const seen: string[] = [];
    rt.run();
    for (const r of rt.history) for (const e of r.effects) seen.push(`${r.tick}:${show(e.args[0])}`);
    expect(seen).toEqual(["1:[0]", "2:[2]"]); // tick 1 still reads the snapshot
    expect(rows(rt, `Counter.n(@c, v)`)).toEqual(["2"]);
  });
  it("delivers sends on the next tick", () => {
    const rt = new Runtime(compile(counter + `at 1 { @c <- inc() }\nat 2 { @c <- ask(@l) }`, classic));
    rt.run();
    expect(rt.history[2].messages.map((m) => m.name)).toEqual(["ask"]);
    expect(rt.history[3].messages.map((m) => `${m.from}:${m.name}`)).toEqual(["@c:told"]);
    expect(rows(rt, `Listener.heard(@l, h)`)).toEqual(["[1]"]);
  });
  it("rolls back a tick that breaks a never-check", () => {
    const rt = run(`
      actor Acct() { pub state bal = 10  pub on take(x) { bal := bal - x } }
      spawn @a = Acct()
      never "overdrawn {b}" :- Acct.bal(_, b), b < 0
      at 1 { @a <- take(3) }
      at 2 { @a <- take(30) }
    `);
    expect(rt.history[2].rejected).toBe(true);
    expect(rt.history[2].violations[0].message).toBe("overdrawn -23");
    expect(rows(rt, `Acct.bal(@a, b)`)).toEqual(["7"]);
    expect(rows(rt, `now(t)`)).toEqual(["2"]);
  });
  it("fires when-reactions on edges only", () => {
    const rt = run(`
      actor T() { pub state v = 0  pub on set(x) { v := x } }
      spawn @t = T()
      when T.v(_, x), x > 5 { emit high(x) }
      at 1 { @t <- set(7) }
      at 2 { @t <- set(7) }
      at 3 { @t <- set(1) }
      at 4 { @t <- set(9) }
    `);
    const fired = rt.history.flatMap((r) => r.effects.map((e) => `${r.tick}:${show(e.args[0])}`));
    expect(fired).toEqual(["1:7", "4:9"]);
  });
  it("reports messages that are not understood", () => {
    const rt = run(counter + `at 1 { @c <- fly()  @nobody <- inc() }`);
    expect(rt.history[1].messages.map((m) => m.status)).toEqual(["not understood", "no such actor"]);
  });
  it("supports retract with wildcards, dynamic spawn and interfaces", () => {
    const rt = run(`
      interface Named { rename(n) }
      actor P(pub name) : Named {
        pub on rename(n) { emit renamed(n) }
        pub on clone() { let c = spawn P(name ++ "'")  c <- rename("copy") }
      }
      spawn @a = P("a")
      fact Cleaner.tag(@cl, @a, 1), Cleaner.tag(@cl, @a, 2), Cleaner.tag(@cl, @a, 3)
      actor Cleaner() { pub rel tag(who, t)  pub on clean(w) { retract tag(w, _) } }
      spawn @cl = Cleaner()
      at 1 { @a <- clone()  @cl <- clean(@a) }
    `);
    expect(rt.relation("Cleaner.tag").length).toBe(0);
    expect(rows(rt, `Named(x)`)).toEqual(["@a", "@p1"]);
    expect(rows(rt, `P.name(@p1, n)`)).toEqual([`"a'"`]);
    expect(rt.history[2].messages[0]).toMatchObject({ name: "rename", status: "handled" });
  });
  it("enforces encapsulation and the rules of when-blocks", () => {
    expect(compileError(`actor A() { pub state x = 1 }\nspawn @a = A()\nwhen A(a) { insert foo(a) }`)).toMatch(/rules only request actions/);
    expect(compileError(`actor A(pub name) { pub on f() { name := "x" } }`)).toMatch(/can't change/);
    expect(compileError(`rel foo(x)\nat 1 { insert A.x(1, 2) }\nactor A() { pub state x = 1 }`)).toMatch(/actor state/);
    const rt = run(`actor A() { pub state x = 1 }\nspawn @a = A()\nactor B() { pub on peek(o) { emit v(o.x) } }\nspawn @b = B()\nat 1 { @b <- peek(@a) }`);
    expect(rt.history[1].messages[0].error).toMatch(/encapsulated/);
  });
  it("checks interfaces", () => {
    expect(compileError(`interface I { f(x) }\nactor A() : I { pub on g() { } }`)).toMatch(/no handler for f\(x\)/);
  });
  it("supports a host API: send, step, watch, effects", () => {
    const out: string[] = [];
    const rt = Floor.start(counter + `rule total(v) :- Counter.n(@c, v)`, {
      ...classic,
      effects: { log: ([m]) => out.push(String(m)) },
    });
    const seen: Value[][] = [];
    rt.watch("total(v)", (r) => seen.push(r.rows[0]));
    rt.send("@c", "inc");
    rt.step();
    rt.send("@c", "inc");
    rt.step();
    rt.step(); // nothing changes: watcher not called
    expect(seen.map((r) => show(r[0]))).toEqual(["0", "1", "2"]);
    const rec = rt.perform(`@c <- inc()`);
    expect(rec.tick).toBe(4);
    expect(show(rt.evalExpr(`len([v | total(v)])`))).toBe("1");
  });
  it("stops runaway message loops", () => {
    const rt = run(`actor P() { pub on ping() { self <- ping() } }\nspawn @p = P()\nat 1 { @p <- ping() }`);
    expect(rt.history.length).toBeGreaterThan(100);
    expect(rt.history[rt.history.length - 1].errors[0].message).toMatch(/message loop/);
  });
});

describe("examples", () => {
  const dir = new URL("../examples/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".floor"));
  it("has examples", () => expect(files.length).toBeGreaterThanOrEqual(5));
  for (const f of files) {
    it(`${f} compiles, runs without errors, and incremental results match from-scratch`, () => {
      const src = readFileSync(new URL(f, dir), "utf8");
      const rt = new Runtime(compile(src));
      rt.run();
      for (const rec of rt.history) {
        expect(rec.errors, `tick ${rec.tick}`).toEqual([]);
        const scratch = evaluate(rt.prog, rec.base, null, new Map());
        for (const [rel, set] of scratch.derived) {
          expect(rec.derived.get(rel)!.sorted().map((t) => t.map(show).join(",")), `${rel} at tick ${rec.tick}`)
            .toEqual(set.sorted().map((t) => t.map(show).join(",")));
        }
      }
      expect(rt.shows.filter((s) => s.error)).toEqual([]);
    });
  }
  it("the story ripples: Dov learns the secret only because Ben came to the lighthouse", () => {
    const src = readFileSync(new URL("05-story.floor", dir), "utf8");
    const rt = Floor.run(src);
    expect(rows(rt, `knows(@dov, s)`)).toHaveLength(1);
    expect(rt.history[8].rejected).toBe(true);
    // the story's own tests say so too, and what would happen in its place
    expect(Floor.test(src).map((r) => [r.name, r.passed])).toEqual([
      ["Dov learns the secret only because Ben came to help", true],
      ["five ways for the secret to reach Dov", true],
      ["Dov learns nothing if Ben stays at the harbour", true],
      ["Dov learns it all the sooner if Ana goes herself", true],
    ]);
    const edited = Floor.run(src.replace('@ben <- go("lighthouse")', ""));
    expect(rows(edited, `knows(@dov, s)`)).toHaveLength(0);
    expect(rows(edited, `knows(@ben, s)`)).toHaveLength(0);
  });
});

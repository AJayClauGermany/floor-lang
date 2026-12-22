import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, show, type Runtime } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";
import { tierOf } from "../src/lang/semantics/effects.ts";

// Effects: one table of what each context may do (src/lang/semantics/effects.ts).
// Written in the default syntax.

const compileError = (src: string): string => {
  try {
    compile(src);
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n");
    throw e;
  }
  throw new Error("expected a compile error");
};
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" ")).sort();
const effectsOf = (src: string) => new Map(compile(src).effects.rows.map((r) => [r.label, r.effects.join(", ")]));

describe("one rule for every context", () => {
  it("keeps functions pure unless they declare more", () => {
    expect(compileError(`fact p(1)\nfn bad() = len([x for p(x)])`)).toMatch(/Function 'bad' reads 'p', but functions are pure.*! reads/);
    expect(compileError(`fn bad() = now`)).toMatch(/Function 'bad' uses 'now', but functions are pure.*! time/);
    expect(compileError(`actor A() { state x = 1 }\nfn bad() = self`)).toMatch(/Function 'bad' uses 'self'/);
  });

  it("lets reactions request but not change", () => {
    const base = `actor A() { state x = 1  pub on f() { x := 2 } }\nspawn @a = A()\n`;
    expect(compileError(base + `when A(a) { insert foo(a) }`)).toMatch(/A 'when' reaction can't insert into 'foo': it may only read facts, read the clock, send messages and emit effects/);
    expect(compileError(base + `when A(a) { delete foo(a) }\nrelation foo(x)`)).toMatch(/can't delete from 'foo'/);
    expect(compileError(base + `when A(a) { let b = spawn A() }`)).toMatch(/can't create an actor \(A\)/);
    expect(compileError(base + `when A(a) { x := 3 }`)).toMatch(/can't change state with ':='/);
    expect(() => compile(base + `when A(a) { a <- f()  emit log(a, now) }`)).not.toThrow();
  });

  it("keeps self and := inside handlers", () => {
    expect(compileError(`at 1 { emit p(self) }`)).toMatch(/An at block can't use 'self'.*only exist inside an actor's handlers/);
    expect(compileError(`at 1 { x := 3 }`)).toMatch(/An at block can't change state/);
  });

  it("reports now in a rule before the program runs", () => {
    expect(compileError(`fact p(1)\nrule q(t) if p(x), t = now`)).toMatch(/A rule can't use 'now': it may only read facts. Rules read the clock as a relation: now\(t\)/);
    expect(() => compile(`fact p(1)\nrule q(t) if p(x), now(t)`)).not.toThrow();
    expect(() => compile(`fact p(1)\nwatch p(x), x < now`)).not.toThrow();
  });

  it("allows list comprehensions in initial values, but not reads", () => {
    expect(compileError(`fact p(1)\nactor A() { state x = len([y for p(y)]) }`)).toMatch(/A state field's initial value reads 'p', but it must be pure/);
    const rt = Floor.run(`actor A(n) { pub state xs = [i * 2 for i in range(0, n)] }\nspawn @a = A(3)`);
    expect(rows(rt, "A.xs(@a, xs)")).toEqual(["[0, 2, 4]"]);
  });

  it("keeps values computed at load pure", () => {
    expect(compileError(`fact p(1)\nshow len([x for p(x)])`)).toMatch(/reads 'p', but it must be pure/);
    expect(compileError(`fact p(1)\nfact q(len([x for p(x)]))`)).toMatch(/reads 'p', but it must be pure/);
  });

  it("checks input from outside before running it", () => {
    const rt = Floor.start(`relation p(x)\nactor A() { pub on f() { insert p(1) } }\nspawn @a = A()`);
    expect(() => rt.perform(`insert p(2)`)).toThrow(/Input from outside can't insert into 'p'.*Facts change through actors/);
    expect(() => rt.perform(`spawn @b = A()`)).toThrow();
    expect(rows(rt, "p(x)")).toEqual([]);
    rt.perform(`@a <- f()`);
    rt.step();
    expect(rows(rt, "p(x)")).toEqual(["1"]);
  });
});

describe("declared effects", () => {
  it("checks a handler against what it declares", () => {
    expect(compileError(`relation p(x)\nactor A() { pub on f() ! sends { insert p(2) } }`))
      .toMatch(/Handler 'A.f' is declared ! sends, but it inserts into 'p' \(writes\). Declare ! writes, sends, or take this out/);
    expect(() => compile(`relation p(x)\nactor A() { state n = 0  pub on f() ! state, writes { n := n + 1  insert p(n) } }`)).not.toThrow();
  });

  it("only knows the seven effects, and functions only declare reads and time", () => {
    expect(compileError(`fn f() ! nope = 1`)).toMatch(/Unknown effect 'nope'. Effects are reads, time, state, writes, spawns, sends, emits/);
    expect(compileError(`fn f() ! writes = 1`)).toMatch(/A function can declare only reads and time/);
  });

  it("lets a reading function be used where reading is allowed", () => {
    const src = `
relation parent(p, c)
fact parent("Ada", "Ben"), parent("Ben", "Cy"), parent("Ben", "Di")
fn kids(p) ! reads = len([c for parent(p, c)])
fn label(p) ! reads = "{p}: {kids(p)}"
rule busy(p) if parent(p, _), kids(p) >= 2
rule labels(l) if parent(p, _), l = label(p)
rule counts(xs) if xs = ["Ada", "Ben"].map(kids)
`;
    const rt = Floor.run(src);
    expect(rows(rt, "busy(p)")).toEqual(['"Ben"']);
    expect(rows(rt, "labels(l)")).toEqual(['"Ada: 1"', '"Ben: 2"']);
    expect(rows(rt, "counts(xs)")).toEqual(["[1, 2]"]);
    expect(compile(src).effects.fnReads.get("label")).toEqual(new Set(["parent"]));
  });

  it("charges a reading function's effect wherever it is named", () => {
    const base = `relation p(x)\nfn n() ! reads = len([x for p(x)])\nfn t() ! time = now\n`;
    expect(compileError(base + `fn bad() = n() + 1`)).toMatch(/Function 'bad' calls 'n', which reads facts, but functions are pure/);
    expect(compileError(base + `fn bad() = [1].map(n)`)).toMatch(/Function 'bad' calls 'n'/);
    expect(compileError(base + `rule r(x) if x = t()`)).toMatch(/A rule can't call 't', which uses 'now'/);
    expect(compileError(base + `actor A() { state s = n() }`)).toMatch(/initial value calls 'n'/);
    expect(() => compile(base + `fn ok() ! reads = n() * 2\nrule r(x) if x = ok()\nwatch r(x), t() > 0`)).not.toThrow();
  });

  it("puts a reading function's relations in the rule's dependencies", () => {
    // reading its own result through a function is a cycle through an aggregate
    expect(compileError(`relation e(a, b)\nfn deg(a) ! reads = len([b for r(a, b)])\nrule r(a, b) if e(a, b), deg(a) < 3`)).toMatch(/This cycle has no stable answer/);
  });

  it("stays incremental: rules using reading functions match evaluation from scratch", () => {
    let src = `
relation e(a, b)
relation w(a, n)
fn deg(a) ! reads = len([b for e(a, b)])
fn weight(a) ! reads = sum([n for w(a, n)])
fn heavy() ! reads = [a for w(a, n), n > 2]
rule hub(a) if e(a, _), deg(a) >= 2
rule score(a, s) if e(a, _), s = deg(a) * 10 + weight(a)
rule tops(xs) if xs = heavy().map(deg)
rule lonely(a) if w(a, _), not hub(a), deg(a) == 0
`;
    let seed = 7;
    const r = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = (n: number) => Math.floor(r() * n);
    for (let t = 1; t <= 25; t++) {
      const ops: string[] = [];
      for (let k = 0; k < 3; k++) {
        const fact = pick(2) ? `e(${pick(4)}, ${pick(4)})` : `w(${pick(4)}, ${pick(5)})`;
        ops.push(`${r() < 0.55 ? "insert" : "delete"} ${fact}`);
      }
      src += `at ${t} { ${ops.join("  ")} }\n`;
    }
    const rt = Floor.run(src);
    let checked = 0;
    for (const rec of rt.history) {
      const scratch = evaluate(rt.prog, rec.base, null, new Map());
      for (const [rel, set] of scratch.derived) {
        const want = set.sorted().map((x) => x.map(show).join(",")).join(" ");
        const got = rec.derived.get(rel)!.sorted().map((x) => x.map(show).join(",")).join(" ");
        expect(got, `tick ${rec.tick} ${rel}`).toBe(want);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(rt.history.some((rec) => rec.errors.length)).toBe(false);
  });
});

describe("function values read the caller's tick", () => {
  const printed = (src: string) => {
    const out: string[] = [];
    Floor.run(src, { effects: { print: ([m]) => out.push(show(m)) } });
    return out;
  };

  it("a lambda kept in state reads the facts and clock of the tick it is called in", () => {
    expect(printed(`
relation p(x)
actor A() {
  state f = 0
  pub on make() { f := (y => "{len([x for p(x)])} at {now}") }
  pub on add(v) { insert p(v) }
  pub on use() { emit print(f(0)) }
}
spawn @a = A()
at 1 { @a <- make() }
at 2 { @a <- add(1) }
at 3 { @a <- add(2) }
at 4 { @a <- use() }
`)).toEqual(['"2 at 4"']);
  });

  it("a lambda sent in a message reads the receiver's tick, and keeps its own self", () => {
    expect(printed(`
relation p(x)
actor A() {
  pub on start(b) { b <- take(y => [self, len([x for p(x)])]) }
  pub on add(v) { insert p(v) }
}
actor B() { pub on take(f) { emit print(f(0)) } }
spawn @a = A()
spawn @b = B()
at 1 { @a <- add(1)  @a <- start(@b) }
`)).toEqual(["[@a, 1]"]);
  });

  it("refuses a reading function in public state, where rules would read through it", () => {
    const rt = Floor.run(`
relation p(x)
fn n() ! reads = len([x for p(x)])
actor A() {
  pub state f = 0
  state g = 0
  pub state h = 0
  pub on make() { f := (y => len([x for p(x)])) }
  pub on keep() { g := (y => len([x for p(x)]))  h := [n, (y => y + 1)].take(1) }
}
spawn @a = A()
at 1 { @a <- make() }
at 2 { @a <- keep() }
`);
    expect(rt.history[1].errors.map((e) => e.message).join()).toMatch(/'f' is public state, which rules can read, so it can't hold a function that reads facts or the clock/);
    expect(rt.history[2].errors.map((e) => e.message).join()).toMatch(/'h' is public state/);
    expect(() => compile(`actor A() { state f = 0  pub on make() { f := (y => y + 1) } }`)).not.toThrow();
  });
});

describe("inferred rows", () => {
  it("places every declaration of the story on the ladder from pure to changes", () => {
    const prog = compile(readFileSync(new URL("../examples/05-story.floor", import.meta.url), "utf8"));
    const tier = new Map(prog.effects.rows.map((r) => [r.label, tierOf(r.effects)]));
    expect(tier.get("fn feel")).toBe("pure");
    expect(tier.get("rule together")).toBe("reads");
    expect(tier.get("when")).toBe("requests");
    expect(tier.get("on Character.go")).toBe("changes");
    const go = prog.effects.rows.find((r) => r.label === "on Character.go")!;
    expect(go.effects).toEqual(["time", "state", "writes", "emits"]);
  });

  it("lists what each declaration does", () => {
    const m = effectsOf(`
relation p(x)
fn f(x) = x + 1
actor A() {
  state n = 0
  pub on go() { n := n + 1  insert p(n)  self <- go()  emit log(n) }
  pub on look() { for p(x) { emit log(x) } }
}
spawn @a = A()
rule q(x) if p(x)
when q(x) { @a <- look() }
at 1 { insert p(0)  @a <- go() }
`);
    expect(m.get("fn f")).toBe("");
    expect(m.get("on A.go")).toBe("state, writes, sends, emits");
    expect(m.get("on A.look")).toBe("reads, emits");
    expect(m.get("rule q")).toBe("reads");
    expect(m.get("when")).toBe("reads, sends");
    expect(m.get("at 1")).toBe("writes, sends");
  });
});

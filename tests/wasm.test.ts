import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, FloorError, Runtime, show, type TickRecord } from "../src/lang/index.ts";
import { Closure, type Value } from "../src/lang/semantics/values.ts";
import { compileFunctions, useWasm, WasmFunctions } from "../src/lang/wasm/functions.ts";

const dir = new URL("../examples/", import.meta.url);
const examples = readdirSync(dir).filter((f) => f.endsWith(".floor")).map((f) => [f, readFileSync(new URL(f, dir), "utf8")] as const);

/** Everything a tick produced that a function could change, as text. */
function tickText(rec: TickRecord) {
  const rels = (m: Map<string, { sorted(): readonly (readonly Value[])[] }>) =>
    [...m].filter(([r]) => r !== "now").sort(([a], [b]) => a.localeCompare(b)).map(([r, s]) => `${r}: ${s.sorted().map((t) => t.map(show).join(",")).join(" ")}`).join("\n");
  return {
    derived: rels(rec.derived), base: rels(rec.base), rejected: rec.rejected,
    effects: rec.effects.map((e) => `${e.name}(${e.args.map(show).join(", ")})`),
    errors: rec.errors.map((e) => `${e.message} @${e.loc?.line}:${e.loc?.col}`),
    messages: rec.messages.map((m) => `${m.name} ${m.status} ${m.error ?? ""}`),
    actors: [...rec.actors.values()].map((a) => `@${a.id} ${[...a.fields].map(([k, v]) => `${k}=${show(v)}`).join(" ")}`),
  };
}

function bothWays(src: string, ticks = 30) {
  const plain = new Runtime(compile(src));
  const prog = compile(src);
  const wasm = useWasm(prog);
  const fast = new Runtime(prog);
  plain.run(ticks);
  fast.run(ticks);
  return { plain, fast, wasm };
}

const numeric = `
relation reading(sensor: String key, value: Number)
relation limit(sensor: String key, high: Number)
fact limit("a", 30), limit("b", 50)

fn c_to_f(c) = c * 9 / 5 + 32
fn ratio(a, b) = a / b
fn band(v) = match round(v / 10) { 0 => "cold", 1 => "mild", n if n > 3 => "hot", _ => "warm" }
fn hot(s, v) ! reads = (limit(s, 30) and v > 30) or (limit(s, 50) and v > 50)
fn too_hot(s, v) ! reads = match limit[s] { _ => v > 40 }
fn over(v) ! reads = len([s for reading(s, v)])
fn readings() ! reads = len([s for reading(s, _)])
fn known(s) ! reads = limit[s] != None
fn fib(n) = if n < 2 then n else fib(n - 1) + fib(n - 2)
fn late(t) ! time = now > t

rule alarm(s, v, f) if reading(s, v), hot(s, v), f = c_to_f(v)
rule label(s, b) if reading(s, v), b = band(v)
rule stats(n, k, o) if now(_), n = readings(), k = known("a"), o = over(35)
rule fibs(n, fib(n)) if reading(_, v), n = clamp(round(v / 5), 0, 15)

actor Sensor(name) {
  state last = 0
  on read(v: Number) {
    last := v
    insert reading(name, v)
    if late(3) { emit print("{name} late: {c_to_f(v)}") }
  }
  on oops(v) { last := ratio(v, 0) }
}
spawn @a = Sensor("a")
spawn @b = Sensor("b")

at 1 { @a <- read(20) @b <- read(60) }
at 2 { @a <- read(35) }
at 4 { @b <- read(10) @a <- oops(1) }
at 5 { @a <- read(-5) }
`;

describe("law: compiled functions give the same history", () => {
  // Compiling a function to WebAssembly must never change what a program does.
  for (const [f, src] of [...examples, ["numeric functions", numeric] as const]) {
    it(f, () => {
      const { plain, fast } = bothWays(src);
      expect(fast.history.length).toBe(plain.history.length);
      plain.history.forEach((rec, i) => expect(tickText(fast.history[i]), `tick ${i}`).toEqual(tickText(rec)));
    });
  }

  it("the numeric program really runs its functions in WebAssembly", () => {
    const { wasm } = bothWays(numeric);
    expect(wasm.build.skipped.get("too_hot")).toMatch(/lookup other than/);
    expect(wasm.build.fns.map((f) => f.name)).toEqual(expect.arrayContaining(["c_to_f", "band", "hot", "over", "readings", "known", "fib", "late"]));
    expect(wasm.stats.calls).toBeGreaterThan(20);
  });
});

describe("imports are the effect row", () => {
  it("a module of pure functions imports nothing", () => {
    const b = compileFunctions(compile("fn sq(x) = x * x\nfn hyp(a, b) = sqrt(sq(a) + sq(b))"));
    expect(WebAssembly.Module.imports(new WebAssembly.Module(b.bytes as BufferSource))).toEqual([]);
    expect(b.fns.every((f) => f.effects.length === 0)).toBe(true);
  });

  it("time and reads are imports, and only they are", () => {
    const b = compileFunctions(compile("relation p(x: Number)\nfn t() ! time = now + 1\nfn r(x) ! reads = p(x)\nfn both(x) ! reads, time = r(x) and t() > 2"));
    const mods = WebAssembly.Module.imports(new WebAssembly.Module(b.bytes as BufferSource)).map((i) => `${i.module} ${i.name}`);
    expect(mods.sort()).toEqual(["floor:reads count p(num)", "floor:time now"]);
    expect(Object.fromEntries(b.fns.map((f) => [f.name, f.effects]))).toEqual({ t: ["time"], r: ["reads"], both: ["reads", "time"] });
  });

  for (const [f, src] of [...examples, ["numeric functions", numeric] as const]) {
    it(`agrees with the checker's inferred effects: ${f}`, () => {
      const prog = compile(src);
      const rows = new Map(prog.effects.rows.filter((r) => r.context === "fn").map((r) => [r.label.slice(3), r.effects]));
      for (const fn of compileFunctions(prog).fns) expect(fn.effects, fn.name).toEqual(rows.get(fn.name)!.filter((e) => e === "reads" || e === "time"));
    });
  }
});

describe("exactly the interpreter's answers", () => {
  // Random expressions over the values that floating point gets wrong most often.
  const values: Value[] = [0, -0, 1, -1, 0.5, -0.5, 2.5, -2.5, 3, 7, 1e308, -1e-308, Infinity, -Infinity, NaN, 0.49999999999999994];
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = <T,>(xs: T[]) => xs[rand(xs.length)];
  const lit = () => pick(["0", "1", "2", "0.5", "3", "10", "100000000000000000000", "(0 - 0)", "(0 * -1)"]);
  function num(d: number): string {
    if (d <= 0) return pick(["a", "b", lit()]);
    switch (rand(12)) {
      case 0: return `(${num(d - 1)} ${pick(["+", "-", "*", "/", "%"])} ${num(d - 1)})`;
      case 1: return `-${num(d - 1)}`;
      case 2: return `${pick(["abs", "floor", "ceil", "sqrt", "round"])}(${num(d - 1)})`;
      case 3: return `${pick(["min", "max"])}(${num(d - 1)}, ${num(d - 1)}${rand(2) ? `, ${num(d - 1)}` : ""})`;
      case 4: return `clamp(${num(d - 1)}, ${num(d - 1)}, ${num(d - 1)})`;
      case 5: return `pow(${num(d - 1)}, ${num(d - 1)})`;
      case 6: return `(if ${bool(d - 1)} then ${num(d - 1)} else ${num(d - 1)})`;
      case 7: return `(let x = ${num(d - 1)} in x * ${num(d - 1)} - x)`;
      case 8: return `(match ${num(d - 1)} { 0 => ${num(d - 1)}, -1 => 7, n if n > ${lit()} => n + ${num(d - 1)}, _ => ${num(d - 1)} })`;
      default: return `(${num(d - 1)} ${pick(["+", "-", "*"])} ${num(d - 1)})`;
    }
  }
  function bool(d: number): string {
    if (d <= 0) return pick(["p", "true", "false", `a ${pick(["<", ">", "==", "<=", ">=", "!="])} b`]);
    switch (rand(5)) {
      case 0: return `(${bool(d - 1)} ${pick(["and", "or"])} ${bool(d - 1)})`;
      case 1: return `not ${bool(d - 1)}`;
      case 2: return `(${bool(d - 1)} == ${bool(d - 1)})`;
      default: return `(${num(d - 1)} ${pick(["<", ">", "==", "<=", ">=", "!="])} ${num(d - 1)})`;
    }
  }

  it("on 300 random functions, at 50 inputs each", () => {
    let compared = 0, fellBack = 0;
    for (let i = 0; i < 300; i++) {
      const body = rand(4) ? num(3) : bool(3);
      const prog = compile(`fn f(a: Number, b: Number, p: Bool) = ${body}`);
      const w = new WasmFunctions(compileFunctions(prog));
      expect(w.build.skipped.size, body).toBe(0);
      const f = prog.interp.globals.get("f") as Closure;
      for (let j = 0; j < 50; j++) {
        const args = [pick(values), pick(values), rand(2) === 1];
        let want: Value | FloorError;
        try { want = prog.interp.call(f, args); } catch (e) { if (!(e instanceof FloorError)) throw e; want = e; }
        const got = w.call("f", args, {});
        if (got === undefined) {
          // it trapped: only allowed where the interpreter reports an error
          expect(want, `${body} at ${args.map(show)}`).toBeInstanceOf(FloorError);
          fellBack++;
        } else {
          expect(Object.is(got, want) || got === want, `${body} at ${args.map(show)}: wasm ${show(got)}, interpreter ${want instanceof FloorError ? want.message : show(want)}`).toBe(true);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(10000);
    expect(fellBack).toBeGreaterThan(100);
  });

  it("strings are compared, matched and returned", () => {
    const prog = compile(`fn grade(n) = if n >= 90 then "A" else if n >= 80 then "B" else "C"
fn pass(g) = match g { "A" => true, "B" => true, _ => false }
fn twice(s) = s == "hi"`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect([95, 85, 10].map((n) => w.call("grade", [n], {}))).toEqual(["A", "B", "C"]);
    expect(["A", "C", "new"].map((g) => w.call("pass", [g], {}))).toEqual([true, false, false]);
    expect(w.call("twice", ["hi"], {})).toBe(true);
    // the wrong kind of argument goes back to the interpreter
    expect(w.call("grade", ["x"], {})).toBeUndefined();
  });
});

describe("limits and errors", () => {
  it("division by zero is reported by the interpreter, in its own words", () => {
    const { plain, fast, wasm } = bothWays(numeric);
    const err = (rt: Runtime) => rt.history[4].errors.map((e) => e.message);
    expect(err(fast)).toEqual(err(plain));
    expect(err(fast).join()).toMatch(/Division by zero/);
    expect(wasm.stats.fallbacks).toBeGreaterThan(0);
  });

  it("recursion too deep fails the same way, at the same depth", () => {
    const src = "fn down(n) = if n == 0 then 0 else 1 + down(n - 1)\nrule d(down(2990)) if now(0)\nrule e(down(3010)) if now(0)";
    const prog = compile(src);
    useWasm(prog);
    const fast = new Runtime(prog);
    fast.init();
    const plain = new Runtime(compile(src));
    plain.init();
    expect(fast.history[0].errors.map((e) => e.message)).toEqual(plain.history[0].errors.map((e) => e.message));
    expect(fast.history[0].errors[0].message).toMatch(/Recursion too deep/);
  });

  it("a host can give each call a budget of fuel", () => {
    const prog = compile("fn fib(n) = if n < 2 then n else fib(n - 1) + fib(n - 2)");
    const w = new WasmFunctions(compileFunctions(prog), { fuel: 1000 });
    expect(w.call("fib", [10], {})).toBe(55);
    expect(() => w.call("fib", [25], {})).toThrow(/ran out of fuel/);
  });

  it("time and reads need a context that has them, as in the interpreter", () => {
    const prog = compile("relation p(x: Number)\nfn t() ! time = now + 1\nfn r(x) ! reads = p(x)");
    const w = new WasmFunctions(compileFunctions(prog));
    expect(w.call("t", [], {})).toBeUndefined();
    expect(w.call("t", [], { now: 4 })).toBe(5);
    expect(w.call("r", [1], {})).toBeUndefined();
  });

  it("says why a function stays in the interpreter", () => {
    const b = compileFunctions(compile(`type Shape = Circle(r) | Square(s)
fn area(s) = match s { Circle(r) => 3 * r * r, Square(s) => s * s }
fn uses_area(x) = area(Circle(x))
fn greet(n) = "hi {n}"
fn twice(f, x) = f(f(x))
fn ok(x) = x + 1`));
    expect(Object.fromEntries(b.skipped)).toEqual({
      area: "matches lists, records or constructors",
      uses_area: "calls area, which isn't compiled",
      greet: "builds strings",
      twice: "calls a function value",
    });
    expect(b.fns.map((f) => f.name)).toEqual(["ok"]);
  });
});

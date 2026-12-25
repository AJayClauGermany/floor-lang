import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, FloorError, Runtime, show, type TickRecord } from "../src/lang/index.ts";
import { Closure, Ctor, Rec, Ref, type Value } from "../src/lang/semantics/values.ts";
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
relation limit(sensor: String key, high: Number)
fact limit("a", 30), limit("b", 50)

fn c_to_f(c) = c * 9 / 5 + 32
fn ratio(a, b) = a / b
fn band(v) = match round(v / 10) { 0 => "cold", 1 => "mild", n if n > 3 => "hot", _ => "warm" }
fn hot(s, v) ! reads = (limit(s, 30) and v > 30) or (limit(s, 50) and v > 50)
fn too_hot(s, v) ! reads = match limit[s] { _ => v > 40 }
fn over(v) ! reads = len([s for Sensor.reading(_, s, v)])
fn readings() ! reads = len([s for Sensor.reading(_, s, _)])
fn known(s) ! reads = limit[s] != None
fn fib(n) = if n < 2 then n else fib(n - 1) + fib(n - 2)
fn late(t) ! time = now > t

rule alarm(s, v, f) if Sensor.reading(_, s, v), hot(s, v), f = c_to_f(v)
rule label(s, b) if Sensor.reading(_, s, v), b = band(v)
rule stats(n, k, o) if now(_), n = readings(), k = known("a"), o = over(35)
rule fibs(n, fib(n)) if Sensor.reading(_, _, v), n = clamp(round(v / 5), 0, 15)

actor Sensor(name) {
  state last = 0
  pub relation reading(sensor: String key, value: Number)
  pub on read(v: Number) {
    last := v
    insert reading(name, v)
    if late(3) { emit print("{name} late: {c_to_f(v)}") }
  }
  pub on oops(v) { last := ratio(v, 0) }
}
spawn @a = Sensor("a")
spawn @b = Sensor("b")

at 1 { @a <- read(20) @b <- read(60) }
at 2 { @a <- read(35) }
at 4 { @b <- read(10) @a <- oops(1) }
at 5 { @a <- read(-5) }
`;

const constructors = `
type Shape = Circle(r) | Rect(w, h) | Empty
type Mood = Calm | Afraid | Angry(at)
type Event = Storm | Threat(by) | Kindness(by)

fn area(s) = match s { Circle(r) => 3 * r * r, Rect(w, h) => w * h, Empty => 0 }
fn grow(s: Shape): Shape = match s { Circle(r) => Circle(r * 2), Rect(w, h) if w == h => Circle(w), Rect(w, h) => Rect(h, w), Empty => Empty }
fn biggest(a, b) = if area(a) > area(b) then a else b
fn name(o) = match o { Some(Circle(0)) => "dot", Some(Circle(r)) if r > 10 => "big", Some(Rect(_, 1)) => "strip", Some(_) => "shape", None => "none" }
fn same(a: Shape, b: Shape) = a == b
fn feel(mood, event) = match event { Storm => if mood == Calm then Afraid else mood, Threat(by) => Angry(by), Kindness(_) => Calm }
fn same_mood(a, b) = match a { Calm => b == Calm, _ => a == b }
fn half(a, b) = if b == 0 then None else Some(a / b)

relation shape(name: String key, s: Shape)
fact shape("a", Circle(1)), shape("b", Rect(2, 2)), shape("c", Rect(3, 1)), shape("d", Empty), shape("e", Circle(0)), shape("f", Circle(1))
rule big(n, biggest(s, Circle(1.5))) if shape(n, s)
rule called(n, name(Some(grow(s)))) if shape(n, s)
rule twin(a, b) if shape(a, s), shape(b, t), a < b, same(s, t)
rule halved(n, half(area(s), area(t))) if shape(n, s), shape("e", t)
rule alike(a, b) if Person.mood(a, m), Person.mood(b, k), a != b, same_mood(m, k)

actor Person(name) {
  pub state mood = Calm
  pub on hear(e) { mood := feel(mood, e) }
}
spawn @ana = Person("Ana")
spawn @ben = Person("Ben")
at 1 { @ana <- hear(Storm)  @ben <- hear(Threat(@ana)) }
at 2 { @ana <- hear(Threat(@ben))  @ben <- hear(Storm) }
at 3 { @ana <- hear(Threat(@ana))  @ben <- hear(Threat(@ana)) }
at 4 { @ana <- hear(Kindness(@ben)) }
`;

const structures = `
record Item(name, qty)
fn total(xs) = match xs { [] => 0, [Item(_, q), ...rest] => q + total(rest) }
fn names(xs) = match xs { [] => [], [x, ...rest] => [x.name, ...names(rest)] }
fn push(xs, x) = xs ++ [x]
fn biggest(xs) = match xs { [] => None, [x] => Some(x), [x, ...rest] => match biggest(rest) { Some(y) if y.qty > x.qty => Some(y), _ => Some(x) } }
fn point(x, y) = {x: x, y: y}
fn moved(p, dx) = {...p, x: p.x + dx, steps: 1}
fn dist(p) = abs(p.x) + abs(p.y)
fn same_place(a, b) = {x: a.x, y: a.y} == {y: b.y, x: b.x}

actor Cart(owner) {
  pub state items = []
  pub state pos = point(0, 0)
  pub on add(n, q) { items := push(items, Item(n, q)) }
  pub on step(dx) { pos := moved(pos, dx) }
}
rule size(c, n, t) if Cart.items(c, xs), n = len(xs), t = total(xs)
rule labels(c, ns) if Cart.items(c, xs), ns = names(xs)
rule top(c, b) if Cart.items(c, xs), b = biggest(xs)
rule where(c, d) if Cart.pos(c, p), d = dist(p)
rule together(a, b) if Cart.pos(a, p), Cart.pos(b, q), a < b, same_place(p, q)
spawn @a = Cart("ana")
spawn @b = Cart("ben")
at 1 { @a <- add("pen", 2)  @b <- step(3) }
at 2 { @a <- add("ink", 5)  @a <- step(1) }
at 3 { @b <- add("pad", 1)  @a <- step(2) }
at 4 { @b <- add("pad", 1)  @b <- step(0) }
`;

const functions = `
fn inc(x) = x + 1
fn scale(k) = (x) => x * k
fn through(fs, x) = fold(fs, x, (acc, f) => f(acc))
fn pipeline(k) = [inc, scale(k), (x) => x - k]
fn run(k, x) = through(pipeline(k), x)
fn evens(xs) = filter(xs, (x) => x % 2 == 0)
fn labels(xs, tag) = map(xs, (x) => "{tag}:{x}")
fn heavy(xs, limit) = count(xs, (x) => x > limit)
fn has_neg(xs) = any(xs, (x) => x < 0)
fn positive(xs) = all(xs, (x) => x > 0)
fn first_over(xs, k) = find(xs, (x) => x > k)
fn total(xs) = fold(xs, 0, (a, b) => a + b)
fn twice(f, x) = f(f(x))
fn ranked(xs) = sortBy(xs, abs)

actor Counter(tag) {
  pub state xs = []
  pub state k = 1
  pub on add(n) { xs := xs ++ [n] }
  pub on factor(n) { k := n }
}
rule stats(c, t, e, h) if Counter.xs(c, xs), t = total(xs), e = evens(xs), h = heavy(xs, 2)
rule tags(c, ls) if Counter.xs(c, xs), ls = labels(xs, "n")
rule flags(c, a, b, f) if Counter.xs(c, xs), Counter.k(c, k), a = has_neg(xs), b = positive(xs), f = first_over(xs, k)
rule piped(c, v, w) if Counter.k(c, k), v = run(k, 10), w = twice(scale(k), 1)
rule ranks(c, ys) if Counter.xs(c, xs), ys = ranked(xs)
spawn @a = Counter("ana")
spawn @b = Counter("ben")
at 1 { @a <- add(3)  @b <- add(-1) }
at 2 { @a <- add(4)  @a <- factor(2) }
at 3 { @b <- add(6)  @b <- factor(5) }
at 4 { @a <- add(1)  @b <- add(2) }
`;

describe("law: compiled functions give the same history", () => {
  // Compiling a function to WebAssembly must never change what a program does.
  for (const [f, src] of [...examples, ["numeric functions", numeric] as const, ["constructors", constructors] as const, ["lists and records", structures] as const, ["function values", functions] as const]) {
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

  it("the constructor program really runs its functions in WebAssembly", () => {
    const { wasm } = bothWays(constructors);
    expect(wasm.build.skipped).toEqual(new Map());
    expect(wasm.build.fns.map((f) => `${f.name}(${f.params.join(", ")}) -> ${f.result}`)).toEqual([
      "area(ctor) -> num", "grow(ctor) -> ctor", "biggest(ctor, ctor) -> ctor", "name(ctor) -> str", "same(ctor, ctor) -> bool",
      "feel(ctor, ctor) -> ctor", "same_mood(ctor, ctor) -> bool", "half(num, num) -> ctor",
    ]);
    // Angry(@ana) == Angry(@ana) compares two actors, by id, in the module too
    expect(wasm.stats.calls).toBeGreaterThan(50);
    expect(wasm.stats.fallbacks).toBe(0);
  });

  it("the story's functions run in WebAssembly, building its strings too", () => {
    const { wasm } = bothWays(examples.find(([f]) => f === "05-story.floor")![1]);
    expect(wasm.build.skipped).toEqual(new Map());
    expect(wasm.build.fns.map((f) => `${f.name}(${f.params.join(", ")}) -> ${f.result}`)).toEqual(["fade(num, num) -> num", "feel(ctor, ctor) -> ctor", "describe(ctor) -> str"]);
    expect(wasm.stats.calls).toBeGreaterThan(20);
    expect(wasm.stats.fallbacks).toBe(0); // "angry at @dov": the actor is shown in the module
  });

  it("the list and record program really runs its functions in WebAssembly", () => {
    const { wasm } = bothWays(structures);
    expect(wasm.build.skipped).toEqual(new Map());
    expect(wasm.build.fns.map((f) => `${f.name}(${f.params.join(", ")}) -> ${f.result}`)).toEqual([
      "total(list) -> num", "names(list) -> list", "push(list, any) -> list", "biggest(list) -> ctor",
      "point(any, any) -> rec", "moved(rec, num) -> rec", "dist(any) -> num", "same_place(any, any) -> bool",
    ]);
    expect(wasm.stats.calls).toBeGreaterThan(50);
    expect(wasm.stats.fallbacks).toBe(0);
  });

  it("the function value program really runs its functions, and its lambdas, in WebAssembly", () => {
    const { wasm } = bothWays(functions);
    expect(wasm.build.skipped).toEqual(new Map());
    expect(wasm.build.fns.map((f) => `${f.name}(${f.params.join(", ")}) -> ${f.result}`)).toEqual([
      "inc(num) -> num", "scale(num) -> fn", "through(list, any) -> any", "pipeline(num) -> list", "run(num, any) -> any",
      "evens(list) -> list", "labels(list, any) -> list", "heavy(list, num) -> num", "has_neg(list) -> bool", "positive(list) -> bool",
      "first_over(list, num) -> ctor", "total(list) -> any", "twice(fn, any) -> any", "ranked(list) -> list",
    ]);
    // a lambda is a closure; inc, used as a value, is one too
    expect(wasm.build.closures.map((c) => `${c.name}(${c.params}) [${c.captured}]`)).toEqual([
      "lambda(x) [k]", "lambda(acc,f) []", "inc(x) []", "lambda(x) [k]", "lambda(x) []", "lambda(x) [tag]", "lambda(x) [limit]",
      "lambda(x) []", "lambda(x) []", "lambda(x) [k]", "lambda(a,b) []", "abs() []",
    ]);
    expect(wasm.stats.calls).toBeGreaterThan(50);
    expect(wasm.stats.fallbacks).toBe(0);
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
  it("compiles recursive function clauses and falls back on an unmatched call", () => {
    const w = useWasm(compile(`fn fact_of(0) is 1\nfn fact_of(n) if n > 0 is n * fact_of(n - 1)`));
    expect(w.call("fact_of", [5], {})).toBe(120);
    expect(w.call("fact_of", [-1], {})).toBeUndefined();
  });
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

  it("on constructor values: matched, built and compared as the interpreter does", () => {
    // Inside a constructor, NaN equals NaN and -0 equals 0 (values.ts key); outside, not.
    const prog = compile(`type T = Leaf | One(n) | Two(a, b) | Wrap(inner)
fn eq(x, y) = if x == Leaf then y == Leaf else x == y
fn score(t) = match t {
  Leaf => 0, One(0) => -1, One(n) => n, Two(a, b) if a < b => a - b, Two(a, b) => a + b,
  Wrap(Leaf) => 100, Wrap(One(n)) => n * 2, Wrap(w) => score(w) + 1,
}
fn swap(t) = match t { Two(a, b) => Two(b, a), Wrap(w) => Wrap(swap(w)), x => x }
fn deep(t) = match t { Wrap(Wrap(Two(a, _))) => One(a), _ => Leaf }`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect(w.build.skipped.size).toBe(0);
    const tree = (d: number): Value => {
      const r = rand(d > 0 ? 4 : 3);
      return r === 0 ? new Ctor("Leaf", []) : r === 1 ? new Ctor("One", [pick(values)]) : r === 2 ? new Ctor("Two", [pick(values), pick(values)]) : new Ctor("Wrap", [tree(d - 1)]);
    };
    const copy = (v: Value): Value => (v instanceof Ctor ? new Ctor(v.name, v.args.map(copy)) : v);
    const same = (a: Value, b: Value): boolean =>
      a instanceof Ctor ? b instanceof Ctor && a.name === b.name && a.args.every((x, i) => same(x, b.args[i])) : Object.is(a, b);
    let compared = 0;
    for (let i = 0; i < 2000; i++) {
      const x = tree(3), y = rand(2) ? copy(x) : tree(3);
      const calls: [string, Value[]][] = [["eq", [x, y]], ["score", [x]], ["swap", [x]], ["deep", [x]]];
      for (const [fn, args] of calls) {
        const want = prog.interp.call(prog.interp.globals.get(fn) as Closure, args);
        const got = w.call(fn, args, {});
        expect(got === undefined ? "fell back" : same(got, want), `${fn}(${args.map(show)}): wasm ${got === undefined ? "-" : show(got)}, interpreter ${show(want)}`).toBe(true);
        compared++;
      }
    }
    expect(compared).toBe(8000);
    expect(w.stats.fallbacks).toBe(0);
    expect(w.call("eq", [new Ctor("One", [NaN]), new Ctor("One", [NaN])], {})).toBe(true);
    expect(w.call("eq", [new Ctor("One", [-0]), new Ctor("One", [0])], {})).toBe(true);
    // a value that doesn't have the kinds the module was compiled for goes back to the interpreter
    expect(w.call("score", [new Ctor("One", ["x"])], {})).toBeUndefined();
    expect(w.call("score", [new Ctor("Some", [1])], {})).toBeUndefined();
  });

  it("on fields of every kind: literal patterns, and == across kinds", () => {
    const prog = compile(`type T = Leaf | One(x) | Two(a, b)
fn label(t) = match t {
  One("a") => 1, One(true) => 2, One(0) => 3, One(Leaf) => 4, One(One(_)) => 5, One(_) => 6,
  Two(One(x), y) if x == y => 7, Two(x, y) => if x == y then 8 else 9, Leaf => 10,
}
fn eq(x, y) = if x == Leaf then y == Leaf else x == y`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect(w.build.skipped.size).toBe(0);
    const leaves: Value[] = [0, -0, 1, NaN, "a", "b", "", true, false];
    const tree = (d: number): Value => {
      const r = rand(d > 0 ? 4 : 2);
      return r === 0 ? new Ctor("Leaf", []) : r === 1 ? new Ctor("One", [pick(leaves)]) : r === 2 ? new Ctor("One", [tree(d - 1)]) : new Ctor("Two", [rand(2) ? pick(leaves) : tree(d - 1), rand(2) ? pick(leaves) : tree(d - 1)]);
    };
    const copy = (v: Value): Value => (v instanceof Ctor ? new Ctor(v.name, v.args.map(copy)) : v);
    for (let i = 0; i < 3000; i++) {
      const x = tree(3), y = rand(2) ? copy(x) : tree(3);
      for (const [fn, args] of [["label", [x]], ["eq", [x, y]]] as [string, Value[]][]) {
        const want = prog.interp.call(prog.interp.globals.get(fn) as Closure, args);
        expect(w.call(fn, args, {}), `${fn}(${args.map(show)})`).toBe(want);
      }
    }
    expect(w.stats.fallbacks).toBe(0);
  });

  it("a field holds any kind of value; one the module can't open is the host's, untouched", () => {
    const prog = compile(`type Mood = Calm | Angry(at)
fn anger(by) = Angry(by)
fn calm(m: Mood) = m == Calm
fn same(a: Mood, b: Mood) = a == b
fn half(a, b) = if b == 0 then None else Some(a / b)
fn get(o, d) = match o { Some(Calm) => d, Some(x) => x, None => d }
fn inc(o) = match o { Some(n) => n + 1, None => 0 }`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect(w.build.skipped.size).toBe(0);
    const ana = new Ref("ana");
    const angry = w.call("anger", [ana], {}) as Ctor;
    expect(angry).toBeInstanceOf(Ctor);
    expect(angry.args[0]).toBe(ana); // the very same object
    expect(w.call("calm", [angry], {})).toBe(false);
    expect(w.call("same", [angry, new Ctor("Calm", [])], {})).toBe(false);
    expect(w.call("same", [angry, new Ctor("Angry", [5])], {})).toBe(false);
    // two Angry values are equal if their actors are, which is their ids
    expect(w.call("same", [angry, new Ctor("Angry", [new Ref("ana")])], {})).toBe(true);
    expect(w.call("same", [angry, new Ctor("Angry", [new Ref("ben")])], {})).toBe(false);
    expect(w.stats.fallbacks).toBe(0);
    // a function is the host's: held and handed back, never opened
    const fn = prog.interp.globals.get("calm") as Closure;
    expect((w.call("anger", [fn], {}) as Ctor).args[0]).toBe(fn);
    expect(w.stats.fallbacks).toBe(0);
    // two of them are equal only if the interpreter says so
    expect(w.call("same", [new Ctor("Angry", [fn]), new Ctor("Angry", [fn])], {})).toBeUndefined();
    expect(w.stats.fallbacks).toBe(1);
    // Some holds a number here, a constructor there, a string elsewhere
    expect(show(w.call("half", [1, 4], {})!)).toBe("Some(0.25)");
    expect(w.call("get", [new Ctor("Some", [new Ctor("Calm", [])]), 1], {})).toBe(1);
    expect(w.call("get", [new Ctor("Some", [7]), 1], {})).toBe(7);
    expect(w.call("get", [new Ctor("Some", ["x"]), 1], {})).toBe("x");
    expect(w.call("inc", [new Ctor("Some", [1])], {})).toBe(2);
    // n + 1 needs a number: Some("x") is the interpreter's to report
    expect(w.call("inc", [new Ctor("Some", ["x"])], {})).toBeUndefined();
    expect(w.stats.fallbacks).toBe(2);
  });

  it("on lists and records: matched, built, joined, read and compared as the interpreter does", () => {
    // Records are equal whatever the order of their fields; `{...r, x}` keeps r's order (values.ts key, interp.ts).
    const prog = compile(`type T = Leaf | One(x) | Two(a, b)
fn eq(x, y) = [x] == [y]
fn shape(v) = match v {
  [] => 0, [0] => 1, [x] => 2, [One(_), ..._] => 3, [[a, b], ...rest] => 4 + len(rest), [a, b] if a == b => 5,
  [a, b, ...rest] => 6 + len(rest), _ => 9,
}
fn rev(xs) = match xs { [] => [], [x, ...rest] => rev(rest) ++ [x] }
fn join(xs, ys) = match xs { [] => ys, [x, ...rest] => [x, ...join(rest, ys)] }
fn cat(xs, ys) = xs ++ ys ++ []
fn ab(r) = [r.a, r.b]
fn with(r, v) = {...r, b: v, c: v}
fn nums(xs) = match xs { [] => 0, [x, ...rest] => x + nums(rest) }`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect(Object.fromEntries(w.build.skipped)).toEqual({});
    const leaves: Value[] = [0, -0, 1, NaN, "a", "", true, false];
    const value = (d: number): Value => {
      switch (rand(d > 0 ? 6 : 1)) {
        case 0: return pick(leaves);
        case 1: return rand(2) ? new Ctor("Leaf", []) : new Ctor("One", [value(d - 1)]);
        case 2: return new Ctor("Two", [value(d - 1), value(d - 1)]);
        case 3: case 4: return Array.from({ length: rand(4) }, () => value(d - 1));
        default: {
          const fields: Record<string, Value> = {};
          for (const k of ["b", "a", "c"]) if (rand(3)) fields[k] = value(d - 1);
          return new Rec(fields);
        }
      }
    };
    const copy = (v: Value): Value =>
      v instanceof Ctor ? new Ctor(v.name, v.args.map(copy)) : Array.isArray(v) ? v.map(copy)
      : v instanceof Rec ? new Rec(Object.fromEntries(Object.entries(v.fields).reverse().map(([k, x]) => [k, copy(x)]))) : v;
    const list = () => Array.from({ length: rand(5) }, () => value(2));
    const fits = (v: Value, k: string) =>
      k === "any" || (k === "num" ? typeof v === "number" : k === "bool" ? typeof v === "boolean" : k === "str" ? typeof v === "string"
        : k === "ctor" ? v instanceof Ctor : k === "list" ? Array.isArray(v) : v instanceof Rec);
    const kinds = new Map(w.build.fns.map((f) => [f.name, f.params]));
    expect(Object.fromEntries(kinds)).toEqual({
      eq: ["any", "any"], shape: ["list"], rev: ["list"], join: ["list", "list"], cat: ["list", "list"], ab: ["any"], with: ["rec", "any"], nums: ["list"],
    });
    let compared = 0, failed = 0, elsewhere = 0;
    for (let i = 0; i < 2000; i++) {
      const x = value(3), y = rand(2) ? copy(x) : value(3);
      const calls: [string, Value[]][] = [
        ["eq", [x, y]], ["shape", [list()]], ["rev", [list()]], ["join", [list(), list()]], ["cat", [list(), list()]], ["ab", [x]], ["with", [x, y]], ["nums", [list()]],
      ];
      for (const [fn, args] of calls) {
        let want: string;
        try { want = show(prog.interp.call(prog.interp.globals.get(fn) as Closure, args)); } catch { want = "error"; }
        const got = w.call(fn, args, {});
        compared++;
        // arguments of other kinds than it was compiled for: the interpreter's to run
        if (!args.every((a, j) => fits(a, kinds.get(fn)![j]))) { expect(got).toBeUndefined(); elsewhere++; continue; }
        // an error is the interpreter's to report: the module gives it back
        expect(got === undefined ? "error" : show(got), `${fn}(${args.map(show)})`).toBe(want);
        if (want === "error") failed++;
      }
    }
    expect(compared).toBe(16000);
    expect(failed).toBeGreaterThan(1000); // ab and nums of things without a or b, or not numbers
    expect(elsewhere).toBeGreaterThan(500); // with(x, _) where x isn't a record
    expect(w.stats.fallbacks).toBe(failed);
    expect(w.stats.calls).toBe(compared - failed - elsewhere);
    // the order of a record's fields is the interpreter's
    expect(show(w.call("with", [new Rec({ c: 1, a: 2 }), 3], {})!)).toBe(show(prog.interp.call(prog.interp.globals.get("with") as Closure, [new Rec({ c: 1, a: 2 }), 3])));
  });

  it("on function values: made, captured, called, passed, shown and compared as the interpreter does", () => {
    const prog = compile(`fn inc(x) = x + 1
fn adder(n) = (x) => x + n
fn compose(f, g) = (x) => f(g(x))
fn twice(f, x) = f(f(x))
fn mapped(xs, n) = map(xs, adder(n))
fn composed(xs, n) = map(xs, compose(inc, adder(n)))
fn kept(xs, v) = filter(xs, (x) => x == v)
fn sum(xs) = fold(xs, 0, (a, b) => a + b)
fn joined(xs) = fold(xs, "", (a, b) => "{a}{b}")
fn some(xs, v) = any(xs, (x) => x == v)
fn every(xs) = all(xs, (x) => x)
fn howmany(xs) = count(xs, (x) => x > 0)
fn found(xs, v) = find(xs, (x) => [x] == [v])
fn pick(b, n) = if b then adder(n) else inc
fn run(b, n, x) = pick(b, n)(x)
fn same(b, c) = pick(b, 1) == pick(c, 2)
fn shown(b) = "{pick(b, 1)} {[pick(b, 2)]}"
fn nested(n) = (x) => (y) => x + y + n
fn deep(n, a, b) = nested(n)(a)(b)
fn holds(n) = [adder(n), Some(inc), {f: adder(n)}]
fn applied(xs, f) = map(xs, f)
fn calls(v, x) = match v { Some(f) => f(x), _ => x }
fn first_call(xs, x) = match xs { [f, ..._] => f(x), _ => 0 }`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect(Object.fromEntries(w.build.skipped)).toEqual({});
    const leaves: Value[] = [0, -0, 1, 2, -3, NaN, "a", "", true, false];
    const list = () => Array.from({ length: rand(5) }, () => pick(leaves));
    // a function value as the interpreter makes it, or as the module made it and gave back
    const made = (): Value => {
      const g = prog.interp.globals;
      switch (rand(4)) {
        case 0: return g.get("inc")!;
        case 1: return prog.interp.call(g.get("adder")!, [pick(leaves)]);
        case 2: return w.call("adder", [rand(5)], {})!;
        default: return pick(leaves);
      }
    };
    const fits = (v: Value, k: string) =>
      k === "any" || (k === "num" ? typeof v === "number" : k === "bool" ? typeof v === "boolean" : k === "list" ? Array.isArray(v) : k === "ctor" ? v instanceof Ctor : k === "fn" ? v instanceof Closure : false);
    const kinds = new Map(w.build.fns.map((f) => [f.name, f.params]));
    let compared = 0, failed = 0, elsewhere = 0;
    for (let i = 0; i < 1500; i++) {
      const n = rand(4) ? rand(5) : pick(leaves), b = rand(3) ? !!rand(2) : pick(leaves);
      const calls: [string, Value[]][] = [
        ["twice", [made(), pick(leaves)]], ["mapped", [list(), n]], ["composed", [list(), n]], ["kept", [list(), pick(leaves)]],
        ["sum", [list()]], ["joined", [list()]], ["some", [list(), pick(leaves)]], ["every", [list()]], ["howmany", [list()]],
        ["found", [list(), pick(leaves)]], ["run", [b, n, pick(leaves)]], ["same", [b, !!rand(2)]], ["shown", [b]],
        ["deep", [n, pick(leaves), pick(leaves)]], ["holds", [n]], ["applied", [list(), made()]],
        ["calls", [pick([new Ctor("Some", [made()]), new Ctor("None", [])]), pick(leaves)]], ["first_call", [pick([[made()], []]), pick(leaves)]],
      ];
      for (const [fn, args] of calls) {
        let want: string;
        try { want = show(prog.interp.call(prog.interp.globals.get(fn) as Closure, args)); } catch { want = "error"; }
        const got = w.call(fn, args, {});
        compared++;
        if (!args.every((a, j) => fits(a, kinds.get(fn)![j])) || (got === undefined && want !== "error")) {
          // the interpreter's to run: arguments of other kinds, or a function value only the interpreter can call
          expect(got).toBeUndefined();
          elsewhere++;
          continue;
        }
        expect(got === undefined ? "error" : show(got), `${fn}(${args.map(show)})`).toBe(want);
        if (want === "error") failed++;
      }
    }
    expect(compared).toBe(27000);
    expect(failed).toBeGreaterThan(1000); // adding strings to numbers, calling a number
    expect(elsewhere).toBeGreaterThan(5000); // calls of lambdas the interpreter made, and arguments of other kinds
    expect(compared - elsewhere).toBeGreaterThan(15000); // each an answer, or an error, checked against the interpreter's
    expect(w.stats.calls).toBeGreaterThan(10000);
  });

  it("on sortBy and builtins as values: ordered, called, shown and compared as the interpreter does", () => {
    // values.ts compare: booleans, numbers (NaN first), strings, actors, constructors (by
    // name, then fields), lists, records, functions (by key); JavaScript's sort is stable
    const prog = compile(`type T = Leaf | One(x) | Two(a, b) | Apple
fn sorted(xs) = sortBy(xs, (x) => x)
fn boxed(xs) = sortBy(xs, (x) => Some(x))
fn byLen(xs) = sortBy(xs, len)
fn byNeg(xs) = sortBy(xs, (x) => 0 - x)
fn absAll(xs) = map(xs, abs)
fn rounded(xs) = map(xs, round)
fn lens(xs) = map(xs, len)
fn powed(xs, x) = fold(xs, x, pow)
fn clamps(xs) = map(xs, (x) => fold([x], 0, (a, b) => clamp(b, a, 3)))
fn same(a, b) = [a] == [b]
fn fns(f) = [abs, round, len, (x) => x, f]
fn shown(f) = "{f} {[abs, f]}"`);
    const plain = compile(`type T = Leaf | One(x) | Two(a, b) | Apple`).interp; // only for its builtins
    const w = new WasmFunctions(compileFunctions(prog));
    expect(Object.fromEntries(w.build.skipped)).toEqual({});
    const g = prog.interp.globals;
    // the high bits of the generator: its low ones repeat, so small draws in a row correlate
    let state = 7;
    const rand = (n: number) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return (state >>> 12) % n; };
    const pick = <T,>(xs: T[]) => xs[rand(xs.length)];
    const fnValues: Value[] = [g.get("abs")!, g.get("round")!, g.get("len")!, w.call("fns", [1], {}) as Value];
    const leaves: Value[] = [0, -0, 1, 2.5, -3, NaN, Infinity, "", "a", "B", "ab", true, false, new Ref("ana"), new Ref("ben")];
    const value = (d: number): Value => {
      switch (rand(d > 0 ? 8 : 1)) {
        case 0: case 1: case 2: return pick(leaves);
        case 3: return new Ctor(pick(["Leaf", "Apple"]), []);
        case 4: return rand(2) ? new Ctor("One", [value(d - 1)]) : new Ctor("Two", [value(d - 1), value(d - 1)]);
        case 5: case 6: return Array.from({ length: rand(3) }, () => value(d - 1));
        default: return rand(2) ? pick(fnValues) : new Rec({ a: value(d - 1) });
      }
    };
    const hasRec = (v: Value): boolean => v instanceof Rec || (Array.isArray(v) && v.some(hasRec)) || (v instanceof Ctor && v.args.some(hasRec));
    const list = () => Array.from({ length: rand(7) }, () => value(2));
    const nums = () => Array.from({ length: rand(5) }, () => (rand(5) ? pick([0, -0, 0.5, 1.5, -2.5, 2, 3, NaN, -Infinity]) : pick(leaves)));
    let compared = 0, answered = 0, records = 0;
    for (let i = 0; i < 2000; i++) {
      const calls: [string, Value[]][] = [
        ["sorted", [list()]], ["boxed", [list()]], ["byLen", [Array.from({ length: rand(6) }, () => pick(["ab", "", "c", [1], [], [2, 3], [0]]))]], ["byNeg", [nums()]], ["absAll", [nums()]], ["rounded", [nums()]],
        ["lens", [pick([["ab", [1, 2], ""], [[], "abc"], [1], list()])]], ["powed", [nums(), pick([2, 0.5, -1, NaN])]], ["clamps", [nums()]],
        ["same", [value(1), value(1)]], ["fns", [pick(fnValues)]], ["shown", [value(1)]],
      ];
      for (const [fn, args] of calls) {
        let want: string;
        try { want = show(prog.interp.call(g.get(fn) as Closure, args.map((a) => prog.interp.adopt(a)))); } catch { want = "error"; }
        const got = w.call(fn, args, {});
        compared++;
        if (got === undefined && want !== "error") {
          // records are ordered by keys whose numbers JavaScript formats: the interpreter orders them
          expect(fn === "sorted" || fn === "boxed" ? args.some(hasRec) : false, `${fn}(${args.map(show)})`).toBe(true);
          records++;
          continue;
        }
        expect(got === undefined ? "error" : show(got), `${fn}(${args.map(show)})`).toBe(want);
        if (got !== undefined) answered++;
      }
    }
    expect(compared).toBe(24000);
    expect(answered).toBeGreaterThan(19000);
    expect(records).toBeGreaterThan(20); // two records compared, in sorted or boxed
    // a builtin is the interpreter's own object, both ways
    expect((w.call("fns", [1], {}) as Value[])[0]).toBe(g.get("abs"));
    expect(w.call("same", [g.get("abs")!, plain.globals.get("abs")!], {})).toBe(true);
  });

  it("a closure crosses to the interpreter and back: it keeps what it captured, and runs in WebAssembly", () => {
    const src = `fn adder(n) = (x) => x + n
fn twice(f, x) = f(f(x))
fn inc(x) = x + 1
fn incs() = inc
fn hold(x) = [x]
fn call_first(xs) = match xs { [f, ..._] => f(1), _ => 0 }`;
    const prog = compile(src);
    const w = useWasm(prog);
    const I = prog.interp, g = (n: string) => I.globals.get(n)!;
    const add3 = I.call(g("adder"), [3]) as Closure;
    expect(add3).toBeInstanceOf(Closure);
    expect(add3.env.get("n")).toBe(3);
    const before = { ...w.stats };
    expect(I.call(add3, [4])).toBe(7); // the interpreter calls it, and it runs in the module
    expect(I.call(g("twice"), [add3, 1])).toBe(7); // it goes back in as the module's own
    expect(w.stats.calls - before.calls).toBe(2);
    expect(w.stats.fallbacks).toBe(before.fallbacks);
    // the same object every time, and a named function is the program's own
    expect(w.call("hold", [add3], {})).toEqual([add3]);
    expect((w.call("hold", [add3], {}) as Value[])[0]).toBe(add3);
    expect(I.call(g("incs"), [])).toBe(g("inc"));
    // a lambda the interpreter made is the interpreter's to call: held by the module, never opened
    const theirs = compile(src).interp, own = theirs.call(theirs.globals.get("adder")!, [10]);
    expect(w.call("twice", [own, 1], {})).toBeUndefined();
    expect(I.call(g("twice"), [own, 1])).toBe(21);
    expect((w.call("hold", [own], {}) as Value[])[0]).toBe(own);
    expect(w.call("call_first", [[own]], {})).toBeUndefined();
    expect(I.call(g("call_first"), [[own]])).toBe(11);
  });

  it("on strings: built, shown, joined, measured, ordered and matched as the interpreter does", () => {
    const prog = compile(`type T = Leaf | One(x) | Two(a, b)
fn say(x) = "{x}"
fn pair(a, b) = "<{a}|{b}>"
fn plus(a, b) = a + " " + b
fn cat(a, b) = a ++ b ++ ""
fn size(s) = len(s ++ "")
fn order(a: String, b: String) = if a < b then -1 else if a > b then 1 else 0
fn same(a, b) = a ++ "" == b ++ ""
fn kind(s) = match s { "" => 0, "a" => 1, "ab\\\\" => 2, _ => 3 }
fn who(x) = match x { One(@ana) => "ana", One(@ben) => "ben", One(a) => "{a}", _ => "?" }`);
    const w = new WasmFunctions(compileFunctions(prog));
    expect(Object.fromEntries(w.build.skipped)).toEqual({});
    const texts = ["", "a", "ab", "ab\\", "b", "\"q\"", "\\", "tab\t", "nl\n", "\u0001\u001f", "\u007f", "é", "日本", "😀", "\ud83d", "\ude00x", "\ud83d\ude00\ud83d", "a\u2028b"];
    const nums = [0, -0, 1, -1, 0.1 + 0.2, 1 / 3, -2 / 3, 1e-7, -1e-7, 5e-7, 1.5e-6, 0.0000005, 123.4567895, 2.5e-6, 999999999.9999999, 1e9 + 0.5, 2 ** 53 - 1, -(2 ** 53) + 1, 2 ** 53, 1e21, 1e300, 5e-324, NaN, Infinity, -Infinity, 1234.5, -0.5, 7, 100];
    const value = (d: number): Value => {
      switch (rand(d > 0 ? 8 : 4)) {
        case 0: return pick(texts);
        case 1: return pick(nums);
        case 2: return rand(2) === 1;
        case 3: return new Ref(pick(["ana", "ben", "a b"]));
        case 4: return new Ctor("One", [value(d - 1)]);
        case 5: return rand(2) ? new Ctor("Leaf", []) : new Ctor("Two", [value(d - 1), value(d - 1)]);
        case 6: return Array.from({ length: rand(3) }, () => value(d - 1));
        default: return new Rec(Object.fromEntries(["x", "y"].filter(() => rand(2)).map((k) => [k, value(d - 1)])));
      }
    };
    // what the module can't print exactly is the interpreter's to print: 2^53 and up, 1e9 and up with a fraction
    const numbers = (v: Value): number[] =>
      typeof v === "number" ? [v] : Array.isArray(v) ? v.flatMap(numbers) : v instanceof Ctor ? v.args.flatMap(numbers) : v instanceof Rec ? Object.values(v.fields).flatMap(numbers) : [];
    const exact = (n: number) => !Number.isFinite(n) || (Number.isInteger(n) ? Math.abs(n) < 2 ** 53 : Math.abs(Math.round(n * 1e6)) < 1e15);
    // what makes one character from U+0300 on is data that the module doesn't have
    const joins = (s: string) => /[^\0-\u02ff]/.test(s);
    const kinds = new Map(w.build.fns.map((f) => [f.name, f.params]));
    expect(Object.fromEntries(kinds)).toEqual({
      say: ["any"], pair: ["any", "any"], plus: ["any", "any"], cat: ["str", "str"], size: ["str"], order: ["str", "str"], same: ["str", "str"], kind: ["str"], who: ["ctor"],
    });
    let compared = 0, inexact = 0, traps = 0;
    for (let i = 0; i < 3000; i++) {
      const x = value(3), y = value(2), a = pick(texts), b = rand(3) ? pick(texts) : a;
      const calls: [string, Value[]][] = [
        ["say", [x]], ["say", [pick(nums) * (rand(2) ? 1 : Math.random() * 1e3)]], ["pair", [x, y]], ["plus", [x, y]], ["cat", [a, b]],
        ["size", [a]], ["order", [a, b]], ["same", [a, b]], ["kind", [a]], ["who", [rand(2) ? new Ctor("One", [x]) : x]],
      ];
      for (const [fn, args] of calls) {
        let want: string;
        try { want = show(prog.interp.call(prog.interp.globals.get(fn) as Closure, args)); } catch { want = "error"; }
        const got = w.call(fn, args, {});
        const what = `${fn}(${args.map(show)})`;
        compared++;
        if (fn === "who" && !(args[0] instanceof Ctor)) { expect(got, what).toBeUndefined(); continue; } // not the kind it was compiled for
        if (fn === "size" && joins(args[0] as string)) { expect(got, what).toBeUndefined(); traps++; continue; }
        if (want !== "error" && !args.flatMap(numbers).every(exact)) { inexact++; if (got === undefined) { traps++; continue; } }
        else if (want === "error") traps++;
        expect(got === undefined ? "error" : show(got), what).toBe(want);
      }
    }
    expect(compared).toBe(30000);
    expect(inexact).toBeGreaterThan(100);
    expect(w.stats.fallbacks).toBe(traps);
    expect(w.call("say", [[1, 2 ** 53]], {})).toBeUndefined();
    expect(w.call("say", [1e9 + 0.5], {})).toBeUndefined();
    expect(w.call("say", [[1, 2 ** 53 - 1, 999999999.5, 0.1 + 0.2, -1e-7]], {})).toBe("[1, 9007199254740991, 999999999.5, 0.3, 0]");
    expect(w.call("say", ["a\"\\\u0001\ud83d"], {})).toBe("a\"\\\u0001\ud83d"); // a string is shown as it is
    expect(w.call("say", [["a\"\\\u0001\ud83d"]], {})).toBe('["a\\"\\\\\\u0001\\ud83d"]'); // inside a list, quoted
  });

  it("on what JavaScript would do otherwise: characters above U+FFFF, braces, actors' numbers and what is too large", () => {
    const src = "fn less(a: String, b: String) is a < b\nfn shown(a) is \"{[a]}\"\nfn ordered(xs) is sortBy(xs, x => x)\nfn formula(a: Number, b: Number) is (a * b - a) * 0\nfn root(a: Number) is sqrt(a)";
    const prog = compile(src), plain = compile(src).interp, w = new WasmFunctions(compileFunctions(prog));
    expect(Object.fromEntries(w.build.skipped)).toEqual({});
    const texts = ["a", "", "\u{D7FF}", "\u{E000}", "\u{FFFF}", "\u{10000}", "\u{1D4B3}", "\u{1D4B3}b", "\u{1D4B4}", "a\u{FF5E}", "a\u{1D4B3}"];
    const byNumber = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
    for (const a of texts) for (const b of texts) {
      expect(w.call("less", [a, b], {})).toBe(byNumber(a, b) < 0);
      expect(plain.call(plain.globals.get("less")!, [a, b])).toBe(byNumber(a, b) < 0);
    }
    expect(w.call("shown", ["{x}"], {})).toBe('["\\{x}"]');
    expect(plain.call(plain.globals.get("shown")!, ["{x}"])).toBe('["\\{x}"]');
    expect(w.call("ordered", [[new Ref("cy"), new Ref("ana")]], {})).toEqual([new Ref("ana"), new Ref("cy")]);
    expect(w.call("ordered", [[new Ref("p10"), new Ref("p2")]], {})).toBeUndefined(); // the interpreter orders them
    expect(plain.call(plain.globals.get("ordered")!, [[new Ref("p10"), new Ref("p2")]])).toEqual([new Ref("p2"), new Ref("p10")]);
    // an infinity in the middle of a formula isn't lost in it
    for (const [f, ...args] of [["formula", 1e200, 1e200], ["root", -1]] as const) {
      expect(w.call(f, args, {})).toBeUndefined();
      expect(() => plain.call(plain.globals.get(f)!, [...args])).toThrow(/too large|no square root/);
    }
    expect(w.call("formula", [2, 3], {})).toBe(0);
  });

  it("a module with no constructors uses nothing beyond WebAssembly 1.0", () => {
    const b = compileFunctions(compile("fn sq(x) = x * x"));
    expect(b.ctors).toEqual([]);
    expect(b.bytes.includes(0xfb)).toBe(false);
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

  it("calls through lambdas count toward the depth limit, as in the interpreter", () => {
    const src = "fn down(n) = if n == 0 then 0 else 0 + ((x) => 1 + down(x))(n - 1)\nrule d(down(100)) if now(0)\nrule e(down(1510)) if now(0)";
    const prog = compile(src);
    const wasm = useWasm(prog);
    const fast = new Runtime(prog);
    fast.init();
    const plain = new Runtime(compile(src));
    plain.init();
    expect(fast.history[0].errors.map((e) => e.message)).toEqual(plain.history[0].errors.map((e) => e.message));
    expect(fast.history[0].errors[0].message).toMatch(/Recursion too deep/);
    expect(tickText(fast.history[0])).toEqual(tickText(plain.history[0]));
    expect(wasm.stats.calls).toBe(1); // down(100), in the module; down(1510), 3020 calls deep, in neither
  });

  it("a host can give each call a budget of fuel", () => {
    const prog = compile("fn fib(n) = if n < 2 then n else fib(n - 1) + fib(n - 2)");
    const w = new WasmFunctions(compileFunctions(prog), { fuel: 1000 });
    expect(w.call("fib", [10], {})).toBe(55);
    expect(() => w.call("fib", [25], {})).toThrow(/ran out of fuel/);
  });

  it("a call at the end of a function takes its place, and calls are counted alike", () => {
    const src = `fn loop(n, sum) = if n == 0 then sum else let m = n - 1 in loop(m, sum + n)
fn even(n) = n == 0 or odd(n - 1)
fn odd(n) = not (n == 0) and even(n - 1)
fn steps(n) = match n { 1 => 0, _ => 1 + steps(if n % 2 == 0 then n / 2 else 3 * n + 1) }
let squares = map([1, 2, 3], x => x * x)
fn third(n) = if n == 0 then squares else third(n - 1)
fn work(n) = loop(n, 0) + fold(map(squares, x => x + loop(n, 0)), 0, (a, b) => a + b)`;
    const plain = compile(src), fast = compile(src), wasm = useWasm(fast);
    expect(Object.fromEntries(wasm.build.skipped)).toEqual({});
    const at = (p: typeof plain, limit: number, f: string, ...args: Value[]) => {
      p.interp.stepLimit = limit;
      try { return show(p.interp.call(p.interp.globals.get(f)!, args)); } catch (e) { return (e as Error).message; }
    };
    const both = (limit: number, f: string, ...args: Value[]) => { const want = at(plain, limit, f, ...args); expect(at(fast, limit, f, ...args)).toBe(want); return want; };
    expect(both(1e7, "loop", 200_000, 0)).toBe("20000100000");
    expect([both(1e7, "even", 50_001), both(1e7, "odd", 50_001)]).toEqual(["false", "true"]);
    expect(wasm.stats).toEqual({ calls: 3, fallbacks: 0 });
    // each stops at the same call: the limit is reached exactly, then passed by one
    for (const [f, args] of [["loop", [99, 0]], ["even", [99]], ["steps", [27]], ["third", [99]], ["work", [30]]] as [string, Value[]][]) {
      let lo = 1, hi = 10_000;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (/was stopped after/.test(at(plain, mid, f, ...args))) lo = mid + 1; else hi = mid; }
      expect(both(lo, f, ...args)).not.toMatch(/stopped/);
      expect(both(lo - 1, f, ...args)).toMatch(new RegExp(`${f} was stopped after ${lo - 1} calls`));
    }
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
fn first(xs) = match xs { [x, ...rest] => x, _ => 0 }
fn radius(c) = c.r
fn squares(xs) = [x * x for x in xs]
fn shout(s) = s ++ "!"
fn greet(n) = "hi {n}"
fn adder(n) = (x) => x + n
fn before(a, b) = [a] < [b]
fn twice(f, x) = f(f(x))
fn shouted(xs) = map(xs, upper)
fn least(xs) = map([xs], min)
fn ok(x) = x + 1`));
    expect(Object.fromEntries(b.skipped)).toEqual({
      squares: "builds a list from a query",
      before: "orders lists with < or >",
      shouted: "uses upper as a value, which has no WebAssembly version yet",
      least: "uses min as a value, which takes any number of arguments",
    });
    expect(b.fns.map((f) => f.name)).toEqual(["area", "uses_area", "first", "radius", "shout", "greet", "adder", "twice", "ok"]);
  });
});

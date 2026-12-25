import { describe, expect, it } from "vitest";
import { compile, Floor } from "../src/lang/index.ts";
import { div, mod } from "../src/lang/core/divide.ts";
import { exp, log, log10 } from "../src/lang/core/log.ts";
import { pow } from "../src/lang/core/pow.ts";
import { ABI_VERSION, compileFunctions, useWasm } from "../src/lang/wasm/functions.ts";

// `%` and `pow` give the same bits in the interpreter and in the WebAssembly module,
// which imports neither (docs/embedding.md, finding 2).

const SRC = "fn p(x: Number, y: Number) is pow(x, y)\nfn r(x: Number, y: Number) is x % y\nfn d(x: Number, y: Number) is div(x, y)";
const build = compileFunctions(compile(SRC));
const ex = new WebAssembly.Instance(new WebAssembly.Module(build.bytes as BufferSource), {}).exports as Record<string, (...a: number[]) => number> & { "floor:abi": { value: number }; "floor:fuel": { value: bigint }; "floor:depth": { value: number } };
const wasm = (f: string, x: number, y: number) => { ex["floor:fuel"].value = 10n; ex["floor:depth"].value = 0; return ex[f](x, y); };

/** Repeatable random numbers. */
function random(seed: number) {
  const f = new Float64Array(1), w = new Uint32Array(f.buffer);
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (t ^ (t >>> 14)) >>> 0; };
  return { unit: () => next() / 2 ** 32, any: () => { w[0] = next(); w[1] = next(); return f[0]; } };
}
const SPECIAL = [0, 1, 2, 3, 0.5, 1.5, 1 / 3, 10, Infinity, NaN, 5e-324, 1.5e-323, 1e-310, 2 ** -1022, 1e308, 1.7976931348623157e308, 2 ** 31, 2 ** 31 + 2 ** 12, 2 ** 53, 2 ** 53 - 1, 2 ** 64, 2 ** 66, 1 - 2 ** -53, 1 + 2 ** -52, 1023, 1024, 1074, 1075, 1076].flatMap((x) => [x, -x]);
function pairs(n: number): [number, number][] {
  const { unit, any } = random(7);
  const out: [number, number][] = SPECIAL.flatMap((x) => SPECIAL.map((y): [number, number] => [x, y]));
  for (let i = 0; i < n; i++) {
    const a = unit() * 1000;
    out.push([any(), any()], [any(), unit() * 4 - 2], [unit() * 100, unit() * 20 - 10], [Math.floor(unit() * 100 - 50), Math.floor(unit() * 40 - 20)],
      [a, (unit() * 2200 - 1100) / Math.log2(a)], [1 + (unit() - 0.5) * 1e-9, (unit() - 0.5) * 1e13], [1 - unit() * 1e-6, unit() * 1e10]);
  }
  return out;
}
/** What a program sees of it: a result that isn't finite is an error, for which the module traps. */
const seen = (f: (x: number, y: number) => number) => (x: number, y: number) => {
  try { const z = f(x, y); return Number.isFinite(z) ? z : "error"; } catch (e) { if (e instanceof WebAssembly.RuntimeError) return "error"; throw e; }
};
const differ = (ps: [number, number][], f: (x: number, y: number) => unknown, g: (x: number, y: number) => unknown) => ps.filter(([x, y]) => !Object.is(f(x, y), g(x, y)));

describe("pow", () => {
  const ps = pairs(Number(process.env.FLOOR_POWS ?? 5000));

  it("is the same, bit for bit, in the module and in the interpreter", () => {
    expect(differ(ps, seen(pow), seen((x, y) => wasm("p", x, y)))).toEqual([]);
  });

  it("never gives the module's caller an infinity or NaN", () => {
    expect(() => wasm("p", 10, 309)).toThrow(WebAssembly.RuntimeError);
    expect(() => wasm("p", -8, 1 / 3)).toThrow(WebAssembly.RuntimeError);
    expect(() => wasm("d", 1e308, 0.1)).toThrow(WebAssembly.RuntimeError);
  });

  it("agrees with the engine's to the last place or so, and wherever ECMAScript says what it is", () => {
    const near = (a: number, b: number) => Object.is(a, b) || Math.abs(a - b) <= Math.max(Math.abs(b) * 2 ** -51, 5e-324);
    expect(ps.filter(([x, y]) => !near(pow(x, y), Math.pow(x, y)))).toEqual([]);
    const plain = SPECIAL.filter((x) => x === 0 || x !== x || Math.abs(x) === Infinity || Math.abs(x) === 1);
    expect(differ(SPECIAL.flatMap((x) => plain.flatMap((y): [number, number][] => [[x, y], [y, x]])), pow, Math.pow)).toEqual([]);
  });

  it("is exact for whole powers of whole numbers that fit", () => {
    for (let a = 2; a < 1000; a++) for (let v = BigInt(a), b = 1; v < 2n ** 53n; v *= BigInt(a), b++) {
      if (pow(a, b) !== Number(v) || pow(-a, b) !== Number(b % 2 ? -v : v)) throw new Error(`pow(${a}, ${b}) = ${pow(a, b)}`);
    }
  });
});

describe("log and exp", () => {
  it("gives whole numbers for powers of ten", () => {
    const ns = Array.from({ length: 632 }, (_, i) => i - 323);
    expect(ns.filter((n) => log10(Number(`1e${n}`)) !== n)).toEqual([]);
    for (const x of [2, 0.5, 999, 1001, 1e-7 + 1e-20, 12345.678]) expect(Math.abs(log10(x) - Math.log10(x))).toBeLessThan(1e-14 * Math.max(1, Math.abs(Math.log10(x))));
  });
  // V8's are fdlibm's too, so here they are the same; another engine may be off in the last place
  it("agree with the engine's to the last place", () => {
    const near = (a: number, b: number) => Object.is(a, b) || Math.abs(a - b) <= Math.max(Math.abs(b) * 2 ** -52, 5e-324);
    const xs = pairs(5000).flat();
    expect(xs.filter((x) => !near(log(x), Math.log(x)) || !near(exp(x), Math.exp(x)))).toEqual([]);
  });
  it("are fixed, whatever the engine does", () => {
    const bits = (x: number) => { const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, x); return v.getBigUint64(0).toString(16); };
    expect([log(2), log(0.1), log(3), exp(1), exp(-1), exp(0.1), exp(700), exp(-740)].map(bits)).toEqual(["3fe62e42fefa39ef","c0026bb1bbb55515","3ff193ea7aad030a","4005bf0a8b145769","3fd78b56362cef38","3ff1aec7b35a00d4","7f0d945df4f8ec8e","55"]);
  });
});

describe("%", () => {
  const ps = pairs(1500).filter(([, y]) => y !== 0);
  it("is the same, bit for bit, in the module and in the interpreter, and so is div", () => {
    expect(differ(ps, mod, (x, y) => wasm("r", x, y))).toEqual([]);
    expect(differ(ps, seen(div), seen((x, y) => wasm("d", x, y)))).toEqual([]);
  });

  it("is the engine's, which is exact, on the side of 0 where the divisor is", () => {
    const same = ps.filter(([x, y]) => x < 0 === y < 0 && x % y !== 0);
    expect(differ(same, mod, (x, y) => x % y)).toEqual([]);
    expect(ps.filter(([x, y]) => { const r = mod(x, y); return r < 0 && y > 0 || r > 0 && y < 0 || Object.is(r, -0); })).toEqual([]);
  });

  it("goes with div: a = b * div(a, b) + a % b", () => {
    expect([[7, 3], [-7, 3], [7, -3], [-7, -3], [6, 3], [-6, 3], [0, -5]].map(([a, b]) => [div(a, b), mod(a, b)])).toEqual([[2, 1], [-3, 2], [-3, -2], [2, -1], [2, 0], [-2, 0], [0, 0]]);
    for (let a = -60; a <= 60; a++) for (let b = -9; b <= 9; b++) if (b) { expect(div(a, b)).toBe(Math.floor(a / b) + 0); expect(b * div(a, b) + mod(a, b)).toBe(a); }
    expect(Floor.run("").evalExpr("[div(-1, 1440), -1 % 1440]")).toEqual([-1, 1439]);
  });

  it("is an error for 0, in the module too", () => {
    expect(() => wasm("r", 1, 0)).toThrow(WebAssembly.RuntimeError);
    expect(() => wasm("d", 1, 0)).toThrow(WebAssembly.RuntimeError);
    expect(() => Floor.run("").evalExpr("div(1, 0)")).toThrow(/Division by zero/);
  });
});

describe("the module", () => {
  it("imports nothing for them, and says which version of the ABI it has", () => {
    expect(build.imports).toEqual([]);
    expect(ex["floor:abi"].value).toBe(ABI_VERSION);
  });

  it("holds each only if something uses it", () => {
    const size = (src: string) => compileFunctions(compile(src)).bytes.length;
    const none = size("fn f(x: Number) is x + 1"), rem = size("fn f(x: Number) is x % 2"), both = size("fn f(x: Number) is pow(x, 3) % 2");
    expect(rem - none).toBeLessThan(250);
    expect(both - rem).toBeLessThan(2000);
    expect(rem).toBeGreaterThan(none);
  });

  it("works as a value, next to garbage-collected ones", () => {
    const src = "fn powers(xs: [Number]) is fold(xs, 2, pow)\nfn odd(xs: [Number]) is filter(xs, x => x % 2 == 1)";
    const prog = compile(src), fast = useWasm(prog);
    expect(fast.call("powers", [[3, 2]], {})).toBe(64);
    expect(fast.call("odd", [[1, 2, 3]], {})).toEqual([1, 3]);
    expect(Floor.run(src).query("x = powers([3, 2])").rows).toEqual([[64]]);
  });
});

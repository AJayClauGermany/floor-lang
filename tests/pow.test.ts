import { describe, expect, it } from "vitest";
import { compile, Floor } from "../src/lang/index.ts";
import { pow } from "../src/lang/core/pow.ts";
import { ABI_VERSION, compileFunctions, useWasm } from "../src/lang/wasm/functions.ts";

// `%` and `pow` give the same bits in the interpreter and in the WebAssembly module,
// which imports neither (docs/embedding.md, finding 2).

const SRC = "fn p(x: Number, y: Number) is pow(x, y)\nfn r(x: Number, y: Number) is x % y";
const build = compileFunctions(compile(SRC));
const ex = new WebAssembly.Instance(new WebAssembly.Module(build.bytes as BufferSource), {}).exports as Record<string, (...a: number[]) => number> & { "floor:abi": { value: number }; "floor:fuel": { value: bigint } };
const wasm = (f: string, x: number, y: number) => { ex["floor:fuel"].value = 10n; return ex[f](x, y); };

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
const differ = (ps: [number, number][], f: (x: number, y: number) => number, g: (x: number, y: number) => number) => ps.filter(([x, y]) => !Object.is(f(x, y), g(x, y)));

describe("pow", () => {
  const ps = pairs(Number(process.env.FLOOR_POWS ?? 5000));

  it("is the same, bit for bit, in the module and in the interpreter", () => {
    expect(differ(ps, pow, (x, y) => wasm("p", x, y))).toEqual([]);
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

describe("%", () => {
  it("is the engine's, which ECMAScript says is exact", () => {
    const ps = pairs(1500).filter(([, y]) => y !== 0);
    expect(differ(ps, (x, y) => x % y, (x, y) => wasm("r", x, y))).toEqual([]);
  });

  it("is an error for 0, in the module too", () => {
    expect(() => wasm("r", 1, 0)).toThrow(WebAssembly.RuntimeError);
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
    expect(rem - none).toBeLessThan(200);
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

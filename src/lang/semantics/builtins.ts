// Built-in pure functions. Every builtin is pure: same inputs, same output.

import { pow } from "../core/pow.ts";
import { FloorError } from "../core/errors.ts";
import { Builtin, Ctor, Rec, compare, display, equals, isFn, key, ownName, show, typeName, type Value } from "./values.ts";

type Call = (f: Value, args: Value[]) => Value;

const fail = (msg: string): never => { throw new FloorError(msg); };

const num = (v: Value, fn: string): number =>
  typeof v === "number" ? v : fail(`${fn} expects a number but got ${typeName(v)} ${show(v)}`);
const list = (v: Value, fn: string): readonly Value[] =>
  Array.isArray(v) ? v : fail(`${fn} expects a list but got ${typeName(v)} ${show(v)}`);
const str = (v: Value, fn: string): string =>
  typeof v === "string" ? v : fail(`${fn} expects a string but got ${typeName(v)} ${show(v)}`);
const fnv = (v: Value, fn: string): Value =>
  isFn(v) ? v : fail(`${fn} expects a function but got ${typeName(v)} ${show(v)}`);
const bool = (v: Value, fn: string): boolean =>
  typeof v === "boolean" ? v : fail(`${fn}: the function must return true or false, got ${show(v)}`);
const rec = (v: Value, fn: string): Rec =>
  v instanceof Rec ? v : fail(`${fn} expects a record but got ${typeName(v)} ${show(v)}`);

export const SOME = (v: Value) => new Ctor("Some", [v]);
export const NONE = new Ctor("None", []);

/** A seed as it is hashed: a constructor counts by its own name, however its file was imported. */
function seed(v: Value): Value {
  if (isFn(v)) return fail(`A seed can't be or hold a function: ${show(v)}`);
  if (Array.isArray(v)) return v.map(seed);
  if (v instanceof Ctor) return new Ctor(ownName(v.name), v.args.map(seed));
  if (v instanceof Rec) return new Rec(Object.fromEntries(Object.entries(v.fields).map(([k, x]) => [k, seed(x)])));
  return v;
}

/**
 * A number in [0, 1) from a string, with 53 bits: two multiply-and-xor streams over its
 * code units, each finished by mixing in the other (after MurmurHash3 and cyrb53). It is
 * part of the language's meaning: changing it changes what programs do.
 */
function hash01(s: string): number {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return ((b & 0x1fffff) * 0x100000000 + (a >>> 0)) / 0x20000000000000;
}

function extremum(name: string, args: Value[], sign: number): Value {
  const xs = args.length === 1 ? list(args[0], name) : args;
  if (xs.length === 0) fail(`${name} of an empty list`);
  let best = xs[0];
  for (const x of xs) if (compare(x, best) * sign > 0) best = x;
  return best;
}

const defs: [string, number | [number, number], (a: Value[], call: Call) => Value][] = [
  // numbers
  ["abs", 1, ([x]) => Math.abs(num(x, "abs"))],
  ["floor", 1, ([x]) => Math.floor(num(x, "floor"))],
  ["ceil", 1, ([x]) => Math.ceil(num(x, "ceil"))],
  ["round", 1, ([x]) => Math.round(num(x, "round"))],
  ["sqrt", 1, ([x]) => Math.sqrt(num(x, "sqrt"))],
  ["pow", 2, ([x, y]) => pow(num(x, "pow"), num(y, "pow"))],
  ["clamp", 3, ([x, lo, hi]) => Math.min(num(hi, "clamp"), Math.max(num(lo, "clamp"), num(x, "clamp")))],
  ["min", [1, 99], (a) => extremum("min", a, -1)],
  ["max", [1, 99], (a) => extremum("max", a, 1)],
  ["sum", 1, ([xs]) => list(xs, "sum").reduce((s: number, x) => s + num(x, "sum"), 0)],
  ["avg", 1, ([xs]) => {
    const l = list(xs, "avg");
    return l.length ? l.reduce((s: number, x) => s + num(x, "avg"), 0) / l.length : fail("avg of an empty list");
  }],
  ["number", 1, ([s]) => {
    const n = Number(str(s, "number"));
    return Number.isNaN(n) ? fail(`number: "${s}" is not a number`) : n;
  }],
  // strings
  ["str", 1, ([x]) => display(x)],
  ["show", 1, ([x]) => show(x)],
  ["upper", 1, ([s]) => str(s, "upper").toUpperCase()],
  ["lower", 1, ([s]) => str(s, "lower").toLowerCase()],
  ["trim", 1, ([s]) => str(s, "trim").trim()],
  ["split", 2, ([s, sep]) => str(s, "split").split(str(sep, "split"))],
  ["join", [1, 2], ([xs, sep]) => list(xs, "join").map(display).join(sep === undefined ? "" : str(sep, "join"))],
  ["startsWith", 2, ([s, p]) => str(s, "startsWith").startsWith(str(p, "startsWith"))],
  // lists
  ["len", 1, ([xs]) => (typeof xs === "string" ? xs.length : list(xs, "len").length)],
  ["count", [1, 2], ([xs, f], call) =>
    f === undefined ? list(xs, "count").length : list(xs, "count").filter((x) => bool(call(fnv(f, "count"), [x]), "count")).length],
  ["empty", 1, ([xs]) => list(xs, "empty").length === 0],
  // `empty` under a name programs can't write or shadow: what forall, or and not (a and b) compile to (formulas.ts)
  ["%empty", 1, ([xs]) => list(xs, "empty").length === 0],
  // what a message no clause of its handler matches runs into (semantics/clauses.ts), as in Erlang
  ["%noclause", 2, ([m, xs]) => fail(`No clause of '${str(m, "noclause")}' handles ${str(m, "noclause")}(${list(xs, "noclause").map(show).join(", ")})`)],
  // what the standard library's random functions are made of (lang/std/random.ts)
  ["%random", 1, ([x]) => hash01(key(seed(x)))],
  // for products of many small numbers (lang/std/probability.ts)
  ["%log", 1, ([x]) => { const n = num(x, "log"); return n > 0 ? Math.log(n) : fail(`${show(n)} has no logarithm: only numbers above 0 do`); }],
  ["%exp", 1, ([x]) => Math.exp(num(x, "exp"))],
  ["contains", 2, ([xs, x]) =>
    typeof xs === "string" ? xs.includes(str(x, "contains")) : list(xs, "contains").some((y) => equals(x, y))],
  ["map", 2, ([xs, f], call) => list(xs, "map").map((x) => call(fnv(f, "map"), [x]))],
  ["filter", 2, ([xs, f], call) => list(xs, "filter").filter((x) => bool(call(fnv(f, "filter"), [x]), "filter"))],
  ["fold", 3, ([xs, init, f], call) => list(xs, "fold").reduce((acc: Value, x) => call(fnv(f, "fold"), [acc, x]), init)],
  ["any", [1, 2], ([xs, f], call) =>
    f === undefined ? list(xs, "any").some((x) => bool(x, "any")) : list(xs, "any").some((x) => bool(call(fnv(f, "any"), [x]), "any"))],
  ["all", [1, 2], ([xs, f], call) =>
    f === undefined ? list(xs, "all").every((x) => bool(x, "all")) : list(xs, "all").every((x) => bool(call(fnv(f, "all"), [x]), "all"))],
  ["find", 2, ([xs, f], call) => {
    const r = list(xs, "find").find((x) => bool(call(fnv(f, "find"), [x]), "find"));
    return r === undefined ? NONE : SOME(r);
  }],
  ["first", 1, ([xs]) => { const l = list(xs, "first"); return l.length ? SOME(l[0]) : NONE; }],
  ["last", 1, ([xs]) => { const l = list(xs, "last"); return l.length ? SOME(l[l.length - 1]) : NONE; }],
  ["nth", 2, ([xs, i]) => { const l = list(xs, "nth"); const n = num(i, "nth"); return n >= 0 && n < l.length ? SOME(l[n]) : NONE; }],
  ["rest", 1, ([xs]) => list(xs, "rest").slice(1)],
  ["take", 2, ([xs, n]) => list(xs, "take").slice(0, num(n, "take"))],
  ["drop", 2, ([xs, n]) => list(xs, "drop").slice(num(n, "drop"))],
  ["reverse", 1, ([xs]) => [...list(xs, "reverse")].reverse()],
  ["sort", 1, ([xs]) => [...list(xs, "sort")].sort(compare)],
  ["sortBy", 2, ([xs, f], call) =>
    [...list(xs, "sortBy")].map((x) => [call(fnv(f, "sortBy"), [x]), x] as const).sort((a, b) => compare(a[0], b[0])).map((p) => p[1])],
  ["unique", 1, ([xs]) => {
    const seen = new Set<string>();
    return list(xs, "unique").filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; });
  }],
  ["range", 2, ([a, b]) => {
    const lo = num(a, "range"), hi = num(b, "range");
    if (hi - lo > 100000) fail("range is too large");
    const out: number[] = [];
    for (let i = lo; i < hi; i++) out.push(i);
    return out;
  }],
  ["flatten", 1, ([xs]) => list(xs, "flatten").flatMap((x) => list(x, "flatten"))],
  ["zip", 2, ([a, b]) => {
    const l = list(a, "zip"), r = list(b, "zip");
    return l.slice(0, Math.min(l.length, r.length)).map((x, i) => [x, r[i]]);
  }],
  // records
  ["keys", 1, ([r]) => Object.keys(rec(r, "keys").fields).sort()],
  ["get", [2, 3], ([r, k, d]) => {
    const f = rec(r, "get").fields;
    const name = str(k, "get");
    if (name in f) return f[name];
    return d === undefined ? fail(`get: record ${show(r)} has no field '${name}'`) : d;
  }],
  ["has", 2, ([r, k]) => str(k, "has") in rec(r, "has").fields],
  // options
  ["getOr", 2, ([o, d]) => (o instanceof Ctor && o.name === "Some" ? o.args[0] : o instanceof Ctor && o.name === "None" ? d : fail(`getOr expects Some(x) or None, got ${show(o)}`))],
  ["typeOf", 1, ([x]) => typeName(x)],
];

export const BUILTINS = new Map<string, Builtin>(defs.map(([n, a, f]) => [n, new Builtin(n, a, f)]));
// Each also has a name no program can redefine, %first for first: what an imported file
// means by `first` when the program that imports it has a `first` of its own.
for (const [n, b] of [...BUILTINS]) if (!n.startsWith("%") && !BUILTINS.has(`%${n}`)) BUILTINS.set(`%${n}`, b);

/** Every built-in function a program can be given, by name (std/index.ts says which are where). */
export const BUILTIN_NAMES: readonly string[] = defs.map(([n]) => n).filter((n) => !n.startsWith("%"));

/** Constructors every program can use without declaring them. */
export const BUILTIN_CTORS: Record<string, string[]> = { Some: ["value"], None: [] };

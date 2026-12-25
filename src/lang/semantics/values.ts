// Runtime values. All values are immutable.

import { finite } from "../core/finite.ts";
import { isEvent } from "../core/rewrite.ts";
import type { Expr } from "../core/model.ts";

/** A name without the file it is private to: `dice/Face` is `Face` in dice.floor (lang/modules.ts). */
export const ownName = (name: string) => name.slice(name.lastIndexOf("/") + 1);

export class Ctor {
  /** `place`: where its declaration puts it, for `compare`. Equal values have equal ones, whatever made them. */
  constructor(public readonly name: string, public readonly args: readonly Value[], public readonly place?: CtorPlace) {}
}
/** A constructor's type, and its position in the declaration of it. */
export interface CtorPlace { type: string; at: number }

export class Ref {
  constructor(public readonly id: string) {}
}

export class Rec {
  constructor(public readonly fields: Readonly<Record<string, Value>>) {}
}

export class Closure {
  constructor(
    public readonly name: string,
    public readonly params: string[],
    public readonly body: Expr,
    public readonly env: Env,
    /** The actor (`self`) a lambda was written in, if any. Facts and the clock always come from the caller. */
    public readonly ctx?: unknown,
  ) {}
  /** Reads facts or the clock (a function declared `! reads`/`! time`, or such a lambda). */
  open = false;
  /** For a lambda: how it is written. One without a source is a function with a name, and is that name (`key`). */
  source?: LambdaSource;
  /** For a constant: its value, once it has been worked out, and whether it is being worked out. */
  constant?: { value?: Value; busy?: true };
}

/** A lambda as it is written, whatever the place: `text` has everything but where, and `free` the names it uses from around it. */
export interface LambdaSource { text: string; free: readonly string[]; self: boolean }

/**
 * What makes two lambdas the same one: they are written the same, and hold the same values.
 * `text` says how it is written and which names it holds a value for; the rest are the program's.
 */
function lambdaParts(f: Closure, source: LambdaSource): { text: string; held: Value[] } {
  const names = source.free.filter((n) => f.env.has(n)), held = names.map((n) => f.env.get(n)!);
  const self = source.self ? (f.ctx as { self?: Value } | undefined)?.self : undefined;
  return { text: lambdaText(source.text, names), held: self === undefined ? held : [...held, self] };
}
export const lambdaText = (text: string, held: readonly string[]) => `${text}|${held.join(",")}`;

export class Builtin {
  constructor(
    public readonly name: string,
    public readonly arity: number | [number, number],
    public readonly impl: (args: Value[], call: (f: Value, args: Value[]) => Value) => Value,
  ) {}
}

export type Value = number | string | boolean | readonly Value[] | Ctor | Ref | Rec | Closure | Builtin;

/** A lexical environment: immutable, parent-linked. */
export class Env {
  constructor(public readonly vars: Map<string, Value>, public readonly parent?: Env) {}
  get(name: string): Value | undefined {
    let e: Env | undefined = this;
    while (e) {
      const v = e.vars.get(name);
      if (v !== undefined) return v;
      e = e.parent;
    }
    return undefined;
  }
  has(name: string): boolean { return this.get(name) !== undefined; }
  names(): Set<string> {
    const out = new Set<string>();
    for (let e: Env | undefined = this; e; e = e.parent) for (const k of e.vars.keys()) out.add(k);
    return out;
  }
  extend(bindings: Map<string, Value>): Env { return new Env(bindings, this); }
  with(name: string, v: Value): Env { return new Env(new Map([[name, v]]), this); }
}

export const isFn = (v: Value): v is Closure | Builtin => v instanceof Closure || v instanceof Builtin;

/** A canonical string key; equal values have equal keys. */
export function key(v: Value): string {
  switch (typeof v) {
    case "number": return "n" + v;
    case "string": return "s" + JSON.stringify(v);
    case "boolean": return v ? "T" : "F";
  }
  if (Array.isArray(v)) return "[" + v.map(key).join(",") + "]";
  if (v instanceof Ctor) return v.args.length ? "C" + v.name + "(" + v.args.map(key).join(",") + ")" : "C" + v.name;
  if (v instanceof Ref) return "@" + v.id;
  if (v instanceof Rec) {
    const ks = Object.keys(v.fields).sort();
    return "{" + ks.map((k) => k + ":" + key(v.fields[k])).join(",") + "}";
  }
  if (v instanceof Closure) {
    if (!v.source) return "<fn " + v.name + ">";
    const { text, held } = lambdaParts(v, v.source);
    return "<lambda " + text + "(" + held.map(key).join(",") + ")>";
  }
  if (v instanceof Builtin) return "<builtin " + v.name + ">";
  throw new Error("unknown value");
}

export function tupleKey(t: readonly Value[]): string {
  let s = "";
  for (let i = 0; i < t.length; i++) s += (i ? "|" : "") + key(t[i]);
  return s;
}

export function equals(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  return key(a) === key(b);
}

const RANK = (v: Value): number => {
  switch (typeof v) {
    case "boolean": return 0;
    case "number": return 1;
    case "string": return 2;
  }
  if (v instanceof Ref) return 3;
  if (v instanceof Ctor) return 4;
  if (Array.isArray(v)) return 5;
  if (v instanceof Rec) return 6;
  return 7;
};

/**
 * Texts by the Unicode numbers of their characters, as UTF-8 orders them too. JavaScript
 * compares halves of characters above U+FFFF, which would be before U+E000 to U+FFFF.
 */
export function compareTexts(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i);
    if (x !== y) return placeOf(x) - placeOf(y);
  }
  return a.length - b.length;
}

/** Half of a character above U+FFFF is after all whole ones. */
const placeOf = (unit: number) => ((unit & 0xf800) === 0xd800 ? unit + 0x10000 : unit);

/**
 * Actors by their names, with a number at the end as a number: @person2 is before @person10.
 * So those of a class that were made while running are in the order they were made in.
 */
export function compareActors(a: string, b: string): number {
  if (a === b) return 0;
  if (!DIGIT.test(a) && !DIGIT.test(b)) return compareTexts(a, b);
  const [, x, m] = NUMBERED.exec(a)!, [, y, n] = NUMBERED.exec(b)!;
  return compareTexts(x, y) || m.length - n.length || compareTexts(m, n) || a.length - b.length;
}
const DIGIT = /\d$/, NUMBERED = /^([^]*?)0*(\d*)$/;

/** Where the prelude's types would declare their constructors. */
const BUILTIN_PLACES: ReadonlyMap<string, CtorPlace> = new Map([
  ["Some", { type: "Option", at: 0 }], ["None", { type: "Option", at: 1 }],
  ["Ok", { type: "Result", at: 0 }], ["Error", { type: "Result", at: 1 }],
]);

/** Total order over values, used for deterministic output and for min/max/sort. */
export function compare(a: Value, b: Value): number {
  const ra = RANK(a), rb = RANK(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number") {
    // Total, even for NaN, so that `a <= b` and `not (a > b)` always agree.
    const x = a, y = b as number;
    return x < y ? -1 : x > y ? 1 : x === y ? 0 : Number.isNaN(x) ? (Number.isNaN(y) ? 0 : -1) : 1;
  }
  if (typeof a === "string") return compareTexts(a, b as string);
  if (typeof a === "boolean") return Number(a) - Number(b);
  if (a instanceof Ref) return compareActors(a.id, (b as Ref).id);
  if (a instanceof Ctor) {
    const B = b as Ctor;
    if (a.name === B.name) return compareLists(a.args, B.args);
    // in the order the type declares them, and one type's before another's
    const p = a.place ?? BUILTIN_PLACES.get(a.name), q = B.place ?? BUILTIN_PLACES.get(B.name);
    if (p && q && p.type === q.type) return p.at - q.at;
    const s = p?.type ?? a.name, t = q?.type ?? B.name;
    return s !== t ? (s < t ? -1 : 1) : a.name < B.name ? -1 : 1;
  }
  if (Array.isArray(a)) return compareLists(a, b as Value[]);
  if (isFn(a)) return compareFns(a, b as Closure | Builtin);
  return compareRecords(a as Rec, b as Rec);
}

/** Records field by field, in the order of the fields' names: a name counts before its value. */
function compareRecords(a: Rec, b: Rec): number {
  const xs = Object.keys(a.fields).sort(compareTexts), ys = Object.keys(b.fields).sort(compareTexts);
  for (let i = 0; i < Math.min(xs.length, ys.length); i++) {
    const c = compareTexts(xs[i], ys[i]) || compare(a.fields[xs[i]], b.fields[ys[i]]);
    if (c) return c;
  }
  return xs.length - ys.length;
}

/** Functions in order: the built-in ones, then the program's, both by name, then lambdas, by how they are written and what they hold. */
function compareFns(a: Closure | Builtin, b: Closure | Builtin): number {
  const parts = (f: Closure | Builtin) => (f instanceof Builtin ? { rank: 0, text: f.name, held: [] } : f.source ? { rank: 2, ...lambdaParts(f, f.source) } : { rank: 1, text: f.name, held: [] });
  const x = parts(a), y = parts(b);
  return x.rank !== y.rank ? x.rank - y.rank : compareTexts(x.text, y.text) || compareLists(x.held, y.held);
}

/**
 * The function that keeps a value out of a row, if there is one. A row holds functions that
 * have a name, as a name is something to compare, sort and print. It can't hold a lambda, nor
 * a function that reads facts or the clock: rules read rows, and wouldn't see what it reads.
 */
export function unstorable(v: Value): Closure | null {
  if (typeof v !== "object" || v instanceof Ref || v instanceof Builtin) return null;
  if (v instanceof Closure) return v.source || v.open ? v : null;
  const parts: readonly Value[] = v instanceof Ctor ? v.args : v instanceof Rec ? Object.values(v.fields) : v;
  for (const x of parts) { const f = unstorable(x); if (f) return f; }
  return null;
}

export function compareLists(a: readonly Value[], b: readonly Value[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = compare(a[i], b[i]);
    if (c) return c;
  }
  return a.length - b.length;
}

/** Text in quotes, with escapes as Floor writes them. */
const showText = (s: string) => JSON.stringify(s).replace(/\{|\\(\\|"|b|f|u[0-9a-f]{4})/g, (m, e?: string) =>
  !e ? "\\{" : e === "b" ? "\\u{8}" : e === "f" ? "\\u{c}" : e[0] === "u" ? `\\u{${parseInt(e.slice(1), 16).toString(16)}}` : m);

/** All the digits of a whole number: the fewest that say which one it is, then zeros. JavaScript has an exponent from 1e21. */
function showWhole(n: number): string {
  const s = String(n), m = /^(-?\d)(?:\.(\d+))?e\+(\d+)$/.exec(s);
  return m ? m[1] + (m[2] ?? "").padEnd(Number(m[3]), "0") : s;
}

/** Human-readable rendering, in Floor syntax. */
export function show(v: Value): string {
  switch (typeof v) {
    case "number": return Number.isInteger(v) ? showWhole(v) : String(Math.round(v * 1e6) / 1e6);
    case "string": return showText(v);
    case "boolean": return String(v);
  }
  if (Array.isArray(v)) return "[" + v.map(show).join(", ") + "]";
  // a message or an effect always has its brackets: received(@ben, wait())
  if (v instanceof Ctor) return v.args.length || isEvent(v.name) ? `${ownName(v.name)}(${v.args.map(show).join(", ")})` : ownName(v.name);
  if (v instanceof Ref) return "@" + v.id;
  if (v instanceof Rec) {
    const ks = Object.keys(v.fields);
    return ks.length ? "{" + ks.map((k) => `${k}: ${show(v.fields[k])}`).join(", ") + "}" : "{}";
  }
  if (isFn(v)) return showFn(v.name, v instanceof Closure && !!v.source);
  return String(v);
}

/** A function with a name is written as it; a lambda has no short way to write it. */
export const showFn = (name: string, lambda: boolean) => (lambda ? "<fn lambda>" : ownName(name));

/** Rendering used inside string interpolation: strings appear without quotes. */
export function display(v: Value): string {
  return typeof v === "string" ? v : show(v);
}

export function typeName(v: Value): string {
  switch (typeof v) {
    case "number": return "number";
    case "string": return "string";
    case "boolean": return "bool";
  }
  if (Array.isArray(v)) return "list";
  if (v instanceof Ctor) return ownName(v.name);
  if (v instanceof Ref) return "actor";
  if (v instanceof Rec) return "record";
  return "function";
}

/** Convert to a plain JS value (for hosts embedding Floor). */
export function toJS(v: Value): unknown {
  if (Array.isArray(v)) return v.map(toJS);
  if (v instanceof Ctor) return { tag: v.name, args: v.args.map(toJS) };
  if (v instanceof Ref) return { ref: v.id };
  if (v instanceof Rec) return Object.fromEntries(Object.entries(v.fields).map(([k, x]) => [k, toJS(x)]));
  if (v instanceof Closure || v instanceof Builtin) return `<fn ${v.name}>`;
  return v;
}

/** Convert a plain JS value to a Floor value (for hosts embedding Floor). */
export function fromJS(x: unknown): Value {
  if (typeof x === "number") return finite(x);
  if (typeof x === "string" || typeof x === "boolean") return x;
  if (Array.isArray(x)) return x.map(fromJS);
  if (x instanceof Ctor || x instanceof Ref || x instanceof Rec || x instanceof Closure || x instanceof Builtin) return x;
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    if (typeof o.ref === "string" && Object.keys(o).length === 1) return new Ref(o.ref);
    if (typeof o.tag === "string" && Array.isArray(o.args)) return new Ctor(o.tag, o.args.map(fromJS));
    return new Rec(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fromJS(v)])));
  }
  throw new Error(`Can't convert ${String(x)} to a Floor value`);
}

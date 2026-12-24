// Type inference by success typing.
//
// Floor has no type annotations. This pass infers, for every relation column, actor
// field and function result, the set of kinds of value it can hold, and reports an
// error only when the program would certainly fail if that code runs (Erlang's
// Dialyzer works the same way). It never rejects a program for being unusual, only
// for being wrong.
//
// A type over-approximates the values that can appear: every value that can show up
// at run time is in its type. So when no combination of operand kinds works, the
// operation will fail. The empty type means "no value ever gets here", and nothing
// is reported about such code.
//
// The pass is an abstract interpretation of the whole program, repeated until the
// types of relations, actor fields and function results stop growing. Values that
// come from outside (message arguments sent by the host) are `any`.
//
// It also warns about `match` expressions that don't handle every case.

import { SENDER } from "./clauses.ts";
import { BUILTIN_CTORS } from "./builtins.ts";
import { Builtin, ownName } from "./values.ts";
import { isIn } from "../core/model.ts";
import type { BodyItem, Expr, Stmt, TypeExpr } from "../core/model.ts";
import { byPlace, FloorError, type Loc } from "../core/errors.ts";
import { quoteWord, type Concept } from "../core/frontend.ts";
import type { ActorClass, CompiledProgram } from "./checker.ts";
import { editDistance, isPattern, patVars, refs, type Plan, type Step } from "./interp.ts";
import { messageTypes } from "./contracts.ts";

// ---------------------------------------------------------------- types

/** A set of kinds of value. The empty object is the empty type. */
export interface Ty {
  any?: true;
  num?: true;
  str?: true;
  bool?: true;
  fn?: true;
  /** lists whose elements are in this type (the empty list is always included) */
  list?: Ty;
  /** with `list`: the lists have exactly these elements, in this order (`list` is any of them) */
  items?: Ty[];
  /** records: the fields they may have; `open` if they may have others */
  rec?: { fields: Map<string, Ty>; open: boolean };
  /** constructor values: name -> argument types */
  ctors?: Map<string, Ty[]>;
  /** actor references, by class; "*" is an actor of unknown class */
  refs?: Set<string>;
  /**
   * values of declared types, by name: where a declared type refers to itself
   * (`type Tree = Leaf | Node(l: Tree, r: Tree)`), its expansion stops at one of these
   * rather than at "anything", so a subtree still fits the declaration
   */
  named?: Map<string, Named>;
}

/** A declared type, as a type: expanded one level only when something looks inside. */
export interface Named {
  name: string;
  /** its constructors, with argument types as declared (named again where the type recurs) */
  expand(): Ty;
}

/** Look inside a type's named parts: the type, with each declared type's constructors in place of its name. */
export function open(t: Ty): Ty {
  if (!t.named?.size) return t;
  let out: Ty = { ...t, named: undefined };
  for (const n of t.named.values()) out = join(out, n.expand());
  return out;
}

export const BOT: Ty = {};
export const ANY: Ty = { any: true };
const NUM: Ty = { num: true };
/** The columns of `received` and `emitted`: who, if they say so, and what. */
export const eventTys = (arity: number): Ty[] => (arity === 2 ? [{ refs: new Set(["*"]) }, { any: true }] : [{ any: true }]);
const STR: Ty = { str: true };
const BOOL: Ty = { bool: true };
const FN: Ty = { fn: true };
const listOf = (t: Ty): Ty => ({ list: t });
/** Lists of exactly these elements. Of a long list, only what any element can be is kept. */
const fixedList = (items: Ty[]): Ty => ({ list: items.reduce(join, BOT), ...(items.length <= MOST_ITEMS ? { items } : {}) });
const MOST_ITEMS = 16;
const result = (value: Ty, error: Ty): Ty => ({ ctors: new Map([["Ok", [value]], ["Error", [error]]]) });
/** What `map` and `and_then` go into: a list's elements, the value of an Option or a Result. */
const inside = (t: Ty): Ty => (t.any ? ANY : [t.list, t.ctors?.get("Some")?.[0], t.ctors?.get("Ok")?.[0]].reduce<Ty>((a, x) => (x ? join(a, x) : a), BOT));
/** The same Option or Result as `t`, with `x` as the value it may hold. */
const holding = (t: Ty, x: Ty): Ty => {
  const kept = [...(t.ctors ?? [])].filter(([n]) => n in BUILTIN_CTORS).map(([n, a]): [string, Ty[]] => [n, n === "Some" || n === "Ok" ? [x] : a]);
  return kept.length ? { ctors: new Map(kept) } : BOT;
};
const option = (t: Ty): Ty => ({ ctors: new Map([["Some", [t]], ["None", []]]) });
const refsOf = (...cls: string[]): Ty => ({ refs: new Set(cls) });

export function isEmpty(t: Ty): boolean {
  return !t.any && !t.num && !t.str && !t.bool && !t.fn && !t.list && !t.rec && !t.ctors?.size && !t.refs?.size && !t.named?.size;
}

export function join(a: Ty, b: Ty): Ty {
  if (a.any || b.any) return ANY;
  if (isEmpty(a)) return b;
  if (isEmpty(b)) return a;
  const out: Ty = {};
  if (a.num || b.num) out.num = true;
  if (a.str || b.str) out.str = true;
  if (a.bool || b.bool) out.bool = true;
  if (a.fn || b.fn) out.fn = true;
  if (a.list || b.list) {
    out.list = a.list && b.list ? join(a.list, b.list) : (a.list ?? b.list);
    const items = !b.list ? a.items : !a.list ? b.items
      : a.items && b.items?.length === a.items.length ? a.items.map((x, i) => join(x, b.items![i])) : undefined;
    if (items) out.items = items;
  }
  if (a.rec || b.rec) {
    const fields = new Map(a.rec?.fields);
    for (const [k, v] of b.rec?.fields ?? []) fields.set(k, fields.has(k) ? join(fields.get(k)!, v) : v);
    out.rec = { fields, open: !!(a.rec?.open || b.rec?.open) };
  }
  if (a.ctors?.size || b.ctors?.size) {
    const ctors = new Map(a.ctors);
    for (const [k, args] of b.ctors ?? []) {
      const prev = ctors.get(k);
      ctors.set(k, prev ? args.map((x, i) => join(prev[i] ?? BOT, x)) : args);
    }
    out.ctors = ctors;
  }
  if (a.refs?.size || b.refs?.size) out.refs = new Set([...(a.refs ?? []), ...(b.refs ?? [])]);
  if (a.named?.size || b.named?.size) out.named = new Map([...(a.named ?? []), ...(b.named ?? [])]);
  return out;
}

/** Two rows of types, joined column by column. */
const joinAll = (a: Ty[] = [], b: Ty[]): Ty[] => Array.from({ length: Math.max(a.length, b.length) }, (_, i) => join(a[i] ?? BOT, b[i] ?? BOT));

/** Pairs `meet` is already working out. */
const meeting = new Set<string>();

/** The values two types have in common (over-approximated). */
export function meet(a: Ty, b: Ty): Ty {
  if (a.any) return b;
  if (b.any) return a;
  if (a.named?.size || b.named?.size) {
    // a declared type's values, met with another's: none, as each constructor has one type
    const both = new Map([...(a.named ?? [])].filter(([k]) => b.named?.has(k)));
    const rest = (t: Ty): Ty => ({ ...t, named: undefined });
    let out = both.size ? { named: both } : BOT;
    // with anything else, look inside; inside a type that recurs, all of its values will do
    const inside = (n: Named, other: Ty): Ty => {
      const k = `${n.name}&${tkey(other)}`;
      if (meeting.has(k)) return { named: new Map([[n.name, n]]) };
      meeting.add(k);
      try { return meet(n.expand(), other); } finally { meeting.delete(k); }
    };
    for (const n of a.named?.values() ?? []) if (!b.named?.has(n.name)) out = join(out, inside(n, rest(b)));
    for (const n of b.named?.values() ?? []) if (!a.named?.has(n.name)) out = join(out, inside(n, rest(a)));
    return join(out, meet(rest(a), rest(b)));
  }
  const out: Ty = {};
  if (a.num && b.num) out.num = true;
  if (a.str && b.str) out.str = true;
  if (a.bool && b.bool) out.bool = true;
  if (a.fn && b.fn) out.fn = true;
  if (a.list && b.list) {
    if (!a.items && !b.items) out.list = meet(a.list, b.list);
    else if (!a.items || !b.items || a.items.length === b.items.length) {
      const items = (a.items ?? b.items)!.map((_, i) => meet(a.items?.[i] ?? a.list!, b.items?.[i] ?? b.list!));
      if (!items.some(isEmpty)) Object.assign(out, fixedList(items));
    }
  }
  if (a.rec && b.rec) out.rec = a.rec;
  if (a.ctors && b.ctors) {
    const ctors = new Map<string, Ty[]>();
    for (const [k, args] of a.ctors) {
      const other = b.ctors.get(k);
      if (!other) continue;
      const m = args.map((x, i) => meet(x, other[i] ?? ANY));
      if (m.every((x) => !isEmpty(x))) ctors.set(k, m);
    }
    if (ctors.size) out.ctors = ctors;
  }
  if (a.refs?.size && b.refs?.size) {
    const r = a.refs.has("*") && b.refs.has("*") ? new Set([...a.refs, ...b.refs])
      : a.refs.has("*") ? b.refs
      : b.refs.has("*") ? a.refs
      : new Set([...a.refs].filter((c) => b.refs!.has(c)));
    if (r.size) out.refs = r;
  }
  return out;
}

/** Pairs `within` is already deciding: assumed to hold, as for any recursive type. */
const assuming = new Set<string>();

/** Is every value of `a` also a value of `b`? */
export function within(a: Ty, b: Ty): boolean {
  if (isEmpty(a) || b.any) return true;
  if (a.any) return false;
  if (a.named?.size) {
    for (const n of a.named.values()) {
      if (b.named?.has(n.name)) continue;
      const k = `${n.name}<=${tkey(b)}`;
      if (assuming.has(k)) continue;
      assuming.add(k);
      try { if (!within(n.expand(), b)) return false; } finally { assuming.delete(k); }
    }
    return within({ ...a, named: undefined }, b);
  }
  if (b.named?.size) b = open(b);
  if ((a.num && !b.num) || (a.str && !b.str) || (a.bool && !b.bool) || (a.fn && !b.fn)) return false;
  if (a.list && !b.list) return false;
  if (a.list && b.items ? a.items?.length !== b.items.length || !a.items.every((x, i) => within(x, b.items![i])) : a.list && !within(a.list, b.list!)) return false;
  if (a.rec) {
    if (!b.rec || (a.rec.open && !b.rec.open)) return false;
    for (const [k, v] of a.rec.fields) {
      const f = b.rec.fields.get(k);
      if (f ? !within(v, f) : !b.rec.open) return false;
    }
  }
  for (const [k, args] of a.ctors ?? []) {
    const other = b.ctors?.get(k);
    if (!other || !args.every((x, i) => within(x, other[i] ?? ANY))) return false;
  }
  for (const c of a.refs ?? []) if (!b.refs?.has(c) && !(c !== "*" && b.refs?.has("*"))) return false;
  return true;
}

/** Limit nesting, so the types of recursive data stop growing. */
function cap(t: Ty, depth: number): Ty {
  if (t.any) return t;
  const compound = t.list || t.rec || [...(t.ctors?.values() ?? [])].some((a) => a.length);
  if (!compound) return t;
  if (depth <= 0) return ANY;
  const out: Ty = { ...t };
  if (t.list) out.list = cap(t.list, depth - 1);
  if (t.items) out.items = t.items.map((x) => cap(x, depth - 1));
  if (t.rec) out.rec = { fields: new Map([...t.rec.fields].map(([k, v]) => [k, cap(v, depth - 1)])), open: t.rec.open };
  if (t.ctors) out.ctors = new Map([...t.ctors].map(([k, a]) => [k, a.map((x) => cap(x, depth - 1))]));
  return out;
}

/** A canonical string, to tell when inference has converged. */
function tkey(t: Ty): string {
  if (t.any) return "*";
  const p: string[] = [];
  if (t.num) p.push("n");
  if (t.str) p.push("s");
  if (t.bool) p.push("b");
  if (t.fn) p.push("f");
  if (t.list) p.push(t.items ? `[${t.items.map(tkey).join(",")};]` : `[${tkey(t.list)}]`);
  if (t.rec) p.push(`{${[...t.rec.fields].sort().map(([k, v]) => `${k}:${tkey(v)}`).join(",")}${t.rec.open ? ",.." : ""}}`);
  for (const [k, a] of [...(t.ctors ?? [])].sort()) p.push(`${k}(${a.map(tkey).join(",")})`);
  if (t.refs?.size) p.push(`@${[...t.refs].sort().join("|")}`);
  if (t.named?.size) p.push(`#${[...t.named.keys()].sort().join("|")}`);
  return p.join("|");
}

/** The kinds `<` and `>` distinguish: comparing values of different kinds is an error. */
function compareKinds(t: Ty): Set<string> {
  t = open(t);
  const k = new Set<string>();
  if (t.num) k.add("number");
  if (t.str) k.add("string");
  if (t.bool) k.add("bool");
  if (t.fn) k.add("function");
  if (t.list) k.add("list");
  if (t.rec) k.add("record");
  if (t.refs?.size) k.add("actor");
  for (const c of t.ctors?.keys() ?? []) k.add(c);
  return k;
}

// ---------------------------------------------------------------- printing

/** Group constructors under the declared type they belong to. */
function typeNames(ctorOwner: Map<string, string>, ctors: Map<string, Ty[]>, show: (t: Ty) => string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const [c, args] of ctors) {
    const owner = ctorOwner.get(c);
    if (owner === "Option" || owner === "Result") {
      if (seen.has(owner)) continue;
      seen.add(owner);
      const holds = (owner === "Option" ? ["Some"] : ["Ok", "Error"]).map((n) => ctors.get(n));
      out.push(holds.every((x) => !x) ? owner : `${owner}(${holds.map((x) => (x ? show(x[0]) : "Nothing")).join(", ")})`);
    } else if (owner) {
      if (!seen.has(owner)) { seen.add(owner); out.push(owner); }
    } else out.push(args.length ? `${c}(${args.map(show).join(", ")})` : c);
  }
  return out;
}

/** `exact`: also say how long a list is when all of its elements are alike: `[Number, Number]`, not `[Number]`. */
export function printType(t: Ty, ctorOwner: Map<string, string> = new Map(), exact = false): string {
  const show = (x: Ty): string => printType(x, ctorOwner, exact);
  if (t.any) return "Any";
  const p: string[] = [];
  if (t.num) p.push("Number");
  if (t.str) p.push("String");
  if (t.bool) p.push("Bool");
  if (t.items && t.items.length > 1 && (exact || new Set(t.items.map(tkey)).size > 1)) p.push(`[${t.items.map(show).join(", ")}]`);
  else if (t.list) p.push(`[${isEmpty(t.list) ? "" : show(t.list)}]`);
  if (t.rec) p.push(`{${[...t.rec.fields].map(([k, v]) => `${k}: ${show(v)}`).join(", ")}${t.rec.open ? (t.rec.fields.size ? ", ..." : "...") : ""}}`);
  if (t.ctors) p.push(...typeNames(ctorOwner, t.ctors, show));
  if (t.refs?.size) p.push(...[...t.refs].map((c) => (c === "*" ? "Actor" : c)));
  for (const n of t.named?.keys() ?? []) if (!p.includes(n)) p.push(n);
  if (t.fn) p.push("Fn");
  return p.length ? p.join(" | ") : "Nothing";
}

/** "numbers", "strings or lists", "Character actors" ... for error messages. */
function plural(t: Ty, ctorOwner: Map<string, string>): string {
  if (t.any) return "anything";
  const p: string[] = [];
  if (t.num) p.push("numbers");
  if (t.str) p.push("strings");
  if (t.bool) p.push("true/false");
  if (t.list) p.push("lists");
  if (t.rec) p.push("records");
  if (t.ctors) p.push(...typeNames(ctorOwner, t.ctors, (x) => printType(x, ctorOwner)).map((n) => `${n} values`));
  for (const c of t.refs ?? []) p.push(c === "*" ? "actors" : `${c} actors`);
  for (const n of t.named?.keys() ?? []) p.push(`${n} values`);
  if (t.fn) p.push("functions");
  return p.length > 1 ? `${p.slice(0, -1).join(", ")} or ${p[p.length - 1]}` : (p[0] ?? "nothing");
}

/** "number", "string or bool" ... the words the runtime uses in its messages. */
function singular(t: Ty): string {
  return [...compareKinds(t)].join(" or ") || "nothing";
}

// ---------------------------------------------------------------- builtins

type Arg = "n" | "s" | "l" | "r" | "sl" | "lo" | "o" | "op" | "*";
const KIND_WORD: Record<Arg, string> = { n: "a number", s: "a string", l: "a list", r: "a record", sl: "a string or a list", lo: "a list, an Option or a Result", o: "an Option or a Result", op: "an Option", "*": "" };
const wraps = (t: Ty) => Object.keys(BUILTIN_CTORS).some((n) => t.ctors?.has(n));
const fits = (t: Ty, k: Arg) =>
  k === "*" || t.any || isEmpty(t) ||
  (k === "n" && !!t.num) || (k === "s" && !!t.str) || (k === "l" && !!t.list) || (k === "r" && !!t.rec) || (k === "sl" && !!(t.str || t.list)) ||
  (k === "lo" && !!(t.list || wraps(t))) || (k === "o" && wraps(t)) ||
  (k === "op" && !!(t.ctors?.has("Some") || t.ctors?.has("None")));
const elem = (t: Ty): Ty => (t.any ? ANY : t.list ?? BOT);
const sameList = (t: Ty): Ty => (t.any ? listOf(ANY) : t.list ? listOf(t.list) : BOT);

/** Argument kinds each builtin checks before doing anything, and its result. */
const SIGS: Record<string, { args: Arg[]; ret: (a: Ty[], fnRet: Ty, written: Expr[]) => Ty; lambda?: number }> = {
  abs: { args: ["n"], ret: () => NUM }, floor: { args: ["n"], ret: () => NUM }, ceil: { args: ["n"], ret: () => NUM },
  round: { args: ["n"], ret: () => NUM }, sqrt: { args: ["n"], ret: () => NUM }, ln: { args: ["n"], ret: () => NUM }, log: { args: ["n"], ret: () => NUM }, pow: { args: ["n", "n"], ret: () => NUM },
  clamp: { args: ["n", "n", "n"], ret: () => NUM },
  min: { args: [], ret: (a) => (a.length === 1 ? elem(a[0]) : a.reduce(join, BOT)) },
  max: { args: [], ret: (a) => (a.length === 1 ? elem(a[0]) : a.reduce(join, BOT)) },
  sum: { args: ["l"], ret: () => NUM }, avg: { args: ["l"], ret: () => NUM }, number: { args: ["s"], ret: () => option(NUM) },
  str: { args: ["*"], ret: () => STR }, show: { args: ["*"], ret: () => STR },
  div: { args: ["n", "n"], ret: () => NUM },
  chars: { args: ["s"], ret: () => listOf(STR) }, digit: { args: ["s"], ret: () => option(NUM) }, replace: { args: ["s", "s", "s"], ret: () => STR },
  repeat: { args: ["s", "n"], ret: () => STR }, pad_left: { args: ["s", "n", "s"], ret: () => STR }, pad_right: { args: ["s", "n", "s"], ret: () => STR },
  numbered: { args: ["l", "n"], ret: (a) => listOf(fixedList([NUM, elem(a[0])])) },
  // of a size that is written out, how long each one is
  windows: { args: ["l", "n"], ret: (a, _, [, size]) => listOf(size?.k === "num" && size.v >= 1 && size.v <= MOST_ITEMS ? fixedList(new Array<Ty>(size.v).fill(elem(a[0]))) : sameList(a[0])) },
  upper: { args: ["s"], ret: () => STR }, lower: { args: ["s"], ret: () => STR }, trim: { args: ["s"], ret: () => STR },
  split: { args: ["s", "s"], ret: () => listOf(STR) }, join: { args: ["l", "s"], ret: () => STR },
  startsWith: { args: ["s", "s"], ret: () => BOOL },
  len: { args: ["sl"], ret: () => NUM }, count: { args: ["l"], ret: () => NUM, lambda: 1 }, empty: { args: ["l"], ret: () => BOOL }, "%empty": { args: ["l"], ret: () => BOOL }, "%in": { args: ["*", "l"], ret: () => BOOL }, "%noclause": { args: ["s", "l"], ret: () => BOT }, "%hole": { args: [], ret: () => BOT }, "%random": { args: ["*"], ret: () => NUM }, "%exp": { args: ["n"], ret: () => NUM },
  contains: { args: ["sl"], ret: () => BOOL },
  map: { args: ["lo"], ret: (a, f) => (a[0].any ? ANY : join(a[0].list ? listOf(f) : BOT, holding(a[0], f))), lambda: 1 },
  // what holds no value stays as it is; a value goes on to whatever the step gives
  and_then: { args: ["o"], ret: (a, f) => (a[0].any ? ANY : [...(a[0].ctors ?? [])].reduce((t, [n, x]) => (n === "None" || n === "Error" ? join(t, { ctors: new Map([[n, x]]) }) : t), f)), lambda: 1 },
  filter: { args: ["l"], ret: (a) => sameList(a[0]), lambda: 1 },
  fold: { args: ["l"], ret: () => ANY },
  any: { args: ["l"], ret: () => BOOL, lambda: 1 }, all: { args: ["l"], ret: () => BOOL, lambda: 1 },
  find: { args: ["l"], ret: (a) => option(elem(a[0])), lambda: 1 },
  first: { args: ["l"], ret: (a) => option(elem(a[0])) }, last: { args: ["l"], ret: (a) => option(elem(a[0])) },
  nth: { args: ["l", "n"], ret: (a) => option(elem(a[0])) },
  rest: { args: ["l"], ret: (a) => sameList(a[0]) }, take: { args: ["l", "n"], ret: (a) => sameList(a[0]) },
  drop: { args: ["l", "n"], ret: (a) => sameList(a[0]) }, reverse: { args: ["l"], ret: (a) => sameList(a[0]) },
  sort: { args: ["l"], ret: (a) => sameList(a[0]) }, sortBy: { args: ["l"], ret: (a) => sameList(a[0]), lambda: 1 },
  unique: { args: ["l"], ret: (a) => sameList(a[0]) },
  range: { args: ["n", "n"], ret: () => listOf(NUM) },
  flatten: { args: ["l"], ret: (a) => { const e = elem(a[0]); return e.any ? listOf(ANY) : listOf(e.list ?? BOT); } },
  zip: { args: ["l", "l"], ret: (a) => listOf(fixedList([elem(a[0]), elem(a[1])])) },
  keys: { args: ["r"], ret: () => listOf(STR) },
  get: { args: ["r", "s"], ret: () => ANY }, has: { args: ["r", "s"], ret: () => BOOL },
  getOr: { args: ["o", "*"], ret: (a) => (a[0].any ? ANY : join(inside({ ctors: a[0].ctors }), a[1])) },
  or_error: { args: ["op", "*"], ret: ([o, e]) => (o.any ? result(ANY, e) : { ctors: new Map([...(o.ctors ?? [])].flatMap(([n, x]): [string, Ty[]][] => (n === "Some" ? [["Ok", x]] : n === "None" ? [["Error", [e]]] : []))) }) },
  typeOf: { args: ["*"], ret: () => STR },
};

// ---------------------------------------------------------------- exhaustiveness

type Pat =
  | { k: "_" }
  | { k: "c"; name: string; args: Pat[] } // constructor, true/false, [] and [_, ..._]
  | { k: "lit" }; // a number, string, actor or computed value: a domain that never runs out

const WILD: Pat = { k: "_" };

function toPat(e: Expr, seen = new Set<string>()): Pat {
  switch (e.k) {
    case "wild": return WILD;
    case "var":
      if (seen.has(e.name)) return { k: "lit" }; // equality constraint, not a wildcard
      seen.add(e.name);
      return WILD;
    case "bool": return { k: "c", name: String(e.v), args: [] };
    case "ctor": return { k: "c", name: e.name, args: e.args.map((a) => toPat(a, seen)) };
    case "list": {
      let tail: Pat = e.rest ? toPat(e.rest, seen) : { k: "c", name: "[]", args: [] };
      for (let i = e.items.length - 1; i >= 0; i--) tail = { k: "c", name: "::", args: [toPat(e.items[i], seen), tail] };
      return tail;
    }
    default: return { k: "lit" };
  }
}

/**
 * A value no row of the pattern matrix matches, as a vector of patterns, or null if
 * the rows cover everything (Maranget's usefulness algorithm, returning a witness).
 */
function missing(rows: Pat[][], n: number, family: (c: string) => { name: string; arity: number }[] | null, tys: (Ty | undefined)[] = []): Pat[] | null {
  if (n === 0) return rows.length ? null : [];
  // a list known to have certain elements is only ever one of the two shapes
  const items = tys[0]?.items;
  const heads = new Map<string, number>();
  let lits = false;
  for (const r of rows) {
    const h = r[0];
    if (h.k === "c") heads.set(h.name, h.args.length);
    if (h.k === "lit") lits = true;
  }
  let fam = heads.size ? family([...heads.keys()][0]) : null;
  if (fam && items && !lits && (heads.has("[]") || heads.has("::"))) fam = fam.filter((c) => c.name === (items.length ? "::" : "[]"));
  const parts = (c: { name: string; arity: number }): (Ty | undefined)[] =>
    c.name === "::" ? [items?.[0] ?? tys[0]?.list, items ? fixedList(items.slice(1)) : undefined]
      : Array.from({ length: c.arity }, (_, i) => tys[0]?.ctors?.get(c.name)?.[i]);
  const complete = !!fam && !lits && fam.every((c) => heads.has(c.name));
  if (complete) {
    for (const c of fam!) {
      const spec: Pat[][] = [];
      for (const r of rows) {
        const h = r[0];
        if (h.k === "_") spec.push([...new Array<Pat>(c.arity).fill(WILD), ...r.slice(1)]);
        else if (h.k === "c" && h.name === c.name) spec.push([...h.args, ...r.slice(1)]);
      }
      const w = missing(spec, c.arity + n - 1, family, [...parts(c), ...tys.slice(1)]);
      if (w) return [{ k: "c", name: c.name, args: w.slice(0, c.arity) }, ...w.slice(c.arity)];
    }
    return null;
  }
  const rest = missing(rows.filter((r) => r[0].k === "_").map((r) => r.slice(1)), n - 1, family, tys.slice(1));
  if (!rest) return null;
  const absent = fam?.find((c) => !heads.has(c.name));
  const head: Pat = absent && !lits ? { k: "c", name: absent.name, args: new Array<Pat>(absent.arity).fill(WILD) } : WILD;
  return [head, ...rest];
}

function printPat(p: Pat, wild: string): string {
  if (p.k !== "c") return wild;
  if (p.name === "[]") return "[]";
  if (p.name === "::") {
    const items: string[] = [];
    let t: Pat = p;
    while (t.k === "c" && t.name === "::") { items.push(printPat(t.args[0], wild)); t = t.args[1]; }
    if (t.k === "c" && t.name === "[]") return `[${items.join(", ")}]`;
    return `[${items.join(", ")}, ...${printPat(t, wild)}]`;
  }
  return p.args.length ? `${p.name}(${p.args.map((a) => printPat(a, wild)).join(", ")})` : p.name;
}

// ---------------------------------------------------------------- inference

interface Var { ty: Ty; from: string }
type Env = Map<string, Var>;
interface Ctx { env: Env; cls?: ActorClass; now: boolean }

export interface TypeInfo {
  /** relation name -> inferred type of each column */
  rels: Map<string, Ty[]>;
  /** "Class.field" -> inferred type of an actor's parameter or state field */
  fields: Map<string, Ty>;
  /** function name -> inferred result type */
  fns: Map<string, Ty>;
  /** constructor name -> the declared type it belongs to, for printing */
  ctorOwner: Map<string, string>;
  /** effect name -> the type of each argument, over every `emit` of it: what the host's handler receives */
  emits: Map<string, Ty[]>;
  /** constructor name -> the type of each argument, over every place it is built */
  ctors: Map<string, Ty[]>;
}

export interface TypeReport {
  info: TypeInfo;
  errors: FloorError[];
  warnings: FloorError[];
}

const DEPTH = 4;
const MAX_PASSES = 40;

/** Each program's declared types, as types. */
const namedTypes = new WeakMap<CompiledProgram, Map<string, Named>>();

function named(p: CompiledProgram, name: string): Ty {
  let m = namedTypes.get(p);
  if (!m) namedTypes.set(p, (m = new Map()));
  let n = m.get(name);
  if (!n) {
    let cache: Ty | undefined;
    n = { name, expand: () => (cache ??= declaredTy(p, { k: "tname", name, args: [] } as unknown as TypeExpr, 0)) };
    m.set(name, n);
  }
  return { named: new Map([[name, n]]) };
}

/**
 * The type an annotation stands for, expanded DEPTH levels deep. Below that a declared
 * type stays a name (see `Named`), and anything else is cut off, as inferred types are.
 */
export function declaredTy(p: CompiledProgram, t: TypeExpr, depth = DEPTH): Ty {
  // at the cut: a declared type keeps its name, a name (Number, an actor class) is exact, the rest is anything
  const sub = (x: TypeExpr) => (depth > 0 ? declaredTy(p, x, depth - 1) : x.k !== "tname" ? ANY : p.types.some((d) => d.name === x.name) ? named(p, x.name) : declaredTy(p, x, 0));
  switch (t.k) {
    case "tlist": return listOf(sub(t.elem));
    case "tfixed": return fixedList(t.items.map(sub));
    case "trec": return { rec: { fields: new Map(t.fields.map((f) => [f.name, sub(f.ty)])), open: false } };
    case "tunion": return t.alts.reduce((a, x) => join(a, declaredTy(p, x, depth)), BOT);
    case "tname":
      switch (t.name) {
        case "Number": return NUM;
        case "String": return STR;
        case "Bool": return BOOL;
        case "Any": return ANY;
        case "Fn": return FN;
        case "Option": return option(t.args[0] ? sub(t.args[0]) : ANY);
        case "Result": return result(t.args[0] ? sub(t.args[0]) : ANY, t.args[1] ? sub(t.args[1]) : ANY);
      }
      {
        const adt = p.types.find((x) => x.name === t.name);
        if (adt) return { ctors: new Map(adt.ctors.map((c) => [c.name, c.fields.map((_, i) => (c.types?.[i] ? sub(c.types[i]!) : ANY))])) };
        if (p.actors.has(t.name)) return refsOf(t.name);
        const impl = [...p.actors.values()].filter((a) => a.implements.includes(t.name)).map((a) => a.name);
        if (p.interfaces.has(t.name)) return impl.length ? refsOf(...impl) : BOT;
        return ANY;
      }
  }
}

export function inferTypes(prog: CompiledProgram): TypeReport {
  return new Typer(prog).run();
}

class Typer {
  private rels = new Map<string, Ty[]>();
  private fields = new Map<string, Ty>();
  private fns = new Map<string, Ty>();
  private emits = new Map<string, Ty[]>();
  private ctors = new Map<string, Ty[]>();
  private nextRels = new Map<string, Ty[]>();
  private nextFields = new Map<string, Ty>();
  private nextFns = new Map<string, Ty>();
  private final = false;
  private errors = new Map<string, FloorError>();
  private warnings = new Map<string, FloorError>();
  private ctorOwner = new Map<string, string>(Object.entries(BUILTIN_CTORS).map(([n, c]) => [n, c.type]));
  private families = new Map<string, { name: string; arity: number }[]>();
  /** top-level spawned actors: name -> class */
  private spawned = new Map<string, string>();
  private fnParams = new Map<string, number>();
  private q: (c: Concept, fallback?: string) => string;
  // declared types: annotated places keep their type, and what flows in is checked against it
  private declRels = new Map<string, (Ty | null)[]>();
  private declFields = new Map<string, Ty>();
  private declFnParams = new Map<string, (Ty | null)[]>();
  private declFnRet = new Map<string, Ty>();
  private declHandlers = new Map<string, (Ty | null)[]>();
  private declCtors = new Map<string, (Ty | null)[]>();
  /** what a declared field holds once checked: a declared type by name, so recursive values stay finite */
  private heldFields = new Map<string, (Ty | null)[]>();

  constructor(private p: CompiledProgram) {
    this.q = (c, fb) => quoteWord(p.frontend, c, fb);
    for (const t of p.types) {
      for (const c of t.ctors) this.ctorOwner.set(c.name, t.name);
      const fam = t.ctors.map((c) => ({ name: c.name, arity: c.fields.length }));
      for (const c of t.ctors) this.families.set(c.name, fam);
    }
    const opt = [{ name: "Some", arity: 1 }, { name: "None", arity: 0 }];
    this.families.set("Some", opt).set("None", opt);
    const res = [{ name: "Ok", arity: 1 }, { name: "Error", arity: 1 }];
    this.families.set("Ok", res).set("Error", res);
    const bools = [{ name: "true", arity: 0 }, { name: "false", arity: 0 }];
    this.families.set("true", bools).set("false", bools);
    const lists = [{ name: "[]", arity: 0 }, { name: "::", arity: 2 }];
    this.families.set("[]", lists).set("::", lists);
    for (const s of p.spawns) this.spawned.set(s.name, s.cls);
    for (const d of p.ast.decls) if (d.k === "fn") this.fnParams.set(d.name, d.params.length);
    this.declare();
  }

  /** The type an annotation stands for. */
  private tyOf(t: TypeExpr): Ty {
    return declaredTy(this.p, t);
  }

  private declare() {
    const p = this.p;
    const tys = (a: (TypeExpr | null)[] | undefined) => a?.map((t) => (t ? this.tyOf(t) : null));
    for (const d of p.ast.decls) {
      if (d.k === "rel" && d.types) {
        const cols = tys(d.types)!;
        this.declRels.set(d.name, cols);
        this.rels.set(d.name, cols.map((c) => c ?? BOT));
      }
      if (d.k === "fn") {
        if (d.types) this.declFnParams.set(d.name, tys(d.types)!);
        if (d.ret) { const r = this.tyOf(d.ret); this.declFnRet.set(d.name, r); this.fns.set(d.name, r); }
      }
      if (d.k === "type") for (const c of d.ctors) if (c.types) {
        this.declCtors.set(c.name, tys(c.types)!);
        this.heldFields.set(c.name, c.types.map((t) => (!t ? null : t.k === "tname" && !t.args.length && p.types.some((x) => x.name === t.name) ? named(p, t.name) : this.tyOf(t))));
      }
    }
    for (const d of p.ast.decls) {
      if (d.k !== "actor") continue;
      d.params.forEach((pn, i) => {
        const t = d.types?.[i];
        if (t) { const ty = this.tyOf(t); this.declFields.set(`${d.name}.${pn}`, ty); this.fields.set(`${d.name}.${pn}`, ty); }
      });
      for (const f of d.state) if (f.ty) { const ty = this.tyOf(f.ty); this.declFields.set(`${d.name}.${f.name}`, ty); this.fields.set(`${d.name}.${f.name}`, ty); }
    }
    for (const [k, merged] of messageTypes(p.ast)) this.declHandlers.set(k, merged.map((t) => (t ? this.tyOf(t) : null)));
  }

  /**
   * Check a value flowing into an annotated place. Annotated places are checked
   * strictly: a value that only *might* not fit is an error too.
   */
  private fit(t: Ty, decl: Ty, what: string, e: Expr | undefined, c: Ctx | undefined, loc: Loc | undefined) {
    if (!this.final || within(t, decl)) return;
    let shown = e ? `${this.print(e)} ` : "this ";
    const never = !t.any && isEmpty(meet(t, decl));
    // where the declaration says how long a list is, say it of the value too
    const exact = this.show(decl) !== this.showExact(decl) || /, /.test(this.show(decl));
    const show = exact ? this.showExact : this.show;
    let tail = "";
    if (t.any && e?.k === "var" && c) {
      // blame the unannotated parameter the value came from
      const from = c.env.get(e.name)?.from ?? "";
      if (from.startsWith("the ")) { shown = `${from} `; tail = `: annotate it, like ${e.name}: ${show(decl)}`; }
    }
    const what2 = t.any ? "could be anything" : `${never ? "is" : "could be"} ${show(t)}`;
    this.err(`${what} is declared ${show(decl)}, but ${shown}${what2}${tail}`, loc);
  }

  private show = (t: Ty) => printType(t, this.ctorOwner);
  private showExact = (t: Ty) => printType(t, this.ctorOwner, true);

  run(): TypeReport {
    let converged = false;
    for (let i = 0; i < MAX_PASSES && !converged; i++) converged = this.pass();
    if (!converged) {
      // give up on precision rather than on termination
      for (const [r, cols] of this.rels) this.rels.set(r, cols.map((c) => (isEmpty(c) ? c : ANY)));
      for (const k of this.fields.keys()) this.fields.set(k, ANY);
      for (const k of this.fns.keys()) this.fns.set(k, ANY);
    }
    this.final = true;
    this.pass();
    this.exhaustiveness();
    const byLoc = (a: FloorError, b: FloorError) => byPlace(a.loc, b.loc);
    return {
      info: { rels: this.rels, fields: this.fields, fns: this.fns, ctorOwner: this.ctorOwner, emits: this.emits, ctors: this.ctors },
      errors: [...this.errors.values()].sort(byLoc),
      warnings: [...this.warnings.values()].sort(byLoc),
    };
  }

  // ----- reporting -----

  private err(msg: string, loc: Loc | undefined) {
    if (!this.final) return;
    const k = `${loc?.file}:${loc?.offset}:${msg}`;
    if (!this.errors.has(k)) this.errors.set(k, new FloorError(msg, loc, "check"));
  }

  private warn(msg: string, loc: Loc | undefined) {
    if (!this.final) return;
    const k = `${loc?.file}:${loc?.offset}:${msg}`;
    if (!this.warnings.has(k)) this.warnings.set(k, new FloorError(msg, loc, "check"));
  }

  private plural = (t: Ty) => plural(t, this.ctorOwner);
  private print = (e: Expr) => (this.p.frontend ? this.p.frontend.printExpr(e) : e.k);

  // ----- one pass over the program -----

  /** Run once over every declaration; returns true if nothing grew. */
  private pass(): boolean {
    const p = this.p;
    this.nextRels = new Map();
    this.nextFields = new Map();
    this.nextFns = new Map();
    for (const r of p.rels.values()) {
      if (r.kind === "base" || r.kind === "derived") this.nextRels.set(r.name, new Array<Ty>(r.arity).fill(BOT));
    }
    const top: Ctx = { env: new Map(), now: false };

    for (const d of p.ast.decls) {
      if (d.k === "fact") for (const a of d.atoms) this.produce(a.rel, a.args.map((x) => this.expr(x, top)), a.args, top);
    }
    for (const s of p.spawns) this.spawnArgs(s.cls, s.args, top);
    for (const s of p.shows) this.expr(s.e, top);
    for (const d of p.ast.decls) {
      if (d.k === "fn") {
        const decl = this.declFnParams.get(d.name);
        const env: Env = new Map(d.params.map((n, i) => [n, { ty: decl?.[i] ?? ANY, from: decl?.[i] ? "" : `the argument '${n}'` }]));
        const c: Ctx = { env, now: false };
        const r = this.expr(d.body, c);
        const ret = this.declFnRet.get(d.name);
        if (ret) this.fit(r, ret, `The result of ${d.name}`, d.body.k === "var" ? d.body : undefined, c, d.body.loc);
        this.growFn(d.name, r);
      }
      if (d.k === "at") this.stmts(d.block, { env: new Map(), now: true });
    }
    for (const cls of p.actors.values()) {
      const env: Env = new Map();
      for (const pn of cls.params) env.set(pn, { ty: this.field(cls.name, pn), from: "" });
      for (const s of cls.state) {
        const c: Ctx = { env, cls, now: false };
        this.growField(cls.name, s.name, this.expr(s.init, c), s.init, c);
        env.set(s.name, { ty: this.field(cls.name, s.name), from: "" });
      }
      for (const h of cls.handlers.values()) {
        const henv = new Map(env);
        if (!henv.has(SENDER)) henv.set(SENDER, { ty: option(refsOf("*")), from: "" });
        const decl = this.declHandlers.get(`${cls.name}.${h.name}`);
        h.params.forEach((pn, i) => henv.set(pn, { ty: decl?.[i] ?? ANY, from: decl?.[i] ? "" : `the message argument '${pn}'` }));
        this.stmts(h.body, { env: henv, cls, now: true });
      }
    }
    for (const r of p.rules) {
      const env = this.plan((r.written ?? r).plan, { env: new Map(), now: false });
      if (env) this.produce(r.head.rel, r.head.args.map((a) => this.expr(a, { env, now: false })), r.head.args, { env, now: false });
    }
    for (const c of p.checks) {
      const env = this.plan(c.plan, { env: new Map(), now: false });
      if (env) this.expr(c.message, { env, now: false });
    }
    for (const w of p.whens) {
      const env = this.plan(w.plan, { env: new Map(), now: false });
      if (env) this.stmts(w.block, { env, now: true });
    }
    for (const w of p.watches) this.plan(w.plan, { env: new Map(), now: false });

    // merge, and see whether anything grew
    let same = true;
    const grow = <K>(store: Map<K, Ty>, k: K, t: Ty) => {
      const prev = store.get(k) ?? BOT;
      const next = cap(join(prev, t), DEPTH);
      if (tkey(next) !== tkey(prev)) { same = false; store.set(k, next); }
    };
    for (const [r, cols] of this.nextRels) {
      const prev = this.rels.get(r) ?? cols.map(() => BOT);
      const decl = this.declRels.get(r);
      const next = cols.map((c, i) => decl?.[i] ?? cap(join(prev[i], c), DEPTH));
      if (next.some((c, i) => tkey(c) !== tkey(prev[i])) || !this.rels.has(r)) { same = false; this.rels.set(r, next); }
    }
    for (const [k, t] of this.nextFields) if (!this.declFields.has(k)) grow(this.fields, k, t);
    for (const [k, t] of this.nextFns) if (!this.declFnRet.has(k)) grow(this.fns, k, t);
    return same;
  }

  private produce(rel: string, cols: Ty[], args?: Expr[], c?: Ctx) {
    const cur = this.nextRels.get(rel);
    if (cur) cols.forEach((t, i) => { if (i < cur.length) cur[i] = join(cur[i], t); });
    const decl = this.declRels.get(rel);
    if (decl && args) decl.forEach((d, i) => { if (d && cols[i]) this.fit(cols[i], d, `${this.colName(rel, i).replace(/^c/, "C")}`, args[i], c, args[i]?.loc); });
  }

  private growField(cls: string, name: string, t: Ty, e?: Expr, c?: Ctx) {
    const k = `${cls}.${name}`;
    this.nextFields.set(k, join(this.nextFields.get(k) ?? BOT, t));
    const decl = this.declFields.get(k);
    if (decl && e) this.fit(t, decl, `${k}`, e, c, e.loc);
  }

  private growFn(name: string, t: Ty) {
    this.nextFns.set(name, join(this.nextFns.get(name) ?? BOT, t));
  }

  private field(cls: string, name: string): Ty {
    return this.fields.get(`${cls}.${name}`) ?? BOT;
  }

  private spawnArgs(clsName: string, args: Expr[], c: Ctx) {
    const cls = this.p.actors.get(clsName);
    const tys = args.map((a) => this.expr(a, c));
    if (cls) cls.params.forEach((pn, i) => this.growField(cls.name, pn, tys[i] ?? ANY, args[i], c));
  }

  /** The column types of a relation, as far as they are known. */
  private columns(rel: string): Ty[] {
    const info = this.p.rels.get(rel);
    if (!info) return [];
    switch (info.kind) {
      case "clock": return [NUM];
      case "event": return eventTys(info.arity);
      case "prev": return this.columns(info.of!);
      case "kind": {
        if (this.p.actors.has(rel)) return [refsOf(rel)];
        const impl = [...this.p.actors.values()].filter((a) => a.implements.includes(rel)).map((a) => a.name);
        return [impl.length ? refsOf(...impl) : BOT];
      }
      case "state": {
        const field = info.name.slice(info.owner!.length + 1);
        return [refsOf(info.owner!), this.field(info.owner!, field)];
      }
      default: return this.rels.get(rel) ?? new Array<Ty>(info.arity).fill(BOT);
    }
  }

  private colName(rel: string, i: number): string {
    const info = this.p.rels.get(rel);
    const col = info?.cols[i];
    return col && !/^c\d+$/.test(col) ? `column '${col}' of ${rel}` : `column ${i + 1} of ${rel}`;
  }

  // ----- queries -----

  /** Run a planned query; returns the environment of its solutions, or null if it can never have any. */
  private plan(plan: Plan, c: Ctx): Env | null {
    let env = c.env;
    for (const s of plan.steps) {
      const next = this.step(s, { ...c, env });
      if (!next) return null;
      env = next;
    }
    return env;
  }

  private step(s: Step, c: Ctx): Env | null {
    const never = (why: string, loc: Loc) => { this.err(`This query can never match: ${why}`, loc); return null; };
    switch (s.k) {
      case "atom": {
        const cols = this.columns(s.rel);
        let env = c.env;
        for (let i = 0; i < s.args.length; i++) {
          const a = s.args[i];
          const col = cols[i] ?? ANY;
          if (isEmpty(col)) return null; // the relation never holds rows
          const from = this.colName(s.rel, i);
          if (isPattern(a)) {
            const r = this.bind(a, col, env, false, from);
            if (typeof r === "string") return never(r, a.loc);
            env = r;
          } else {
            const t = this.expr(a, { ...c, env });
            if (isEmpty(t)) return null;
            if (isEmpty(meet(t, col))) return never(`${from} holds ${this.plural(col)}, never ${this.plural(t)}${this.taken(a)}`, a.loc);
          }
        }
        return env;
      }
      case "not":
        s.args.forEach((a, i) => {
          if (isPattern(a)) return;
          const t = this.expr(a, c), col = this.columns(s.rel)[i] ?? ANY;
          if (this.taken(a) && !isEmpty(col) && isEmpty(meet(t, col))) this.err(`This always holds: ${this.colName(s.rel, i)} holds ${this.plural(col)}, never ${this.plural(t)}${this.taken(a)}`, a.loc);
        });
        return c.env;
      case "bind": {
        const t = this.expr(s.e, c);
        if (isEmpty(t)) return null;
        const r = this.bind(s.pat, t, c.env, false, "");
        return typeof r === "string" ? never(r, s.loc) : r;
      }
      case "in": {
        const t = this.expr(s.e, c);
        if (isEmpty(t)) return null;
        if (!t.any && !t.list) { this.err(`'in' needs a list but got ${singular(t)}`, s.e.loc); return null; }
        const r = this.bind(s.pat, elem(t), c.env, false, "");
        return typeof r === "string" ? never(r, s.loc) : r;
      }
      case "guard": {
        const t = this.expr(s.e, c);
        if (isEmpty(t)) return null;
        this.truth(t, s.e.loc, "A condition");
        return c.env;
      }
    }
  }

  /** For a name in a query that was likely meant to be a variable, but means one of the program's functions. */
  private taken(e: Expr) {
    return e.k === "var" && e.fn ? `. '${ownName(e.name)}' is a function here, so give the variable another name` : "";
  }

  /**
   * Bind a pattern to a value of type `t`. Returns the new environment, or a reason
   * why no value of that type ever matches. `fresh`: names shadow (let, match).
   */
  private bind(p: Expr, t: Ty, env: Env, fresh: boolean, from: string): Env | string {
    if (p.k !== "var" && p.k !== "wild") t = open(t);
    if (isEmpty(t)) {
      // unreachable: bind everything to the empty type so nothing downstream is reported
      const out = new Map(env);
      for (const n of patVars(p)) out.set(n, { ty: BOT, from });
      return out;
    }
    const holds = () => `${from || "the value"} holds ${this.plural(t)}`;
    switch (p.k) {
      case "wild": return env;
      case "var": {
        if (p.fn) {
          const f = this.expr(p, { env, now: true });
          return isEmpty(meet(f, t)) ? `${holds()}, never ${this.plural(f)}${this.taken(p)}` : env;
        }
        const prev = fresh ? undefined : env.get(p.name);
        const out = new Map(env);
        if (!prev && !fresh && t.fn && !t.any && this.builtin(p.name)) {
          this.warn(`'${p.name}' is a variable here, as the library's names are in a query, so this holds for any function. To ask for that one, write ${p.name === "f" ? "g" : "f"} here and '${p.name === "f" ? "g" : "f"} = ${p.name}' after it`, p.loc);
        }
        if (!prev) { out.set(p.name, { ty: t, from }); return out; }
        const m = meet(prev.ty, t);
        if (isEmpty(m) && !isEmpty(prev.ty)) {
          return `'${p.name}' holds ${this.plural(prev.ty)}${prev.from ? ` (from ${prev.from})` : ""}, but ${from ? `${from} holds` : "here it is compared with"} ${this.plural(t)}`;
        }
        out.set(p.name, { ty: m, from: prev.from || from });
        return out;
      }
      case "num": return t.any || t.num ? env : `${holds()}, never ${this.print(p)}`;
      case "bool": return t.any || t.bool ? env : `${holds()}, never ${this.print(p)}`;
      case "str": return t.any || t.str ? env : `${holds()}, never ${this.print(p)}`;
      case "ref": {
        const cls = this.spawned.get(p.name);
        if (t.any || !cls || t.refs?.has("*") || t.refs?.has(cls)) return env;
        return `${holds()}, never ${this.print(p)} (a ${cls})`;
      }
      case "ctor": {
        if (this.p.interp.kinds.has(p.name)) return env;
        const decl = this.declCtors.get(p.name);
        const args = t.any ? p.args.map((_, i) => decl?.[i] ?? ANY) : t.ctors?.get(p.name);
        if (!args) return `${holds()}, never ${p.name}`;
        let out: Env = env;
        for (let i = 0; i < p.args.length; i++) {
          const r = this.bind(p.args[i], args[i] ?? ANY, out, fresh, from && `${from} (inside ${p.name})`);
          if (typeof r === "string") return r;
          out = r;
        }
        return out;
      }
      case "list": {
        if (!t.any && !t.list) return `${holds()}, never lists`;
        const e = elem(t);
        const n = t.items?.length;
        if (n !== undefined && (p.rest ? n < p.items.length : n !== p.items.length)) {
          // how long lists are is data as often as it is a mistake, so a query just finds none
          if (!fresh) return this.bind(p, BOT, env, fresh, from);
          return `${from || "the value"} is a list of ${n}, never of ${p.items.length}${p.rest ? " or more" : ""}`;
        }
        let out: Env = env;
        for (const [i, it] of p.items.entries()) {
          const r = this.bind(it, t.items?.[i] ?? e, out, fresh, from && `${from} (an element)`);
          if (typeof r === "string") return r;
          out = r;
        }
        if (p.rest) {
          const r = this.bind(p.rest, t.any ? listOf(ANY) : t.items ? fixedList(t.items.slice(p.items.length)) : { list: t.list }, out, fresh, from);
          if (typeof r === "string") return r;
          out = r;
        }
        return out;
      }
      default: {
        // an expression compared by value
        const e = this.expr(p, { env, now: true });
        if (!isEmpty(e) && isEmpty(meet(e, t))) return `${holds()}, never ${this.plural(e)}`;
        return env;
      }
    }
  }

  // ----- expressions -----

  private truth(t: Ty, loc: Loc, what: string) {
    if (!isEmpty(t) && !t.any && !t.bool) this.err(`${what} needs true or false but got ${singular(t)}`, loc);
  }

  private expr(e: Expr, c: Ctx): Ty {
    switch (e.k) {
      case "num": return NUM;
      case "bool": return BOOL;
      case "str":
        for (const part of e.parts) if (typeof part !== "string") this.expr(part, c);
        return STR;
      case "ref": {
        const cls = this.spawned.get(e.name);
        return refsOf(cls ?? "*");
      }
      case "self": return c.cls ? refsOf(c.cls.name) : BOT;
      case "now": return NUM;
      case "wild": case "alt": return ANY;
      case "var": {
        const v = c.env.get(e.name);
        if (v) return v.ty;
        if (this.fnParams.has(e.name) || this.builtin(e.name)) return FN;
        return ANY;
      }
      case "ctor": {
        const args = e.args.map((a) => this.expr(a, c));
        if (this.p.interp.kinds.has(e.name)) return BOOL;
        if (args.some(isEmpty)) return BOT;
        const decl = this.declCtors.get(e.name);
        const names = this.p.interp.ctors.get(e.name) ?? [];
        decl?.forEach((t, i) => { if (t && args[i]) this.fit(args[i], t, `Field '${names[i]}' of ${e.name}`, e.args[i], c, e.args[i].loc); });
        if (this.final) this.ctors.set(e.name, joinAll(this.ctors.get(e.name), args));
        // a declared field holds what its declaration says (anything else was reported just now)
        const held = this.heldFields.get(e.name);
        return { ctors: new Map([[e.name, held ? args.map((a, i) => held[i] ?? a) : args]]) };
      }
      case "list": {
        const items = e.items.map((it) => this.expr(it, c));
        if (!e.rest) return fixedList(items);
        let el = items.reduce(join, BOT);
        if (e.rest) {
          const r = this.expr(e.rest, c);
          if (isEmpty(r)) return BOT;
          if (!r.any && !r.list) { this.err(`${this.q("spread")} expects a list but got ${singular(r)}`, e.rest.loc); return BOT; }
          el = join(el, elem(r));
        }
        return listOf(el);
      }
      case "record": {
        const fields = new Map<string, Ty>();
        let open = false;
        if (e.spread) {
          const s = this.expr(e.spread, c);
          if (isEmpty(s)) return BOT;
          if (!s.any && !s.rec) { this.err(`${this.q("spread")} in a record expects a record but got ${singular(s)}`, e.spread.loc); return BOT; }
          if (s.any) open = true;
          else { for (const [k, v] of s.rec!.fields) fields.set(k, v); open = s.rec!.open; }
        }
        for (const f of e.fields) fields.set(f.name, this.expr(f.value, c));
        return { rec: { fields, open } };
      }
      case "field": return this.fieldOf(this.expr(e.obj, c), e.name, e.loc);
      case "call": return this.call(e, c);
      case "qcall":
        for (const a of e.args) this.expr(a, c);
        return BOOL;
      case "unary": {
        const t = this.expr(e.e, c);
        if (isEmpty(t)) return BOT;
        if (e.op === "-") {
          if (!t.any && !t.num) this.err(`Can't negate ${singular(t)}`, e.loc);
          return NUM;
        }
        this.truth(t, e.e.loc, "not");
        return BOOL;
      }
      case "binary": return this.binary(e, c);
      case "if": {
        const t = this.expr(e.cond, c);
        if (isEmpty(t)) return BOT;
        this.truth(t, e.cond.loc, "if");
        return join(this.expr(e.t, c), this.expr(e.e, c));
      }
      case "let": {
        const v = this.expr(e.value, c);
        if (isEmpty(v)) return BOT;
        const r = this.bind(e.pat, v, c.env, true, "");
        if (typeof r === "string") { this.err(`This pattern never matches: ${r}`, e.pat.loc); return BOT; }
        return this.expr(e.body, { ...c, env: r });
      }
      case "match": {
        const v = this.expr(e.e, c);
        if (isEmpty(v)) return BOT;
        this.matched(e, v);
        let out = BOT;
        for (const arm of e.arms) {
          const r = this.bind(arm.pat, v, c.env, true, "");
          if (typeof r === "string") continue;
          if (arm.guard) this.truth(this.expr(arm.guard, { ...c, env: r }), arm.guard.loc, "match guard");
          out = join(out, this.expr(arm.body, { ...c, env: r }));
        }
        return out;
      }
      case "lambda": {
        const env = new Map(c.env);
        for (const pn of e.params) env.set(pn, { ty: ANY, from: "" });
        this.expr(e.body, { ...c, env });
        return FN;
      }
      case "lookup": {
        const info = this.p.catalog.get(e.rel);
        if (info?.kind === "computed") {
          const fn: Expr = { k: "var", name: e.rel, loc: e.loc };
          return option(this.call({ k: "call", fn, args: e.keys, loc: e.loc }, c));
        }
        const keyTys = e.keys.map((k) => this.expr(k, c));
        if (!info?.keys) return ANY;
        const cols = this.columns(e.rel);
        info.keys.forEach((ki, i) => {
          if (keyTys[i] && !isEmpty(keyTys[i]) && isEmpty(meet(keyTys[i], cols[ki] ?? ANY)) && !isEmpty(cols[ki] ?? ANY)) {
            this.err(`${this.colName(e.rel, ki).replace(/^c/, "C")} holds ${this.plural(cols[ki])}, never ${this.plural(keyTys[i])}`, e.keys[i].loc);
          }
        });
        const rest = info.cols.map((_, i) => i).filter((i) => !info.keys!.includes(i));
        const value: Ty = rest.length === 1 ? (cols[rest[0]] ?? ANY) : { rec: { fields: new Map(rest.map((i) => [info.cols[i], cols[i] ?? ANY])), open: false } };
        return option(value);
      }
      case "comp": {
        let plan: Plan;
        const bound = new Set([...c.env.keys()].filter((n) => bodyMentions(e.body, n)));
        try { plan = this.p.interp.writtenPlan(e.body, bound); } catch { return listOf(ANY); }
        const env = this.plan(plan, c);
        return listOf(env ? this.expr(e.head, { ...c, env }) : BOT);
      }
    }
  }

  private fieldOf(o: Ty, name: string, loc: Loc): Ty {
    o = open(o);
    if (isEmpty(o)) return BOT;
    if (o.any) return ANY;
    let out = BOT;
    let ok = false;
    if (o.rec) {
      const f = o.rec.fields.get(name);
      if (f) { ok = true; out = join(out, f); }
      if (o.rec.open) { ok = true; out = ANY; }
    }
    for (const [cn, args] of o.ctors ?? []) {
      const i = (this.p.interp.ctors.get(cn) ?? []).indexOf(name);
      if (i >= 0) { ok = true; out = join(out, args[i] ?? ANY); }
    }
    if (ok) return out;
    const others = !!(o.num || o.str || o.bool || o.fn || o.list || o.ctors?.size || o.refs?.size);
    if (o.refs?.size && !o.rec && !o.ctors?.size && !o.num && !o.str && !o.bool && !o.fn && !o.list) {
      const cls = [...o.refs].find((x) => x !== "*") ?? "Class";
      this.err(
        `Actors are encapsulated: you can't read their fields directly. Send a message, or query public state, e.g. ${cls}.${name}(actor, x)`,
        loc,
      );
    } else if (o.rec && !others) {
      const has = [...o.rec.fields.keys()];
      this.err(`These records never have a field '${name}'${has.length ? ` (they have ${has.join(", ")})` : ""}`, loc);
    } else if (o.ctors?.size && !o.rec && !(o.num || o.str || o.bool || o.fn || o.list || o.refs?.size)) {
      this.err(`${[...o.ctors.keys()].join(" and ")} ${o.ctors.size === 1 ? "has" : "have"} no field '${name}'`, loc);
    } else {
      this.err(`Can't read field '${name}' of ${singular(o)}`, loc);
    }
    return BOT;
  }

  /** The built-in function a name stands for here, which an import can rename. */
  private builtin(name: string): Builtin | undefined {
    const g = this.p.interp.globals.get(name);
    return g instanceof Builtin ? g : undefined;
  }

  private call(e: Extract<Expr, { k: "call" }>, c: Ctx): Ty {
    const name = e.fn.k === "var" && !c.env.has(e.fn.name) ? e.fn.name : null;
    const b = name && !this.fnParams.has(name) ? this.builtin(name) : undefined;
    if (name && !this.fnParams.has(name) && !b) {
      for (const a of e.args) this.expr(a, c);
      return this.p.interp.relations.has(name) ? BOOL : ANY;
    }
    const sig = b && (SIGS[b.name] ?? SIGS[b.name.replace(/^%/, "")]);
    // an inline lambda given to a list builtin is only ever called with the list's elements
    const inline = sig?.lambda !== undefined && e.args[sig.lambda]?.k === "lambda" ? e.args[sig.lambda] as Extract<Expr, { k: "lambda" }> : null;
    const args = e.args.map((a) => (a === inline ? FN : this.expr(a, c)));
    if (args.some(isEmpty)) return BOT;
    if (name && this.fnParams.has(name)) {
      const n = this.fnParams.get(name)!;
      if (n !== args.length) { this.err(`${name} takes ${n} argument${n === 1 ? "" : "s"} but got ${args.length}`, e.loc); return BOT; }
      const decl = this.declFnParams.get(name);
      const d = this.p.ast.decls.find((x) => x.k === "fn" && x.name === name) as Extract<typeof this.p.ast.decls[number], { k: "fn" }> | undefined;
      decl?.forEach((t, i) => { if (t) this.fit(args[i], t, `Argument '${d?.params[i] ?? i + 1}' of ${name}`, e.args[i], c, e.args[i].loc); });
      return this.fns.get(name) ?? BOT;
    }
    if (b) {
      const [lo, hi] = typeof b.arity === "number" ? [b.arity, b.arity] : b.arity;
      if (args.length < lo || args.length > hi) {
        this.err(`${name} takes ${lo === hi ? lo : `${lo} to ${hi}`} argument${hi === 1 ? "" : "s"} but got ${args.length}`, e.loc);
        return BOT;
      }
      if (!sig) return ANY;
      let bad = false;
      sig.args.forEach((k, i) => {
        if (i < args.length && !fits(args[i], k)) {
          this.err(isIn(e) ? `'in' needs a list but got ${singular(args[i])}${args[i].str ? `. For a part of a text, write ${this.print(e.args[1])}.contains(${this.print(e.args[0])})` : ""}` : `${name} expects ${KIND_WORD[k]} but got ${singular(args[i])}`, e.args[i].loc);
          bad = true;
        }
      });
      if (b.name === "min" || b.name === "max") {
        if (args.length === 1 && !fits(args[0], "l")) { this.err(`${name} of one value expects a list but got ${singular(args[0])}`, e.args[0].loc); bad = true; }
      }
      if (bad) return BOT;
      let fnRet: Ty = ANY;
      if (inline) {
        const env = new Map(c.env);
        inline.params.forEach((pn, i) => env.set(pn, { ty: i === 0 ? inside(args[0]) : ANY, from: "" }));
        fnRet = this.expr(inline.body, { ...c, env });
      }
      return sig.ret(args, fnRet, e.args);
    }
    const f = this.expr(e.fn, c);
    if (isEmpty(f)) return BOT;
    if (!f.any && !f.fn) { this.err(`${this.print(e.fn)} is not a function: it holds ${this.plural(f)}`, e.fn.loc); return BOT; }
    return ANY;
  }

  private binary(e: Extract<Expr, { k: "binary" }>, c: Ctx): Ty {
    const l = this.expr(e.l, c);
    if (isEmpty(l)) return BOT;
    if (e.op === "and" || e.op === "or") {
      this.truth(l, e.l.loc, e.op);
      const r = this.expr(e.r, c);
      if (!isEmpty(r)) this.truth(r, e.r.loc, e.op);
      return BOOL;
    }
    const r = this.expr(e.r, c);
    if (isEmpty(r)) return BOT;
    const any = l.any || r.any;
    switch (e.op) {
      case "==": return BOOL;
      case "+": {
        // a string on either side turns the other into text; otherwise both must be numbers
        const s = l.str || r.str || any;
        const n = (l.num || l.any) && (r.num || r.any);
        if (!s && !n) { this.err(`Can't add ${singular(l)} and ${singular(r)}`, e.loc); return BOT; }
        return join(s ? STR : BOT, n ? NUM : BOT);
      }
      case "++": {
        const s = (l.any || l.str) && (r.any || r.str);
        const ls = (l.any || l.list) && (r.any || r.list);
        if (!s && !ls) { this.err(`${this.q("concat")} joins two strings or two lists, not ${singular(l)} and ${singular(r)}`, e.loc); return BOT; }
        return join(s ? STR : BOT, ls ? listOf(join(elem(l.any ? ANY : l), elem(r.any ? ANY : r))) : BOT);
      }
      case "-": case "*": case "/": case "%":
        if (!(l.any || l.num) || !(r.any || r.num)) {
          this.err(`'${e.op}' needs numbers, not ${singular(l)} and ${singular(r)}`, e.loc);
          return BOT;
        }
        return NUM;
      case "<": case ">": {
        if (!any) {
          // constructors without fields are in the order of their type's declaration, so any two have one
          const kinds = (t: Ty) => {
            const k = compareKinds(t);
            for (const [n, args] of open(t).ctors ?? []) if (!args.length && this.p.interp.ctorPlaces.has(n)) k.add(`/${this.ctorOwner.get(n)}`);
            return k;
          };
          const lk = kinds(l);
          if (![...kinds(r)].some((k) => lk.has(k))) { this.err(`Can't compare ${singular(l)} with ${singular(r)}`, e.loc); return BOT; }
        }
        return BOOL;
      }
    }
  }

  // ----- statements -----

  private stmts(stmts: Stmt[], c: Ctx) {
    let env = c.env;
    for (const s of stmts) env = this.stmt(s, { ...c, env }) ?? env;
  }

  /** Returns the environment for the statements that follow, if this one changes it. */
  private stmt(s: Stmt, c: Ctx): Env | undefined {
    switch (s.k) {
      case "assign":
        if (c.cls) this.growField(c.cls.name, s.name, this.expr(s.e, c), s.e, c);
        return;
      case "let": {
        const v = this.expr(s.e, c);
        const r = this.bind(s.pat, v, c.env, true, "");
        if (typeof r === "string") { this.err(`This pattern never matches: ${r}`, s.pat.loc); return; }
        return r;
      }
      case "spawn": {
        this.spawnArgs(s.cls, s.args, c);
        const env = new Map(c.env);
        env.set(s.name, { ty: refsOf(s.cls), from: "" });
        return env;
      }
      case "insert":
        this.produce(s.atom.rel, s.atom.args.map((a) => this.expr(a, c)), s.atom.args, c);
        return;
      case "retract":
        for (const a of s.atom.args) if (a.k !== "wild") this.expr(a, c);
        return;
      case "send": this.send(s, c); return;
      case "emit": {
        const tys = s.args.map((a) => this.expr(a, c));
        if (this.final) {
          // once types have settled: what each argument can be, wherever the effect is emitted
          this.emits.set(s.name, joinAll(this.emits.get(s.name), tys));
        }
        const offer = this.p.offers?.get(s.name);
        offer?.types?.forEach((t, i) => { if (t && tys[i]) this.fit(tys[i], this.tyOf(t), `Argument '${offer.params![i]}' of ${s.name}`, s.args[i], c, s.args[i].loc); });
        return;
      }
      case "if": {
        const t = this.expr(s.cond, c);
        if (isEmpty(t)) return;
        this.truth(t, s.cond.loc, "if");
        this.stmts(s.then, c);
        if (s.else) this.stmts(s.else, c);
        return;
      }
      case "for": {
        let plan: Plan;
        try { plan = this.p.interp.writtenPlan(s.body, new Set([...c.env.keys()].filter((n) => bodyMentions(s.body, n)))); } catch { return; }
        const env = this.plan(plan, c);
        if (env) this.stmts(s.block, { ...c, env });
        return;
      }
      case "match": {
        const v = this.expr(s.e, c);
        if (isEmpty(v)) return;
        this.matched(s, v);
        for (const arm of s.arms) {
          const r = this.bind(arm.pat, v, c.env, true, "");
          if (typeof r === "string") continue;
          if (arm.guard) this.truth(this.expr(arm.guard, { ...c, env: r }), arm.guard.loc, "match guard");
          this.stmts(arm.body, { ...c, env: r });
        }
        return;
      }
    }
  }

  private send(s: Extract<Stmt, { k: "send" }>, c: Ctx) {
    let t = this.expr(s.target, c);
    t = open(t);
    // an Option of an actor, like sender: the message goes to Some's actor, and nowhere for None
    if (t.ctors?.size && [...t.ctors.keys()].every((k) => k === "Some" || k === "None")) t = join({ ...t, ctors: undefined }, t.ctors.get("Some")?.[0] ?? BOT);
    const argTys = s.args.map((a) => this.expr(a, c));
    if (isEmpty(t) || t.any) return;
    const el = t.list;
    const actors = join(t.refs?.size ? { refs: t.refs } : BOT, el && (el.refs?.size || el.any) ? el : BOT);
    const nonActors = !!(t.num || t.str || t.bool || t.fn || t.rec || t.ctors?.size);
    if (isEmpty(actors) && !(el && isEmpty(el))) {
      this.err(`Messages go to actors like @ana, not ${singular(t)}`, s.target.loc);
      return;
    }
    if (nonActors || actors.any || !actors.refs || actors.refs.has("*")) return;
    const classes = [...actors.refs].map((n) => this.p.actors.get(n)).filter((x): x is ActorClass => !!x);
    if (!classes.length) return;
    // a message to itself can only be sent by an actor of the class: anyone else's is certainly refused
    const shut = classes.filter((k) => k.handlers.has(s.msg));
    if (shut.length && shut.every((k) => !k.open.has(s.msg) && c.cls?.name !== k.name)) {
      this.warn(`${shut[0].name}.${s.msg} is private: only the actor itself can send it. To let others, write ${this.q("pub")} before its handler`, s.loc);
      return;
    }
    if (classes.some((k) => k.handlers.get(s.msg)?.params.length === s.args.length)) {
      for (const k of classes) {
        const h = k.handlers.get(s.msg);
        const decl = this.declHandlers.get(`${k.name}.${s.msg}`);
        if (!h || !decl || h.params.length !== s.args.length) continue;
        decl.forEach((d, i) => { if (d) this.fit(argTys[i], d, `Argument '${h.params[i]}' of ${k.name}.${s.msg}`, s.args[i], c, s.args[i].loc); });
      }
      return;
    }
    const handling = classes.filter((k) => k.handlers.has(s.msg));
    const who = classes.map((k) => k.name).join(" or ");
    if (handling.length) {
      const h = handling[0].handlers.get(s.msg)!;
      this.warn(`${handling[0].name}.${s.msg} takes ${h.params.length} argument${h.params.length === 1 ? "" : "s"} but this sends ${s.args.length}`, s.loc);
      return;
    }
    const names = [...new Set(classes.flatMap((k) => [...k.handlers.keys()]))];
    const near = names
      .map((n) => [n, editDistance(n, s.msg)] as const)
      .filter(([, d]) => d <= Math.max(1, Math.min(2, Math.floor(s.msg.length / 3))))
      .sort((a, b) => a[1] - b[1])[0]?.[0];
    this.warn(
      `${who} has no handler for '${s.msg}'.${near ? ` Did you mean '${near}'?` : names.length ? ` It handles ${names.join(", ")}.` : " It handles no messages."}`,
      s.loc,
    );
  }

  // ----- exhaustiveness -----

  /** What each match looks at, once types have settled. */
  private subjects = new Map<object, Ty>();
  private matched(m: object, t: Ty) { if (this.final) this.subjects.set(m, join(this.subjects.get(m) ?? BOT, t)); }

  /** Warn about every match, wherever it is, that some value falls through. */
  private exhaustiveness() {
    const visit = (x: unknown) => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(visit); return; }
      const o = x as Record<string, unknown>;
      if (o.k === "fn" && o.lib) return; // a library refuses what it can't work with, like gcd(1.5, 2)
      if (o.k === "match" && Array.isArray(o.arms) && "loc" in o) this.exhaustiveArms(o.arms as { pat: Expr; guard?: Expr }[], o.loc as Loc, this.subjects.get(o));
      for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") visit(v);
    };
    visit(this.p.ast.decls);
  }

  private exhaustiveArms(arms: { pat: Expr; guard?: Expr; body?: unknown }[], loc: Loc, subject?: Ty) {
    // Merged clauses (semantics/clauses.ts) end in an arm that fails.
    const fails = arms.map((a) => noClause(a.body)).find((x) => x);
    const wild = this.p.frontend?.word("wild") || "_";
    if (fails) {
      // one column per argument (with several, each clause's pattern is the list of them)
      const [name, k] = fails;
      const cols = (p: Expr) => {
        const seen = new Set<string>();
        return k === 1 ? [toPat(p)] : p.k === "list" ? p.items.map((a) => toPat(a, seen)) : [];
      };
      const rows = arms.filter((a) => !a.guard && !noClause(a.body)).map((a) => cols(a.pat));
      const w = missing(rows, k, (n) => this.families.get(n) ?? null, k === 1 ? [subject] : subject?.items);
      if (!w) return;
      if (w.every((p) => p.k === "_") && !rows.length) { this.warn(`Every clause of '${name}' has a guard, so a ${name} ${Array.isArray(arms[0].body) ? "message" : "call"} that fails them all is an error: add a clause without one`, loc); return; }
      this.warn(`No clause of '${name}' handles ${name}(${w.map((p) => printPat(p, wild)).join(", ")})`, loc);
      return;
    }
    const rows = arms.filter((a) => !a.guard).map((a) => [toPat(a.pat)]);
    const w = missing(rows, 1, (name) => this.families.get(name) ?? null, [subject]);
    if (!w) return;
    const what = w[0].k === "_" ? `every value: add an arm for ${wild}` : printPat(w[0], wild);
    this.warn(`This match doesn't handle ${what}`, loc);
  }
}

function bodyMentions(body: BodyItem[], name: string): boolean {
  const out = new Set<string>();
  for (const it of body) {
    if (it.k === "atom" || it.k === "not") it.atom.args.forEach((a) => refs(a, out));
    else if (it.k === "guard") refs(it.e, out);
    else if (it.k !== "forall") { refs(it.pat, out); refs(it.e, out); }
  }
  return out.has(name);
}

/** A failing `%noclause` expression, wrapped in a let for handlers. */
function noClause(body: unknown): [string, number] | null {
  const s = Array.isArray(body) && body.length === 1 ? body[0] as Stmt : null;
  const e = s?.k === "let" ? s.e : body as Expr;
  if (e?.k !== "call" || e.fn.k !== "var" || e.fn.name !== "%noclause") return null;
  const [m, xs] = e.args;
  return m?.k === "str" && typeof m.parts[0] === "string" && xs?.k === "list" ? [m.parts[0], xs.items.length] : null;
}

// Floor functions compiled to WebAssembly.
//
// A WebAssembly module can only affect the world through the functions it imports,
// and its imports are listed in the binary for anyone to see. Floor's effects map
// onto that directly:
//
//   effect   how a compiled function gets it                     import
//   (none)   nothing: a pure function imports nothing            -
//   time     asks its host for the tick                          floor:time  now
//   reads    asks its host to count rows of a relation           floor:reads count <rel>
//
// So the import section of a module *is* the effect row of the functions in it, and
// the sandbox enforces it: a pure function has no way to read facts or the clock,
// because nothing was handed to it. What has no WebAssembly instruction, `%` and `pow`,
// is compiled into the module (math.ts), so every host gets the same bits.
//
// What compiles: functions over numbers (f64), booleans (i32), strings, actors,
// constructors, lists and records: arithmetic, comparisons, if, let, match on
// literals, actors, constructors and lists (nested, with guards and `...rest`),
// building strings (`"{x} and {y}"`, `++`, `+` with a string), constructors, lists
// (`[x, ...xs]`, `++`) and records (`{...r, x: 1}`), reading a field (`r.x`, `c.x`),
// `len` of a list or a string, ==, calls to other compiled functions and to numeric
// builtins, `now`, tests of a relation (`p(x)`), `rel[k] == None`, and
// `len([x for p(...)])`; and function values: lambdas, named functions and numeric
// builtins used as values, calls of any of them, and `map`, `filter`, `fold`, `count`,
// `any`, `all`, `find` and `sortBy` (in Floor's order on values: `compare` in values.ts).
// Everything else (comprehensions, `self`, the other builtins) stays in the interpreter,
// and `compileFunctions` says why.
//
// Everything but a number or a boolean is a WebAssembly garbage-collected value (GC,
// in WebAssembly 3.0). A string is an array of UTF-16 code units, as in JavaScript, so
// `<` agrees with the interpreter. `len` counts characters as a reader sees them, which is
// the same for text without combining marks or joined codes; any other is left to the interpreter. An actor is a struct holding its id. A
// constructor value is a struct holding a tag and its fields. A field can hold any
// kind of value, as in Floor (`Some(1)`, `Some("a")`, `Some(Calm)`), so each is an
// `anyref`: a boxed number, a boolean as an `i31ref`, or a reference to any of the
// others, or to a value of the host's (a function), which the module can hold and
// hand back but never open. Code that reads a field as a number casts it, and a cast
// that fails traps, like any other error. Equality looks at what the values are when
// it runs, and only two host values are left to the interpreter.
//
// A list is an array of the same `anyref`s, and a record a struct of two arrays, its
// field names (strings) and their values, in the order the interpreter keeps them.
// Nothing is ever changed once it is built, as in Floor.
//
// A closure is a struct holding its source's id, its name, the values it captured and a
// typed reference to its code, one struct type per number of parameters; a call casts
// to the one it needs and uses `call_ref`. A lambda is a function of its own. One that
// comes out is the interpreter's Closure, which runs here when the interpreter calls it.
//
// A string built from values shows them exactly as the interpreter does (`show` in
// values.ts), numbers included; a number too large to print exactly (2^53 and up)
// traps, and the interpreter prints it.
//
// A compiled function gives exactly the interpreter's answer. It runs only when its
// arguments have the kinds it was compiled for, and anything that would be an error
// (division by zero, a match with no arm, recursion too deep) traps, and the call is
// run again in the interpreter, which reports the error in its own words. Calls count
// against the interpreter's own budget (`stepLimit`), so a loop stops at the same call in both.

import { powFunc, remFunc } from "./math.ts";
import { isIn } from "../core/model.ts";
import type { BodyItem, Decl, Expr, TypeExpr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import type { CompiledProgram } from "../semantics/checker.ts";
import { MAX_CALLS, STEP_LIMIT, refs, type Ctx, type Interp } from "../semantics/interp.ts";
import type { Ty } from "../semantics/types.ts";
import { BUILTINS } from "../semantics/builtins.ts";
import { Builtin, Closure, Ctor, Env, Rec, Ref, compare, lambdaText, showFn, tupleKey, type CtorPlace, type Value } from "../semantics/values.ts";
import { assemble, Code, GC, OP, sleb, uleb, type Func, type FuncType, type FuncTypeDef, type Global, type Import, type ArrayType, type StructType, type ValType } from "./encode.ts";

/**
 * How a value is represented: `str` is an array of UTF-16 code units, `actor` a
 * struct holding its id, `ctor` a struct reference, `list` an array, `rec` a record's
 * struct, `fn` a closure, and `any` any of these, or a boxed number or boolean (see
 * Gen.structs).
 */
export type Kind = "num" | "bool" | "str" | "actor" | "ctor" | "list" | "rec" | "fn" | "any";
/** Struct and array types (see Gen.structs): a constructor's tag, a boxed number, a string, a list, a record's names, a record, an actor, then one per number of fields. */
const T_CTOR = 0, T_NUM = 1, T_STR = 2, T_LIST = 3, T_NAMES = 4, T_REC = 5, T_ACTOR = 6, T_FIRST_SHAPE = 7;
const VT: Record<Kind, ValType> = {
  num: "f64", bool: "i32", str: `ref ${T_STR}`, actor: `ref ${T_ACTOR}`, ctor: "ctor", list: `ref ${T_LIST}`, rec: `ref ${T_REC}`,
  // a closure's struct type depends on its number of parameters: each call casts to the one it needs
  fn: "anyref", any: "anyref",
};
/** Kinds whose values are numbers or booleans: everything else is a reference, and needs garbage collection. */
const PLAIN = new Set<Kind>(["num", "bool"]);

/** The effects a compiled function can have: each is one import module. */
export type WasmEffect = "reads" | "time";

export interface WasmFn {
  name: string;
  params: Kind[];
  result: Kind;
  /** effects it has, through the functions it calls too: the import modules it reaches */
  effects: WasmEffect[];
  /** relations it reads, through the functions it calls too */
  reads: string[];
}

export interface WasmBuild {
  bytes: Uint8Array;
  fns: WasmFn[];
  /** functions that stay in the interpreter, and why */
  skipped: Map<string, string>;
  /** every import of the module: what a host must provide to run it */
  imports: { module: string; field: string }[];
  /** @internal how to answer each `floor:reads` import */
  reads: { field: string; rel: string; kinds: (Kind | null)[] }[];
  /** constructors, by tag; empty if no compiled function uses a constructor, list or record */
  ctors: { name: string; arity: number; fields: string[]; place?: CtorPlace }[];
  /** what each closure the module makes is: a lambda, with the variables it captures, or a named function */
  closures: ClosureSource[];
}

/** Where a closure comes from: enough for the interpreter to run it, if it must. */
export interface ClosureSource {
  /** "lambda", or the name of the function, the builtin or the constant that a lambda is */
  name: string;
  /** a builtin, such as `abs` in `map(xs, abs)`: the interpreter's own, with no params here */
  builtin: boolean;
  params: string[];
  /** its value for the interpreter, given what it captured */
  make: (env: Env) => Closure | Builtin;
  /** the variables a lambda captures, in the order its closure holds them */
  captured: string[];
}

// ---------------------------------------------------------------- kinds

class Skip extends Error {}

/** A kind variable, solved by unification. */
class K {
  parent: K | null = null;
  kind: Kind | null = null;
  /** compared with < or >, which actors, constructors, lists and records can't be */
  ordered = false;
  /** a constructor's field: if nothing says what it holds, it is passed along unopened */
  opaque = false;
  /** joined with ++ or measured with len: a string or a list (a list, if nothing says which) */
  seq = false;
}
const find = (k: K): K => (k.parent ? (k.parent = find(k.parent)) : k);
const PLURAL: Record<Kind, string> = { num: "numbers", bool: "booleans", str: "strings", actor: "actors", ctor: "constructors", list: "lists", rec: "records", fn: "functions", any: "values" };
function unify(a: K, b: K): K {
  a = find(a); b = find(b);
  if (a === b) return a;
  if (a.kind && b.kind && a.kind !== b.kind) throw new Skip(`mixes ${PLURAL[a.kind]} and ${PLURAL[b.kind]}`);
  b.parent = a;
  a.kind ??= b.kind;
  a.ordered ||= b.ordered;
  a.opaque ||= b.opaque;
  a.seq ||= b.seq;
  if (a.seq && a.kind && a.kind !== "str" && a.kind !== "list") throw new Skip(`joins or measures ${PLURAL[a.kind]}, with ++ or len`);
  if (a.kind && !PLAIN.has(a.kind) && a.kind !== "str" && a.kind !== "any" && a.ordered) throw new Skip(`orders ${PLURAL[a.kind]} with < or >`);
  return a;
}
const fixed = (kind: Kind) => { const k = new K(); k.kind = kind; return k; };
/** What a variable's kind is when nothing fixed it: a number, unless it is only stored and passed along (and never ordered). */
const kindOf = (k: K): Kind => { const r = find(k); return r.kind ?? (r.seq ? "list" : r.opaque && !r.ordered ? "any" : "num"); };
/** A string or a list, decided by what else is known. */
const sequence = (k: K): K => { const s = new K(); s.seq = true; return unify(k, s); };

function kindOfTy(t: Ty | undefined): Kind | null {
  if (!t || t.any || t.fn || t.list || t.rec || t.ctors?.size || t.named?.size) return null;
  const ks = [t.num && "num", t.bool && "bool", t.str && "str", t.refs?.size && "actor"].filter(Boolean) as Kind[];
  return ks.length === 1 ? ks[0] : null;
}
function kindOfAnnotation(t: TypeExpr | null | undefined, declared: Set<string>, classes: Set<string>): Kind | null | undefined {
  if (!t) return undefined;
  if (t.k === "tlist" || t.k === "tfixed") return "list";
  if (t.k === "trec") return "rec";
  if (t.k !== "tname") return null;
  if (declared.has(t.name) || t.name === "Option") return "ctor";
  if (classes.has(t.name)) return "actor";
  if (!t.args.length) return t.name === "Number" ? "num" : t.name === "Bool" ? "bool" : t.name === "String" ? "str" : t.name === "Fn" ? "fn" : null;
  return null;
}

const NUM1 = new Set(["abs", "floor", "ceil", "sqrt", "round"]);
/** Builtins that take a function, by their number of arguments; the function is the last, and each call of it takes one argument (fold's, two). */
const HOF: Record<string, number> = { map: 2, filter: 2, fold: 3, count: 2, any: 2, all: 2, find: 2, sortBy: 2 };
/** Builtins that can be values, by their number of arguments: those with a WebAssembly version and a fixed number. */
const BUILTIN_VALUES: Record<string, number> = { abs: 1, floor: 1, ceil: 1, sqrt: 1, round: 1, len: 1, pow: 2, div: 2, clamp: 3 };
/** A closure's fields: its source's id, what tells it from others (`key` in values.ts), what is shown of it, the values it captured, which kind it is, then (by number of parameters) its code. */
const C_SRC = 0, C_TEXT = 1, C_SHOWN = 2, C_ENV = 3, C_KIND = 4, C_CODE = 5;
/** Kinds of closure, in the order values.ts puts them. */
const BUILTIN = 0, NAMED = 1, LAMBDA = 2;

interface FnInfo {
  decl: Extract<Decl, { k: "fn" }>;
  params: K[];
  result: K;
  calls: Set<string>;
  effects: Set<WasmEffect>;
  reads: Set<string>;
}

/** A relation read: which columns are bound, to what, and which are counted. */
interface Read { rel: string; args: (Expr | null)[]; fresh: number[]; kinds: K[] }

/** A lambda: the kinds of its parameters and result, and the variables it captures (with their kinds), in order. */
interface Lambda { params: K[]; result: K; captured: { name: string; k: K }[] }

/** An opaque kind: what is passed to or from a function value, or held in a field, can be anything. */
const opaque = () => { const k = new K(); k.opaque = true; return k; };

class Inference {
  readonly kinds = new Map<Expr, K>();
  readonly reads = new Map<Expr, Read>();
  readonly lambdas = new Map<Expr, Lambda>();
  /** how many arguments the closures the code makes or calls take: one struct type each */
  readonly arities = new Set<number>();
  /** what can only be decided once every kind is known: checked by `validate` */
  private checks: { f: FnInfo; k: K; ok: (k: Kind) => boolean; why: string }[] = [];
  constructor(private prog: CompiledProgram, readonly fns: Map<string, FnInfo>) {}
  private get interp(): Interp { return this.prog.interp; }

  fn(f: FnInfo) {
    const scope = new Map(f.decl.params.map((p, i) => [p, f.params[i]] as const));
    unify(f.result, this.expr(f.decl.body, scope, f));
  }

  private note(e: Expr, k: K): K { this.kinds.set(e, k); return k; }

  /** The first function that turned out to need something the compiler can't do, and why. */
  validate(): { f: FnInfo; why: string } | undefined {
    return this.checks.find((c) => !c.ok(kindOf(c.k)));
  }

  /**
   * Bind a pattern's variables to the kinds of what they match. A constructor's fields
   * can hold anything, so each place that reads one decides its kind for itself.
   */
  private pattern(p: Expr, k: K, inner: Map<string, K>, bound: Set<string>) {
    this.note(p, k);
    if (p.k === "num" || (p.k === "unary" && p.op === "-" && p.e.k === "num")) unify(k, fixed("num"));
    else if (p.k === "bool") unify(k, fixed("bool"));
    else if (p.k === "str" && p.parts.length <= 1 && p.parts.every((x) => typeof x === "string")) unify(k, fixed("str"));
    else if (p.k === "ref") unify(k, fixed("actor"));
    else if (p.k === "var") {
      if (bound.has(p.name)) throw new Skip("uses a variable twice in one pattern");
      bound.add(p.name);
      inner.set(p.name, k);
    } else if (p.k === "ctor") {
      const fields = this.interp.ctors.get(p.name);
      if (this.interp.kinds.has(p.name) || !fields || fields.length !== p.args.length) throw new Skip(`matches ${p.name}(...), which isn't a constructor`);
      unify(k, fixed("ctor"));
      p.args.forEach((a) => { const field = new K(); field.opaque = true; this.pattern(a, field, inner, bound); });
    } else if (p.k === "list") {
      unify(k, fixed("list"));
      p.items.forEach((a) => { const item = new K(); item.opaque = true; this.pattern(a, item, inner, bound); });
      if (p.rest?.k === "var") this.pattern(p.rest, fixed("list"), inner, bound);
      else if (p.rest && p.rest.k !== "wild") throw new Skip("matches the rest of a list with a pattern");
    } else if (p.k !== "wild") throw new Skip("matches a value it computes");
  }

  expr(e: Expr, scope: Map<string, K>, f: FnInfo): K {
    return this.note(e, this.infer(e, scope, f));
  }

  private infer(e: Expr, scope: Map<string, K>, f: FnInfo): K {
    const want = (x: Expr, k: Kind) => unify(this.expr(x, scope, f), fixed(k));
    switch (e.k) {
      case "alt": throw new Skip("has patterns that were not written out");
      case "num": return fixed("num");
      case "bool": return fixed("bool");
      case "str":
        // what is shown in a string can be anything
        for (const p of e.parts) if (typeof p !== "string") { const v = new K(); v.opaque = true; unify(this.expr(p, scope, f), v); }
        return fixed("str");
      case "var": {
        const k = scope.get(e.name);
        if (k) return k;
        const g = this.fns.get(e.name);
        if (g) {
          // a named function as a value: a closure of a function that calls it
          this.arities.add(g.params.length);
          f.calls.add(e.name);
          return fixed("fn");
        }
        const b = this.interp.globals.get(e.name);
        if (b instanceof Builtin && b.name === e.name && BUILTIN_VALUES[e.name]) {
          this.arities.add(BUILTIN_VALUES[e.name]);
          return fixed("fn");
        }
        if (b instanceof Builtin) throw new Skip(typeof b.arity === "number" ? `uses ${e.name} as a value, which has no WebAssembly version yet` : `uses ${e.name} as a value, which takes any number of arguments`);
        throw new Skip(b ? `uses ${e.name} as a value, which isn't compiled` : `uses '${e.name}'`);
      }
      case "now": f.effects.add("time"); return fixed("num");
      case "unary": return e.op === "-" ? want(e.e, "num") : want(e.e, "bool");
      case "binary": {
        switch (e.op) {
          case "and": case "or": want(e.l, "bool"); want(e.r, "bool"); return fixed("bool");
          case "==": {
            const none = (x: Expr) => x.k === "ctor" && x.name === "None" && !x.args.length;
            const look = e.l.k === "lookup" && none(e.r) ? e.l : e.r.k === "lookup" && none(e.l) ? e.r : null;
            if (look) { this.lookup(look as Extract<Expr, { k: "lookup" }>, scope, f); return fixed("bool"); }
            unify(this.expr(e.l, scope, f), this.expr(e.r, scope, f));
            return fixed("bool");
          }
          case "<": case ">": {
            const k = unify(this.expr(e.l, scope, f), this.expr(e.r, scope, f));
            k.ordered = true;
            unify(k, new K()); // checks what it can be ordered as
            return fixed("bool");
          }
          case "+": {
            // with a string on either side, both are shown and joined (as far as is known here)
            const l = this.expr(e.l, scope, f), r = this.expr(e.r, scope, f);
            if (find(l).kind === "str" || find(r).kind === "str") {
              for (const x of [l, r]) { const v = new K(); v.opaque = true; unify(x, v); }
              return fixed("str");
            }
            unify(l, fixed("num")); unify(r, fixed("num"));
            return fixed("num");
          }
          case "-": case "*": case "/": case "%":
            want(e.l, "num"); want(e.r, "num"); return fixed("num");
          case "++": {
            // two strings or two lists
            return sequence(unify(this.expr(e.l, scope, f), this.expr(e.r, scope, f)));
          }
        }
        throw new Skip("uses an operator it doesn't know");
      }
      case "if": want(e.cond, "bool"); return unify(this.expr(e.t, scope, f), this.expr(e.e, scope, f));
      case "let": {
        const v = this.expr(e.value, scope, f);
        if (e.pat.k === "wild") return this.expr(e.body, scope, f);
        if (e.pat.k !== "var") throw new Skip("destructures with let");
        return this.expr(e.body, new Map(scope).set(e.pat.name, v), f);
      }
      case "match": {
        const s = this.expr(e.e, scope, f);
        const out = new K();
        for (const arm of e.arms) {
          const inner = new Map(scope);
          this.pattern(arm.pat, s, inner, new Set());
          if (arm.guard) unify(this.expr(arm.guard, inner, f), fixed("bool"));
          unify(out, this.expr(arm.body, inner, f));
        }
        return out;
      }
      case "call": {
        if (e.fn.k !== "var" || scope.has(e.fn.name)) {
          // a function value: what goes in and comes out can be anything
          unify(this.expr(e.fn, scope, f), fixed("fn"));
          e.args.forEach((a) => unify(this.expr(a, scope, f), opaque()));
          this.arities.add(e.args.length);
          return opaque();
        }
        const name = e.fn.name;
        if (name === "%noclause") return new K(); // bottom: imposes no result kind
        if (isIn(e)) throw new Skip("asks whether a list has a value with 'in'");
        const callee = this.fns.get(name);
        if (callee) {
          if (e.args.length !== callee.params.length) throw new Skip(`calls ${name} with the wrong number of arguments`);
          e.args.forEach((a, i) => unify(this.expr(a, scope, f), callee.params[i]));
          f.calls.add(name);
          return callee.result;
        }
        if (this.interp.globals.get(name) instanceof Closure) throw new Skip(`calls ${name}, which isn't compiled`);
        if (!this.interp.globals.has(name)) {
          if (this.interp.relations.has(name)) return this.test(name, e.args, scope, f);
          throw new Skip(`calls ${name}`);
        }
        // compiled by name: one an import renamed stays with the interpreter
        if ((this.interp.globals.get(name) as Builtin).name !== name) throw new Skip(`calls ${name}, an imported name for ${(this.interp.globals.get(name) as Builtin).name}`);
        if (NUM1.has(name) && e.args.length === 1) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if ((name === "min" || name === "max") && e.args.length >= 2) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if ((name === "pow" || name === "div") && e.args.length === 2) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if (name === "clamp" && e.args.length === 3) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if (name === "len" && e.args.length === 1 && e.args[0].k === "comp") { this.count(e.args[0], scope, f); return fixed("num"); }
        if (name === "len" && e.args.length === 1) {
          sequence(this.expr(e.args[0], scope, f));
          return fixed("num");
        }
        if (HOF[name] === e.args.length) {
          want(e.args[0], "list");
          if (name === "fold") unify(this.expr(e.args[1], scope, f), opaque());
          want(e.args[e.args.length - 1], "fn");
          this.arities.add(name === "fold" ? 2 : 1);
          return name === "map" || name === "filter" || name === "sortBy" ? fixed("list") : name === "count" ? fixed("num") : name === "find" ? fixed("ctor") : name === "fold" ? opaque() : fixed("bool");
        }
        throw new Skip(`calls ${name}, which has no WebAssembly version yet`);
      }
      case "qcall": return this.test(`${e.cls}.${e.name}`, e.args, scope, f);
      case "ctor": {
        if (this.interp.kinds.has(e.name)) return this.test(e.name, e.args, scope, f);
        const fields = this.interp.ctors.get(e.name);
        if (!fields || fields.length !== e.args.length) throw new Skip(`builds ${e.name}, which isn't a constructor with ${e.args.length} fields`);
        // a field holds a value of any kind: if nothing else says what an argument is, it can be anything
        e.args.forEach((a) => { const field = new K(); field.opaque = true; unify(this.expr(a, scope, f), field); });
        return fixed("ctor");
      }
      case "lookup": throw new Skip("uses a lookup other than rel[k] == None");
      case "comp": throw new Skip("builds a list from a query");
      case "list": {
        // an item, like a field, can hold anything
        e.items.forEach((a) => { const item = new K(); item.opaque = true; unify(this.expr(a, scope, f), item); });
        if (e.rest) want(e.rest, "list");
        return fixed("list");
      }
      case "record": {
        if (e.spread) want(e.spread, "rec");
        e.fields.forEach((x) => { const v = new K(); v.opaque = true; unify(this.expr(x.value, scope, f), v); });
        return fixed("rec");
      }
      case "field": {
        // a record's field or a constructor's, found when it runs
        const o = find(this.expr(e.obj, scope, f));
        o.opaque = true;
        this.checks.push({ f, k: o, ok: (x) => x === "rec" || x === "ctor" || x === "any", why: "reads a field of a value that is neither a record nor a constructor" });
        const out = new K();
        out.opaque = true;
        return out;
      }
      case "lambda": {
        // its own function: its parameters can be anything, and what it captures keeps its kind
        const params = e.params.map(opaque);
        const inner = new Map(scope);
        e.params.forEach((p, i) => inner.set(p, params[i]));
        const result = this.expr(e.body, inner, f);
        const captured = [...refs(e)].filter((n) => scope.has(n)).map((name) => ({ name, k: scope.get(name)! }));
        this.lambdas.set(e, { params, result, captured });
        this.arities.add(params.length);
        return fixed("fn");
      }
      case "ref": return fixed("actor");
      case "self": throw new Skip("uses self");
      case "wild": throw new Skip("uses _ outside a pattern");
    }
  }

  /** The kind of a relation's column, as the program's types say. */
  private column(rel: string, i: number): K {
    const k = kindOfTy(this.prog.typing.rels.get(rel)?.[i]);
    return k ? fixed(k) : new K();
  }

  private bound(rel: string, args: Expr[], scope: Map<string, K>, f: FnInfo, fresh: (a: Expr, i: number) => boolean): Read {
    const arity = this.interp.relations.get(rel)?.arity;
    if (arity === undefined) throw new Skip(`reads ${rel}`);
    if (args.length !== arity || arity > 30) throw new Skip(`reads ${rel} with ${args.length} columns`);
    f.effects.add("reads");
    f.reads.add(rel);
    const read: Read = { rel, args: [], fresh: [], kinds: [] };
    args.forEach((a, i) => {
      const col = this.column(rel, i);
      read.kinds.push(col);
      if (a.k === "wild") { read.args.push(null); return; }
      if (fresh(a, i)) { read.args.push(null); read.fresh.push(i); return; }
      const k = unify(this.expr(a, scope, f), col);
      this.checks.push({ f, k, ok: (x) => x === "num" || x === "bool" || x === "str" || x === "actor", why: `reads ${rel} with a value other than a number, boolean, string or actor` });
      read.args.push(a);
    });
    return read;
  }

  /** `p(x, _)` as a test: true if a row matches. */
  private test(rel: string, args: Expr[], scope: Map<string, K>, f: FnInfo): K {
    const r = this.bound(rel, args, scope, f, (a) => { if (a.k === "var" && !scope.has(a.name)) throw new Skip(`tests ${rel} with an unbound variable`); return false; });
    this.testReads.set(args, r);
    return fixed("bool");
  }
  readonly testReads = new Map<Expr[], Read>();

  /** `rel[k] == None`. */
  private lookup(e: Extract<Expr, { k: "lookup" }>, scope: Map<string, K>, f: FnInfo) {
    const keyed = this.interp.relations.get(e.rel);
    const keys = keyed?.keys;
    if (!keyed || !keys || keys.length !== e.keys.length) throw new Skip(`looks up ${e.rel}`);
    const args: Expr[] = keyed.cols.map((_, i) => { const j = keys.indexOf(i); return j >= 0 ? e.keys[j] : { k: "wild", loc: e.loc }; });
    this.reads.set(e, this.bound(e.rel, args, scope, f, () => false));
  }

  /** `len([x for p(...)])`: how many distinct values the named variables take. */
  private count(c: Extract<Expr, { k: "comp" }>, scope: Map<string, K>, f: FnInfo) {
    const item: BodyItem | undefined = c.body.length === 1 ? this.interp.normalize(c.body[0]) : undefined;
    if (!item || item.k !== "atom" || item.prev || item.once) throw new Skip("counts something other than one relation");
    const names = new Set<string>();
    const isFresh = (a: Expr) => {
      if (a.k !== "var" || scope.has(a.name) || this.interp.globals.has(a.name)) return false;
      if (names.has(a.name)) throw new Skip("counts with a variable used twice");
      names.add(a.name);
      return true;
    };
    const r = this.bound(item.atom.rel, item.atom.args, scope, f, isFresh);
    // the head is evaluated once per answer, so it must not be able to fail
    const h = c.head;
    if (!(h.k === "num" || h.k === "bool" || (h.k === "str" && h.parts.every((p) => typeof p === "string")) || (h.k === "var" && (names.has(h.name) || scope.has(h.name))))) {
      throw new Skip("counts a list whose items are computed");
    }
    this.reads.set(c, r);
  }
}

// ---------------------------------------------------------------- code

const G_DEPTH = 0, G_FUEL = 1, G_TRAP = 2, G_FIRST_CONSTANT = 3;
/** Helpers only the module's own code calls; the others are for its host. */
const INTERNAL = new Set([
  "floor:rem", "floor:pow", "floor:text-eq", "floor:text-cmp", "floor:text-cat", "floor:text-chars", "floor:join", "floor:num-text", "floor:quote", "floor:show", "floor:display", "floor:find", "floor:eq", "floor:rank", "floor:compare", "floor:concat", "floor:slice", "floor:merge", "floor:get",
  ...Object.keys(HOF).map((n) => `floor:call-${n}`),
]);
/** The struct or array type of a kind's references. */
const HEAP: Record<Exclude<Kind, "num" | "bool" | "fn" | "any">, number> = { str: T_STR, actor: T_ACTOR, ctor: T_CTOR, list: T_LIST, rec: T_REC };

class Gen {
  readonly imports: Import[] = [];
  private importIndex = new Map<string, number>();
  readonly readImports: WasmBuild["reads"] = [];
  /** constructor name -> its tag */
  private tags: Map<string, number>;
  /** a constructor's struct type, by its number of fields (two structs of one shape are one type) */
  private shapes = new Map<number, number>();
  /** string constants: each an immutable global, made once when the module is instantiated */
  private texts = new Map<string, number>();
  /** the struct every closure's extends (after the constructors' shapes), if the code makes or calls any */
  private closure = -1;
  /** by number of parameters: the type of a closure's code, and the closure's struct type */
  private arities = new Map<number, { fn: number; clo: number }>();
  /** what each closure is, by the id it holds */
  readonly sources: ClosureSource[] = [];
  private named = new Map<string, number>();
  /** lambdas met in code: each becomes a function of its own, made by `closureFuncs` */
  private pending: { e: Extract<Expr, { k: "lambda" }>; id: number }[] = [];
  constructor(
    private inf: Inference,
    private order: string[],
    /** constants whose value is kept once worked out, each in a global */
    private kept: readonly string[],
    /** whether any compiled function uses a value other than a number or a boolean */
    readonly gc: boolean,
    /** every constructor, if `gc` */
    readonly ctors: { name: string; arity: number; fields: string[] }[],
    /** whether a lambda reads facts or the clock */
    private interp: Interp,
  ) {
    this.tags = new Map(ctors.map((c, i) => [c.name, i]));
    for (const c of ctors) if (!this.shapes.has(c.arity)) this.shapes.set(c.arity, T_FIRST_SHAPE + this.shapes.size);
    if (gc && inf.arities.size) {
      this.closure = T_FIRST_SHAPE + this.shapes.size;
      let next = this.closure + 1;
      for (const n of [...inf.arities].sort((a, b) => a - b)) { this.arities.set(n, { fn: next, clo: next + 1 }); next += 2; }
    }
  }

  /** The type of the code of a closure taking `n` arguments: its captured values, then each argument, to its result. */
  private codeType(n: number): FuncType {
    return { params: [VT.list, ...Array.from({ length: n }, () => "anyref" as const)], results: ["anyref"] };
  }

  /** Push the string constant `s`. */
  private text(c: Code, s: string) {
    let g = this.texts.get(s);
    if (g === undefined) { g = G_FIRST_CONSTANT + this.kept.length + this.texts.size; this.texts.set(s, g); }
    return c.gget(g);
  }

  constantGlobals(): Global[] { return this.kept.map(() => ({ type: "anyref", mutable: true, init: new Code().op(OP.refNull, 0x6e) })); }

  /** The globals holding string constants, in order: call it after every function is generated. */
  textGlobals(): Global[] {
    return [...this.texts.keys()].map((s) => {
      const init = new Code();
      for (let i = 0; i < s.length; i++) init.i32(s.charCodeAt(i));
      init.gc(GC.arrayNewFixed, T_STR, s.length);
      return { type: VT.str, mutable: false, init };
    });
  }

  /**
   * The struct and array types. A constructor value extends type 0, which holds its
   * tag; its fields are `anyref`: a boxed number (type 1), a string (type 2, an array of
   * UTF-16 code units), a boolean as an `i31ref`, a list (type 3, an array of `anyref`),
   * a record (type 5: its names, an array of strings (type 4), and its values, a list),
   * an actor (type 6, holding its id), another constructor, or a value of the host's.
   */
  structs(): (StructType | ArrayType | FuncTypeDef)[] {
    if (!this.gc) return [];
    // a closure: its source's id; for == and compare, its text (a name, or how a lambda is
    // written), the values it captured and its kind; what show gives; and, in the struct
    // for its number of parameters, a reference to its code
    const closures: (StructType | FuncTypeDef)[] = this.closure < 0 ? [] : [
      { fields: ["i32", VT.str, VT.str, VT.list, "i32"], final: false },
      ...[...this.arities.keys()].flatMap((n) => [
        { func: this.codeType(n) },
        { fields: ["i32" as const, VT.str, VT.str, VT.list, "i32" as const, `ref ${this.arities.get(n)!.fn}` as const], extends: this.closure, final: true },
      ]),
    ];
    return [
      { fields: ["i32"], final: false },
      { fields: ["f64"], final: true },
      { array: "i16" },
      { array: "anyref" },
      { array: `ref ${T_STR}` },
      { fields: [`ref ${T_NAMES}`, `ref ${T_LIST}`], final: true },
      { fields: [`ref ${T_STR}`], final: true },
      ...[...this.shapes.keys()].map((n) => ({ fields: ["i32" as const, ...Array.from({ length: n }, () => "anyref" as const)], extends: T_CTOR, final: true })),
      ...closures,
    ];
  }

  /**
   * Call the closure in local `f` (an `anyref`) with `n` arguments, which `args` pushes,
   * each an `anyref`: its captured values, the arguments and its code, then `call_ref`.
   * A value that isn't a closure taking `n` arguments traps.
   */
  private invoke(c: Code, f: number, n: number, args: () => void) {
    const t = this.arities.get(n)!;
    c.get(f).ref(GC.refCast, t.clo).gc(GC.structGet, t.clo, C_ENV);
    args();
    c.get(f).ref(GC.refCast, t.clo).gc(GC.structGet, t.clo, C_CODE);
    c.op(OP.callRef, ...uleb(t.fn));
  }

  /**
   * Push the closure of the named function or builtin `name`: no captured values, and a
   * function that unboxes the arguments and calls it (or, for a builtin, does what it does).
   */
  private namedValue(c: Code, name: string) {
    let id = this.named.get(name);
    const decl = this.inf.fns.get(name)?.decl;
    if (id === undefined) {
      id = this.sources.length;
      this.sources.push(decl
        ? { name, builtin: false, params: decl.params, captured: [], make: () => this.interp.globals.get(name) as Closure }
        : { name, builtin: true, params: [], captured: [], make: () => this.interp.globals.get(name) as Builtin });
      this.named.set(name, id);
    }
    c.i32(id);
    this.text(c, name);
    this.text(c, showFn(name, false));
    c.gc(GC.arrayNewFixed, T_LIST, 0);
    c.i32(decl ? NAMED : BUILTIN);
    this.refFixup(c, `floor:value ${name}`);
    c.gc(GC.structNew, this.arities.get(decl ? decl.params.length : BUILTIN_VALUES[name])!.clo);
  }

  /** A builtin's code as a value: its arguments unboxed to numbers (len's, to a string or a list), then the builtin, as calls of it compile. */
  private builtinValue(name: string): Func {
    const n = BUILTIN_VALUES[name];
    const locals: ValType[] = [];
    const local = (k: Kind) => { locals.push(VT[k]); return 1 + n + locals.length - 1; };
    const code = new Code();
    if (name === "len") {
      code.get(1).ref(GC.refTest, T_STR).begin("if", "i32").get(1).ref(GC.refCast, T_STR);
      this.callFixup(code, "floor:text-chars");
      code.op(OP.else).get(1).ref(GC.refCast, "array").gc(GC.arrayLen).op(OP.end, OP.f64ConvertI32U);
    } else {
      const scope = new Map<string, number>();
      const args: Expr[] = [];
      for (let i = 0; i < n; i++) {
        const l = local("num");
        code.get(1 + i);
        this.unbox(code, "num");
        code.set(l);
        scope.set(`#${i}`, l);
        args.push({ k: "var", name: `#${i}` } as Expr);
      }
      this.builtin(name, args, scope, code, local);
    }
    this.box(code, "num");
    return { type: this.codeType(n), locals, code, ref: true };
  }

  /**
   * The functions closures run: one per lambda, and one per named function used as a
   * value. Call it once every named function is generated; a lambda's may hold more.
   */
  closureFuncs(): { name: string; func: Func }[] {
    const out: { name: string; func: Func }[] = [];
    while (this.pending.length) {
      const { e, id } = this.pending.shift()!;
      out.push({ name: `floor:lambda ${id}`, func: this.lambda(e) });
    }
    for (const name of this.named.keys()) {
      const f = this.inf.fns.get(name);
      if (!f) { out.push({ name: `floor:value ${name}`, func: this.builtinValue(name) }); continue; }
      const code = new Code();
      f.params.forEach((k, i) => { code.get(1 + i); this.unbox(code, kindOf(k)); });
      this.callFixup(code, name);
      this.box(code, kindOf(f.result));
      out.push({ name: `floor:value ${name}`, func: { type: this.codeType(f.params.length), locals: [], code, ref: true } });
    }
    return out;
  }

  /** A lambda's function: its captured values, then its arguments, unboxed to the kinds its body uses them as. */
  private lambda(e: Extract<Expr, { k: "lambda" }>): Func {
    const lam = this.inf.lambdas.get(e)!;
    const n = e.params.length;
    const locals: ValType[] = [];
    const local = (k: Kind) => { locals.push(VT[k]); return 1 + n + locals.length - 1; };
    const code = new Code();
    this.prologue(code);
    const scope = new Map<string, number>();
    lam.captured.forEach(({ name, k }, j) => {
      const l = local(kindOf(k));
      code.get(0).i32(j).gc(GC.arrayGet, T_LIST);
      this.unbox(code, kindOf(k));
      code.set(l);
      scope.set(name, l);
    });
    e.params.forEach((p, i) => {
      const k = kindOf(lam.params[i]);
      if (VT[k] === "anyref") { scope.set(p, 1 + i); return; }
      const l = local(k);
      code.get(1 + i);
      this.unbox(code, k);
      code.set(l);
      scope.set(p, l);
    });
    this.expr(e.body, scope, code, local);
    this.box(code, kindOf(lam.result));
    this.epilogue(code);
    return { type: this.codeType(n), locals, code, ref: true };
  }

  /** Field `i` of the constructor value on the stack (`ctor` or `anyref`), as an `anyref`. */
  private field(c: Code, ctor: string, i: number) {
    const t = this.shapes.get(this.ctors[this.tags.get(ctor)!].arity)!;
    c.ref(GC.refCastNull, t);
    c.gc(GC.structGet, t, i + 1);
  }

  /** Turn the value of kind `k` on the stack into an `anyref`, for a field. A reference already is one. */
  private box(c: Code, k: Kind) {
    if (k === "num") c.gc(GC.structNew, T_NUM);
    else if (k === "bool") c.gc(GC.refI31);
  }

  /**
   * Turn the `anyref` on the stack into a value of kind `k`: a trap if it isn't one, and
   * the interpreter takes over. A function value stays an `anyref`, cast when it is called.
   */
  private unbox(c: Code, k: Kind) {
    if (k === "num") c.ref(GC.refCast, T_NUM).gc(GC.structGet, T_NUM, 0);
    else if (k === "bool") c.ref(GC.refCast, "i31").gc(GC.i31GetU);
    else if (k !== "any" && k !== "fn") c.ref(GC.refCastNull, HEAP[k]);
  }

  /** Item `i` of the list on the stack (a `list` or an `anyref`), as an `anyref`. */
  private item(c: Code, i: number) {
    c.ref(GC.refCastNull, T_LIST).i32(i).gc(GC.arrayGet, T_LIST);
  }

  /** Turn the value of kind `k` on the stack into the string interpolation shows (`display` in values.ts). */
  private display(c: Code, k: Kind) {
    if (k === "str") return;
    if (k === "num") { this.callFixup(c, "floor:num-text"); return; }
    if (k === "bool") { c.begin("if", VT.str); this.text(c, "true").op(OP.else); this.text(c, "false").op(OP.end); return; }
    this.callFixup(c, "floor:display");
  }

  /** Trap if the number on the stack isn't finite: x - x is 0 for all others. The interpreter says why. */
  private finite(c: Code, l: number) {
    c.tee(l).get(l).op(OP.f64Sub).f64(0).op(OP.f64Ne).begin("if").op(OP.unreachable, OP.end).get(l);
  }

  private callFixup(c: Code, name: string) {
    c.op(OP.call);
    this.fixups.push({ code: c, at: c.bytes.length, name });
    c.op(0, 0, 0, 0, 0);
  }

  /** `ref.func` of a defined function, patched like a call. */
  private refFixup(c: Code, name: string) {
    c.op(OP.refFunc);
    this.fixups.push({ code: c, at: c.bytes.length, name });
    c.op(0, 0, 0, 0, 0);
  }

  /**
   * Functions the module adds for values other than numbers and booleans: equality, as
   * Floor's (`key` in values.ts: inside a constructor NaN equals NaN); comparing,
   * joining and showing strings, exactly as the interpreter does; joining and slicing
   * lists; finding and merging record fields; and for the host, a way to build and read
   * each kind of value.
   */
  helpers(): { name: string; func: Func }[] {
    const out: { name: string; func: Func }[] = [{ name: "floor:rem", func: remFunc() }, { name: "floor:pow", func: powFunc() }];
    if (!this.gc) return out;
    const add = (name: string, params: ValType[], result: ValType, code: Code, locals: ValType[] = []) =>
      out.push({ name, func: { type: { params, results: [result] }, locals, code, export: name } });
    const S = VT.str, L = VT.list, R = VT.rec, A = VT.actor, N = `ref ${T_NAMES}` as const;
    const is = (c: Code, local: number, heap: number | "i31") => c.get(local).ref(GC.refTest, heap);
    const cast = (c: Code, local: number, heap: number) => c.get(local).ref(GC.refCastNull, heap);
    const len = (c: Code) => c.gc(GC.arrayLen);
    const names = (c: Code) => c.gc(GC.structGet, T_REC, 0);
    const values = (c: Code) => c.gc(GC.structGet, T_REC, 1);
    const call = (c: Code, name: string) => this.callFixup(c, name);
    /** `for (i = 0; i < len; i++) body`, where `bound` pushes len */
    const loop = (c: Code, i: number, bound: () => void, body: () => void) => {
      c.i32(0).set(i).begin("block").begin("loop");
      c.get(i); bound(); c.op(OP.i32GeU).brIf(1);
      body();
      c.get(i).i32(1).op(OP.i32Add).set(i).br(0).op(OP.end, OP.end);
    };
    /** return 0 if the condition on the stack holds */
    const no = (c: Code) => c.begin("if").i32(0).op(OP.return, OP.end);
    /** `if (cond) return value`, where `value` pushes it */
    const answer = (c: Code, value: () => void) => { c.begin("if"); value(); c.op(OP.return, OP.end); };

    // ---- strings

    // floor:text-eq(a, b): the same code units
    const teq = new Code();
    teq.get(0); len(teq); teq.get(1); len(teq); teq.op(OP.i32Ne); no(teq);
    loop(teq, 2, () => { teq.get(0); len(teq); }, () => {
      teq.get(0).get(2).gc(GC.arrayGetU, T_STR).get(1).get(2).gc(GC.arrayGetU, T_STR).op(OP.i32Ne); no(teq);
    });
    teq.i32(1);
    add("floor:text-eq", [S, S], "i32", teq, ["i32"]);

    // floor:text-cmp(a, b): -1, 0 or 1, by Unicode number: `compareTexts` in values.ts
    const cmp = new Code();
    cmp.get(0); len(cmp); cmp.get(1); len(cmp); cmp.get(0); len(cmp); cmp.get(1); len(cmp); cmp.op(OP.i32LtS, OP.select).set(3);
    loop(cmp, 2, () => cmp.get(3), () => {
      cmp.get(0).get(2).gc(GC.arrayGetU, T_STR).set(4).get(1).get(2).gc(GC.arrayGetU, T_STR).set(5);
      cmp.get(4).get(5).op(OP.i32Ne);
      // half of a character above U+FFFF is after all whole ones
      const place = (l: number) => cmp.get(l).i32(0x10000).i32(0).get(l).i32(0xf800).op(OP.i32And).i32(0xd800).op(OP.i32Eq, OP.select, OP.i32Add);
      answer(cmp, () => { cmp.i32(-1).i32(1); place(4); place(5); cmp.op(OP.i32LtU, OP.select); });
    });
    cmp.get(0); len(cmp); cmp.get(1); len(cmp); cmp.op(OP.i32GtS);
    cmp.get(0); len(cmp); cmp.get(1); len(cmp); cmp.op(OP.i32LtS, OP.i32Sub);
    add("floor:text-cmp", [S, S], "i32", cmp, ["i32", "i32", "i32", "i32"]);

    // floor:text-cat(a, b): a, then b
    const tcat = new Code();
    tcat.get(0); len(tcat); tcat.get(1); len(tcat); tcat.op(OP.i32Add).gc(GC.arrayNewDefault, T_STR).set(2);
    tcat.get(2).i32(0).get(0).i32(0).get(0); len(tcat); tcat.gc(GC.arrayCopy, T_STR, T_STR);
    tcat.get(2).get(0); len(tcat); tcat.get(1).i32(0).get(1); len(tcat); tcat.gc(GC.arrayCopy, T_STR, T_STR);
    tcat.get(2);
    add("floor:text-cat", [S, S], S, tcat, [S]);

    // floor:text-chars(s): how many characters a text has (core/text.ts). From U+0300 on, what
    // makes one is data the module doesn't have, so it traps and the interpreter counts them.
    const chars = new Code();
    loop(chars, 1, () => { chars.get(0); len(chars); }, () => {
      chars.get(0).get(1).gc(GC.arrayGetU, T_STR).i32(0x300).op(OP.i32GeU).begin("if").op(OP.unreachable, OP.end);
    });
    chars.get(0); len(chars);
    add("floor:text-chars", [S], "i32", chars, ["i32"]);

    // floor:join(parts): a list of strings, joined
    const join = new Code();
    join.i32(0).set(2);
    loop(join, 1, () => { join.get(0); len(join); }, () => {
      join.get(2).get(0).get(1).gc(GC.arrayGet, T_LIST).ref(GC.refCastNull, T_STR); len(join); join.op(OP.i32Add).set(2);
    });
    join.get(2).gc(GC.arrayNewDefault, T_STR).set(3).i32(0).set(4);
    loop(join, 1, () => { join.get(0); len(join); }, () => {
      join.get(0).get(1).gc(GC.arrayGet, T_LIST).ref(GC.refCastNull, T_STR).set(5);
      join.get(3).get(4).get(5).i32(0).get(5); len(join); join.gc(GC.arrayCopy, T_STR, T_STR);
      join.get(4).get(5); len(join); join.op(OP.i32Add).set(4);
    });
    join.get(3);
    add("floor:join", [L], S, join, ["i32", "i32", S, "i32", S]);

    // floor:num-text(x): a number as `show` in values.ts writes it. A whole number is
    // written exactly; any other is rounded to six decimals (Math.round(x * 1e6) / 1e6),
    // which is exact too, as its digits are at most 15. Past those (2^53 and up, or
    // 1e9 and up with a fraction) JavaScript's own formatting would be needed: a trap.
    const nt = new Code();
    const put = (code: () => void) => { nt.get(3).get(4).i32(1).op(OP.i32Sub).tee(4); code(); nt.gc(GC.arraySet, T_STR); };
    nt.get(0).get(0).op(OP.f64Ne); answer(nt, () => this.text(nt, "NaN"));
    nt.get(0).f64(Infinity).op(OP.f64Eq); answer(nt, () => this.text(nt, "Infinity"));
    nt.get(0).f64(-Infinity).op(OP.f64Eq); answer(nt, () => this.text(nt, "-Infinity"));
    nt.get(0).op(OP.f64Floor).get(0).op(OP.f64Eq).begin("if");
    nt.get(0).op(OP.f64Abs).f64(2 ** 53).op(OP.f64Ge).begin("if").op(OP.unreachable, OP.end);
    nt.get(0).op(OP.i64TruncF64S).set(1).i32(0).set(10);
    nt.op(OP.else);
    // Math.round, as `round` compiles (builtin below)
    nt.get(0).f64(1e6).op(OP.f64Mul).set(8);
    nt.get(8).op(OP.f64Floor).get(8).get(8).op(OP.f64Floor, OP.f64Sub).f64(0.5).op(OP.f64Ge);
    nt.begin("if", "f64").f64(1).op(OP.else).f64(0).op(OP.end, OP.f64Add).get(8).op(OP.f64Copysign).set(8);
    nt.get(8).op(OP.f64Abs).f64(1e15).op(OP.f64Ge).begin("if").op(OP.unreachable, OP.end);
    nt.get(8).op(OP.i64TruncF64S).set(1).i32(6).set(10);
    nt.op(OP.end);
    // digits, from the last: the fraction's without its trailing zeros, a point, the whole part's, a sign
    nt.get(1).i64(0).op(OP.i64LtS).set(2);
    nt.get(2).begin("if").i64(0).get(1).op(OP.i64Sub).set(1).op(OP.end);
    nt.i32(24).gc(GC.arrayNewDefault, T_STR).set(3).i32(24).set(4).i32(0).set(6);
    const digit = () => { nt.get(1).i64(10).op(OP.i64RemU, OP.i32WrapI64).set(7).get(1).i64(10).op(OP.i64DivU).set(1); };
    loop(nt, 5, () => nt.get(10), () => {
      digit();
      nt.get(6).get(7).op(OP.i32Or).begin("if").i32(1).set(6);
      put(() => nt.get(7).i32(48).op(OP.i32Add));
      nt.op(OP.end);
    });
    nt.get(6).begin("if"); put(() => nt.i32(46)); nt.op(OP.end);
    nt.begin("loop"); digit(); put(() => nt.get(7).i32(48).op(OP.i32Add)); nt.get(1).op(OP.i64Eqz, OP.i32Eqz).brIf(0).op(OP.end);
    nt.get(2).begin("if"); put(() => nt.i32(45)); nt.op(OP.end);
    nt.i32(24).get(4).op(OP.i32Sub).gc(GC.arrayNewDefault, T_STR).set(9);
    nt.get(9).i32(0).get(3).get(4).i32(24).get(4).op(OP.i32Sub).gc(GC.arrayCopy, T_STR, T_STR);
    nt.get(9);
    add("floor:num-text", ["f64"], S, nt, ["i64", "i32", S, "i32", "i32", "i32", "i32", "f64", S, "i32"]);

    // floor:quote(s): s as JSON.stringify writes it, with { escaped too
    const q = new Code();
    const qput = (code: () => void) => { q.get(1).get(2); code(); q.gc(GC.arraySet, T_STR); q.get(2).i32(1).op(OP.i32Add).set(2); };
    const qchar = (ch: string) => qput(() => q.i32(ch.charCodeAt(0)));
    const hex4 = () => {
      for (const shift of [12, 8, 4, 0]) {
        qput(() => {
          q.get(4).i32(shift).op(OP.i32ShrU).i32(15).op(OP.i32And).tee(5);
          q.i32(48).i32(87).get(5).i32(10).op(OP.i32LtU, OP.select, OP.i32Add);
        });
      }
    };
    /** `if (c == ch) { write a backslash and `esc` } else` */
    const escape = (code: number, esc: string) => { q.get(4).i32(code).op(OP.i32Eq).begin("if"); qchar("\\"); qchar(esc); q.op(OP.else); };
    q.get(0); len(q); q.i32(6).op(OP.i32Mul).i32(2).op(OP.i32Add).gc(GC.arrayNewDefault, T_STR).set(1).i32(0).set(2);
    qchar('"');
    loop(q, 3, () => { q.get(0); len(q); }, () => {
      q.get(0).get(3).gc(GC.arrayGetU, T_STR).set(4);
      let open = 0;
      for (const [code, esc] of [[0x22, '"'], [0x5c, "\\"], [0x7b, "{"], [0x08, "b"], [0x0c, "f"], [0x0a, "n"], [0x0d, "r"], [0x09, "t"]] as const) { escape(code, esc); open++; }
      // another control character, or a lone surrogate: \u and four hex digits
      q.get(4).i32(0x20).op(OP.i32LtU).begin("if"); qchar("\\"); qchar("u"); hex4(); q.op(OP.else); open++;
      // a surrogate pair stays as it is
      q.get(4).i32(0xd800).op(OP.i32Sub).i32(0x400).op(OP.i32LtU);
      q.get(3).i32(1).op(OP.i32Add).get(0); len(q); q.op(OP.i32LtU, OP.i32And);
      q.begin("if", "i32").get(0).get(3).i32(1).op(OP.i32Add).gc(GC.arrayGetU, T_STR).i32(0xdc00).op(OP.i32Sub).i32(0x400).op(OP.i32LtU).op(OP.else).i32(0).op(OP.end);
      q.begin("if"); qput(() => q.get(4)); qput(() => q.get(0).get(3).i32(1).op(OP.i32Add).gc(GC.arrayGetU, T_STR)); q.get(3).i32(1).op(OP.i32Add).set(3); q.op(OP.else); open++;
      q.get(4).i32(0xd800).op(OP.i32Sub).i32(0x800).op(OP.i32LtU).begin("if"); qchar("\\"); qchar("u"); hex4(); q.op(OP.else); open++;
      qput(() => q.get(4));
      for (let i = 0; i < open; i++) q.op(OP.end);
    });
    qchar('"');
    q.get(2).gc(GC.arrayNewDefault, T_STR).set(6).get(6).i32(0).get(1).i32(0).get(2).gc(GC.arrayCopy, T_STR, T_STR).get(6);
    add("floor:quote", [S], S, q, [S, "i32", "i32", "i32", "i32", S]);

    // floor:show(v): v as `show` in values.ts writes it; a value of the host's traps
    const sh = new Code();
    const parts = (n: () => void) => { n(); sh.gc(GC.arrayNewDefault, T_LIST).set(3); };
    const setPart = (index: () => void, value: () => void) => { sh.get(3); index(); value(); sh.gc(GC.arraySet, T_LIST); };
    const last = (close: string) => { sh.get(1).get(2).i32(1).op(OP.i32Sub).op(OP.i32Eq).begin("if", S); this.text(sh, close).op(OP.else); this.text(sh, ", ").op(OP.end); };
    is(sh, 0, T_STR); answer(sh, () => { cast(sh, 0, T_STR); call(sh, "floor:quote"); });
    is(sh, 0, T_NUM); answer(sh, () => { sh.get(0); this.unbox(sh, "num"); call(sh, "floor:num-text"); });
    is(sh, 0, "i31"); answer(sh, () => { sh.get(0); this.unbox(sh, "bool"); sh.begin("if", S); this.text(sh, "true").op(OP.else); this.text(sh, "false").op(OP.end); });
    is(sh, 0, T_ACTOR); answer(sh, () => { this.text(sh, "@"); cast(sh, 0, T_ACTOR).gc(GC.structGet, T_ACTOR, 0); call(sh, "floor:text-cat"); });
    is(sh, 0, T_CTOR).begin("if");
    this.ctors.forEach((k, id) => {
      cast(sh, 0, T_CTOR).gc(GC.structGet, T_CTOR, 0).i32(id).op(OP.i32Eq);
      answer(sh, () => {
        this.text(sh, k.name);
        if (!k.arity) return;
        this.text(sh, "(");
        for (let i = 0; i < k.arity; i++) {
          if (i) this.text(sh, ", ");
          sh.get(0); this.field(sh, k.name, i); call(sh, "floor:show");
        }
        this.text(sh, ")");
        sh.gc(GC.arrayNewFixed, T_LIST, 2 * k.arity + 2);
        call(sh, "floor:join");
      });
    });
    sh.op(OP.unreachable, OP.end);
    // a list: "[", then each item and ", " or "]"
    is(sh, 0, T_LIST).begin("if");
    cast(sh, 0, T_LIST); len(sh); sh.set(2);
    sh.get(2).op(OP.i32Eqz); answer(sh, () => this.text(sh, "[]"));
    parts(() => sh.get(2).i32(2).op(OP.i32Mul).i32(1).op(OP.i32Add));
    setPart(() => sh.i32(0), () => this.text(sh, "["));
    loop(sh, 1, () => sh.get(2), () => {
      setPart(() => sh.get(1).i32(2).op(OP.i32Mul).i32(1).op(OP.i32Add), () => { cast(sh, 0, T_LIST).get(1).gc(GC.arrayGet, T_LIST); call(sh, "floor:show"); });
      setPart(() => sh.get(1).i32(2).op(OP.i32Mul).i32(2).op(OP.i32Add), () => last("]"));
    });
    sh.get(3); call(sh, "floor:join"); sh.op(OP.return, OP.end);
    // a record: "{", then each name, ": ", its value, and ", " or "}"
    is(sh, 0, T_REC).begin("if");
    cast(sh, 0, T_REC); names(sh); len(sh); sh.set(2);
    sh.get(2).op(OP.i32Eqz); answer(sh, () => this.text(sh, "{}"));
    parts(() => sh.get(2).i32(4).op(OP.i32Mul).i32(1).op(OP.i32Add));
    setPart(() => sh.i32(0), () => this.text(sh, "{"));
    const at = (n: number) => () => sh.get(1).i32(4).op(OP.i32Mul).i32(n).op(OP.i32Add);
    loop(sh, 1, () => sh.get(2), () => {
      setPart(at(1), () => { cast(sh, 0, T_REC); names(sh); sh.get(1).gc(GC.arrayGet, T_NAMES); });
      setPart(at(2), () => this.text(sh, ": "));
      setPart(at(3), () => { cast(sh, 0, T_REC); values(sh); sh.get(1).gc(GC.arrayGet, T_LIST); call(sh, "floor:show"); });
      setPart(at(4), () => last("}"));
    });
    sh.get(3); call(sh, "floor:join"); sh.op(OP.return, OP.end);
    // a closure: its name, as the interpreter shows any function
    if (this.closure >= 0) {
      is(sh, 0, this.closure);
      answer(sh, () => cast(sh, 0, this.closure).gc(GC.structGet, this.closure, C_SHOWN));
    }
    sh.op(OP.unreachable);
    add("floor:show", ["anyref"], S, sh, ["i32", "i32", L]);

    // floor:display(v): as interpolation shows it: a string as it is, anything else as show does
    const dp = new Code();
    is(dp, 0, T_STR); answer(dp, () => cast(dp, 0, T_STR));
    dp.get(0); call(dp, "floor:show");
    add("floor:display", ["anyref"], S, dp);

    // ---- records

    // floor:find(names, name): where name is among a record's names, or -1
    const find = new Code();
    loop(find, 2, () => find.get(0).gc(GC.arrayLen), () => {
      find.get(0).get(2).gc(GC.arrayGet, T_NAMES).get(1); call(find, "floor:text-eq");
      answer(find, () => find.get(2));
    });
    find.i32(-1);
    add("floor:find", [N, S], "i32", find, ["i32"]);

    // ---- equality

    // floor:eq(a, b): both anyref. Values of different kinds are never equal; two host
    // values (functions) may be, which only the interpreter can tell.
    const eq = new Code();
    is(eq, 0, T_NUM).begin("if");
    is(eq, 1, T_NUM).op(OP.i32Eqz); no(eq);
    eq.get(0); this.unbox(eq, "num"); eq.op(OP.localTee, 2);
    eq.get(1); this.unbox(eq, "num"); eq.op(OP.localTee, 3);
    eq.op(OP.f64Eq).get(2).get(2).op(OP.f64Ne).get(3).get(3).op(OP.f64Ne).op(OP.i32And, OP.i32Or, OP.return, OP.end);
    is(eq, 0, "i31").begin("if");
    is(eq, 1, "i31").op(OP.i32Eqz); no(eq);
    eq.get(0); this.unbox(eq, "bool"); eq.get(1); this.unbox(eq, "bool"); eq.op(OP.i32Eq, OP.return, OP.end);
    is(eq, 0, T_STR).begin("if");
    is(eq, 1, T_STR).op(OP.i32Eqz); no(eq);
    cast(eq, 0, T_STR); cast(eq, 1, T_STR); call(eq, "floor:text-eq"); eq.op(OP.return, OP.end);
    is(eq, 0, T_ACTOR).begin("if");
    is(eq, 1, T_ACTOR).op(OP.i32Eqz); no(eq);
    cast(eq, 0, T_ACTOR).gc(GC.structGet, T_ACTOR, 0); cast(eq, 1, T_ACTOR).gc(GC.structGet, T_ACTOR, 0); call(eq, "floor:text-eq"); eq.op(OP.return, OP.end);
    is(eq, 0, T_CTOR).begin("if");
    is(eq, 1, T_CTOR).op(OP.i32Eqz); no(eq);
    const tag = (local: number) => { cast(eq, local, T_CTOR).gc(GC.structGet, T_CTOR, 0); };
    tag(0); tag(1);
    eq.op(OP.i32Ne); no(eq);
    this.ctors.forEach((k, id) => {
      if (!k.arity) return;
      tag(0); eq.i32(id).op(OP.i32Eq).begin("if").i32(1);
      for (let i = 0; i < k.arity; i++) {
        eq.get(0); this.field(eq, k.name, i); eq.get(1); this.field(eq, k.name, i);
        call(eq, "floor:eq");
        eq.op(OP.i32And);
      }
      eq.op(OP.return, OP.end);
    });
    eq.i32(1).op(OP.return, OP.end);
    // lists: the same length, and equal items
    is(eq, 0, T_LIST).begin("if");
    is(eq, 1, T_LIST).op(OP.i32Eqz); no(eq);
    cast(eq, 0, T_LIST); len(eq); cast(eq, 1, T_LIST); len(eq); eq.op(OP.i32Ne); no(eq);
    loop(eq, 4, () => { cast(eq, 0, T_LIST); len(eq); }, () => {
      cast(eq, 0, T_LIST).get(4).gc(GC.arrayGet, T_LIST); cast(eq, 1, T_LIST).get(4).gc(GC.arrayGet, T_LIST);
      call(eq, "floor:eq"); eq.op(OP.i32Eqz); no(eq);
    });
    eq.i32(1).op(OP.return, OP.end);
    // records: as many fields, each found in the other with an equal value
    is(eq, 0, T_REC).begin("if");
    is(eq, 1, T_REC).op(OP.i32Eqz); no(eq);
    cast(eq, 0, T_REC); names(eq); len(eq); cast(eq, 1, T_REC); names(eq); len(eq); eq.op(OP.i32Ne); no(eq);
    loop(eq, 4, () => { cast(eq, 0, T_REC); names(eq); len(eq); }, () => {
      cast(eq, 1, T_REC); names(eq); cast(eq, 0, T_REC); names(eq); eq.get(4).gc(GC.arrayGet, T_NAMES);
      call(eq, "floor:find"); eq.tee(5).i32(0).op(OP.i32LtS); no(eq);
      cast(eq, 0, T_REC); values(eq); eq.get(4).gc(GC.arrayGet, T_LIST); cast(eq, 1, T_REC); values(eq); eq.get(5).gc(GC.arrayGet, T_LIST);
      call(eq, "floor:eq"); eq.op(OP.i32Eqz); no(eq);
    });
    eq.i32(1).op(OP.return, OP.end);
    // closures: equal if they are of one kind, with the same text, and hold equal values (`key` in values.ts); a
    // value of the module's own of another kind isn't, and one of the host's may be
    if (this.closure >= 0) {
      is(eq, 0, this.closure).begin("if");
      is(eq, 1, this.closure).begin("if");
      cast(eq, 0, this.closure).gc(GC.structGet, this.closure, C_KIND); cast(eq, 1, this.closure).gc(GC.structGet, this.closure, C_KIND);
      eq.op(OP.i32Ne); no(eq);
      cast(eq, 0, this.closure).gc(GC.structGet, this.closure, C_TEXT); cast(eq, 1, this.closure).gc(GC.structGet, this.closure, C_TEXT);
      call(eq, "floor:text-eq"); eq.op(OP.i32Eqz); no(eq);
      cast(eq, 0, this.closure).gc(GC.structGet, this.closure, C_ENV); cast(eq, 1, this.closure).gc(GC.structGet, this.closure, C_ENV);
      call(eq, "floor:eq"); eq.op(OP.return, OP.end);
      for (const heap of [T_NUM, "i31", T_STR, T_ACTOR, T_CTOR, T_LIST, T_REC] as const) { is(eq, 1, heap); no(eq); }
      eq.op(OP.unreachable, OP.end);
    }
    // a is the host's: unequal to any value of the module's own but a closure, else for the interpreter
    for (const heap of [T_NUM, "i31", T_STR, T_ACTOR, T_CTOR, T_LIST, T_REC] as const) { is(eq, 1, heap); no(eq); }
    eq.op(OP.unreachable);
    add("floor:eq", ["anyref", "anyref"], "i32", eq, ["f64", "f64", "i32", "i32"]);

    // ---- order, as values.ts compare: by kind, then within a kind

    // floor:rank(v): booleans, numbers, strings, actors, constructors, lists, records, then functions (and the host's values)
    const rk = new Code();
    ([["i31", 0], [T_NUM, 1], [T_STR, 2], [T_ACTOR, 3], [T_CTOR, 4], [T_LIST, 5], [T_REC, 6]] as const).forEach(([heap, n]) => { is(rk, 0, heap); answer(rk, () => rk.i32(n)); });
    rk.i32(7);
    add("floor:rank", ["anyref"], "i32", rk);

    // floor:compare(a, b): below 0, 0 or above 0. Two records trap, as do two values of the
    // host's and actors whose names end in a number: the interpreter orders them.
    const co = new Code();
    const rank = (k: number, body: () => void) => { co.get(2).i32(k).op(OP.i32Eq).begin("if"); body(); co.op(OP.end); };
    co.get(0); call(co, "floor:rank"); co.set(2); co.get(1); call(co, "floor:rank"); co.set(3);
    co.get(2).get(3).op(OP.i32Ne); answer(co, () => co.get(2).get(3).op(OP.i32Sub));
    rank(0, () => { co.get(0); this.unbox(co, "bool"); co.get(1); this.unbox(co, "bool"); co.op(OP.i32Sub, OP.return); });
    rank(1, () => {
      // NaN first, and equal to NaN, so that the order is total
      co.get(0); this.unbox(co, "num"); co.set(4); co.get(1); this.unbox(co, "num"); co.set(5);
      co.get(4).get(5).op(OP.f64Lt); answer(co, () => co.i32(-1));
      co.get(4).get(5).op(OP.f64Gt); answer(co, () => co.i32(1));
      co.get(4).get(5).op(OP.f64Eq); answer(co, () => co.i32(0));
      co.get(4).get(4).op(OP.f64Ne); answer(co, () => co.i32(0).i32(-1).get(5).get(5).op(OP.f64Ne, OP.select));
      co.i32(1).op(OP.return);
    });
    rank(2, () => { cast(co, 0, T_STR); cast(co, 1, T_STR); call(co, "floor:text-cmp"); co.op(OP.return); });
    rank(3, () => {
      for (const l of [0, 1]) {
        const name = () => cast(co, l, T_ACTOR).gc(GC.structGet, T_ACTOR, 0);
        name(); name(); len(co); co.i32(1).op(OP.i32Sub).gc(GC.arrayGetU, T_STR).i32(48).op(OP.i32Sub).i32(10).op(OP.i32LtU).begin("if").op(OP.unreachable, OP.end);
      }
      cast(co, 0, T_ACTOR).gc(GC.structGet, T_ACTOR, 0); cast(co, 1, T_ACTOR).gc(GC.structGet, T_ACTOR, 0); call(co, "floor:text-cmp"); co.op(OP.return);
    });
    rank(4, () => {
      // tags are numbered in the order of the constructors
      const tagOf = (l: number) => cast(co, l, T_CTOR).gc(GC.structGet, T_CTOR, 0);
      tagOf(0); tagOf(1); co.op(OP.i32Ne); answer(co, () => { co.i32(-1).i32(1); tagOf(0); tagOf(1); co.op(OP.i32LtU, OP.select); });
      this.ctors.forEach((k, id) => {
        if (!k.arity) return;
        tagOf(0); co.i32(id).op(OP.i32Eq).begin("if");
        for (let i = 0; i < k.arity; i++) {
          co.get(0); this.field(co, k.name, i); co.get(1); this.field(co, k.name, i); call(co, "floor:compare");
          co.tee(8); answer(co, () => co.get(8));
        }
        co.op(OP.end);
      });
      co.i32(0).op(OP.return);
    });
    rank(5, () => {
      // item by item, then the shorter first
      const n = (l: number) => { cast(co, l, T_LIST); len(co); };
      n(0); n(1); n(0); n(1); co.op(OP.i32LtU, OP.select).set(7);
      loop(co, 6, () => co.get(7), () => {
        cast(co, 0, T_LIST).get(6).gc(GC.arrayGet, T_LIST); cast(co, 1, T_LIST).get(6).gc(GC.arrayGet, T_LIST); call(co, "floor:compare");
        co.tee(8); answer(co, () => co.get(8));
      });
      n(0); n(1); co.op(OP.i32Sub, OP.return);
    });
    if (this.closure >= 0) {
      // two closures: by kind, then text, then the values they hold
      const both = (field: number) => { for (const l of [0, 1]) cast(co, l, this.closure).gc(GC.structGet, this.closure, field); };
      is(co, 0, this.closure); is(co, 1, this.closure); co.op(OP.i32And);
      answer(co, () => {
        both(C_KIND); co.op(OP.i32Sub); co.tee(8); answer(co, () => co.get(8));
        both(C_TEXT); call(co, "floor:text-cmp"); co.tee(8); answer(co, () => co.get(8));
        both(C_ENV); call(co, "floor:compare");
      });
    }
    co.op(OP.unreachable);
    add("floor:compare", ["anyref", "anyref"], "i32", co, ["i32", "i32", "f64", "f64", "i32", "i32", "i32"]);

    // ---- lists

    // floor:concat(a, b): a list of a's items, then b's
    const cat = new Code();
    cat.get(0).gc(GC.arrayLen).get(1).gc(GC.arrayLen).op(OP.i32Add).gc(GC.arrayNewDefault, T_LIST).set(2);
    cat.get(2).i32(0).get(0).i32(0).get(0).gc(GC.arrayLen).gc(GC.arrayCopy, T_LIST, T_LIST);
    cat.get(2).get(0).gc(GC.arrayLen).get(1).i32(0).get(1).gc(GC.arrayLen).gc(GC.arrayCopy, T_LIST, T_LIST);
    cat.get(2);
    add("floor:concat", [L, L], L, cat, [L]);

    // floor:slice(a, from): a's items from `from` on (the rest of a list pattern, so from <= len)
    const slice = new Code();
    slice.get(0).gc(GC.arrayLen).get(1).op(OP.i32Sub).gc(GC.arrayNewDefault, T_LIST).set(2);
    slice.get(2).i32(0).get(0).get(1).get(0).gc(GC.arrayLen).get(1).op(OP.i32Sub).gc(GC.arrayCopy, T_LIST, T_LIST);
    slice.get(2);
    add("floor:slice", [L, "i32"], L, slice, [L]);

    // ---- functions that take a function, as builtins.ts: each calls it on the items in order
    const each = (c: Code, i: number, xs: number, body: () => void) => loop(c, i, () => { c.get(xs); len(c); }, body);
    /** call the function in local f with item i of list xs; leave whether it said true */
    const holds = (c: Code, f: number, xs: number, i: number) => { this.invoke(c, f, 1, () => c.get(xs).get(i).gc(GC.arrayGet, T_LIST)); this.unbox(c, "bool"); };
    if (this.arities.has(1)) {
      const mp = new Code();
      mp.get(0); len(mp); mp.gc(GC.arrayNewDefault, T_LIST).set(3);
      each(mp, 2, 0, () => { mp.get(3).get(2); this.invoke(mp, 1, 1, () => mp.get(0).get(2).gc(GC.arrayGet, T_LIST)); mp.gc(GC.arraySet, T_LIST); });
      mp.get(3);
      add("floor:call-map", [L, "anyref"], L, mp, ["i32", L]);

      const fl = new Code();
      fl.get(0); len(fl); fl.gc(GC.arrayNewDefault, T_LIST).set(3);
      each(fl, 2, 0, () => {
        holds(fl, 1, 0, 2);
        fl.begin("if").get(3).get(4).get(0).get(2).gc(GC.arrayGet, T_LIST).gc(GC.arraySet, T_LIST).get(4).i32(1).op(OP.i32Add).set(4).op(OP.end);
      });
      fl.get(4).gc(GC.arrayNewDefault, T_LIST).set(5).get(5).i32(0).get(3).i32(0).get(4).gc(GC.arrayCopy, T_LIST, T_LIST).get(5);
      add("floor:call-filter", [L, "anyref"], L, fl, ["i32", L, "i32", L]);

      const ct = new Code();
      each(ct, 2, 0, () => { holds(ct, 1, 0, 2); ct.begin("if").get(3).i32(1).op(OP.i32Add).set(3).op(OP.end); });
      ct.get(3).op(OP.f64ConvertI32U);
      add("floor:call-count", [L, "anyref"], "f64", ct, ["i32", "i32"]);

      const an = new Code();
      each(an, 2, 0, () => { holds(an, 1, 0, 2); answer(an, () => an.i32(1)); });
      an.i32(0);
      add("floor:call-any", [L, "anyref"], "i32", an, ["i32"]);

      const al = new Code();
      each(al, 2, 0, () => { holds(al, 1, 0, 2); al.op(OP.i32Eqz); no(al); });
      al.i32(1);
      add("floor:call-all", [L, "anyref"], "i32", al, ["i32"]);

      // find: Some(the first item it holds for), or None
      const fd = new Code();
      each(fd, 2, 0, () => { holds(fd, 1, 0, 2); answer(fd, () => fd.i32(this.tags.get("Some")!).get(0).get(2).gc(GC.arrayGet, T_LIST).gc(GC.structNew, this.shapes.get(1)!)); });
      fd.i32(this.tags.get("None")!).gc(GC.structNew, this.shapes.get(0)!);
      add("floor:call-find", [L, "anyref"], "ctor", fd, ["i32"]);

      // sortBy: each item's key, in order, then a stable merge sort by key (JavaScript's
      // sort is stable too, so with the same order both give the same list)
      const sb = new Code();
      const N = 2, K = 3, V = 4, K2 = 5, V2 = 6, W = 7, LO = 8, MID = 9, HI = 10, I = 11, J = 12, KK = 13, TMP = 14;
      const at = (arr: number, i: number) => sb.get(arr).get(i).gc(GC.arrayGet, T_LIST);
      const put = (arr: number, i: number, value: () => void) => { sb.get(arr).get(i); value(); sb.gc(GC.arraySet, T_LIST); };
      const inc = (l: number) => sb.get(l).i32(1).op(OP.i32Add).set(l);
      /** l = min(sum of what `push` pushes, n) */
      const minN = (l: number, push: () => void) => { push(); sb.tee(l).get(N).get(l).get(N).op(OP.i32LtU, OP.select).set(l); };
      sb.get(0); len(sb); sb.set(N);
      for (const l of [K, V, K2, V2]) sb.get(N).gc(GC.arrayNewDefault, T_LIST).set(l);
      loop(sb, I, () => sb.get(N), () => {
        put(V, I, () => at(0, I));
        put(K, I, () => this.invoke(sb, 1, 1, () => at(0, I)));
      });
      sb.i32(1).set(W);
      sb.begin("block").begin("loop");
      sb.get(W).get(N).op(OP.i32GeU).brIf(1);
      sb.i32(0).set(LO);
      sb.begin("block").begin("loop");
      sb.get(LO).get(N).op(OP.i32GeU).brIf(1);
      minN(MID, () => sb.get(LO).get(W).op(OP.i32Add));
      minN(HI, () => sb.get(LO).get(W).get(W).op(OP.i32Add, OP.i32Add));
      sb.get(LO).set(I).get(MID).set(J).get(LO).set(KK);
      sb.begin("block").begin("loop");
      sb.get(KK).get(HI).op(OP.i32GeU).brIf(1);
      // the right one, only if it is smaller: equal keys keep their order
      sb.get(J).get(HI).op(OP.i32LtU).begin("if", "i32");
      sb.get(I).get(MID).op(OP.i32GeU).begin("if", "i32").i32(1).op(OP.else);
      at(K, J); at(K, I); call(sb, "floor:compare"); sb.i32(0).op(OP.i32LtS, OP.end);
      sb.op(OP.else).i32(0).op(OP.end);
      sb.begin("if");
      put(K2, KK, () => at(K, J)); put(V2, KK, () => at(V, J)); inc(J);
      sb.op(OP.else);
      put(K2, KK, () => at(K, I)); put(V2, KK, () => at(V, I)); inc(I);
      sb.op(OP.end);
      inc(KK);
      sb.br(0).op(OP.end, OP.end);
      sb.get(LO).get(W).get(W).op(OP.i32Add, OP.i32Add).set(LO);
      sb.br(0).op(OP.end, OP.end);
      sb.get(K).set(TMP).get(K2).set(K).get(TMP).set(K2);
      sb.get(V).set(TMP).get(V2).set(V).get(TMP).set(V2);
      sb.get(W).get(W).op(OP.i32Add).set(W);
      sb.br(0).op(OP.end, OP.end);
      sb.get(V);
      add("floor:call-sortBy", [L, "anyref"], L, sb, ["i32", L, L, L, L, "i32", "i32", "i32", "i32", "i32", "i32", "i32", L]);
    }
    if (this.arities.has(2)) {
      // fold(xs, init, f): f(f(init, x0), x1)...
      const fo = new Code();
      each(fo, 3, 0, () => { this.invoke(fo, 2, 2, () => fo.get(1).get(0).get(3).gc(GC.arrayGet, T_LIST)); fo.set(1); });
      fo.get(1);
      add("floor:call-fold", [L, "anyref", "anyref"], "anyref", fo, ["i32"]);
    }

    // floor:merge(base, add): base's fields in their order, with add's values for the
    // names add has, then add's other fields, as `{...base, add}` in the interpreter
    const m = new Code();
    const addName = () => { m.get(1); names(m); m.get(3).gc(GC.arrayGet, T_NAMES); };
    const addValue = () => { m.get(1); values(m); m.get(3).gc(GC.arrayGet, T_LIST); };
    const findInBase = () => { m.get(0); names(m); addName(); call(m, "floor:find"); };
    m.get(0); names(m); len(m); m.set(2); // 2: how many fields the result has
    loop(m, 3, () => { m.get(1); names(m); len(m); }, () => {
      findInBase(); m.i32(0).op(OP.i32LtS).begin("if").get(2).i32(1).op(OP.i32Add).set(2).op(OP.end);
    });
    m.get(2).gc(GC.arrayNewDefault, T_NAMES).set(5).get(2).gc(GC.arrayNewDefault, T_LIST).set(6);
    m.get(5).i32(0).get(0); names(m); m.i32(0).get(0); names(m); len(m); m.gc(GC.arrayCopy, T_NAMES, T_NAMES);
    m.get(6).i32(0).get(0); values(m); m.i32(0).get(0); values(m); len(m); m.gc(GC.arrayCopy, T_LIST, T_LIST);
    m.get(0); names(m); len(m); m.set(7); // 7: where the next new field goes
    loop(m, 3, () => { m.get(1); names(m); len(m); }, () => {
      findInBase(); m.tee(4).i32(0).op(OP.i32LtS).begin("if");
      m.get(5).get(7); addName(); m.gc(GC.arraySet, T_NAMES);
      m.get(6).get(7); addValue(); m.gc(GC.arraySet, T_LIST);
      m.get(7).i32(1).op(OP.i32Add).set(7);
      m.op(OP.else).get(6).get(4); addValue(); m.gc(GC.arraySet, T_LIST).op(OP.end);
    });
    m.get(5).get(6).gc(GC.structNew, T_REC);
    add("floor:merge", [R, R], R, m, ["i32", "i32", "i32", N, L, "i32"]);

    // floor:get(value, name): a record's field, or a constructor's; a trap if it has none
    const get = new Code();
    is(get, 0, T_REC).begin("if");
    cast(get, 0, T_REC); names(get); get.get(1);
    call(get, "floor:find"); get.tee(2).i32(0).op(OP.i32LtS).begin("if").op(OP.unreachable, OP.end);
    cast(get, 0, T_REC); values(get); get.get(2).gc(GC.arrayGet, T_LIST).op(OP.return, OP.end);
    is(get, 0, T_CTOR).begin("if");
    this.ctors.forEach((k, id) => {
      if (!k.arity) return;
      cast(get, 0, T_CTOR).gc(GC.structGet, T_CTOR, 0).i32(id).op(OP.i32Eq).begin("if");
      k.fields.forEach((field, i) => {
        get.get(1); this.text(get, field); call(get, "floor:text-eq");
        answer(get, () => { get.get(0); this.field(get, k.name, i); });
      });
      get.op(OP.end);
    });
    get.op(OP.end, OP.unreachable);
    add("floor:get", ["anyref", S], "anyref", get, ["i32"]);

    // ---- for the host: box, kind, unbox, build and read
    const fn = (name: string, params: ValType[], result: ValType, body: (c: Code) => void) => { const c = new Code(); body(c); add(name, params, result, c); };
    fn("floor:num", ["f64"], "anyref", (c) => c.get(0).gc(GC.structNew, T_NUM));
    fn("floor:bool", ["i32"], "anyref", (c) => c.get(0).gc(GC.refI31));
    fn("floor:host", ["externref"], "anyref", (c) => c.get(0).gc(GC.anyConvertExtern));
    fn("floor:kind", ["anyref"], "i32", (c) => {
      ([[T_NUM, 0], [T_STR, 1], ["i31", 2], [T_CTOR, 3], [T_LIST, 5], [T_REC, 6], [T_ACTOR, 7]] as const).forEach(([heap, n]) => { is(c, 0, heap); answer(c, () => c.i32(n)); });
      if (this.closure >= 0) { is(c, 0, this.closure); answer(c, () => c.i32(8)); }
      c.i32(4);
    });
    fn("floor:num-of", ["anyref"], "f64", (c) => { c.get(0); this.unbox(c, "num"); });
    fn("floor:bool-of", ["anyref"], "i32", (c) => { c.get(0); this.unbox(c, "bool"); });
    fn("floor:host-of", ["anyref"], "externref", (c) => c.get(0).gc(GC.externConvertAny));
    fn("floor:ctor-of", ["anyref"], "ctor", (c) => cast(c, 0, T_CTOR));
    fn("floor:tag", ["ctor"], "i32", (c) => c.get(0).gc(GC.structGet, T_CTOR, 0));
    fn("floor:text-of", ["anyref"], S, (c) => cast(c, 0, T_STR));
    fn("floor:text-new", ["i32"], S, (c) => c.get(0).gc(GC.arrayNewDefault, T_STR));
    fn("floor:text-set", [S, "i32", "i32"], S, (c) => c.get(0).get(1).get(2).gc(GC.arraySet, T_STR).get(0));
    fn("floor:text-len", [S], "i32", (c) => c.get(0).gc(GC.arrayLen));
    fn("floor:text-at", [S, "i32"], "i32", (c) => c.get(0).get(1).gc(GC.arrayGetU, T_STR));
    fn("floor:actor-of", ["anyref"], A, (c) => cast(c, 0, T_ACTOR));
    fn("floor:actor", [S], A, (c) => c.get(0).gc(GC.structNew, T_ACTOR));
    fn("floor:actor-id", [A], S, (c) => c.get(0).gc(GC.structGet, T_ACTOR, 0));
    fn("floor:list-of", ["anyref"], L, (c) => cast(c, 0, T_LIST));
    fn("floor:list-new", ["i32"], L, (c) => c.get(0).gc(GC.arrayNewDefault, T_LIST));
    fn("floor:list-set", [L, "i32", "anyref"], L, (c) => c.get(0).get(1).get(2).gc(GC.arraySet, T_LIST).get(0));
    fn("floor:list-len", [L], "i32", (c) => c.get(0).gc(GC.arrayLen));
    fn("floor:list-get", [L, "i32"], "anyref", (c) => c.get(0).get(1).gc(GC.arrayGet, T_LIST));
    fn("floor:rec-of", ["anyref"], R, (c) => cast(c, 0, T_REC));
    fn("floor:rec-new", ["i32"], R, (c) => c.get(0).gc(GC.arrayNewDefault, T_NAMES).get(0).gc(GC.arrayNewDefault, T_LIST).gc(GC.structNew, T_REC));
    fn("floor:rec-set", [R, "i32", S, "anyref"], R, (c) => {
      c.get(0); names(c); c.get(1).get(2).gc(GC.arraySet, T_NAMES);
      c.get(0); values(c); c.get(1).get(3).gc(GC.arraySet, T_LIST).get(0);
    });
    fn("floor:rec-len", [R], "i32", (c) => { c.get(0); names(c); len(c); });
    fn("floor:rec-name", [R, "i32"], S, (c) => { c.get(0); names(c); c.get(1).gc(GC.arrayGet, T_NAMES); });
    fn("floor:rec-value", [R, "i32"], "anyref", (c) => { c.get(0); values(c); c.get(1).gc(GC.arrayGet, T_LIST); });
    this.ctors.forEach((k, id) => {
      fn(`floor:new ${k.name}`, Array.from({ length: k.arity }, () => "anyref" as const), "ctor", (c) => {
        c.i32(id);
        for (let i = 0; i < k.arity; i++) c.get(i);
        c.gc(GC.structNew, this.shapes.get(k.arity)!);
      });
    });
    for (const [n, t] of this.shapes) {
      for (let i = 0; i < n; i++) fn(`floor:field ${n} ${i}`, ["ctor"], "anyref", (c) => c.get(0).ref(GC.refCastNull, t).gc(GC.structGet, t, i + 1));
    }
    // a closure: where it comes from and what it captured, so the interpreter can run it
    // too; a way to call it; and the closure of each named function used as a value
    if (this.closure >= 0) {
      fn("floor:closure-src", ["anyref"], "i32", (c) => cast(c, 0, this.closure).gc(GC.structGet, this.closure, C_SRC));
      fn("floor:closure-env", ["anyref"], L, (c) => cast(c, 0, this.closure).gc(GC.structGet, this.closure, C_ENV));
      for (const n of this.arities.keys()) {
        fn(`floor:apply ${n}`, ["anyref", ...Array.from({ length: n }, () => "anyref" as const)], "anyref", (c) => this.invoke(c, 0, n, () => { for (let i = 1; i <= n; i++) c.get(i); }));
      }
      for (const name of this.named.keys()) fn(`floor:fn-value ${name}`, [], "anyref", (c) => this.namedValue(c, name));
    }
    return out;
  }

  private imp(module: string, field: string, type: FuncType): number {
    const k = `${module} ${field}`;
    let i = this.importIndex.get(k);
    if (i === undefined) { i = this.imports.length; this.imports.push({ module, field, type }); this.importIndex.set(k, i); }
    return i;
  }

  /** Imports are numbered first, so every defined function's index is known only at the end. */
  private fixups: { code: Code; at: number; name: string }[] = [];

  fn(f: FnInfo): Func {
    const locals: ValType[] = [];
    const params = f.params.map(kindOf);
    const local = (k: Kind) => { locals.push(VT[k]); return params.length + locals.length - 1; };
    const code = new Code();
    const result = kindOf(f.result);
    if (f.decl.constant) {
      // a constant isn't a call: it is worked out once, and whoever needs it first isn't charged
      const at = this.kept.indexOf(f.decl.name);
      if (at < 0) this.expr(f.decl.body, new Map(), code, local);
      else {
        const fuel = (locals.push("i64"), locals.length - 1);
        code.gget(G_FIRST_CONSTANT + at).op(OP.refIsNull).begin("if").gget(G_FUEL).set(fuel).i64(STEP_LIMIT).gset(G_FUEL);
        this.expr(f.decl.body, new Map(), code, local);
        this.box(code, result);
        code.gset(G_FIRST_CONSTANT + at).get(fuel).gset(G_FUEL).op(OP.end).gget(G_FIRST_CONSTANT + at);
        this.unbox(code, result);
      }
    } else {
      this.prologue(code);
      const scope = new Map(f.decl.params.map((p, i) => [p, i] as const));
      this.expr(f.decl.body, scope, code, local, true);
      this.epilogue(code);
    }
    return { type: { params: params.map((k) => VT[k]), results: [VT[result]] }, locals, code, export: f.decl.name };
  }

  /** The interpreter's depth limit, then one unit of fuel: every function a call runs, named or a lambda, starts so. */
  private prologue(code: Code) {
    code.gget(G_DEPTH).i32(MAX_CALLS).op(OP.i32GeS).begin("if").op(OP.unreachable, OP.end);
    code.gget(G_DEPTH).i32(1).op(OP.i32Add).gset(G_DEPTH);
    code.gget(G_FUEL).i64(1).op(OP.i64Sub).gset(G_FUEL);
    code.gget(G_FUEL).i64(0).op(OP.i64LtS).begin("if").i32(1).gset(G_TRAP).op(OP.unreachable, OP.end);
  }
  private epilogue(code: Code) { code.gget(G_DEPTH).i32(1).op(OP.i32Sub).gset(G_DEPTH); }

  /**
   * The helpers a module needs: those its functions call, and those its host needs to
   * pass in and read back the kinds of value that cross (`crossing`), with what they call.
   */
  prune(helpers: { name: string; func: Func }[], defined: Func[], crossing: Set<Kind>) {
    const calls = new Map<Code, string[]>();
    for (const f of this.fixups) calls.set(f.code, [...(calls.get(f.code) ?? []), f.name]);
    const byName = new Map(helpers.map((h) => [h.name, h]));
    const keep = new Set<string>();
    const visit = (name: string) => {
      if (keep.has(name)) return;
      keep.add(name);
      const h = byName.get(name);
      if (h) for (const n of calls.get(h.func.code) ?? []) visit(n);
    };
    for (const f of defined) for (const n of calls.get(f.code) ?? []) visit(n);
    // a value that can hold anything needs every way to build and read one
    const anything = ["any", "ctor", "list", "rec", "fn"].some((k) => crossing.has(k as Kind));
    const text = crossing.has("str") || crossing.has("actor");
    for (const h of helpers) {
      const host = !INTERNAL.has(h.name);
      if (host && (anything || (text && h.name.startsWith("floor:text-")) || (crossing.has("actor") && h.name.startsWith("floor:actor")))) visit(h.name);
    }
    return helpers.filter((h) => keep.has(h.name));
  }

  /** Point calls to defined functions past the imports. */
  finish(funcs: Func[]) {
    const kept = new Set(funcs.map((f) => f.code));
    for (const { code, at, name } of this.fixups) {
      if (!kept.has(code)) continue;
      const idx = this.imports.length + this.order.indexOf(name);
      // calls were written with a fixed-width (5 byte) index, so patching keeps offsets
      const b = padded(idx);
      code.bytes.splice(at, 5, ...b);
    }
    return funcs;
  }

  private kind(e: Expr): Kind { return kindOf(this.inf.kinds.get(e)!); }

  /** With `tail`, `e` is where a function ends: a call of a named function there takes its place, as in the interpreter. */
  private expr(e: Expr, scope: Map<string, number>, c: Code, local: (k: Kind) => number, tail = false): void {
    const go = (x: Expr, s = scope, last = false) => this.expr(x, s, c, local, last);
    switch (e.k) {
      case "num": c.f64(e.v); return;
      case "bool": c.i32(e.v ? 1 : 0); return;
      case "str": {
        if (e.parts.every((p) => typeof p === "string")) { this.text(c, e.parts.join("")); return; }
        // "a {x} b": each part shown, then joined
        for (const p of e.parts) {
          if (typeof p === "string") this.text(c, p);
          else { go(p); this.display(c, this.kind(p)); }
        }
        c.gc(GC.arrayNewFixed, T_LIST, e.parts.length);
        this.callFixup(c, "floor:join");
        return;
      }
      case "ref": this.text(c, e.name).gc(GC.structNew, T_ACTOR); return;
      case "var": {
        const l = scope.get(e.name);
        if (l !== undefined) c.get(l);
        else this.namedValue(c, e.name);
        return;
      }
      case "lambda": {
        // a closure: its id, its name, the values it captures, boxed, and its code
        const lam = this.inf.lambdas.get(e)!;
        const id = this.sources.length;
        const held = lam.captured.map((x) => x.name), name = this.interp.lambdaNames.get(e);
        this.sources.push({ name: name ?? "lambda", builtin: false, params: e.params, captured: held, make: (env) => this.interp.lambda(e, env) });
        this.pending.push({ e, id });
        c.i32(id);
        this.text(c, name ?? lambdaText(this.interp.lambdaSource(e).text, held));
        this.text(c, showFn(name ?? "lambda", name === undefined));
        for (const { name, k } of lam.captured) { c.get(scope.get(name)!); this.box(c, kindOf(k)); }
        c.gc(GC.arrayNewFixed, T_LIST, lam.captured.length);
        c.i32(name === undefined ? LAMBDA : NAMED);
        this.refFixup(c, `floor:lambda ${id}`);
        c.gc(GC.structNew, this.arities.get(e.params.length)!.clo);
        return;
      }
      case "now": c.call(this.imp("floor:time", "now", { params: [], results: ["f64"] })); return;
      case "unary":
        go(e.e);
        c.op(e.op === "-" ? OP.f64Neg : OP.i32Eqz);
        return;
      case "binary": {
        const op = e.op;
        if (op === "and" || op === "or") {
          go(e.l);
          c.begin("if", "i32");
          if (op === "and") { go(e.r, scope, tail); c.op(OP.else).i32(0); } else { c.i32(1).op(OP.else); go(e.r, scope, tail); }
          c.op(OP.end);
          return;
        }
        if (op === "==") {
          const look = this.inf.reads.get(e.l) ?? this.inf.reads.get(e.r);
          if (look && (e.l.k === "lookup" || e.r.k === "lookup")) {
            // rel[k] == None: no row has the key (more than one is an error: let the interpreter say so)
            const n = local("num");
            this.read(look, scope, c, local);
            c.tee(n).f64(1).op(OP.f64Gt).begin("if").op(OP.unreachable, OP.end);
            c.get(n).f64(0).op(OP.f64Eq);
            return;
          }
          go(e.l); go(e.r);
          const k = this.kind(e.l);
          if (k === "num") c.op(OP.f64Eq);
          else if (k === "bool") c.op(OP.i32Eq);
          else this.callFixup(c, "floor:eq");
          return;
        }
        if (op === "<" || op === ">") {
          go(e.l); go(e.r);
          if (this.kind(e.l) === "str") { this.callFixup(c, "floor:text-cmp"); c.i32(0); }
          if (this.kind(e.l) !== "num") { c.op(op === "<" ? OP.i32LtS : OP.i32GtS); return; }
          // Floor orders numbers totally, NaN first (values.ts compare), so that
          // `a <= b` and `not (a > b)` agree: a < b is (a < b) or (a is NaN and b isn't)
          const a = local("num"), b = local("num");
          c.set(b).set(a);
          const [lo, hi] = op === "<" ? [a, b] : [b, a];
          c.get(lo).get(hi).op(OP.f64Lt);
          c.get(lo).get(lo).op(OP.f64Ne).get(hi).get(hi).op(OP.f64Eq).op(OP.i32And);
          c.op(OP.i32Or);
          return;
        }
        if (op === "+" && this.kind(e) === "str") {
          // a string and anything: both shown, as the interpreter's `display`
          go(e.l); this.display(c, this.kind(e.l)); go(e.r); this.display(c, this.kind(e.r));
          this.callFixup(c, "floor:text-cat");
          return;
        }
        if (op === "+" || op === "-" || op === "*") {
          // what is too large stays so through all of these, so one look at the end is enough
          const sums = (x: Expr) => {
            if (x.k !== "binary" || (x.op !== "+" && x.op !== "-" && x.op !== "*")) { go(x); return; }
            sums(x.l); sums(x.r);
            c.op(x.op === "+" ? OP.f64Add : x.op === "-" ? OP.f64Sub : OP.f64Mul);
          };
          sums(e);
          this.finite(c, local("num"));
          return;
        }
        go(e.l); go(e.r);
        if (op === "++") { this.callFixup(c, this.kind(e) === "str" ? "floor:text-cat" : "floor:concat"); return; }
        if (op === "/" || op === "%") {
          const b = local("num");
          c.tee(b).f64(0).op(OP.f64Eq).begin("if").op(OP.unreachable, OP.end).get(b);
          if (op === "/") { c.op(OP.f64Div); this.finite(c, b); }
          else this.callFixup(c, "floor:rem");
          return;
        }
        throw new Error(`no code for ${op}`);
      }
      case "if":
        go(e.cond);
        c.begin("if", VT[this.kind(e)]);
        go(e.t, scope, tail);
        c.op(OP.else);
        go(e.e, scope, tail);
        c.op(OP.end);
        return;
      case "let": {
        go(e.value);
        if (e.pat.k !== "var") { c.op(OP.drop); go(e.body, scope, tail); return; }
        const l = local(this.kind(e.value));
        c.set(l);
        go(e.body, new Map(scope).set(e.pat.name, l), tail);
        return;
      }
      case "match": {
        const s = local(this.kind(e.e));
        go(e.e);
        c.set(s);
        c.begin("block", VT[this.kind(e)]);
        for (const arm of e.arms) {
          const p = arm.pat;
          const inner = new Map(scope);
          let depth = 0;
          const value = () => c.get(s);
          if (p.k !== "var" && p.k !== "wild") {
            this.test(p, value, false, c);
            c.begin("if");
            depth++;
          }
          this.bind(p, value, false, inner, c, local);
          if (arm.guard) { go(arm.guard, inner); c.begin("if"); depth++; }
          go(arm.body, inner, tail);
          c.br(depth);
          for (let i = 0; i < depth; i++) c.op(OP.end);
        }
        c.op(OP.unreachable, OP.end); // no arm fits: the interpreter reports it
        return;
      }
      case "call": {
        if (e.fn.k !== "var" || scope.has(e.fn.name)) {
          // a function value: its arguments boxed, its result unboxed to what the code uses it as
          const f = local("any");
          go(e.fn);
          c.set(f);
          this.invoke(c, f, e.args.length, () => e.args.forEach((a) => { go(a); this.box(c, this.kind(a)); }));
          this.unbox(c, this.kind(e));
          return;
        }
        const name = e.fn.name;
        if (name === "%noclause") { c.op(OP.unreachable); return; } // retry in the interpreter for the diagnostic
        if (this.order.includes(name)) {
          e.args.forEach((a) => go(a));
          if (tail) this.epilogue(c);
          c.op(tail ? OP.returnCall : OP.call);
          this.fixups.push({ code: c, at: c.bytes.length, name });
          c.op(0, 0, 0, 0, 0);
          return;
        }
        const read = this.inf.testReads.get(e.args);
        if (read) { this.read(read, scope, c, local); c.f64(0).op(OP.f64Gt); return; }
        if (HOF[name] === e.args.length) {
          e.args.forEach((a, i) => { go(a); if (name === "fold" && i === 1) this.box(c, this.kind(a)); });
          this.callFixup(c, `floor:call-${name}`);
          if (name === "fold") this.unbox(c, this.kind(e));
          return;
        }
        this.builtin(name, e.args, scope, c, local);
        return;
      }
      case "qcall": case "ctor": {
        const read = this.inf.testReads.get(e.args);
        if (read) { this.read(read, scope, c, local); c.f64(0).op(OP.f64Gt); return; }
        const id = this.tags.get((e as Extract<Expr, { k: "ctor" }>).name)!;
        c.i32(id);
        e.args.forEach((a) => { go(a); this.box(c, this.kind(a)); });
        c.gc(GC.structNew, this.shapes.get(e.args.length)!);
        return;
      }
      case "list":
        e.items.forEach((a) => { go(a); this.box(c, this.kind(a)); });
        c.gc(GC.arrayNewFixed, T_LIST, e.items.length);
        if (e.rest) { go(e.rest); this.callFixup(c, "floor:concat"); }
        return;
      case "record": {
        // as the interpreter: the spread first, then each field; a name given twice keeps its last value
        let base = -1;
        if (e.spread) { go(e.spread); base = local("rec"); c.set(base); }
        const last = new Map<string, number>();
        for (const x of e.fields) {
          go(x.value);
          this.box(c, this.kind(x.value));
          const l = local("any");
          c.set(l);
          last.set(x.name, l);
        }
        if (base >= 0) c.get(base);
        for (const n of last.keys()) this.text(c, n);
        c.gc(GC.arrayNewFixed, T_NAMES, last.size);
        for (const l of last.values()) c.get(l);
        c.gc(GC.arrayNewFixed, T_LIST, last.size).gc(GC.structNew, T_REC);
        if (base >= 0) this.callFixup(c, "floor:merge");
        return;
      }
      case "field":
        go(e.obj);
        this.text(c, e.name);
        this.callFixup(c, "floor:get");
        this.unbox(c, this.kind(e));
        return;
      default:
        throw new Error(`can't compile ${e.k}`); // inference rejected it already
    }
  }

  /**
   * Leave 1 on the stack if the value `value` pushes matches pattern `p`, else 0. A
   * field (`boxed`) is an `anyref` that may hold any kind of value, so it is tested
   * before it is cast.
   */
  private test(p: Expr, value: () => void, boxed: boolean, c: Code) {
    const literal = (k: Kind, heap: number | "i31", compare: () => void) => {
      if (!boxed) { value(); compare(); return; }
      value(); c.ref(GC.refTest, heap);
      c.begin("if", "i32"); value(); this.unbox(c, k); compare(); c.op(OP.else).i32(0).op(OP.end);
    };
    switch (p.k) {
      case "wild": case "var": c.i32(1); return;
      case "num": literal("num", T_NUM, () => c.f64(p.v).op(OP.f64Eq)); return;
      case "unary": literal("num", T_NUM, () => c.f64(-(p.e as Extract<Expr, { k: "num" }>).v).op(OP.f64Eq)); return;
      case "bool": literal("bool", "i31", () => c.i32(p.v ? 1 : 0).op(OP.i32Eq)); return;
      case "str": literal("str", T_STR, () => { this.text(c, (p.parts[0] as string | undefined) ?? ""); this.callFixup(c, "floor:text-eq"); }); return;
      case "ref": literal("actor", T_ACTOR, () => { c.gc(GC.structGet, T_ACTOR, 0); this.text(c, p.name); this.callFixup(c, "floor:text-eq"); }); return;
      case "ctor": {
        literal("ctor", T_CTOR, () => c.gc(GC.structGet, T_CTOR, 0).i32(this.tags.get(p.name)!).op(OP.i32Eq));
        // then each field, only if everything before it matched
        p.args.forEach((a, i) => {
          if (a.k === "wild" || a.k === "var") return;
          c.begin("if", "i32");
          this.test(a, () => { value(); this.field(c, p.name, i); }, true, c);
          c.op(OP.else).i32(0).op(OP.end);
        });
        return;
      }
      case "list": {
        const n = p.items.length;
        literal("list", T_LIST, () => c.gc(GC.arrayLen).i32(n).op(p.rest ? OP.i32GeU : OP.i32Eq));
        p.items.forEach((a, i) => {
          if (a.k === "wild" || a.k === "var") return;
          c.begin("if", "i32");
          this.test(a, () => { value(); this.item(c, i); }, true, c);
          c.op(OP.else).i32(0).op(OP.end);
        });
        return;
      }
    }
    throw new Error(`can't compile the pattern ${p.k}`); // inference rejected it already
  }

  /** Put the variables of a pattern that matched into locals, unboxing fields to the kinds the code uses them as. */
  private bind(p: Expr, value: () => void, boxed: boolean, inner: Map<string, number>, c: Code, local: (k: Kind) => number) {
    if (p.k === "var") {
      const k = kindOf(this.inf.kinds.get(p)!);
      const l = local(k);
      value();
      if (boxed) this.unbox(c, k);
      c.set(l);
      inner.set(p.name, l);
    } else if (p.k === "ctor") {
      p.args.forEach((a, i) => this.bind(a, () => { value(); this.field(c, p.name, i); }, true, inner, c, local));
    } else if (p.k === "list") {
      p.items.forEach((a, i) => this.bind(a, () => { value(); this.item(c, i); }, true, inner, c, local));
      if (p.rest?.k === "var") {
        const l = local("list");
        value();
        c.ref(GC.refCastNull, T_LIST).i32(p.items.length);
        this.callFixup(c, "floor:slice");
        c.set(l);
        inner.set(p.rest.name, l);
      }
    }
  }

  private builtin(name: string, args: Expr[], scope: Map<string, number>, c: Code, local: (k: Kind) => number) {
    const go = (x: Expr) => this.expr(x, scope, c, local);
    switch (name) {
      case "abs": go(args[0]); c.op(OP.f64Abs); return;
      case "floor": go(args[0]); c.op(OP.f64Floor); return;
      case "ceil": go(args[0]); c.op(OP.f64Ceil); return;
      case "sqrt": go(args[0]); c.op(OP.f64Sqrt); this.finite(c, local("num")); return;
      case "round": {
        // Math.round: halves round up, and the result keeps x's sign (-0.4 gives -0)
        const x = local("num"), r = local("num");
        go(args[0]);
        c.tee(x).op(OP.f64Floor).set(r);
        c.get(x).get(r).op(OP.f64Sub).f64(0.5).op(OP.f64Ge);
        c.begin("if", "f64").get(r).f64(1).op(OP.f64Add, OP.else).get(r).op(OP.end);
        c.get(x).op(0xa6); // f64.copysign
        return;
      }
      case "pow":
        go(args[0]); go(args[1]);
        this.callFixup(c, "floor:pow");
        this.finite(c, local("num"));
        return;
      case "div": {
        // as core/divide.ts, where the steps are explained
        const a = local("num"), b = local("num"), r = local("num");
        go(args[0]); c.set(a); go(args[1]);
        c.tee(b).f64(0).op(OP.f64Eq).begin("if").op(OP.unreachable, OP.end);
        c.get(a).get(b); this.callFixup(c, "floor:rem"); c.set(r);
        c.get(a).get(r).op(OP.f64Sub).get(b).op(OP.f64Div, OP.f64Nearest).f64(0).op(OP.f64Add);
        this.finite(c, r);
        return;
      }
      case "clamp": {
        // Math.min(hi, Math.max(lo, x)), as builtins.ts
        const x = local("num"), lo = local("num"), hi = local("num");
        go(args[0]); c.set(x); go(args[1]); c.set(lo); go(args[2]); c.set(hi);
        c.get(hi).get(lo).get(x).op(OP.f64Max, OP.f64Min);
        return;
      }
      case "min": case "max": {
        // values.ts compare: NaN is the smallest number; the first of equals wins
        const best = local("num"), next = local("num");
        go(args[0]);
        c.set(best);
        for (const a of args.slice(1)) {
          go(a);
          c.set(next);
          c.get(next).get(best);
          const [lo, hi] = name === "min" ? [next, best] : [best, next];
          c.get(lo).get(hi).op(OP.f64Lt);
          c.get(lo).get(lo).op(OP.f64Ne).get(hi).get(hi).op(OP.f64Eq).op(OP.i32And, OP.i32Or);
          c.op(0x1b); // select: next if it is better
          c.set(best);
        }
        c.get(best);
        return;
      }
      case "len": {
        const read = this.inf.reads.get(args[0]);
        if (!read) {
          go(args[0]);
          if (this.kind(args[0]) === "str") this.callFixup(c, "floor:text-chars"); else c.gc(GC.arrayLen);
          c.op(OP.f64ConvertI32U);
          return;
        }
        this.read(read, scope, c, local);
        if (!read.fresh.length) c.f64(0).op(OP.f64Gt, OP.f64ConvertI32S); // no named variables: one answer, or none
        return;
      }
    }
    throw new Error(`no code for ${name}`);
  }

  /** Call `floor:reads`: (bound columns, counted columns, then one f64 per column) -> rows or distinct answers. */
  private read(r: Read, scope: Map<string, number>, c: Code, local: (k: Kind) => number) {
    const kinds = r.args.map((a) => (a ? this.kind(a) : null));
    const field = `count ${r.rel}(${kinds.map((k) => k ?? "_").join(",")})`;
    // each bound column as what it is; an unbound one is a placeholder
    const idx = this.imp("floor:reads", field, { params: ["i32", "i32", ...kinds.map((k) => (k ? VT[k] : "f64"))], results: ["f64"] });
    if (!this.readImports.some((x) => x.field === field)) this.readImports.push({ field, rel: r.rel, kinds });
    let bound = 0, counted = 0;
    r.args.forEach((a, i) => { if (a) bound |= 1 << i; });
    for (const i of r.fresh) counted |= 1 << i;
    c.i32(bound).i32(counted);
    for (const a of r.args) {
      if (!a) c.f64(0);
      else this.expr(a, scope, c, local);
    }
    c.call(idx);
  }
}

/** A u32 LEB128 padded to five bytes, so it can be patched in place. */
function padded(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < 5; i++) {
    const b = n & 0x7f;
    n >>>= 7;
    out.push(i < 4 ? b | 0x80 : b);
  }
  return out;
}

// ---------------------------------------------------------------- compile

/** Compile every function of a program that can be compiled. Nothing is run. */
export function compileFunctions(prog: CompiledProgram): WasmBuild {
  const decls = prog.ast.decls.filter((d): d is Extract<Decl, { k: "fn" }> => d.k === "fn");
  const skipped = new Map<string, string>();
  const declared = new Set(prog.types.map((t) => t.name));
  const classes = new Set(prog.actors.keys());
  let fns = new Map<string, FnInfo>();
  let inf: Inference;
  // Unification is global (calls connect functions), so when one function can't be
  // compiled, start again without it until every remaining function compiles.
  for (;;) {
    fns = new Map();
    for (const d of decls) {
      if (skipped.has(d.name)) continue;
      const info: FnInfo = { decl: d, params: d.params.map(() => new K()), result: new K(), calls: new Set(), effects: new Set(), reads: new Set() };
      fns.set(d.name, info);
    }
    inf = new Inference(prog, fns);
    let failed = false;
    for (const f of fns.values()) {
      try {
        f.decl.params.forEach((_, i) => {
          const k = kindOfAnnotation(f.decl.types?.[i], declared, classes);
          if (k === null) throw new Skip(`takes ${f.decl.params[i]} of a type other than Number, Bool, String, an actor class, a list, a record or a declared type`);
          if (k) unify(f.params[i], fixed(k));
        });
        const r = kindOfAnnotation(f.decl.ret, declared, classes);
        if (r === null) throw new Skip("returns a type other than Number, Bool, String, an actor class, a list, a record or a declared type");
        if (r) unify(f.result, fixed(r));
        inf.fn(f);
      } catch (e) {
        if (!(e instanceof Skip)) throw e;
        skipped.set(f.decl.name, e.message);
        failed = true;
        break;
      }
    }
    if (failed) continue;
    // what needed every kind to be known: a function that compares values it can't see, say
    const bad = inf.validate();
    if (!bad) break;
    skipped.set(bad.f.decl.name, bad.why);
  }

  // effects and reads through calls
  const reach = (name: string, seen = new Set<string>()): FnInfo[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    const f = fns.get(name)!;
    return [f, ...[...f.calls].flatMap((g) => reach(g, seen))];
  };
  const order = [...fns.keys()];
  // constructors: every one in the program gets a struct, if any compiled code uses one
  const gc = (k: K) => !PLAIN.has(kindOf(k));
  const plain = (e: Expr) => e.k === "num" || e.k === "bool" || (e.k === "str" && e.parts.every((p) => typeof p === "string"));
  const kept = [...fns.values()].filter((f) => f.decl.constant && !plain(f.decl.body)).map((f) => f.decl.name);
  const usesCtors = kept.length > 0 || [...fns.values()].some((f) => [...f.params, f.result].some(gc)) || [...inf!.kinds.values()].some(gc);
  // in the order values.ts compare gives them, so that comparing two tags compares the constructors
  const places = prog.interp.ctorPlaces;
  const ctors = usesCtors ? [...prog.interp.ctors].sort(([a], [b]) => compare(new Ctor(a, [], places.get(a)), new Ctor(b, [], places.get(b)))).map(([name, fields]) => ({ name, arity: fields.length, fields, place: places.get(name) })) : [];
  const gen = new Gen(inf!, order, kept, usesCtors, ctors, prog.interp);
  const named = order.map((n) => gen.fn(fns.get(n)!));
  const closures = gen.closureFuncs();
  order.push(...closures.map((h) => h.name));
  const defined = [...named, ...closures.map((h) => h.func)];
  const crossing = new Set<Kind>([...fns.values()].flatMap((f) => [...f.params, f.result].map(kindOf)));
  for (const r of gen.readImports) for (const k of r.kinds) if (k) crossing.add(k);
  const helpers = gen.prune(gen.helpers(), defined, crossing);
  order.push(...helpers.map((h) => h.name));
  const funcs = gen.finish([...defined, ...helpers.map((h) => h.func)]);
  const globals: Global[] = [
    { type: "i32", mutable: true, init: 0, export: "floor:depth" },
    { type: "i64", mutable: true, init: 0, export: "floor:fuel" },
    { type: "i32", mutable: true, init: 0, export: "floor:trap" },
    ...gen.constantGlobals(),
    ...gen.textGlobals(),
    { type: "i32", mutable: false, init: ABI_VERSION, export: "floor:abi" },
  ];
  const bytes = assemble(gen.imports, globals, funcs, gen.structs());
  return {
    bytes,
    fns: order.filter((n) => fns.has(n)).map((n) => {
      const all = reach(n);
      const f = fns.get(n)!;
      return {
        name: n,
        params: f.params.map(kindOf),
        result: kindOf(f.result),
        effects: (["reads", "time"] as const).filter((e) => all.some((g) => g.effects.has(e))),
        reads: [...new Set(all.flatMap((g) => [...g.reads]))].sort(),
      };
    }),
    skipped,
    imports: gen.imports.map(({ module, field }) => ({ module, field })),
    reads: gen.readImports,
    ctors,
    closures: gen.sources,
  };
}

// ---------------------------------------------------------------- run

/**
 * What a module expects of its host, exported as the global `floor:abi`: its imports, how
 * values are passed in and read back, and the globals to set before a call. It goes up
 * when a host written for the last one would no longer work.
 */
export const ABI_VERSION = 1;

/** Thrown by an import that can't answer (no facts or clock in this context): the interpreter takes over. */
class Fallback extends Error {}

export interface WasmOptions {
  /** How many calls one call from the interpreter may make before it is stopped. Default: no practical limit. */
  fuel?: number;
}

/**
 * A compiled module, instantiated with imports that answer from the caller's facts
 * and clock. `install` makes the interpreter call it for the functions it holds.
 */
export class WasmFunctions {
  readonly build: WasmBuild;
  readonly instance: WebAssembly.Instance;
  /** how many calls ran in WebAssembly, and how many went back to the interpreter */
  readonly stats = { calls: 0, fallbacks: 0 };
  private ctx: Ctx = {};
  private byName: Map<string, WasmFn>;
  private fuel: bigint;
  private layouts: Map<string, { name: string; arity: number }>;
  /** actors by id, so that an actor that comes back is the object that went in */
  private actors = new Map<string, Ref>();
  /** closures the module made, as the interpreter's, both ways: one comes back as the object that went out */
  private closures = new WeakMap<object, Closure | Builtin>();
  private wasmClosures = new WeakMap<Closure | Builtin, unknown>();
  /** the interpreter these functions are installed in */
  private interp?: Interp;

  constructor(build: WasmBuild, opts: WasmOptions = {}) {
    this.build = build;
    this.fuel = BigInt(opts.fuel ?? Number.MAX_SAFE_INTEGER);
    this.byName = new Map(build.fns.map((f) => [f.name, f]));
    this.layouts = new Map(build.ctors.map((c) => [c.name, c]));
    const reads: Record<string, (bound: number, counted: number, ...args: unknown[]) => number> = {};
    for (const r of build.reads) reads[r.field] = (bound, counted, ...args) => this.count(r.rel, r.kinds, bound, counted, args);
    this.instance = new WebAssembly.Instance(new WebAssembly.Module(build.bytes as BufferSource), {
      "floor:time": { now: () => { if (this.ctx.now === undefined) throw new Fallback(); return this.ctx.now; } },
      "floor:reads": reads,
    });
  }

  private count(rel: string, kinds: (Kind | null)[], bound: number, counted: number, args: unknown[]): number {
    const set = this.ctx.db?.get(rel);
    if (!set) throw new Fallback();
    const cols: number[] = [], vals: Value[] = [];
    kinds.forEach((k, i) => { if (bound & (1 << i)) { cols.push(i); vals.push(this.decode(args[i], k!)); } });
    const rows = set.lookup(cols, vals);
    if (!counted) return rows.length;
    const proj = kinds.map((_, i) => i).filter((i) => counted & (1 << i));
    return new Set(rows.map((t) => tupleKey(proj.map((i) => t[i])))).size;
  }

  private get exports() { return this.instance.exports as Record<string, (...a: unknown[]) => unknown>; }

  /** A string, made in the module code unit by code unit. */
  private text(s: string): unknown {
    const ex = this.exports, t = ex["floor:text-new"](s.length);
    for (let i = 0; i < s.length; i++) ex["floor:text-set"](t, i, s.charCodeAt(i));
    return t;
  }
  private string(t: unknown): string {
    const ex = this.exports, n = ex["floor:text-len"](t) as number, units: number[] = [];
    for (let i = 0; i < n; i++) units.push(ex["floor:text-at"](t, i) as number);
    return String.fromCharCode(...units);
  }

  /** A WebAssembly value as a Floor value: a constructor is read field by field. */
  private decode(x: unknown, k: Kind): Value {
    const ex = this.exports;
    switch (k) {
      case "num": return x as number;
      case "bool": return x !== 0;
      case "str": return this.string(x);
      case "actor": {
        const id = this.string(ex["floor:actor-id"](x));
        let a = this.actors.get(id);
        if (!a) this.actors.set(id, (a = new Ref(id)));
        return a;
      }
      case "ctor": {
        const c = this.build.ctors[ex["floor:tag"](x) as number];
        return new Ctor(c.name, Array.from({ length: c.arity }, (_, i) => this.decode(ex[`floor:field ${c.arity} ${i}`](x), "any")), c.place);
      }
      case "list": return Array.from({ length: ex["floor:list-len"](x) as number }, (_, i) => this.decode(ex["floor:list-get"](x, i), "any"));
      case "rec": {
        const fields: Record<string, Value> = {};
        for (let i = 0, n = ex["floor:rec-len"](x) as number; i < n; i++) {
          fields[this.string(ex["floor:rec-name"](x, i))] = this.decode(ex["floor:rec-value"](x, i), "any");
        }
        return new Rec(fields);
      }
      case "fn": case "any":
        switch (ex["floor:kind"](x) as number) {
          case 0: return ex["floor:num-of"](x) as number;
          case 1: return this.decode(ex["floor:text-of"](x), "str");
          case 2: return ex["floor:bool-of"](x) !== 0;
          case 3: return this.decode(ex["floor:ctor-of"](x), "ctor");
          case 5: return this.decode(ex["floor:list-of"](x), "list");
          case 6: return this.decode(ex["floor:rec-of"](x), "rec");
          case 7: return this.decode(ex["floor:actor-of"](x), "actor");
          case 8: return this.closure(x as object);
          default: return ex["floor:host-of"](x) as Value; // the host's own value, as it went in
        }
    }
  }

  /**
   * A closure the module made, as the interpreter's: a named function or a builtin is the
   * program's own; a lambda is a new Closure of its source and the values it captured,
   * which the interpreter runs here (through `floor:apply`) when it calls it.
   */
  private closure(x: object): Closure | Builtin {
    const known = this.closures.get(x);
    if (known) return known;
    const ex = this.exports;
    const src = this.build.closures[ex["floor:closure-src"](x) as number];
    const env = ex["floor:closure-env"](x);
    const v = src.make(new Env(new Map(src.captured.map((n, i) => [n, this.decode(ex["floor:list-get"](env, i), "any")] as const))));
    if (v instanceof Closure && v !== this.interp?.globals.get(src.name)) this.interp?.native.set(v, (args, ctx, depth) => this.apply(x, args, ctx, depth));
    this.closures.set(x, v);
    this.wasmClosures.set(v, x);
    return v;
  }

  /** A closure as the module's, if it can be one: one the module made, or a compiled function used as a value. */
  private closureOf(v: Value): unknown {
    if (!(v instanceof Closure || v instanceof Builtin)) return undefined;
    const known = this.wasmClosures.get(v);
    if (known !== undefined) return known;
    const make = this.exports[`floor:fn-value ${v.name}`];
    const own = v instanceof Builtin ? (this.interp?.globals ?? BUILTINS).get(v.name) : this.interp?.globals.get(v.name);
    if (!make || own !== v) return undefined;
    const x = make();
    this.closures.set(x as object, v);
    this.wasmClosures.set(v, x);
    return x;
  }

  /** A Floor value as a WebAssembly one, or undefined if it isn't of kind `k`. */
  private encode(v: Value, k: Kind): unknown {
    switch (k) {
      case "num": return typeof v === "number" ? v : undefined;
      case "bool": return typeof v === "boolean" ? (v ? 1 : 0) : undefined;
      case "str": return typeof v === "string" ? this.text(v) : undefined;
      case "actor":
        if (!(v instanceof Ref)) return undefined;
        if (!this.actors.has(v.id)) this.actors.set(v.id, v);
        return this.exports["floor:actor"](this.text(v.id));
      case "ctor": {
        const c = v instanceof Ctor ? this.layouts.get(v.name) : undefined;
        if (!c || c.arity !== (v as Ctor).args.length) return undefined;
        return this.exports[`floor:new ${c.name}`](...(v as Ctor).args.map((a) => this.encode(a, "any")));
      }
      case "list": {
        if (!Array.isArray(v)) return undefined;
        const ex = this.exports, l = ex["floor:list-new"](v.length);
        v.forEach((x, i) => ex["floor:list-set"](l, i, this.encode(x, "any")));
        return l;
      }
      case "rec": {
        if (!(v instanceof Rec)) return undefined;
        const ex = this.exports, names = Object.keys(v.fields), r = ex["floor:rec-new"](names.length);
        names.forEach((n, i) => ex["floor:rec-set"](r, i, this.text(n), this.encode(v.fields[n], "any")));
        return r;
      }
      case "fn": return this.closureOf(v);
      case "any": {
        const ex = this.exports;
        const f = this.closureOf(v);
        if (f !== undefined) return f;
        if (typeof v === "number") return ex["floor:num"](v);
        if (typeof v === "boolean") return ex["floor:bool"](v ? 1 : 0);
        if (typeof v === "string") return this.encode(v, "str");
        if (v instanceof Ref) return this.encode(v, "actor");
        if (v instanceof Ctor && this.layouts.has(v.name)) return this.encode(v, "ctor");
        if (Array.isArray(v)) return this.encode(v, "list");
        if (v instanceof Rec) return this.encode(v, "rec");
        return ex["floor:host"](v); // a function of the host's: held, never opened or called
      }
    }
  }

  /**
   * Call a compiled function with the caller's facts and clock, as the interpreter
   * would. Undefined means "not here": the arguments aren't of the kinds it was compiled
   * for, or it hit an error that the interpreter should report.
   */
  call(name: string, args: readonly Value[], ctx: Ctx, depth = 0): Value | undefined {
    const f = this.byName.get(name);
    if (!f) return undefined;
    const raw: unknown[] = [];
    for (let i = 0; i < args.length; i++) {
      const x = this.encode(args[i], f.params[i]);
      if (x === undefined) return undefined;
      raw.push(x);
    }
    return this.run(name, raw, f.result, ctx, depth);
  }

  /** Call a closure the module made, for the interpreter: as `call`, with every value an `anyref`. */
  private apply(x: unknown, args: readonly Value[], ctx: Ctx, depth: number): Value | undefined {
    if (!this.exports[`floor:apply ${args.length}`]) return undefined;
    return this.run(`floor:apply ${args.length}`, [x, ...args.map((a) => this.encode(a, "any"))], "any", ctx, depth, "a lambda");
  }

  private run(name: string, raw: unknown[], result: Kind, ctx: Ctx, depth: number, label = name): Value | undefined {
    const g = this.instance.exports as Record<string, WebAssembly.Global & ((...a: unknown[]) => unknown)>;
    // a call the interpreter makes may take what is left of its limit on calls, and is charged for what it took
    const interp = this.interp, steps = interp?.steps ?? 0;
    const left = BigInt(Math.max(0, Math.min((interp?.stepLimit ?? Infinity) - steps, Number.MAX_SAFE_INTEGER)));
    const fuel = left < this.fuel ? left : this.fuel;
    // one call can need another before it is done: a fact it reads may have to be worked out
    const before = [g["floor:depth"].value, g["floor:fuel"].value];
    g["floor:depth"].value = depth;
    g["floor:fuel"].value = fuel;
    g["floor:trap"].value = 0;
    const saved = this.ctx;
    this.ctx = ctx;
    try {
      const out = g[name](...raw);
      this.stats.calls++;
      if (interp) interp.steps = steps + Number(fuel - (g["floor:fuel"].value as bigint));
      return this.decode(out, result);
    } catch (e) {
      if (g["floor:trap"].value === 1) {
        if (interp && left <= this.fuel) throw interp.tooLong();
        throw new FloorError(`${label} ran out of fuel: it made more than ${this.fuel} calls, the limit its host set`);
      }
      if (e instanceof Fallback || e instanceof WebAssembly.RuntimeError || e instanceof RangeError) {
        this.stats.fallbacks++;
        return undefined;
      }
      throw e;
    } finally {
      this.ctx = saved;
      [g["floor:depth"].value, g["floor:fuel"].value] = before;
      g["floor:trap"].value = 0;
    }
  }

  /** Make the interpreter run these functions here, wherever they are called from. */
  install(interp: Interp): this {
    this.interp = interp;
    for (const f of this.build.fns) {
      const c = interp.globals.get(f.name);
      if (c instanceof Closure) interp.native.set(c, (args, ctx, depth) => this.call(f.name, args, ctx, depth));
    }
    return this;
  }
}

/** Compile a program's functions to WebAssembly and make its interpreter use them. */
export function useWasm(prog: CompiledProgram, opts: WasmOptions = {}): WasmFunctions {
  return new WasmFunctions(compileFunctions(prog), opts).install(prog.interp);
}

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
// because nothing was handed to it. (`floor:math` holds deterministic helpers with no
// WebAssembly instruction, such as `%` and `pow`; they are pure, but come from the host.)
//
// What compiles: functions over numbers (f64), booleans (i32) and strings (i32 ids of
// interned strings, which only support ==): arithmetic, comparisons, if, let, match on
// literals with guards, calls to other compiled functions and to numeric builtins,
// `now`, tests of a relation (`p(x)`), `rel[k] == None`, and `len([x for p(...)])`.
// Everything else (lists, records, constructors, function values, string building)
// stays in the interpreter, and `compileFunctions` says why.
//
// A compiled function gives exactly the interpreter's answer. It runs only when its
// arguments have the kinds it was compiled for, and anything that would be an error
// (division by zero, a match with no arm, recursion too deep) traps, and the call is
// run again in the interpreter, which reports the error in its own words. The one error
// of its own is running out of fuel: a budget of calls the host sets, a resource limit
// that the interpreter doesn't have.

import type { BodyItem, Decl, Expr, TypeExpr } from "../core/model.ts";
import { FloorError } from "../core/errors.ts";
import type { CompiledProgram } from "../semantics/checker.ts";
import type { Ctx, Interp } from "../semantics/interp.ts";
import type { Ty } from "../semantics/types.ts";
import { Closure, tupleKey, type Value } from "../semantics/values.ts";
import { assemble, Code, OP, type Func, type FuncType, type Global, type Import, type ValType } from "./encode.ts";

export type Kind = "num" | "bool" | "str";
const VT: Record<Kind, ValType> = { num: "f64", bool: "i32", str: "i32" };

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
  /** interned strings: a string literal's id is its index */
  strings: string[];
  /** @internal how to answer each `floor:reads` import */
  reads: { field: string; rel: string; kinds: (Kind | null)[] }[];
}

/** Interned strings, shared by a module and its host. */
class Strings {
  readonly list: string[] = [];
  private ids = new Map<string, number>();
  id(s: string): number {
    let i = this.ids.get(s);
    if (i === undefined) { i = this.list.length; this.list.push(s); this.ids.set(s, i); }
    return i;
  }
  str(i: number): string { return this.list[i]; }
}

// ---------------------------------------------------------------- kinds

class Skip extends Error {}

/** A kind variable, solved by unification. */
class K {
  parent: K | null = null;
  kind: Kind | null = null;
  /** compared with < or >, which strings (as ids) can't do */
  ordered = false;
}
const find = (k: K): K => (k.parent ? (k.parent = find(k.parent)) : k);
function unify(a: K, b: K): K {
  a = find(a); b = find(b);
  if (a === b) return a;
  if (a.kind && b.kind && a.kind !== b.kind) throw new Skip(`mixes ${a.kind === "num" ? "numbers" : a.kind === "bool" ? "booleans" : "strings"} and ${b.kind === "num" ? "numbers" : b.kind === "bool" ? "booleans" : "strings"}`);
  b.parent = a;
  a.kind ??= b.kind;
  a.ordered ||= b.ordered;
  if (a.kind === "str" && a.ordered) throw new Skip("orders strings with < or >");
  return a;
}
const fixed = (kind: Kind) => { const k = new K(); k.kind = kind; return k; };
const kindOf = (k: K): Kind => find(k).kind ?? "num";

function kindOfTy(t: Ty | undefined): Kind | null {
  if (!t || t.any || t.fn || t.list || t.rec || t.ctors?.size || t.refs?.size) return null;
  const ks = [t.num && "num", t.bool && "bool", t.str && "str"].filter(Boolean) as Kind[];
  return ks.length === 1 ? ks[0] : null;
}
function kindOfAnnotation(t: TypeExpr | null | undefined): Kind | null | undefined {
  if (!t) return undefined;
  if (t.k === "tname" && !t.args.length) return t.name === "Number" ? "num" : t.name === "Bool" ? "bool" : t.name === "String" ? "str" : null;
  return null;
}

const NUM1 = new Set(["abs", "floor", "ceil", "sqrt", "round"]);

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

class Inference {
  readonly kinds = new Map<Expr, K>();
  readonly reads = new Map<Expr, Read>();
  constructor(private prog: CompiledProgram, private fns: Map<string, FnInfo>) {}
  private get interp(): Interp { return this.prog.interp; }

  fn(f: FnInfo) {
    const scope = new Map(f.decl.params.map((p, i) => [p, f.params[i]] as const));
    unify(f.result, this.expr(f.decl.body, scope, f));
  }

  private note(e: Expr, k: K): K { this.kinds.set(e, k); return k; }

  expr(e: Expr, scope: Map<string, K>, f: FnInfo): K {
    return this.note(e, this.infer(e, scope, f));
  }

  private infer(e: Expr, scope: Map<string, K>, f: FnInfo): K {
    const want = (x: Expr, k: Kind) => unify(this.expr(x, scope, f), fixed(k));
    switch (e.k) {
      case "num": return fixed("num");
      case "bool": return fixed("bool");
      case "str":
        if (e.parts.every((p) => typeof p === "string") && e.parts.length <= 1) return fixed("str");
        throw new Skip("builds strings");
      case "var": {
        const k = scope.get(e.name);
        if (k) return k;
        throw new Skip(this.fns.has(e.name) || this.interp.globals.has(e.name) ? "uses a function as a value" : `uses '${e.name}'`);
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
            if (k.kind === "str") throw new Skip("orders strings with < or >");
            return fixed("bool");
          }
          case "+": case "-": case "*": case "/": case "%":
            want(e.l, "num"); want(e.r, "num"); return fixed("num");
          case "++": throw new Skip("joins strings or lists");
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
          const p = arm.pat;
          if (p.k === "num" || (p.k === "unary" && p.op === "-" && p.e.k === "num")) unify(s, fixed("num"));
          else if (p.k === "bool") unify(s, fixed("bool"));
          else if (p.k === "str" && p.parts.length <= 1 && p.parts.every((x) => typeof x === "string")) unify(s, fixed("str"));
          else if (p.k === "var") inner.set(p.name, s);
          else if (p.k !== "wild") throw new Skip("matches lists, records or constructors");
          if (arm.guard) unify(this.expr(arm.guard, inner, f), fixed("bool"));
          unify(out, this.expr(arm.body, inner, f));
        }
        return out;
      }
      case "call": {
        if (e.fn.k !== "var" || scope.has(e.fn.name)) throw new Skip("calls a function value");
        const name = e.fn.name;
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
        if (NUM1.has(name) && e.args.length === 1) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if ((name === "min" || name === "max") && e.args.length >= 2) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if (name === "pow" && e.args.length === 2) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if (name === "clamp" && e.args.length === 3) { e.args.forEach((a) => want(a, "num")); return fixed("num"); }
        if (name === "len" && e.args.length === 1 && e.args[0].k === "comp") { this.count(e.args[0], scope, f); return fixed("num"); }
        throw new Skip(`calls ${name}, which has no WebAssembly version yet`);
      }
      case "qcall": return this.test(`${e.cls}.${e.name}`, e.args, scope, f);
      case "ctor":
        if (this.interp.kinds.has(e.name)) return this.test(e.name, e.args, scope, f);
        throw new Skip("uses constructors");
      case "lookup": throw new Skip("uses a lookup other than rel[k] == None");
      case "comp": throw new Skip("builds a list");
      case "list": throw new Skip("uses lists");
      case "record": case "field": throw new Skip("uses records");
      case "lambda": throw new Skip("makes a function value");
      case "ref": case "self": throw new Skip("uses actors");
      case "wild": throw new Skip("uses _ outside a pattern");
    }
  }

  /** The kind of a relation's column, as the program's types say. */
  private column(rel: string, i: number): K {
    const k = kindOfTy(this.prog.typing.rels.get(rel)?.[i]);
    return k ? fixed(k) : new K();
  }

  private bound(rel: string, args: Expr[], scope: Map<string, K>, f: FnInfo, fresh: (a: Expr, i: number) => boolean): Read {
    const arity = this.interp.relations.get(rel);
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
      unify(this.expr(a, scope, f), col);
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
    const keyed = this.interp.keyed.get(e.rel);
    if (!keyed || keyed.keys.length !== e.keys.length) throw new Skip(`looks up ${e.rel}`);
    const args: Expr[] = keyed.cols.map((_, i) => { const j = keyed.keys.indexOf(i); return j >= 0 ? e.keys[j] : { k: "wild", loc: e.loc }; });
    this.reads.set(e, this.bound(e.rel, args, scope, f, () => false));
  }

  /** `len([x for p(...)])`: how many distinct values the named variables take. */
  private count(c: Extract<Expr, { k: "comp" }>, scope: Map<string, K>, f: FnInfo) {
    const item: BodyItem | undefined = c.body.length === 1 ? this.interp.normalize(c.body[0]) : undefined;
    if (!item || item.k !== "atom" || item.prev || item.past || item.since) throw new Skip("counts something other than one relation");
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

const G_DEPTH = 0, G_FUEL = 1, G_TRAP = 2;
/** The interpreter's limit on nested calls (interp.ts). */
const MAX_DEPTH = 3000;

class Gen {
  readonly imports: Import[] = [];
  private importIndex = new Map<string, number>();
  readonly readImports: WasmBuild["reads"] = [];
  constructor(
    private inf: Inference,
    private order: string[],
    private strings: Strings,
  ) {}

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
    // prologue: the interpreter's depth limit, then one unit of fuel
    code.gget(G_DEPTH).i32(MAX_DEPTH).op(OP.i32GeS).begin("if").op(OP.unreachable, OP.end);
    code.gget(G_DEPTH).i32(1).op(OP.i32Add).gset(G_DEPTH);
    code.gget(G_FUEL).i64(1).op(OP.i64Sub).gset(G_FUEL);
    code.gget(G_FUEL).i64(0).op(OP.i64LtS).begin("if").i32(1).gset(G_TRAP).op(OP.unreachable, OP.end);
    const scope = new Map(f.decl.params.map((p, i) => [p, i] as const));
    this.expr(f.decl.body, scope, code, local);
    code.gget(G_DEPTH).i32(1).op(OP.i32Sub).gset(G_DEPTH);
    return { type: { params: params.map((k) => VT[k]), results: [VT[kindOf(f.result)]] }, locals, code, export: f.decl.name };
  }

  /** Point calls to defined functions past the imports. */
  finish(funcs: Func[]) {
    for (const { code, at, name } of this.fixups) {
      const idx = this.imports.length + this.order.indexOf(name);
      // calls were written with a fixed-width (5 byte) index, so patching keeps offsets
      const b = padded(idx);
      code.bytes.splice(at, 5, ...b);
    }
    return funcs;
  }

  private kind(e: Expr): Kind { return kindOf(this.inf.kinds.get(e)!); }

  private expr(e: Expr, scope: Map<string, number>, c: Code, local: (k: Kind) => number): void {
    const go = (x: Expr, s = scope) => this.expr(x, s, c, local);
    switch (e.k) {
      case "num": c.f64(e.v); return;
      case "bool": c.i32(e.v ? 1 : 0); return;
      case "str": c.i32(this.strings.id((e.parts[0] as string | undefined) ?? "")); return;
      case "var": c.get(scope.get(e.name)!); return;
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
          if (op === "and") { go(e.r); c.op(OP.else).i32(0); } else { c.i32(1).op(OP.else); go(e.r); }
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
          c.op(this.kind(e.l) === "num" ? OP.f64Eq : OP.i32Eq);
          return;
        }
        if (op === "<" || op === ">") {
          go(e.l); go(e.r);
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
        go(e.l); go(e.r);
        if (op === "/" || op === "%") {
          const b = local("num");
          c.tee(b).f64(0).op(OP.f64Eq).begin("if").op(OP.unreachable, OP.end).get(b);
          if (op === "/") c.op(OP.f64Div);
          else c.call(this.imp("floor:math", "rem", { params: ["f64", "f64"], results: ["f64"] }));
          return;
        }
        c.op(op === "+" ? OP.f64Add : op === "-" ? OP.f64Sub : OP.f64Mul);
        return;
      }
      case "if":
        go(e.cond);
        c.begin("if", VT[this.kind(e)]);
        go(e.t);
        c.op(OP.else);
        go(e.e);
        c.op(OP.end);
        return;
      case "let": {
        go(e.value);
        if (e.pat.k !== "var") { c.op(OP.drop); go(e.body); return; }
        const l = local(this.kind(e.value));
        c.set(l);
        go(e.body, new Map(scope).set(e.pat.name, l));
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
          if (p.k === "var") inner.set(p.name, s);
          else if (p.k !== "wild") {
            c.get(s);
            if (p.k === "num") c.f64(p.v).op(OP.f64Eq);
            else if (p.k === "unary" && p.e.k === "num") c.f64(-p.e.v).op(OP.f64Eq);
            else if (p.k === "bool") c.i32(p.v ? 1 : 0).op(OP.i32Eq);
            else if (p.k === "str") c.i32(this.strings.id((p.parts[0] as string | undefined) ?? "")).op(OP.i32Eq);
            c.begin("if");
            depth++;
          }
          if (arm.guard) { go(arm.guard, inner); c.begin("if"); depth++; }
          go(arm.body, inner);
          c.br(depth);
          for (let i = 0; i < depth; i++) c.op(OP.end);
        }
        c.op(OP.unreachable, OP.end); // no arm fits: the interpreter reports it
        return;
      }
      case "call": {
        const name = (e.fn as Extract<Expr, { k: "var" }>).name;
        if (this.order.includes(name)) {
          e.args.forEach((a) => go(a));
          c.op(OP.call);
          this.fixups.push({ code: c, at: c.bytes.length, name });
          c.op(0, 0, 0, 0, 0);
          return;
        }
        const read = this.inf.testReads.get(e.args);
        if (read) { this.read(read, scope, c, local); c.f64(0).op(OP.f64Gt); return; }
        this.builtin(name, e.args, scope, c, local);
        return;
      }
      case "qcall": case "ctor": {
        this.read(this.inf.testReads.get(e.args)!, scope, c, local);
        c.f64(0).op(OP.f64Gt);
        return;
      }
      default:
        throw new Error(`can't compile ${e.k}`); // inference rejected it already
    }
  }

  private builtin(name: string, args: Expr[], scope: Map<string, number>, c: Code, local: (k: Kind) => number) {
    const go = (x: Expr) => this.expr(x, scope, c, local);
    switch (name) {
      case "abs": go(args[0]); c.op(OP.f64Abs); return;
      case "floor": go(args[0]); c.op(OP.f64Floor); return;
      case "ceil": go(args[0]); c.op(OP.f64Ceil); return;
      case "sqrt": go(args[0]); c.op(OP.f64Sqrt); return;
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
        c.call(this.imp("floor:math", "pow", { params: ["f64", "f64"], results: ["f64"] }));
        return;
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
        const read = this.inf.reads.get(args[0])!;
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
    const idx = this.imp("floor:reads", field, { params: ["i32", "i32", ...r.args.map(() => "f64" as const)], results: ["f64"] });
    if (!this.readImports.some((x) => x.field === field)) this.readImports.push({ field, rel: r.rel, kinds });
    let bound = 0, counted = 0;
    r.args.forEach((a, i) => { if (a) bound |= 1 << i; });
    for (const i of r.fresh) counted |= 1 << i;
    c.i32(bound).i32(counted);
    for (const a of r.args) {
      if (!a) { c.f64(0); continue; }
      this.expr(a, scope, c, local);
      if (this.kind(a) !== "num") c.op(OP.f64ConvertI32S);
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
          const k = kindOfAnnotation(f.decl.types?.[i]);
          if (k === null) throw new Skip(`takes ${f.decl.params[i]} of a type other than Number, Bool or String`);
          if (k) unify(f.params[i], fixed(k));
        });
        const r = kindOfAnnotation(f.decl.ret);
        if (r === null) throw new Skip("returns a type other than Number, Bool or String");
        if (r) unify(f.result, fixed(r));
        inf.fn(f);
      } catch (e) {
        if (!(e instanceof Skip)) throw e;
        skipped.set(f.decl.name, e.message);
        failed = true;
        break;
      }
    }
    if (!failed) break;
  }

  // effects and reads through calls
  const reach = (name: string, seen = new Set<string>()): FnInfo[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    const f = fns.get(name)!;
    return [f, ...[...f.calls].flatMap((g) => reach(g, seen))];
  };
  const order = [...fns.keys()];
  const strings = new Strings();
  const gen = new Gen(inf!, order, strings);
  const funcs = gen.finish(order.map((n) => gen.fn(fns.get(n)!)));
  const globals: Global[] = [
    { type: "i32", mutable: true, init: 0, export: "floor:depth" },
    { type: "i64", mutable: true, init: 0, export: "floor:fuel" },
    { type: "i32", mutable: true, init: 0, export: "floor:trap" },
  ];
  const bytes = assemble(gen.imports, globals, funcs);
  return {
    bytes,
    fns: order.map((n) => {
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
    strings: strings.list,
    reads: gen.readImports,
  };
}

// ---------------------------------------------------------------- run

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
  private strings = new Strings();
  private ctx: Ctx = {};
  private byName: Map<string, WasmFn>;
  private fuel: bigint;

  constructor(build: WasmBuild, opts: WasmOptions = {}) {
    this.build = build;
    this.fuel = BigInt(opts.fuel ?? Number.MAX_SAFE_INTEGER);
    for (const s of build.strings) this.strings.id(s);
    this.byName = new Map(build.fns.map((f) => [f.name, f]));
    const reads: Record<string, (bound: number, counted: number, ...args: number[]) => number> = {};
    for (const r of build.reads) reads[r.field] = (bound, counted, ...args) => this.count(r.rel, r.kinds, bound, counted, args);
    this.instance = new WebAssembly.Instance(new WebAssembly.Module(build.bytes as BufferSource), {
      "floor:math": { rem: (a: number, b: number) => a % b, pow: Math.pow },
      "floor:time": { now: () => { if (this.ctx.now === undefined) throw new Fallback(); return this.ctx.now; } },
      "floor:reads": reads,
    });
  }

  private count(rel: string, kinds: (Kind | null)[], bound: number, counted: number, args: number[]): number {
    const set = this.ctx.db?.get(rel);
    if (!set) throw new Fallback();
    const cols: number[] = [], vals: Value[] = [];
    kinds.forEach((k, i) => { if (bound & (1 << i)) { cols.push(i); vals.push(this.decode(args[i], k!)); } });
    const rows = set.lookup(cols, vals);
    if (!counted) return rows.length;
    const proj = kinds.map((_, i) => i).filter((i) => counted & (1 << i));
    return new Set(rows.map((t) => tupleKey(proj.map((i) => t[i])))).size;
  }

  private decode(x: number, k: Kind): Value {
    return k === "num" ? x : k === "bool" ? x !== 0 : this.strings.str(x);
  }

  private encode(v: Value, k: Kind): number | undefined {
    if (k === "num") return typeof v === "number" ? v : undefined;
    if (k === "bool") return typeof v === "boolean" ? (v ? 1 : 0) : undefined;
    return typeof v === "string" ? this.strings.id(v) : undefined;
  }

  /**
   * Call a compiled function with the caller's facts and clock, as the interpreter
   * would. Undefined means "not here": the arguments aren't of the kinds it was compiled
   * for, or it hit an error that the interpreter should report.
   */
  call(name: string, args: readonly Value[], ctx: Ctx, depth = 0): Value | undefined {
    const f = this.byName.get(name);
    if (!f) return undefined;
    const raw: number[] = [];
    for (let i = 0; i < args.length; i++) {
      const x = this.encode(args[i], f.params[i]);
      if (x === undefined) return undefined;
      raw.push(x);
    }
    const g = this.instance.exports as Record<string, WebAssembly.Global & ((...a: number[]) => number)>;
    g["floor:depth"].value = depth;
    g["floor:fuel"].value = this.fuel;
    g["floor:trap"].value = 0;
    const saved = this.ctx;
    this.ctx = ctx;
    try {
      const out = g[name](...raw);
      this.stats.calls++;
      return this.decode(out, f.result);
    } catch (e) {
      if (g["floor:trap"].value === 1) throw new FloorError(`${name} ran out of fuel: it made more than ${this.fuel} calls, the limit its host set`);
      if (e instanceof Fallback || e instanceof WebAssembly.RuntimeError || e instanceof RangeError) {
        this.stats.fallbacks++;
        return undefined;
      }
      throw e;
    } finally {
      this.ctx = saved;
    }
  }

  /** Make the interpreter run these functions here, wherever they are called from. */
  install(interp: Interp): this {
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

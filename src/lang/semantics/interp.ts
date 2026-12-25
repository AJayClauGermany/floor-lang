// The interpreter: evaluates pure expressions, matches patterns, and solves query
// bodies (the shared logic core used by rules, comprehensions, for-loops, when-
// reactions, checks and watches).

import { wrongColumns } from "./owned.ts";
import { isEvent, isPattern } from "../core/rewrite.ts";
import type { EventNames } from "./events.ts";
import type { Alias } from "./aliases.ts";
import { isIn } from "../core/model.ts";
import type { Atom, BinOp, BodyItem, Expr, TypeExpr } from "../core/model.ts";
import { BUILTINS, BUILTIN_CTORS } from "./builtins.ts";
import { mod } from "../core/divide.ts";
import { finite } from "../core/finite.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { quoteWord, type Concept, type Frontend } from "../core/frontend.ts";
import type { Demand } from "./demand.ts";
import { Elimination } from "./eliminate.ts";
import { LazySet, type Tuple, type TupleSet } from "./tuples.ts";
import {
  Builtin, Closure, Ctor, Env, Rec, Ref, compare, compareLists, display, equals, isFn, key, show, typeName, type CtorPlace, type LambdaSource, type Value, ownName, unstorable } from "./values.ts";
import { Solver } from "./solve.ts";
import { RelationCatalog } from "./relations.ts";
import { RANGE, Search, type Bounds } from "./search.ts";

/** Read access to relations. Absent in pure functions. */
export interface DbView {
  get(rel: string): TupleSet | undefined;
  /** Only in a handler: a table of the actor's own, with what it did to it in this tick (drafts.ts). */
  own?(rel: string): TupleSet | undefined;
  /** Only during semi-naive rule evaluation: the newest tuples of a relation. */
  delta?(rel: string): TupleSet | undefined;
  /**
   * Three-valued evaluation (the well-founded semantics): what `not rel(...)` tests
   * against. Certain answers test against every fact that may hold; possible answers
   * against the facts that certainly hold. Without it, `not` reads `get`.
   */
  negGet?(rel: string): TupleSet | undefined;
  /** Three-valued evaluation: the view with certain and possible swapped, for the inside of comprehensions (which `forall` and `not (...)` compile to). */
  flipped?: DbView;
}

/** The facts to read `rel(args)` from. A table named inside its actor has an implied `self` as its owner (owned.ts). */
function factsOf(db: DbView, rel: string, args: readonly Expr[]): TupleSet | undefined {
  return db.own && args[0]?.k === "self" && args[0].implied ? db.own(rel) : db.get(rel);
}

export interface Ctx {
  db?: DbView;
  self?: Ref;
  now?: number;
  /** The engine's incrementally maintained aggregates: a value for this call, or undefined to evaluate it. */
  agg?: (call: Extract<Expr, { k: "call" }>, env: Env) => Value | undefined;
}

export type Step =
  | { k: "atom"; rel: string; args: Expr[]; delta: boolean; loc: Loc }
  | { k: "not"; rel: string; args: Expr[]; loc: Loc }
  /** `solve`: `pat` is an expression with unknowns, run backwards from the value of `e` (see solve.ts). */
  | { k: "bind"; pat: Expr; e: Expr; solve?: true; loc: Loc }
  /** `place`: a hidden variable for the element's position, where a list's order and repeats count (see `places`). */
  | { k: "in"; pat: Expr; e: Expr; place?: string; loc: Loc }
  | { k: "guard"; e: Expr; loc: Loc };

/** What a query's evaluation has tried so far, and may try. */
export interface Allowance {
  /** Candidates: elements and rows a query's steps have looked at, one by one. */
  tried: number;
  limit: number;
  /** It ran out: whatever asked for one more is unfinished. */
  spent?: true;
  /** For part of a larger allowance: the limit to name in an error. */
  whole?: number;
}

/** How many candidates one tick, or one query from the host, may try unless the host says otherwise. */
export const SEARCH_LIMIT = 10_000_000;

export interface Plan {
  /** With what can narrow the values they try, if anything can (search.ts). */
  steps: Step[] & { search?: Search };
  /** variables the plan binds that were not bound on entry */
  locals: string[];
}

const PURE_MSG =
  "Functions are pure, so they can't read relations. Pass the data in as an argument, or compute it with a rule.";

// ---------- static helpers over expressions ----------

export { isPattern };

export function hasWild(e: Expr): boolean {
  switch (e.k) {
    case "wild": return true;
    case "ctor": return e.args.some(hasWild);
    case "list": return e.items.some(hasWild) || (!!e.rest && hasWild(e.rest));
    default: return false;
  }
}

/** The hidden input relation that holds `rel` as it was at the end of the previous tick. */
export const prevRel = (rel: string) => `%prev.${rel}`;
/** The relation a body atom reads: `prev place(...)` reads %prev.place. */
export const itemRel = (it: { atom: Atom; prev?: true }) => (it.prev ? prevRel(it.atom.rel) : it.atom.rel);

/** Variables bound by a pattern. */
export function patVars(e: Expr, out = new Set<string>()): Set<string> {
  switch (e.k) {
    case "var": if (!e.fn) out.add(e.name); break;
    case "ctor": e.args.forEach((a) => patVars(a, out)); break;
    case "list": e.items.forEach((a) => patVars(a, out)); if (e.rest) patVars(e.rest, out); break;
  }
  return out;
}

/** Identifiers an expression refers to (minus names bound inside it by lambdas, let and match). */
export function refs(e: Expr, out = new Set<string>(), shadow: ReadonlySet<string> = new Set()): Set<string> {
  const r = (x: Expr, sh = shadow) => refs(x, out, sh);
  const plus = (names: Iterable<string>) => new Set([...shadow, ...names]);
  switch (e.k) {
    case "var": if (!shadow.has(e.name)) out.add(e.name); break;
    case "str": e.parts.forEach((p) => typeof p !== "string" && r(p)); break;
    case "ctor": e.args.forEach((a) => r(a)); break;
    case "list": e.items.forEach((a) => r(a)); if (e.rest) r(e.rest); break;
    case "record": if (e.spread) r(e.spread); e.fields.forEach((f) => r(f.value)); break;
    case "field": r(e.obj); break;
    case "call": r(e.fn); e.args.forEach((a) => r(a)); break;
    case "qcall": e.args.forEach((a) => r(a)); break;
    case "unary": r(e.e); break;
    case "binary": r(e.l); r(e.r); break;
    case "if": r(e.cond); r(e.t); r(e.e); break;
    case "let": r(e.value); r(e.body, plus(patVars(e.pat))); break;
    case "match":
      r(e.e);
      for (const a of e.arms) {
        const sh = plus(patVars(a.pat));
        if (a.guard) r(a.guard, sh);
        r(a.body, sh);
      }
      break;
    case "lambda": r(e.body, plus(e.params)); break;
    case "comp": r(e.head); e.body.forEach((it) => itemRefs(it, out, shadow)); break;
    case "lookup": e.keys.forEach((a) => r(a)); break;
  }
  return out;
}

/** An expression as text that says everything but where it is. */
function writtenAs(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(writtenAs).join(" ")}]`;
  if (!x || typeof x !== "object") return JSON.stringify(x) ?? "-";
  const { k, loc, c, ...rest } = x as Record<string, unknown>;
  return `(${k ?? ""}${Object.entries(rest).map(([n, v]) => ` ${n}:${writtenAs(v)}`).join("")})`;
}

/** Every name a query refers to. */
export function queryNames(body: BodyItem[]): Set<string> {
  const out = new Set<string>();
  for (const it of body) itemRefs(it, out, new Set());
  return out;
}

function itemRefs(it: BodyItem, out: Set<string>, shadow: ReadonlySet<string>) {
  switch (it.k) {
    case "atom": case "not": (it.atom.written ?? it.atom.args).forEach((a) => refs(a, out, shadow)); break;
    case "bind": case "in": refs(it.pat, out, shadow); refs(it.e, out, shadow); break;
    case "guard": refs(it.e, out, shadow); break;
  }
}

/**
 * The variables that a query's items bind by matching. Where one has the name of a function,
 * it is the variable that the query means, in every item: a step runs once its variables are known.
 */
export function boundBy(items: BodyItem[], out = new Set<string>()): Set<string> {
  for (const it of items) {
    if (it.k === "atom") it.atom.args.forEach((a) => isPattern(a) && patVars(a, out));
    else if (it.k === "in") { if (isPattern(it.pat)) patVars(it.pat, out); }
    else if (it.k === "bind") patVars(isPattern(it.pat) ? it.pat : isPattern(it.e) ? it.e : { k: "wild", loc: it.loc }, out);
  }
  return out;
}

/** Atoms (relation names) mentioned anywhere inside an expression. */
export function exprRelations(
  e: Expr,
  isRel: (n: string) => boolean,
  out = new Set<string>(),
  /** Functions declared `! reads`, and the relations each one reads: naming one reads them. */
  fnReads?: ReadonlyMap<string, ReadonlySet<string>>,
  /** Names that mean a variable here, also if a function has the same one. */
  shadow: ReadonlySet<string> = new Set(),
): Set<string> {
  const walk = (x: Expr, sh = shadow) => { exprRelations(x, isRel, out, fnReads, sh); };
  const all = (xs: Expr[]) => xs.forEach((x) => walk(x));
  const plus = (names: Iterable<string>) => new Set([...shadow, ...names]);
  const named = (fn: string) => { if (!shadow.has(fn)) fnReads?.get(fn)?.forEach((r) => out.add(r)); };
  switch (e.k) {
    case "var": named(e.name); break;
    case "str": e.parts.forEach((p) => typeof p !== "string" && walk(p)); break;
    case "ctor": if (isRel(e.name)) out.add(e.name); all(e.args); break;
    case "list": all(e.items); if (e.rest) walk(e.rest); break;
    case "record": if (e.spread) walk(e.spread); e.fields.forEach((f) => walk(f.value)); break;
    case "field": walk(e.obj); break;
    case "call": if (e.fn.k === "var" && isRel(e.fn.name)) out.add(e.fn.name); walk(e.fn); all(e.args); break;
    case "qcall": out.add(`${e.cls}.${e.name}`); all(e.args); break;
    case "unary": walk(e.e); break;
    case "binary": walk(e.l); walk(e.r); break;
    case "if": walk(e.cond); walk(e.t); walk(e.e); break;
    case "let": walk(e.value); walk(e.body, plus(patVars(e.pat))); break;
    case "match":
      walk(e.e);
      for (const a of e.arms) {
        const sh = plus(patVars(a.pat));
        if (a.guard) walk(a.guard, sh);
        walk(a.body, sh);
      }
      break;
    case "lambda": walk(e.body, plus(e.params)); break;
    case "lookup":
      if (isRel(e.rel)) out.add(e.rel);
      else fnReads?.get(e.rel)?.forEach((r) => out.add(r));
      all(e.keys); break;
    case "comp": {
      const sh = plus(boundBy(e.body));
      walk(e.head, sh);
      for (const it of e.body) {
        if (it.k === "atom" || it.k === "not") {
          if (isRel(itemRel(it))) out.add(itemRel(it));
          else named(it.atom.rel); // a function used as a relation: points(letter, n)
          it.atom.args.forEach((a) => walk(a, sh));
        } else if (it.k === "guard") walk(it.e, sh);
        else if (it.k !== "forall") { walk(it.pat, sh); walk(it.e, sh); }
      }
      break;
    }
  }
  return out;
}

// ---------- the interpreter ----------

/** The most function calls that can be waiting for each other. The compiled module counts the same (wasm). */
export const MAX_CALLS = 3000;

/** How many calls one call may make in all, unless the host says otherwise. */
export const STEP_LIMIT = 10_000_000;

/** What `eval` is told, and tells, when it runs the body of a function. */
interface Tail {
  /** The function was tried somewhere else and gave up (`native`): what it calls stays here too. */
  here: boolean;
  /** The result has to be true or false: it is the right side of an `and` or `or`, here. */
  truth?: Loc;
}

/** Two constructors without fields of one type, like Low and High: they have an order, the one of their declaration. */
const sameChoice = (a: Value, b: Value) =>
  a instanceof Ctor && b instanceof Ctor && !a.args.length && !b.args.length && !!a.place && a.place.type === b.place?.type;

/** Functions that people know by another name, and what to write here. A program that defines one of them has its own. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  mod: "Write 'a % b'", rem: "Write 'a % b'",
  power: "Write 'pow(x, n)'", ceiling: "Write 'ceil(x)'",
  length: "Write 'len(xs)'", size: "Write 'len(xs)'",
  member: "Write 'x in xs'", elem: "Write 'x in xs'",
  mean: "Write 'avg(xs)'", average: "Write 'avg(xs)'",
  exists: "Leave it out: a query asks whether there is an answer",
  log10: "Write 'log(x)'", log2: "Write 'ln(x) / ln(2)'",
  choose: "It is 'binomial', in unstable_numbers. To import it: from unstable_numbers use binomial",
};

export class Interp {
  /** The private parameters and state of actor classes, as `Class.name`: no relation, so a query can't read them. */
  readonly hidden = new Map<string, "parameter" | "state" | "table">();
  readonly globals = new Map<string, Value>(BUILTINS);
  /** For a name the program doesn't have: where it could import it from, if somewhere (lang/modules.ts). */
  offer?: (name: string, file?: string) => string | undefined;

  /** What to say about an unknown name: where to import it from, or else `rest`. */
  unknown(what: string, name: string, loc: Loc | undefined, rest = ""): string {
    const type = this.typeNames.get(name);
    if (type && what !== "type") {
      const text = this.frontend?.printType(type) ?? "a type";
      return `'${ownName(name)}' is only another name for a type, ${text}, so it can't be used as ${/^[aeiou]/.test(what) ? "an" : "a"} ${what}. Only annotations can use it${what === "constructor" ? ": make a value with one of that type's constructors" : ""}`;
    }
    const from = this.offer?.(name, loc?.file) ?? (/function|relation/.test(what) && Object.hasOwn(ELSEWHERE, name) ? ELSEWHERE[name] : undefined);
    return `Unknown ${from && what === "relation" ? "function or relation" : what} '${ownName(name)}'${from ? `. ${from}` : rest}`;
  }
  /** What is wrong with making this value, if anything: no such constructor, or one with other fields. */
  wrongCtor(e: Extract<Expr, { k: "ctor" }>): FloorError | null {
    if (isEvent(e.name)) return null; // a message or an effect, checked where it was read (events.ts)
    const fields = this.ctors.get(e.name);
    if (!fields) return new FloorError(this.unknown("constructor", e.name, e.loc, `. Declare it with: type T = ${e.name} | ...`), e.loc);
    return fields.length === e.args.length ? null : new FloorError(`${e.name} takes ${fields.length} argument${fields.length === 1 ? "" : "s"} but got ${e.args.length}`, e.loc);
  }
  /** second name of a type -> what it stands for (type-names.ts) */
  typeNames: ReadonlyMap<string, TypeExpr> = new Map();
  /** constructor name -> field names */
  readonly ctors = new Map<string, string[]>(Object.entries(BUILTIN_CTORS).map(([n, c]) => [n, c.fields]));
  /** constructor name -> where its type's declaration puts it (see `compare`) */
  readonly ctorPlaces = new Map<string, CtorPlace>();
  /** A value from outside the program, ordered as the program orders its own. */
  adopt(v: Value): Value {
    if (Array.isArray(v)) return v.map((x) => this.adopt(x));
    if (v instanceof Ctor) return new Ctor(v.name, v.args.map((x) => this.adopt(x)), this.ctorPlaces.get(v.name));
    if (v instanceof Rec) return new Rec(Object.fromEntries(Object.entries(v.fields).map(([k, x]) => [k, this.adopt(x)])));
    return v;
  }
  readonly catalog = new RelationCatalog();
  readonly relations = this.catalog.tables;
  /** actor class and interface names, usable as unary membership relations */
  readonly kinds = new Set<string>();
  /** alias -> the relation it stands for (see aliases.ts) */
  aliases = new Map<string, Alias>();
  /** The program's constants, which a query from the host can name too (see lower.ts). */
  constants: ReadonlySet<string> = new Set();
  /** The functions of the program's files (see functions.ts). */
  functions: ReadonlySet<string> = new Set();
  /** The messages and effects that can be asked about (see events.ts). */
  events: EventNames = {};
  /** Lambdas whose bodies read facts or the clock (see effects.ts): they can't be kept in public state. */
  readonly openLambdas = new WeakSet<Expr>();
  /** Lambdas that a constant names, `let double is x => x * 2`: that is what they are called. */
  readonly lambdaNames = new WeakMap<Expr, string>();
  private readonly lambdaSources = new WeakMap<Expr, LambdaSource>();
  /** How a lambda is written: what makes it equal to another (`key`). */
  lambdaSource(e: Extract<Expr, { k: "lambda" }>): LambdaSource {
    let s = this.lambdaSources.get(e);
    if (!s) {
      const text = writtenAs([e.params, e.body]);
      this.lambdaSources.set(e, s = { text, free: [...refs(e)], self: text.includes("(self") });
    }
    return s;
  }
  /** The value of a lambda where `env` is bound. */
  lambda(e: Extract<Expr, { k: "lambda" }>, env: Env, ctx?: Ctx): Closure {
    const name = this.lambdaNames.get(e), f = new Closure(name ?? "lambda", e.params, e.body, env, ctx);
    if (name === undefined) f.source = this.lambdaSource(e);
    if (this.openLambdas.has(e)) f.open = true;
    return f;
  }
  /** Stop a function that rows can't hold from getting into one. */
  storable(row: readonly Value[], loc?: Loc) {
    for (const v of row) {
      if (typeof v !== "object") continue;
      const f = unstorable(v);
      if (f) throw new FloorError(`A row can't hold ${this.whyNot(f)}`, loc);
    }
  }
  /** What is wrong with a function that `unstorable` found. */
  whyNot(f: Closure): string {
    return f.source ? `a function without a name, since nothing could be compared with it. Give it one: ${this.q("fn").replaceAll("'", "")} name(${f.params.map((p) => (/^[a-z]/i.test(p) ? p : "x")).join(", ")})`
      : `'${ownName(f.name)}', which reads facts or the clock: a rule that reads the row wouldn't see that`;
  }
  /** Functions declared `! reads` -> every relation they read (see effects.ts). */
  fnReads: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  private depth = 0;
  /** Numbers for names nobody else has. Variants share them. */
  private readonly ids = { wild: 0, place: 0, scratch: 0 };
  /** What is being evaluated now, and how much more it may try: see `allow`. */
  allowance: Allowance = { tried: 0, limit: SEARCH_LIMIT };
  /** For tests: try every candidate, without narrowing (search.ts). */
  exhaustive = false;
  /** How many candidates a sum tries before it is worked out one variable at a time instead (see `total`). For tests: 0. */
  addFirst = 5_000;

  /** Start counting candidates again. The runtime does this for each tick and each query from the host. */
  allow(limit = SEARCH_LIMIT): Allowance {
    return this.allowance = { tried: 0, limit };
  }

  /** Has the current allowance run out? Whatever was being evaluated is unfinished, not false. */
  get spent(): boolean { return this.allowance.spent === true; }

  /** Count a candidate. An unfinished search has no answer, so running out stops everything (`fatal`). */
  private count(loc: Loc) {
    const a = this.allowance;
    if (a.tried < a.limit) { a.tried++; return; }
    a.spent = true;
    const err = new FloorError(`The search stopped after trying ${(a.whole ?? a.limit).toLocaleString("en-US")} candidates, before it was finished. Give the query fewer values to try, or let the host allow more (searchLimit)`, loc);
    err.fatal = err.named = true;
    throw err;
  }
  /** Do something that may try `most` candidates of what is left. Nothing if that isn't enough for it. */
  within<T>(most: number, f: () => T): T | undefined {
    const all = this.allowance, left = all.limit - all.tried;
    const part: Allowance = this.allowance = { tried: 0, limit: Math.min(most, left), whole: all.whole ?? all.limit };
    try { return f(); } catch (e) {
      if (!part.spent) throw e;
      if (most < left) return undefined;
      all.spent = true;
      throw e;
    } finally { all.tried += part.tried; this.allowance = all; }
  }
  /**
   * Functions that run somewhere else, such as compiled to WebAssembly (wasm/functions.ts).
   * Each gets the caller's arguments, facts and clock, and the current depth of calls;
   * it returns the result, or undefined to have the interpreter run the function instead.
   */
  readonly native = new WeakMap<Closure, (args: Value[], ctx: Ctx, depth: number) => Value | undefined>();
  private tooDeep(name: string, loc?: Loc): FloorError {
    return new FloorError(`Recursion too deep in ${name}: does it call itself forever, or on an argument that never gets smaller? If not, too many calls are waiting for the one inside them. A call that is the last thing a function does waits for nothing, so pass the result so far along as an argument: total([x, ...rest], sum) is total(rest, sum + x)`, loc);
  }
  /** How many calls one call from outside the functions (in a rule, a handler, a query) may make. The host's to set. */
  stepLimit = STEP_LIMIT;
  /** How many it has made. */
  steps = 0;
  private outermost = "";
  private step(loc?: Loc) {
    if (++this.steps > this.stepLimit) throw this.tooLong(loc);
  }
  tooLong(loc?: Loc): FloorError {
    return new FloorError(`${this.outermost} was stopped after ${this.stepLimit.toLocaleString("en-US")} calls: does something in it call itself forever, or on an argument that never gets smaller? If not, let the host allow more (stepLimit)`, loc);
  }
  private fits(f: Closure, args: Value[], loc?: Loc) {
    if (args.length !== f.params.length) {
      throw new FloorError(`${f.name} takes ${f.params.length} argument${f.params.length === 1 ? "" : "s"} but got ${args.length}`, loc);
    }
  }
  /** The relations with too many facts to list, once the checker has found them (demand.ts). */
  demand?: Demand;
  /** The same interpreter, with other relations worked out where they are used. */
  variant(demand: Demand): Interp {
    const v = Object.assign(Object.create(Interp.prototype) as Interp, this, { demand, eliminations: new WeakMap() });
    (v as { solver: Solver }).solver = this.solver.for(v);
    return v;
  }
  private planCache = new WeakMap<BodyItem[], Map<string, Plan>>();
  private normCache = new WeakMap<BodyItem, BodyItem>();
  private atomItems = new WeakMap<Atom, BodyItem[]>();

  isRel = (n: string) => this.relations.has(n);

  /** Runs expressions backwards, for `square(x) = 16` (see solve.ts). */
  readonly solver = new Solver(this, (e) => (this.frontend ? `'${this.frontend.printExpr(e)}'` : "this"));

  /** The notation, for spelling keywords in error messages. */
  frontend: Frontend | null = null;
  q = (c: Concept, fallback?: string) => quoteWord(this.frontend, c, fallback);

  // ----- expressions -----

  /**
   * With `tail`, `e` is the body of a function: where it ends in a call of another, that
   * one's body takes its place here. So a loop written as a function that ends by calling
   * itself needs no more room for a million rounds than for one.
   */
  eval(e: Expr, env: Env, ctx: Ctx, tail?: Tail): Value {
    for (;;) switch (e.k) {
      case "num": return e.v;
      case "bool": return e.v;
      case "str": {
        if (e.parts.length === 1 && typeof e.parts[0] === "string") return e.parts[0];
        let s = "";
        for (const p of e.parts) s += typeof p === "string" ? p : display(this.eval(p, env, ctx));
        return s;
      }
      case "ref": return new Ref(e.name);
      case "alt": throw new FloorError("'|' between patterns can only be in a match arm or a clause", e.loc);
      case "self":
        if (!ctx.self) throw new FloorError(`${this.q("self")} only exists inside an actor's handlers`, e.loc);
        return ctx.self;
      case "now":
        if (ctx.now === undefined) {
          throw new FloorError(`${this.q("now")} is only available in rules, handlers, and at and when blocks. Give a function the tick it needs`, e.loc);
        }
        return ctx.now;
      case "wild": throw new FloorError(`${this.q("wild")} can only be used in patterns`, e.loc);
      case "var": {
        const v = env.get(e.name) ?? this.globals.get(e.name);
        if (v === undefined) {
          if (this.relations.has(e.name)) throw new FloorError(`'${e.name}' is a relation; query it like ${e.name}(...)`, e.loc);
          throw new FloorError(this.unknown("name", e.name, e.loc), e.loc);
        }
        return v;
      }
      case "ctor": {
        if (this.kinds.has(e.name)) return this.atomTest({ rel: e.name, args: e.args, loc: e.loc }, env, ctx);
        const wrong = this.wrongCtor(e);
        if (wrong) throw wrong;
        return new Ctor(e.name, e.args.map((a) => this.eval(a, env, ctx)), this.ctorPlaces.get(e.name));
      }
      case "list": {
        const items = e.items.map((a) => this.eval(a, env, ctx));
        if (e.rest) {
          const rest = this.eval(e.rest, env, ctx);
          if (!Array.isArray(rest)) throw new FloorError(`${this.q("spread")} expects a list but got ${show(rest)}`, e.rest.loc);
          return [...items, ...rest];
        }
        return items;
      }
      case "record": {
        const fields = new Map<string, Value>();
        if (e.spread) {
          const s = this.eval(e.spread, env, ctx);
          if (!(s instanceof Rec)) throw new FloorError(`${this.q("spread")} in a record expects a record but got ${show(s)}`, e.spread.loc);
          for (const [k, v] of Object.entries(s.fields)) fields.set(k, v);
        }
        for (const f of e.fields) fields.set(f.name, this.eval(f.value, env, ctx));
        return new Rec(Object.fromEntries(fields)); // unlike an assignment, this takes any name, `__proto__` too
      }
      case "field": {
        const o = this.eval(e.obj, env, ctx);
        if (o instanceof Rec) {
          if (!Object.hasOwn(o.fields, e.name)) throw new FloorError(`Record ${show(o)} has no field '${e.name}'`, e.loc);
          return o.fields[e.name];
        }
        if (o instanceof Ctor) {
          const names = this.ctors.get(o.name) ?? [];
          const i = names.indexOf(e.name);
          if (i < 0) throw new FloorError(`${o.name} has no field '${e.name}' (fields: ${names.join(", ") || "none"})`, e.loc);
          return o.args[i];
        }
        if (o instanceof Ref) {
          throw new FloorError(
            `Actors are encapsulated: you can't read ${show(o)}.${e.name} directly. Send it a message, or query its public state, e.g. Class.${e.name}(${show(o)}, x)`,
            e.loc,
          );
        }
        throw new FloorError(`Can't read field '${e.name}' of ${typeName(o)} ${show(o)}`, e.loc);
      }
      case "call": {
        if (ctx.agg) {
          const v = ctx.agg(e, env);
          if (v !== undefined) return v;
        }
        if (e.fn.k === "var" && !env.has(e.fn.name) && !this.globals.has(e.fn.name)) {
          if (this.relations.has(e.fn.name)) return this.atomTest({ rel: e.fn.name, args: e.args, loc: e.loc }, env, ctx);
          throw new FloorError(this.unknown("function or relation", e.fn.name, e.fn.loc), e.fn.loc);
        }
        const ends = isIn(e) ? this.ends(e.args[1], env, ctx) : undefined; // `n in range(a, b)` needs no list
        if (ends) {
          const n = this.eval(e.args[0], env, ctx);
          return Number.isInteger(n) && (n as number) >= ends[0] && (n as number) < ends[1];
        }
        const f = this.eval(e.fn, env, ctx);
        if (f instanceof Builtin && ctx.db && !this.exhaustive && e.args.length === 1 && TOTALS.has(f.name) && e.args[0].k === "comp" && e.args[0].body.length > 1) return this.total(e, f, env, ctx);
        // `forall` and `not (...)` compile to %empty, a negation: when facts may be
        // undefined, it is certainly empty when no answer may hold (see DbView.flipped)
        const c = isEmptyCall(e) && ctx.db?.flipped ? { ...ctx, db: ctx.db.flipped } : ctx;
        const args = e.args.map((a) => this.eval(a, env, c));
        if (!tail || !(f instanceof Closure) || f.constant || (!tail.here && this.native.has(f))) return this.call(f, args, e.loc, c);
        this.fits(f, args, e.loc);
        this.step(e.loc);
        env = f.env.extend(new Map(f.params.map((p, i) => [p, args[i]])));
        ctx = { db: c.db, now: c.now, self: (f.ctx as Ctx | undefined)?.self };
        e = f.body;
        break;
      }
      case "qcall":
        return this.atomTest({ rel: `${e.cls}.${e.name}`, args: e.args, loc: e.loc }, env, ctx);
      case "unary": {
        // `not %empty(...)` (an `or` of conditions) is positive: the two negations cancel
        const v = this.eval(e.e, env, e.op === "not" && isEmptyCall(e.e) && ctx.db?.flipped ? { ...ctx, db: ctx.db.flipped } : ctx);
        if (e.op === "-") {
          if (typeof v !== "number") throw new FloorError(`Can't negate ${show(v)}`, e.loc);
          return -v;
        }
        return !this.truth(v, e.e.loc, "not");
      }
      case "binary":
        if (tail && (e.op === "and" || e.op === "or")) {
          const l = this.truth(this.eval(e.l, env, ctx), e.l.loc, "and");
          if (l !== (e.op === "and")) return l;
          tail.truth ??= e.r.loc;
          e = e.r;
          break;
        }
        return this.binary(e.op, e.l, e.r, env, ctx, e.loc);
      case "if":
        e = this.truth(this.eval(e.cond, env, ctx), e.cond.loc, "if") ? e.t : e.e;
        break;
      case "let": {
        const v = this.eval(e.value, env, ctx);
        const env2 = this.match(e.pat, v, env, true);
        if (!env2) throw new FloorError(`Pattern ${this.src(e.pat)} doesn't match ${show(v)}`, e.pat.loc);
        env = env2;
        e = e.body;
        break;
      }
      case "match": {
        const v = this.eval(e.e, env, ctx);
        let next: Expr | undefined;
        for (const arm of e.arms) {
          const env2 = this.match(arm.pat, v, env, true);
          if (!env2) continue;
          if (arm.guard && !this.truth(this.eval(arm.guard, env2, ctx), arm.guard.loc, "match guard")) continue;
          env = env2;
          next = arm.body;
          break;
        }
        if (!next) throw new FloorError(`No match arm fits ${show(v)}`, e.loc);
        e = next;
        break;
      }
      case "lambda": {
        // A lambda keeps the actor it was written in (self), but reads facts and the
        // clock of whoever calls it, so one kept for later never reads an old tick.
        return this.lambda(e, env, ctx.self ? { self: ctx.self } : undefined);
      }
      case "comp": {
        const { head } = e, at = ctx;
        if (e.once) return this.holds(e.body, env, ctx) ? [this.eval(head, env, ctx)] : [];
        const sols = this.solutions(e.body, env, ctx, e.loc, true);
        return sols.map((s) => this.eval(head, s, at));
      }
      case "lookup": {
        const k = this.catalog.get(e.rel);
        if (!k?.keys) throw new FloorError(this.hidden.has(e.rel) ? this.unknownRel(e.rel) : `'${e.rel}' has no key columns`, e.loc);
        if (e.keys.length !== k.keys.length) throw new FloorError(`'${e.rel}' needs ${k.keys.length} key value(s)`, e.loc);
        const vals = e.keys.map((x) => this.eval(x, env, ctx));
        if (k.kind === "computed") return new Ctor("Some", [this.call(this.globals.get(k.name)!, vals, e.loc, ctx)]);
        if (!ctx.db) throw new FloorError(PURE_MSG, e.loc);
        const rows = factsOf(ctx.db, e.rel, e.keys)?.lookup(k.keys, vals) ?? [];
        if (!rows.length) return new Ctor("None", []);
        if (rows.length > 1) throw new FloorError(`'${e.rel}' has ${rows.length} rows for the key ${vals.map(show).join(", ")}`, e.loc);
        return new Ctor("Some", [keyedValue(rows[0], { keys: k.keys, cols: k.cols })]);
      }
    }
  }

  private src(e: Expr): string {
    return `(${e.k})`;
  }

  truth(v: Value, loc: Loc, what: string): boolean {
    if (typeof v !== "boolean") throw new FloorError(`${what} needs true or false but got ${typeName(v)} ${show(v)}`, loc);
    return v;
  }

  private binary(op: BinOp, l: Expr, r: Expr, env: Env, ctx: Ctx, loc: Loc): Value {
    if (op === "and") return this.truth(this.eval(l, env, ctx), l.loc, "and") && this.truth(this.eval(r, env, ctx), r.loc, "and");
    if (op === "or") return this.truth(this.eval(l, env, ctx), l.loc, "or") || this.truth(this.eval(r, env, ctx), r.loc, "or");
    const a = this.eval(l, env, ctx);
    const b = this.eval(r, env, ctx);
    switch (op) {
      case "==": return equals(a, b);
      case "+":
        if (typeof a === "number" && typeof b === "number") return finite(a + b, loc);
        if (typeof a === "string" || typeof b === "string") return display(a) + display(b);
        throw new FloorError(`Can't add ${typeName(a)} and ${typeName(b)}`, loc);
      case "++":
        if (typeof a === "string" && typeof b === "string") return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
        throw new FloorError(`${this.q("concat")} joins two strings or two lists, not ${typeName(a)} and ${typeName(b)}`, loc);
      case "-": case "*": case "/": case "%": {
        if (typeof a !== "number" || typeof b !== "number") throw new FloorError(`'${op}' needs numbers, not ${typeName(a)} and ${typeName(b)}`, loc);
        if ((op === "/" || op === "%") && b === 0) throw new FloorError("Division by zero", loc);
        return finite(op === "-" ? a - b : op === "*" ? a * b : op === "/" ? a / b : mod(a, b), loc);
      }
      case "<": case ">": {
        // <=, >= and != are notation: the parser writes a <= b as not (a > b).
        if (typeName(a) !== typeName(b) && !sameChoice(a, b)) throw new FloorError(`Can't compare ${typeName(a)} with ${typeName(b)}`, loc);
        const c = compare(a, b);
        return op === "<" ? c < 0 : c > 0;
      }
    }
    throw new FloorError(`Unknown operator ${op}`, loc);
  }

  /**
   * Call a function value. `ctx` is the caller's: a function reads the facts and the
   * clock of the code that calls it, never those of the tick it was made in.
   */
  call(f: Value, args: Value[], loc?: Loc, ctx: Ctx = {}): Value {
    if (f instanceof Builtin) {
      const [lo, hi] = typeof f.arity === "number" ? [f.arity, f.arity] : f.arity;
      if (args.length < lo || args.length > hi) {
        throw new FloorError(`${f.name} takes ${lo === hi ? lo : `${lo} to ${hi}`} argument${hi === 1 ? "" : "s"} but got ${args.length}`, loc);
      }
      try {
        return f.impl(args, (g, a) => this.call(g, a, loc, ctx));
      } catch (err) {
        if (err instanceof FloorError && !err.loc) err.loc = loc;
        throw err;
      }
    }
    if (f instanceof Closure && f.constant) {
      const c = f.constant;
      if (c.value !== undefined) return c.value;
      if (c.busy) throw new FloorError(`'${f.name}' is defined in terms of itself`, loc);
      c.busy = true;
      // worked out once, by whichever call needs it first: that one isn't charged for it
      const before = this.steps;
      this.steps = 0;
      try { return c.value = this.eval(f.body, f.env, ctx); } finally { delete c.busy; this.steps = before; }
    }
    if (f instanceof Closure) {
      this.fits(f, args, loc);
      if (this.depth === 0) { this.steps = 0; this.outermost = f.name; }
      const native = this.native.get(f);
      if (native) {
        try {
          const v = native(args, { db: ctx.db, now: ctx.now }, this.depth);
          if (v !== undefined) return v;
        } catch (err) {
          if (err instanceof FloorError && !err.loc) err.loc = loc;
          throw err;
        }
      }
      this.step(loc);
      if (this.depth >= MAX_CALLS) throw this.tooDeep(f.name, loc);
      this.depth++;
      try {
        const env = f.env.extend(new Map(f.params.map((p, i) => [p, args[i]])));
        const own = f.ctx as Ctx | undefined;
        const tail: Tail = { here: native !== undefined };
        const v = this.eval(f.body, env, { db: ctx.db, now: ctx.now, self: own?.self }, tail);
        return tail.truth ? this.truth(v, tail.truth, "and") : v;
      } catch (err) {
        // The host's stack can run out before the depth limit. Report it as a Floor
        // error, so a looping function fails its rule or handler, not the whole runtime.
        // Deep frames have no stack left to build an error, so the outermost call does.
        if (this.depth === 1 && err instanceof RangeError && err.message.includes("call stack")) throw this.tooDeep(f.name, loc);
        throw err;
      } finally {
        this.depth--;
      }
    }
    throw new FloorError(`${show(f)} is not a function`, loc);
  }

  // ----- patterns -----

  /**
   * Match a value against a pattern. Variables already bound in `env` must be equal
   * (unless `fresh`, used by let/match where names shadow).
   */
  match(p: Expr, v: Value, env: Env, fresh = false): Env | null {
    const binds = new Map<string, Value>();
    const ok = this.matchInto(p, v, env, binds, fresh);
    if (!ok) return null;
    return binds.size ? env.extend(binds) : env;
  }

  private matchInto(p: Expr, v: Value, env: Env, binds: Map<string, Value>, fresh: boolean): boolean {
    switch (p.k) {
      case "wild": return true;
      case "var": {
        if (p.fn) return equals(this.globals.get(p.name)!, v);
        const prev = binds.get(p.name) ?? (fresh ? undefined : env.get(p.name));
        if (prev !== undefined) return equals(prev, v);
        binds.set(p.name, v);
        return true;
      }
      case "num": case "bool": return v === p.v;
      case "str": return typeof p.parts[0] === "string" && p.parts.length <= 1 ? v === (p.parts[0] ?? "") : equals(this.eval(p, env, {}), v);
      case "ref": return v instanceof Ref && v.id === p.name;
      case "ctor": {
        if (!(v instanceof Ctor) || v.name !== p.name) return false;
        if (v.args.length !== p.args.length) return false;
        return p.args.every((a, i) => this.matchInto(a, v.args[i], env, binds, fresh));
      }
      case "list": {
        if (!Array.isArray(v)) return false;
        if (p.rest ? v.length < p.items.length : v.length !== p.items.length) return false;
        if (!p.items.every((a, i) => this.matchInto(a, v[i], env, binds, fresh))) return false;
        return p.rest ? this.matchInto(p.rest, v.slice(p.items.length), env, binds, fresh) : true;
      }
      default:
        // a non-pattern expression: compare by value
        return equals(this.eval(p, env.extend(binds), {}), v);
    }
  }

  // ----- queries -----

  /** Resolve the parser's tentative reading of a body item. */
  normalize(it: BodyItem): BodyItem {
    const cached = this.normCache.get(it);
    if (cached) return cached;
    let out = it;
    if ((it.k === "atom" || it.k === "not") && it.prev) {
      // the checker declared %prev.rel for every relation read with prev
      if (!this.relations.has(itemRel(it))) {
        // a query from the host, about a past that the program doesn't keep
        const known = this.relations.has(it.atom.rel), prev = this.frontend?.word("prev") ?? "prev";
        throw new FloorError(known ? `Nothing in the program reads ${prev} ${it.atom.rel}(...), so it isn't kept. Read it in a rule, and query that` : this.unknownRel(it.atom.rel, it.atom.loc), it.atom.loc);
      }
      out = { k: it.k, atom: { ...it.atom, rel: itemRel(it) }, loc: it.loc };
    } else if ((it.k === "atom" || it.k === "not") && !this.relations.has(it.atom.rel)) {
      const isFnName = this.globals.has(it.atom.rel);
      const f = this.globals.get(it.atom.rel);
      const graph = this.catalog.get(it.atom.rel);
      const arity = graph?.kind === "computed" ? graph.keys.length : f instanceof Builtin && typeof f.arity === "number" ? f.arity : -1;
      if (isFnName && it.atom.args.length === arity + 1) {
        // a function is a relation between its arguments and its result: f(a, r) is r = f(a)
        const args = it.atom.args.slice(0, -1);
        const call: Expr = { k: "call", fn: { k: "var", name: it.atom.rel, loc: it.atom.loc }, args, loc: it.atom.loc };
        const result = it.atom.args[arity];
        const loc = it.loc;
        out = it.k === "atom"
          ? { k: "bind", pat: result, e: call, loc }
          // not f(a, r): no answer of r = f(a), which may have to run backwards (or hold a _)
          : { k: "guard", e: { k: "call", fn: { k: "var", name: "%empty", loc }, args: [{ k: "comp", head: { k: "num", v: 0, loc }, body: [{ k: "bind", pat: result, e: call, loc }], loc }], loc }, loc };
      } else if (it.k === "atom" && isFnName) {
        out = { k: "guard", e: { k: "call", fn: { k: "var", name: it.atom.rel, loc: it.atom.loc }, args: it.atom.args, loc: it.atom.loc }, loc: it.loc };
      } else if (it.k === "not" && isFnName) {
        out = {
          k: "guard",
          e: { k: "unary", op: "not", e: { k: "call", fn: { k: "var", name: it.atom.rel, loc: it.atom.loc }, args: it.atom.args, loc: it.atom.loc }, loc: it.loc },
          loc: it.loc,
        };
      } else {
        throw new FloorError(this.unknownRel(it.atom.rel, it.atom.loc), it.atom.loc);
      }
    } else if (it.k === "guard" && it.e.k === "binary" && it.e.op === "==") {
      // in a query there is one equality: `a == b` is the equation `a = b`, so it can bind
      out = { k: "bind", pat: it.e.l, e: it.e.r, loc: it.loc };
    } else if (it.k === "guard" && it.e.k === "ctor" && this.kinds.has(it.e.name)) {
      out = { k: "atom", atom: { rel: it.e.name, args: it.e.args, loc: it.e.loc }, loc: it.loc };
    }
    if (out.k === "atom" || out.k === "not") {
      const ar = this.relations.get(out.atom.rel)!.arity;
      if (ar !== out.atom.args.length) {
        throw new FloorError(wrongColumns(out.atom.rel, ar, out.atom.args), out.atom.loc);
      }
    }
    if (out.k === "bind" && (hasWildExpr(out.pat) || hasWildExpr(out.e))) {
      // `email(u, _) = a`: inside an expression to solve, each _ is an unknown nobody reads
      const named = (e: Expr): Expr => (isPattern(e) ? e : nameWilds(e, () => `_%${++this.ids.wild}`));
      out = { ...out, pat: named(out.pat), e: named(out.e) };
    }
    this.normCache.set(it, out);
    return out;
  }

  unknownRel(name: string, loc?: Loc): string {
    const hidden = this.hidden.get(name);
    if (hidden) {
      const [cls, field] = name.split(".");
      const pub = this.frontend?.word("pub") ?? "pub", state = this.frontend?.word("state") ?? "state";
      return `'${field}' is private to ${cls}: only the actor itself can read it. To let rules and queries read it, write ${pub} before it: ${hidden === "table" ? `${pub} ${this.frontend?.word("rel") ?? "relation"} ${field}(…)` : hidden === "state" ? [pub, state, field].filter(Boolean).join(" ") : `${this.frontend?.word("actor") ?? "actor"} ${cls}(${pub} ${field})`}`;
    }
    const near = [...this.relations.keys(), ...this.aliases.keys(), ...this.globals.keys()]
      .filter((r) => !r.startsWith("%")) // hidden views of checks, reactions and watches
      .map((r) => [r, editDistance(r, name)] as const)
      .filter(([, d]) => d <= Math.max(1, Math.min(2, Math.floor(name.length / 3))))
      .sort((a, b) => a[1] - b[1])[0]?.[0];
    return this.unknown("relation", name, loc, near ? `. Did you mean '${near}'?` : `. Declare it with ${quoteWord(this.frontend, "rel")}, or give it a fact or a rule. If it is a function, define it with ${quoteWord(this.frontend, "fn")}.`);
  }

  /**
   * Order a body's items so every expression's variables are bound before it runs.
   * This is what lets body order not matter, as in Datalog.
   */
  plan(rawItems: BodyItem[], bound0: ReadonlySet<string>, forced?: number, mustBind: Expr[] = [], readLast?: ReadonlySet<string>, places?: ReadonlyMap<number, string>): Plan {
    const items = rawItems.map((it) => this.normalize(it));
    // Variables of this body: pattern variables (outside comprehensions) plus names bound on entry.
    const vars = new Set<string>(bound0);
    for (const it of items) {
      if (it.k === "atom") it.atom.args.forEach((a) => isPattern(a) && patVars(a, vars));
      if ((it.k === "bind" || it.k === "in") && isPattern(it.pat)) patVars(it.pat, vars);
      if (it.k === "bind" && !isPattern(it.pat) && isPattern(it.e)) patVars(it.e, vars);
      // an equation can be solved for the unknowns of an expression: square(x) = 16
      if (it.k === "bind") {
        for (const side of [it.pat, it.e]) {
          if (isPattern(side)) continue;
          for (const n of refs(side)) if (!this.globals.has(n) && !this.relations.has(n) && !insideCompOnly(side, n)) vars.add(n);
        }
      }
    }
    const cantSolve = new Map<number, string>();
    const deps = (e: Expr) => [...refs(e)].filter((n) => vars.has(n));
    const bound = new Set(bound0);
    const done = new Set<number>();
    const steps: Step[] = [];
    const allBound = (names: Iterable<string>) => [...names].every((n) => bound.has(n));

    // unknown names in expressions (outside comprehensions, which are checked when they run)
    for (const it of items) {
      const exprs: Expr[] = it.k === "atom" || it.k === "not" ? it.atom.args.filter((a) => !isPattern(a))
        : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : isPattern(it.pat) ? [it.e] : [it.pat, it.e];
      for (const e of exprs) for (const n of refs(e)) this.checkName(n, vars, e.loc, e);
    }

    while (done.size < items.length) {
      let pick = -1;
      let step: Step | null = null;
      let bestScore = -1;
      for (let i = 0; i < items.length; i++) {
        if (done.has(i)) continue;
        const it = items[i];
        let score = -1;
        let s: Step | null = null;
        switch (it.k) {
          case "guard":
            if (allBound(deps(it.e))) { score = 100; s = { k: "guard", e: it.e, loc: it.loc }; }
            break;
          case "not": {
            const need = it.atom.args.flatMap((a) => (isPattern(a) ? [...patVars(a)] : deps(a)));
            if (allBound(need)) { score = 100; s = { k: "not", rel: it.atom.rel, args: it.atom.args, loc: it.loc }; }
            break;
          }
          case "bind": {
            if (isPattern(it.pat) && allBound(deps(it.e))) {
              score = allBound(patVars(it.pat)) ? 100 : 90;
              s = { k: "bind", pat: it.pat, e: it.e, loc: it.loc };
            } else if (!isPattern(it.pat) && isPattern(it.e) && allBound(deps(it.pat))) {
              score = allBound(patVars(it.e)) ? 100 : 90;
              s = { k: "bind", pat: it.e, e: it.pat, loc: it.loc };
            } else if (!isPattern(it.pat) && allBound(deps(it.pat)) && allBound(deps(it.e))) {
              score = 100;
              s = { k: "guard", e: { k: "binary", op: "==", l: it.pat, r: it.e, loc: it.loc }, loc: it.loc };
            } else if (allBound(deps(it.pat)) !== allBound(deps(it.e))) {
              // one side is known: run the other backwards, if it can be (see solve.ts)
              const [unknownSide, knownSide] = allBound(deps(it.e)) ? [it.pat, it.e] : [it.e, it.pat];
              const why = this.solver.whyNot(unknownSide, new Set(deps(unknownSide).filter((n) => !bound.has(n))));
              if (why) cantSolve.set(i, why);
              else {
                cantSolve.delete(i);
                score = 40;
                s = { k: "bind", pat: unknownSide, e: knownSide, solve: true, loc: it.loc };
              }
            }
            break;
          }
          case "in":
            if (allBound(deps(it.e))) { score = 50; s = { k: "in", pat: it.pat, e: it.e, ...(places?.has(i) ? { place: places.get(i)! } : {}), loc: it.loc }; }
            break;
          case "atom": {
            const exprArgs = it.atom.args.filter((a) => !isPattern(a));
            if (!exprArgs.every((a) => allBound(deps(a)))) break;
            const isBound = (a: Expr) => !isPattern(a) || (a.k !== "wild" && allBound(patVars(a)));
            const boundArgs = it.atom.args.filter(isBound).length;
            // a keyed atom with its whole key bound gives at most one row: run it early
            const keys = this.relations.get(it.atom.rel)?.keys;
            const oneRow = keys !== undefined && keys.every((c) => it.atom.args[c] !== undefined && isBound(it.atom.args[c]));
            score = i === forced ? 1000 : oneRow ? 89 : 60 + boundArgs - (readLast?.has(it.atom.rel) ? 0.5 : 0);
            s = { k: "atom", rel: it.atom.rel, args: it.atom.args, delta: i === forced, loc: it.loc };
            break;
          }
        }
        if (s && score > bestScore) { bestScore = score; pick = i; step = s; }
      }
      if (pick < 0 || !step) {
        const rest = items.filter((_, i) => !done.has(i));
        const unbound = new Set<string>();
        for (const it of rest) {
          if (it.k === "not") it.atom.args.forEach((a) => (isPattern(a) ? patVars(a) : new Set(deps(a))).forEach((n) => !bound.has(n) && unbound.add(n)));
          else itemRefs(it, unbound, new Set());
        }
        const names = [...unbound].filter((n) => vars.has(n) && !bound.has(n));
        const first = rest[0];
        const why = [...cantSolve].find(([i]) => !done.has(i));
        const listed = rest.find((it) => it.k === "bind" && it.e.k === "call" && it.e.fn.k === "var" && isPattern(it.pat)
          && this.globals.get(it.e.fn.name) instanceof Closure && !it.e.args.some((a) => allBound(deps(a))));
        if (listed && listed.k === "bind" && listed.e.k === "call" && listed.e.fn.k === "var") {
          const f = listed.e.fn.name;
          throw new FloorError(
            `Can't run this query: ${names.map((n) => `'${n}'`).join(", ")} ${names.length === 1 ? "is" : "are"} never bound. '${f}' is a function: it has a row for every possible argument, so its rows can't be listed. Give it its arguments, or its result if it can run backwards.`,
            listed.loc,
          );
        }
        const eq = why && items[why[0]];
        if (why && eq && eq.k === "bind") {
          throw new FloorError(
            `Can't run this query: ${names.map((n) => `'${n}'`).join(", ") || "some variable"} ${names.length === 1 ? "is" : "are"} never bound, and ${this.frontend ? `'${this.frontend.printExpr(eq.pat)} = ${this.frontend.printExpr(eq.e)}'` : "an equation"} can't be solved for ${names.length === 1 ? "it" : "them"}: ${why[1]}. Bind ${names.length === 1 ? "it" : "them"} with a relation or 'x in list' first.`,
            eq.loc,
          );
        }
        if (first.k === "not") {
          throw new FloorError(
            `Unsafe negation: ${names.map((n) => `'${n}'`).join(", ") || "a variable"} in 'not ${first.atom.rel}(...)' must also appear in a positive part of the query (use _ for "anything")`,
            first.loc,
          );
        }
        throw new FloorError(
          `Can't run this query: ${names.map((n) => `'${n}'`).join(", ") || "some variable"} ${names.length === 1 ? "is" : "are"} never bound. Bind ${names.length === 1 ? "it" : "them"} with a relation, 'x = ...' or 'x in list'.`,
          first.loc,
        );
      }
      done.add(pick);
      steps.push(step);
      if (step.k === "atom") step.args.forEach((a) => isPattern(a) && patVars(a, bound));
      if (step.k === "bind" && step.solve) deps(step.pat).forEach((n) => bound.add(n));
      else if (step.k === "bind" || step.k === "in") patVars(step.pat, bound);
      if (step.k === "in" && step.place) bound.add(step.place);
    }
    for (const h of mustBind) {
      for (const n of refs(h)) {
        // a name used only inside a comprehension, and not bound by the body, is local to it
        if (!bound.has(n) && !this.globals.has(n) && !insideCompOnly(h, n)) {
          throw new FloorError(
            vars.has(n) || !this.relations.has(n)
              ? `'${n}' in the head is not bound by the body. Every head variable must appear in the body.`
              : this.unknown("name", n, h.loc),
            h.loc,
          );
        }
      }
    }
    const order = new Set<string>();
    items.forEach((it, i) => {
      if (places?.has(i)) order.add(places.get(i)!);
      itemRefs(it, order, new Set());
    });
    (steps as Plan["steps"]).search = Search.of(steps, bound0, this);
    return { steps, locals: [...order, ...bound].filter((n, i, a) => a.indexOf(n) === i && bound.has(n) && !bound0.has(n) && !n.startsWith("_%")) };
  }

  private checkName(n: string, vars: Set<string>, loc: Loc, e: Expr) {
    if (vars.has(n) || this.globals.has(n) || this.relations.has(n)) return;
    // names only used inside comprehensions are local to them
    if (insideCompOnly(e, n)) return;
    throw new FloorError(this.unknown("name", n, loc, ". Variables must be bound by a relation, 'x = ...' or 'x in list'."), loc);
  }

  private placeNames = new WeakMap<BodyItem, string>();
  /**
   * The items of a comprehension or `for` that go through a list, each with a hidden
   * variable for the position. A query's solutions are told apart, and sorted, by their
   * variables in the order they are written, so a position in front of the pattern keeps
   * the list's order and its repeats.
   *
   * `x in xs` goes through the list if it is what gives x its value. If something written
   * before it does, or the code around it (`outer`), it asks whether x is in the list.
   */
  places(body: BodyItem[], outer: ReadonlySet<string>): Map<number, string> {
    const out = new Map<number, string>();
    const known = new Set(outer);
    body.map((it) => this.normalize(it)).forEach((it, i) => {
      if (it.k === "in" && !it.once && (hasWild(it.pat) || [...patVars(it.pat)].some((n) => !known.has(n)))) out.set(i, this.placeOf(it));
      if (it.k === "atom") it.atom.args.forEach((a) => patVars(a, known));
      else if (it.k === "in") patVars(it.pat, known);
      else if (it.k === "bind") for (const side of [it.pat, it.e]) for (const n of isPattern(side) ? patVars(side) : refs(side)) known.add(n);
    });
    return out;
  }

  private placeOf(it: BodyItem): string {
    let name = this.placeNames.get(it);
    if (!name) { name = `%place${++this.ids.place}`; this.placeNames.set(it, name); }
    return name;
  }
  /** `b` is `a` rewritten. */
  samePlace(a: BodyItem, b: BodyItem) { this.placeNames.set(b, this.placeOf(a)); }

  /**
   * The plan to run a query with. `lists`: go through lists in order, keeping repeats (see
   * `places`). A relation that is worked out where it is used (demand.ts) is replaced, but
   * the query keeps its errors and its variables, whose order is the order of its answers.
   */
  cachedPlan(items: BodyItem[], bound0: ReadonlySet<string>, lists = false): Plan {
    const written = this.demand?.written(items) ?? items, body = this.demand?.body(items) ?? items;
    const p = this.writtenPlan(written, bound0, lists);
    return body === written ? p : this.planned(body, bound0, lists, "", () =>
      ({ ...this.plan(body, bound0, undefined, [], undefined, this.placesIn(body, written, bound0, lists)), locals: p.locals }));
  }
  /** The places of a rewritten query: those of the query as it is written. */
  private placesIn(body: BodyItem[], written: BodyItem[], bound0: ReadonlySet<string>, lists: boolean): Map<number, string> {
    if (!lists) return new Map();
    const places = this.places(written, bound0);
    if (body === written) return places;
    const through = new Set(places.values());
    return new Map(body.flatMap((it, i) => { const n = this.placeNames.get(it); return n && through.has(n) ? [[i, n] as const] : []; }));
  }
  /** A comprehension's query as it is run: its items, their places, and the variables that tell its solutions apart. */
  expanded(items: BodyItem[], bound0: ReadonlySet<string>): { items: BodyItem[]; places: Map<number, string>; locals: string[] } {
    const written = this.demand?.written(items) ?? items, body = this.demand?.body(items) ?? items;
    return { items: body.map((it) => this.normalize(it)), places: this.placesIn(body, written, bound0, true), locals: this.writtenPlan(written, bound0, true).locals };
  }
  /** The plan of a query as it is written. */
  writtenPlan(items: BodyItem[], bound0: ReadonlySet<string>, lists = false): Plan {
    return this.planned(items, bound0, lists, "=", () => this.plan(items, bound0, undefined, [], undefined, lists ? this.places(items, bound0) : undefined));
  }
  private planned(items: BodyItem[], bound0: ReadonlySet<string>, lists: boolean, as: string, make: () => Plan): Plan {
    let m = this.planCache.get(items);
    if (!m) { m = new Map(); this.planCache.set(items, m); }
    const k = as + (lists ? "%" : "") + [...bound0].sort().join(",");
    let p = m.get(k);
    if (!p) { p = make(); m.set(k, p); }
    return p;
  }

  /**
   * An atom that reads a table worked out along the way: some variables, and a weight for
   * them (eliminate.ts). The table is no relation of the program, so only this atom knows it.
   */
  scratch(vars: string[], loc: Loc): { rel: string; weight: string; item: BodyItem } {
    const n = ++this.ids.scratch, rel = `%sum${n}`, weight = `_%w${n}`;
    const item: BodyItem = { k: "atom", atom: { rel, args: [...vars, weight].map((name) => ({ k: "var", name, loc })), loc }, loc };
    this.asIs(item);
    return { rel, weight, item };
  }
  /** An item made from a normalized one: there is nothing more to do to it. */
  asIs(item: BodyItem): BodyItem { this.normCache.set(item, item); return item; }

  private eliminations = new WeakMap<Expr, Map<string, Elimination | null>>();
  /** How `sum`, `len` or `count` of a comprehension can be worked out one variable at a time, if it can. */
  elimination(e: Extract<Expr, { k: "call" }>, fn: string, bound: ReadonlySet<string>): Elimination | null {
    if (!TOTALS.has(fn)) return null;
    let m = this.eliminations.get(e);
    if (!m) { m = new Map(); this.eliminations.set(e, m); }
    const k = [...bound].sort().join(",");
    let out = m.get(k);
    if (out === undefined) { out = Elimination.of(this, e, fn, bound); m.set(k, out); }
    return out;
  }

  /**
   * `sum`, `len` or `count` of a comprehension. Its solutions are added up as they come, but
   * if there turn out to be many, one variable at a time may take far less (eliminate.ts).
   * Which is quicker can't be told ahead, so each gets a share of the candidates in turn.
   */
  private total(e: Extract<Expr, { k: "call" }>, f: Builtin, env: Env, ctx: Ctx): Value {
    const comp = e.args[0] as Extract<Expr, { k: "comp" }>;
    const each = () => this.call(f, [this.eval(comp, env, ctx)], e.loc, ctx);
    const names = env.names(), used = refs(comp);
    const way = this.elimination(e, f.name, new Set([...used].filter((n) => names.has(n))));
    if (!way) return each();
    let tooMany: FloorError | undefined;
    for (let most = this.addFirst; ; most = Math.max(most, 5_000) * 40) {
      if (!tooMany) try {
        const v = this.within(most, each);
        if (v !== undefined) return v;
      } catch (err) {
        if (!(err instanceof TooManyResults)) throw err;
        tooMany = err;
      }
      let gaveUp = false;
      const v = this.within(tooMany ? Infinity : 20 * Math.max(most, 5_000), () => { const n = way.run(env, ctx); gaveUp = n === undefined; return n; });
      if (v !== undefined) return v;
      if (gaveUp) { if (tooMany) throw tooMany; return each(); }
    }
  }

  /** The rows an atom step looks at, if they are listed. */
  rows(s: Extract<Step, { k: "atom" }>, env: Env, ctx: Ctx): readonly Tuple[] | undefined {
    const set = s.delta ? ctx.db?.delta?.(s.rel) : ctx.db && factsOf(ctx.db, s.rel, s.args);
    if (set instanceof LazySet) return undefined;
    const cols: number[] = [], vals: Value[] = [];
    s.args.forEach((a, j) => {
      if (a.k === "wild" || (isPattern(a) && (hasWild(a) || ![...patVars(a)].every((n) => env.has(n))))) return;
      cols.push(j);
      vals.push(this.eval(a, env, ctx));
    });
    return set?.lookup(cols, vals) ?? [];
  }

  /**
   * Run a planned body, calling `emit` for each solution (may repeat). `b`: what is known
   * about the variables still to come, once a search has started (search.ts).
   */
  run(steps: Plan["steps"], i: number, env: Env, ctx: Ctx, emit: (env: Env) => void, b?: Bounds): void {
    if (i === steps.length) { emit(env); return; }
    const s = steps[i], search = this.exhaustive ? undefined : steps.search;
    if (search && !b && i === search.start) {
      const begun = search.begin(steps, env, ctx, this);
      if (!begun) return;
      b = begun;
    }
    /** Go on with a candidate's values, unless they leave nothing for a later step. */
    const go = (env2: Env) => {
      const b2 = b && search!.after(b, i, env2);
      if (b2 !== null) this.run(steps, i + 1, env2, ctx, emit, b2);
    };
    switch (s.k) {
      case "guard": {
        let ok: boolean;
        try { ok = this.truth(this.eval(s.e, env, ctx), s.loc, "A condition"); } catch (err) { this.failed(err, steps, i, env, ctx); return; }
        if (ok) this.run(steps, i + 1, env, ctx, emit, b);
        return;
      }
      case "bind": {
        if (s.solve) {
          let found: Env[];
          try { found = this.solver.solve(s.pat, this.eval(s.e, env, ctx), env, ctx); } catch (err) { this.failed(err, steps, i, env, ctx); return; }
          for (const env2 of found) { this.count(s.loc); go(env2); }
          return;
        }
        let env2: Env | null;
        try { env2 = this.match(s.pat, this.eval(s.e, env, ctx), env); } catch (err) { this.failed(err, steps, i, env, ctx); return; }
        if (env2) go(env2);
        return;
      }
      case "in": {
        const only = s.place === undefined ? undefined : env.get(s.place); // looking for the element at one position
        // `len(xs) in [1, 2]`: a value, which can read facts, not a pattern
        const value = isPattern(s.pat) ? undefined : this.eval(s.pat, env, ctx);
        const element = (v: Value, j: number) => {
          if (only !== undefined && only !== j) return;
          this.count(s.loc);
          const env2 = value === undefined ? this.match(s.pat, v, env) : equals(value, v) ? env : null;
          if (env2) go(s.place === undefined || only !== undefined ? env2 : env2.with(s.place, j));
        };
        if (s.pat.k === "var") {
          // x has its value already: is it in the range?
          const v = env.get(s.pat.name), ends = v === undefined ? undefined : this.ends(s.e, env, ctx);
          if (ends) {
            if (typeof v === "number" && Number.isInteger(v) && v >= ends[0] && v < ends[1]) element(v, v - ends[0]);
            return;
          }
        }
        const r = b && search!.range(b, i);
        if (r) {
          for (let v = r.from; v <= r.to; v++) element(v, v - r.first);
          return;
        }
        let xs: Value | undefined = b?.lists.get(i);
        if (!xs) try {
          xs = this.eval(s.e, env, ctx);
          if (!Array.isArray(xs)) throw new FloorError(`'in' needs a list but got ${typeName(xs)} ${show(xs)}`, s.e.loc);
        } catch (err) { this.failed(err, steps, i, env, ctx); return; }
        const list = xs as Value[];
        for (let j = 0; j < list.length; j++) if (!b || search!.element(b, i, list[j])) element(list[j], j);
        return;
      }
      case "atom": case "not": {
        if (!ctx.db) throw new FloorError(PURE_MSG, s.loc);
        const set = s.k === "atom" && s.delta ? ctx.db.delta?.(s.rel) : s.k === "not" && ctx.db.negGet ? ctx.db.negGet(s.rel) : factsOf(ctx.db, s.rel, s.args);
        const cols: number[] = [];
        const vals: Value[] = [];
        const free: number[] = [];
        try {
          s.args.forEach((a, j) => {
            if (a.k === "wild") return;
            if (isPattern(a) && (hasWild(a) || ![...patVars(a)].every((n) => env.has(n)))) { free.push(j); return; }
            cols.push(j);
            vals.push(this.eval(a, env, ctx));
          });
        } catch (err) { this.failed(err, steps, i, env, ctx); return; }
        if (s.k === "not") {
          let found = false;
          if (set) {
            found = set.some(cols, vals, (t) => free.every((j) => this.match(s.args[j], t[j], env)));
          }
          if (!found) this.run(steps, i + 1, env, ctx, emit, b);
          return;
        }
        if (!set) return;
        const row = (t: Tuple) => {
          if (b && !search!.row(b, i, t)) return;
          this.count(s.loc);
          let env2: Env | null = env;
          for (const j of free) {
            env2 = this.match(s.args[j], t[j], env2);
            if (!env2) break;
          }
          if (env2) go(env2);
        };
        if (set instanceof LazySet) set.some(cols, vals, (t) => { row(t); return false; });
        else for (const t of [...set.lookup(cols, vals)]) row(t);
        return;
      }
    }
  }

  /** The ends of `range(a, b)`, if that is what an expression is and it doesn't fail. */
  private ends(e: Expr, env: Env, ctx: Ctx): [number, number] | undefined {
    if (e.k !== "call" || e.fn.k !== "var" || e.args.length !== 2 || env.has(e.fn.name)) return undefined;
    const f = this.globals.get(e.fn.name);
    if (!(f instanceof Builtin) || f.name !== "range") return undefined;
    try {
      const [from, to] = e.args.map((a) => this.eval(a, env, ctx)) as [number, number];
      return Number.isSafeInteger(from) && Number.isSafeInteger(to) && to - from <= RANGE ? [from, to] : undefined;
    } catch (err) {
      if (err instanceof FloorError && !err.fatal) return undefined; // evaluating it again reports it
      throw err;
    }
  }

  private rests = new WeakMap<Step[], Map<string, Plan["steps"]>>();
  /**
   * Step `i` failed for these bindings. The failure counts only if the rest of the query
   * holds for them: `1 / x > 2, x != 0` has no answer for x = 0, whichever condition is
   * tried first. So run the other steps, leaving out what needs a value the failed step
   * should have given, and report the failure at the first answer.
   */
  private failed(err: unknown, steps: Step[], i: number, env: Env, ctx: Ctx): void {
    if (!(err instanceof FloorError) || err.fatal) throw err;
    const s = steps[i];
    this.nameRow(err, s.k === "atom" || s.k === "not" ? s.args : [s.e], env);
    const gives = (x: Step): Set<string> => {
      const out = new Set<string>();
      if (x.k === "bind" && x.solve) refs(x.pat, out);
      else if (x.k === "bind" || x.k === "in") patVars(x.pat, out);
      else if (x.k === "atom") x.args.forEach((a) => isPattern(a) && patVars(a, out));
      return out;
    };
    const needs = (x: Step): Set<string> => {
      const out = new Set<string>();
      if (x.k === "atom") x.args.forEach((a) => !isPattern(a) && refs(a, out));
      else if (x.k === "not") x.args.forEach((a) => refs(a, out));
      else refs(x.e, out);
      if (x.k === "bind" && !x.solve && !isPattern(x.pat)) refs(x.pat, out);
      return out;
    };
    const lost = new Set([...gives(s)].filter((n) => !env.has(n) && !(s.k === "bind" && s.solve && this.globals.has(n))));
    const without = [...lost].join(","), left = steps.slice(i + 1);
    const rest: Plan["steps"] = [];
    for (;;) {
      const j = left.findIndex((x) => ![...needs(x)].some((n) => lost.has(n)));
      if (j < 0) break;
      const [x] = left.splice(j, 1);
      gives(x).forEach((n) => lost.delete(n));
      rest.push(x);
    }
    if (rest.length) {
      // narrow what is left too: with one condition gone, it can be a large search
      const bound = new Set(rest.flatMap((x) => [...needs(x), ...gives(x)]).filter((n) => env.has(n)));
      const k = `${i}:${without}:${[...bound].sort().join(",")}`;
      let m = this.rests.get(steps);
      if (!m) { m = new Map(); this.rests.set(steps, m); }
      let known = m.get(k);
      if (!known) { known = rest; known.search = Search.of(rest, bound, this); m.set(k, known); }
      this.run(known, 0, env, ctx, () => { throw err; });
    } else throw err;
  }

  /** Say which values an expression failed for: `Division by zero, where x = 4`. */
  nameRow(err: FloorError, exprs: Expr[], env: Env): void {
    if (err.named) return;
    err.named = true;
    const names = new Set<string>();
    exprs.forEach((e) => refs(e, names));
    // a variable of a rule that was put in place here (demand.ts) goes by its name there
    const plain = (n: string) => n.replace(/^_%\d+\./, "");
    const vals = [...names].filter((n) => env.has(n) && !plain(n).startsWith("_%") && !n.startsWith("%")).slice(0, 4).map((n) => [n, env.get(n)!] as const).filter(([, v]) => !isFn(v));
    if (!vals.length) return;
    const short = (v: Value) => { const t = show(v); return t.length > 60 ? `${t.slice(0, 57)}...` : t; };
    const said = vals.map(([n, v]) => `${ownName(plain(n))} = ${short(v)}`);
    err.message += `, where ${said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}` : said[0]}`;
  }

  /**
   * All distinct solutions of a query body, in a deterministic order. Names already
   * bound in `env` act as inputs; every other variable is an output. With `lists`, an
   * element of a list is a solution of its own, and they come in the list's order.
   */
  solutions(body: BodyItem[], env: Env, ctx: Ctx, loc?: Loc, lists = false): Env[] {
    return this.search(body, env, ctx, loc, lists).found;
  }

  /**
   * The solutions; with `partial`, those found before the allowance ran out if it does.
   * Each is an answer, checked in full, but a missing one means nothing.
   */
  search(body: BodyItem[], env: Env, ctx: Ctx, loc?: Loc, lists = false, partial = false): { found: Env[]; complete: boolean } {
    const mentioned = new Set<string>();
    for (const it of body) itemRefs(it, mentioned, new Set());
    const envNames = env.names();
    const bound0 = new Set([...mentioned].filter((n) => envNames.has(n)));
    let plan: Plan;
    try {
      plan = this.cachedPlan(body, bound0, lists);
    } catch (err) {
      if (err instanceof FloorError && !err.loc) err.loc = loc;
      throw err;
    }
    const seen = new Map<string, { env: Env; vals: Value[] }>();
    let complete = true;
    try {
      this.run(plan.steps, 0, env, ctx, (e) => {
        const vals = plan.locals.map((n) => e.get(n)!);
        const k = vals.map((v) => key(v)).join("\u0001");
        if (!seen.has(k)) seen.set(k, { env: e, vals });
        if (seen.size > 100000) throw new TooManyResults("Query produced more than 100000 results", loc);
      });
    } catch (err) {
      if (!partial || !(err instanceof FloorError) || !err.fatal) throw err;
      complete = false;
    }
    return { found: [...seen.values()].sort((a, b) => compareLists(a.vals, b.vals)).map((x) => x.env), complete };
  }

  /** `rel(args)` used as a true/false expression: does any matching tuple exist? */
  atomTest(atom: Atom, env: Env, ctx: Ctx): boolean {
    if (!ctx.db) throw new FloorError(PURE_MSG, atom.loc);
    let items = this.atomItems.get(atom);
    if (!items) { items = [{ k: "atom", atom, loc: atom.loc }]; this.atomItems.set(atom, items); }
    return this.holds(items, env, ctx);
  }

  /** Does a query have a solution? Stops at the first. */
  private holds(items: BodyItem[], env: Env, ctx: Ctx): boolean {
    let found = false;
    const mentioned = queryNames(items);
    const envNames = env.names();
    const plan = this.cachedPlan(items, new Set([...mentioned].filter((n) => envNames.has(n))));
    try {
      this.run(plan.steps, 0, env, ctx, () => { found = true; throw STOP; });
    } catch (e) {
      if (e !== STOP) throw e;
    }
    return found;
  }
}

const STOP = Symbol("stop");

/** The functions of a list that a large comprehension needn't be listed for (see Interp.total). */
const TOTALS = new Set(["sum", "len", "count"]);

class TooManyResults extends FloorError {}

/** What rel[key] gives for a row: its one other column, or a record of the other columns. */
export function keyedValue(row: readonly Value[], k: { keys: number[]; cols: string[] }): Value {
  const rest = k.cols.map((_, i) => i).filter((i) => !k.keys.includes(i));
  if (rest.length === 1) return row[rest[0]];
  return new Rec(Object.fromEntries(rest.map((i) => [k.cols[i], row[i]])));
}

/** A call to %empty, which `forall` and `not (...)` compile to (formulas.ts). */
export function isEmptyCall(e: Expr): e is Extract<Expr, { k: "call" }> {
  return e.k === "call" && e.fn.k === "var" && e.fn.name === "%empty";
}

/** Does an expression (not a pattern) use `_` outside comprehensions and lambdas? */
function hasWildExpr(e: Expr): boolean {
  let found = false;
  nameWilds(e, () => { found = true; return "_"; });
  return found;
}

/** The expression with each `_` (outside comprehensions and lambdas) replaced by a fresh variable. */
function nameWilds(e: Expr, fresh: () => string): Expr {
  const go = (x: Expr): Expr => {
    switch (x.k) {
      case "wild": return { k: "var", name: fresh(), loc: x.loc };
      case "ctor": return { ...x, args: x.args.map(go) };
      case "list": return { ...x, items: x.items.map(go), ...(x.rest ? { rest: go(x.rest) } : {}) };
      case "record": return { ...x, fields: x.fields.map((f) => ({ ...f, value: go(f.value) })) };
      case "call": return { ...x, args: x.args.map(go) };
      case "binary": return { ...x, l: go(x.l), r: go(x.r) };
      case "unary": return { ...x, e: go(x.e) };
      default: return x; // match and let patterns keep their own _
    }
  };
  return go(e);
}

function insideCompOnly(e: Expr, n: string): boolean {
  // true if every occurrence of n in e is inside a comprehension
  const outside = new Set<string>();
  const walk = (x: Expr): void => {
    if (x.k === "comp") return;
    if (x.k === "var") { outside.add(x.name); return; }
    for (const v of Object.values(x)) {
      if (v && typeof v === "object") {
        if (Array.isArray(v)) v.forEach((c) => c && typeof c === "object" && "k" in c && walk(c as Expr));
        else if ("k" in v && "loc" in v) walk(v as Expr);
      }
    }
  };
  walk(e);
  return !outside.has(n);
}

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

export { isFn };

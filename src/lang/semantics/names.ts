// Names and constructors that nothing defines, found before the program runs.
//
// A rule's own query is checked when it is planned. This finds the rest: in functions, in
// what an actor does, in reactions and `at` blocks, and in the comprehensions inside any of
// them, a rule's too. Each is an error only if running the code would certainly fail: the
// names in scope here are the ones that are bound when it runs.

import type { Arm, BodyItem, Decl, Expr, Stmt } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { SENDER } from "./clauses.ts";
import { isPattern, patVars, queryNames, type Interp } from "./interp.ts";

type Scope = ReadonlySet<string>;
const NOTHING: Scope = new Set();

export class Names {
  constructor(private readonly interp: Interp, private readonly report: (e: FloorError) => void) {}

  /** Everything in a declaration but the queries that are planned as rules. */
  decl(d: Decl) {
    switch (d.k) {
      case "fn": this.expr(d.body, new Set(d.params)); break;
      case "actor":
        for (const s of d.state) this.expr(s.init, new Set(d.params));
        for (const h of d.handlers) this.stmts(h.body, new Set([SENDER, ...d.params, ...d.state.map((s) => s.name), ...h.params]));
        break;
      case "at": this.stmts(d.block, NOTHING); break;
    }
  }

  /** What is inside a planned query: its comprehensions. `vars`: the variables it binds. */
  inside(body: BodyItem[], vars: Iterable<string>, others: Expr[] = []) {
    const scope = new Set(vars);
    const comps = (e: Expr) => this.expr(e, scope, true);
    this.items(body, comps);
    others.forEach(comps);
  }

  /** `planned`: its own names are checked already, but not those of the queries in it. */
  expr(e: Expr, scope: Scope, planned = false) {
    const go = (x: Expr, s = scope) => this.expr(x, s, planned);
    const plus = (names: Iterable<string>) => new Set([...scope, ...names]);
    switch (e.k) {
      case "var": if (!planned) this.name(e.name, e.loc, scope); break;
      case "str": e.parts.forEach((p) => typeof p !== "string" && go(p)); break;
      case "ctor": {
        const wrong = this.interp.kinds.has(e.name) ? null : this.interp.wrongCtor(e);
        if (wrong) this.report(wrong);
        e.args.forEach((a) => go(a));
        break;
      }
      case "list": e.items.forEach((a) => go(a)); if (e.rest) go(e.rest); break;
      case "record": if (e.spread) go(e.spread); e.fields.forEach((f) => go(f.value)); break;
      case "field": go(e.obj); break;
      case "call":
        if (e.fn.k !== "var") go(e.fn);
        else if (!planned && !this.known(e.fn.name, scope) && !this.interp.isRel(e.fn.name)) this.report(new FloorError(this.interp.unknown("function or relation", e.fn.name, e.fn.loc), e.fn.loc));
        e.args.forEach((a) => go(a));
        break;
      case "qcall": case "lookup": (e.k === "qcall" ? e.args : e.keys).forEach((a) => go(a)); break;
      case "unary": go(e.e); break;
      case "binary": go(e.l); go(e.r); break;
      case "if": go(e.cond); go(e.t); go(e.e); break;
      case "let": go(e.value); go(e.body, plus(patVars(e.pat))); break;
      case "match": go(e.e); this.arms(e.arms, scope, (b, s) => go(b, s), planned); break;
      case "lambda": go(e.body, plus(e.params)); break;
      case "comp": this.query(e.body, scope, !e.once, (s) => this.expr(e.head, s)); break;
    }
  }

  stmts(stmts: Stmt[], outer: Scope) {
    const scope = new Set(outer);
    const go = (e: Expr) => this.expr(e, scope);
    for (const s of stmts) {
      switch (s.k) {
        case "assign": go(s.e); break;
        case "let": go(s.e); patVars(s.pat, scope); break;
        case "spawn": s.args.forEach(go); scope.add(s.name); break;
        case "insert": case "retract": s.atom.args.forEach(go); break;
        case "send": go(s.target); s.args.forEach(go); break;
        case "emit": s.args.forEach(go); break;
        case "if": go(s.cond); this.stmts(s.then, scope); if (s.else) this.stmts(s.else, scope); break;
        case "for": this.query(s.body, scope, true, (inner) => this.stmts(s.block, inner)); break;
        case "match": go(s.e); this.arms(s.arms, scope, (b, inner) => this.stmts(b, inner)); break;
      }
    }
  }

  private arms<B>(arms: Arm<B>[], scope: Scope, body: (b: B, scope: Scope) => void, planned = false) {
    for (const a of arms) {
      const inner = new Set([...scope, ...patVars(a.pat)]);
      if (a.guard) this.expr(a.guard, inner, planned);
      body(a.body, inner);
    }
  }

  /** A query that runs where `scope` is bound: planned as it will be then, which finds what nothing binds. */
  private query(body: BodyItem[], scope: Scope, lists: boolean, then: (scope: Scope) => void) {
    let vars: Scope;
    try {
      const plan = this.interp.writtenPlan(body, new Set([...queryNames(body)].filter((n) => scope.has(n))), lists);
      vars = new Set([...scope, ...plan.locals]);
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      this.report(e);
      return;
    }
    this.items(body, (e) => this.expr(e, vars, true));
    then(vars);
  }

  /** Each expression of a query that isn't a pattern. */
  private items(body: BodyItem[], f: (e: Expr) => void) {
    for (const it of body) {
      const es = it.k === "atom" || it.k === "not" ? it.atom.args : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : [it.pat, it.e];
      for (const e of es) if (!isPattern(e)) f(e);
    }
  }

  private known(n: string, scope: Scope) { return scope.has(n) || this.interp.globals.has(n); }

  private name(n: string, loc: Loc, scope: Scope) {
    if (this.known(n, scope)) return;
    this.report(new FloorError(this.interp.isRel(n) ? `'${n}' is a relation; query it like ${n}(...)` : this.interp.unknown("name", n, loc), loc));
  }
}

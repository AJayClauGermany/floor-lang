// Notation only. Classify names once per scope, independently of premise order.
// The parser checks written markers; the printer decorates a throwaway copy.
import type { BodyItem, Decl, Expr, Given, Stmt, TestItem, TestQuery } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { BUILTINS } from "../semantics/builtins.ts";
import { declaredParams, definedNames, relationParams, relationRefs } from "../semantics/generics.ts";
import { handlerNames, patNames, rewriteBody, rewriteExpr, rewriteStmts, type Rewrite } from "../core/rewrite.ts";

export type Marks = Map<number, { mark: string; name: string; loc: Loc }>;

export class Sigils {
  private functions = new Set(BUILTINS.keys());
  /** Names of values, which are never marked: a query compares with one instead of binding it. */
  private constants = new Set<string>();
  /** The file's own functions, which a query compares with too. */
  private own = new Set<string>();
  private empty = new Set<string>();
  /** Relation parameters, and relations passed to them: names of relations, never marked. */
  private params = new Map<string, number[]>();
  private defined = new Set<string>();
  private relNames = new Set<Expr>();
  /** Imported names. The file doesn't say what each one is, so one used as a value is taken to be a function. */
  private imported = new Set<string>();

  constructor(private explicit: boolean, decls?: Decl[], private marks: Marks = new Map()) {
    for (const d of decls ?? []) if (d.k === "fn" && !d.constant) { this.functions.add(d.name); this.own.add(d.name); }
    for (const d of decls ?? []) if (d.k === "fn" && d.constant) this.constants.add(d.name);
    for (const d of decls ?? []) if (d.k === "import") for (const i of d.items) this.imported.add(i.as ?? i.name);
    if (decls) {
      const rules = decls.filter((d): d is Extract<Decl, { k: "rule" }> => d.k === "rule");
      this.params = relationParams(rules, declaredParams(decls)).params;
      this.defined = definedNames({ decls });
      for (const n of this.imported) this.defined.add(n);
      for (const r of rules) if (!this.params.has(r.head.rel)) this.defined.add(r.head.rel);
    }
    // Console fragments rely on the running program to resolve user functions.
    if (!decls) for (const { mark, name } of marks.values()) if (mark === "&") { this.functions.add(name); this.own.add(name); }
  }

  private scope(fields = this.empty, logical?: Set<string>): Rewrite {
    const visit: Rewrite = (e, locals) => {
      // Direct calls keep their ordinary spelling, unlike passing a function.
      if (e.k === "call" && e.fn.k === "var") {
        return { ...e, args: e.args.map(a => rewriteExpr(a, locals, visit)) };
      }
      if (e.k !== "var" || locals.has(e.name) || this.relNames.has(e)) return null;
      const name = e.name;
      if (this.constants.has(name) && !fields.has(name)) return null;
      const prefix = fields.has(name) ? (this.explicit ? "$" : "")
        : logical?.has(name) ? "?" : this.functions.has(name) || this.imported.has(name) ? "&" : logical ? "?" : "";
      const mark = this.marks.get(e.loc.offset)?.mark;
      // an imported function can be compared with in a query as well, and only its own file says that it is one
      if (mark === prefix || (mark === "&" && this.imported.has(name) && prefix === "?")) this.marks.delete(e.loc.offset);
      return prefix ? { ...e, name: prefix + name } : null;
    };
    visit.query = body => {
      // A query pattern may bind a name also used by a function of the library's, but not one of the file's own.
      const bindings = new Set(logical);
      const flat = (items: TestQuery[]): TestQuery[] => items.flatMap(it => it.k === "at" ? [it, ...flat(it.items)] : it.k === "given" ? flat(it.items) : [it]);
      for (const it of flat(body)) {
        if (it.k === "at") { if (it.tick.k === "var") bindings.add(it.tick.name); continue; }
        if (it.k === "atom" && !this.functions.has(it.atom.rel)) {
          it.atom.args.forEach(a => { if (!this.relNames.has(a)) patNames(a, bindings); });
        } else if (it.k === "bind" || it.k === "in") patNames(it.pat, bindings);
        else if (it.k === "guard" && (it.e.k === "ctor" || it.e.k === "qcall")) {
          it.e.args.forEach(a => patNames(a, bindings));
        }
      }
      for (const n of this.own) if (!logical?.has(n)) bindings.delete(n);
      return this.scope(fields, bindings);
    };
    return visit;
  }

  expr(e: Expr) { return rewriteExpr(e, this.empty, this.scope()); }
  stmts(ss: Stmt[]) { return rewriteStmts(ss, this.empty, this.scope()); }
  query<T extends TestQuery[]>(body: T) { return rewriteBody(body, this.empty, this.scope().query!(body)) as T; }

  private test(it: TestItem): TestItem {
    if (it.k === "expect") return { ...it, body: this.query(it.body) };
    if (it.k === "given") return { ...it, decl: this.decl(it.decl) as Given };
    const facts = it.facts && this.query(it.facts.map((atom) => ({ k: "atom" as const, atom, loc: atom.loc })));
    return { ...it, ...(facts ? { facts: facts.map((x) => (x as Extract<BodyItem, { k: "atom" }>).atom) } : {}) };
  }

  decl(d: Decl): Decl {
    this.relNames = relationRefs(d, this.params, this.defined, (n) => this.functions.has(n));
    switch (d.k) {
      case "fn": {
        const locals = new Set(handlerNames(d)), visit = this.scope();
        const guard = d.guard && rewriteExpr(d.guard, locals, visit);
        return { ...d, guard, body: rewriteExpr(d.body, locals, visit) };
      }
      case "show": return { ...d, body: this.query(d.body) };
      case "at": return { ...d, block: this.stmts(d.block) };
      case "spawn": return { ...d, args: d.args.map(a => this.expr(a)) };
      case "fact": return { ...d, atoms: d.atoms.map(a => ({ ...a, args: a.args.map(x => this.expr(x)) })) };
      case "test": return { ...d, items: d.items.map(it => this.test(it)) };
      case "rule": case "when": case "check": {
        const visit = this.scope().query!(d.body);
        const body = rewriteBody(d.body, this.empty, visit);
        const ex = (x: Expr) => rewriteExpr(x, this.empty, visit);
        if (d.k === "rule") return { ...d, body, head: { ...d.head, args: d.head.args.map(ex) } };
        if (d.k === "when") return { ...d, body, block: rewriteStmts(d.block, this.empty, visit) };
        return { ...d, body, message: ex(d.message) };
      }
      case "actor": {
        const fields = new Set(d.state.map(s => s.name));
        const visit = this.scope(fields);
        const params = new Set(d.params);
        const state = d.state.map(s => ({ ...s, init: rewriteExpr(s.init, params, visit) }));
        const handlers = d.handlers.map(h => {
          const locals = new Set([...params, ...handlerNames(h), "sender"]);
          const guard = h.guard && rewriteExpr(h.guard, locals, visit);
          const body = rewriteStmts(h.body, locals, visit);
          return { ...h, body, guard };
        });
        return { ...d, state, handlers };
      }
      default: return d;
    }
  }

  check() {
    for (const { mark, loc } of this.marks.values()) {
      const role = mark === "?" ? "a query variable" : mark === "$" ? "an actor state field" : "a function passed as a value";
      throw new FloorError(`Use '${mark}' only for ${role}.`, loc, "syntax");
    }
  }
}

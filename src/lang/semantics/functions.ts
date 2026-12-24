// Functions as values in queries. Two things a query can say about them are written out here,
// before the checker plans anything:
//
//   strategy(copy)                 a function the file defines means that function, as a
//                                  constant's name means its value: these are its rows
//   strategy(f), f(seen)           a name that holds a function can be called, also as a condition
//
// A name of the library's, like `first` or `round`, is still a variable in a query: there are
// many of them, and nobody should have to know them all to choose a name.
//
// Rows hold functions that have a name (values.ts, `unstorable`), so these can be asked about.

import type { BodyItem, Decl, Expr, Program, Stmt, TestQuery } from "../core/model.ts";
import { isPattern, patNames, rewriteBody, rewriteDecl, rewriteExpr, rewriteStmts, type Rewrite } from "../core/rewrite.ts";

/**
 * Whether a declaration is the main file's, where every name of the linked program is one it
 * defines or imports. In another file such a name can be a variable's as well, so linking
 * marks there what names a function or a constant (lang/modules.ts).
 */
export const inMainFile = (d: Decl) => d.loc.file === undefined;

/** The functions of a program's files, by the name they have in it. */
export const functionNames = (decls: readonly Decl[]): ReadonlySet<string> => new Set(decls.flatMap((d) => (d.k === "fn" && !d.constant && !d.lib ? [d.name] : [])));

const NONE: ReadonlySet<string> = new Set();

/** `defined`: whether a name is a relation's, or a function's. */
export function nameFunctions(ast: Program, functions: ReadonlySet<string>, defined: (name: string) => boolean): { ast: Program; written: Map<Decl, Decl> } {
  const written = new Map<Decl, Decl>();
  const decls = ast.decls.map((d) => {
    const it = new Queries(inMainFile(d) ? functions : NONE, defined);
    const out = rewriteDecl(d, it.visitor());
    if (!it.changed) return d;
    written.set(out, d);
    return out;
  });
  return { ast: written.size ? { ...ast, decls } : ast, written };
}

/** The same for a query, statements or an expression from outside the program. */
export function nameInput<T extends object>(x: T, functions: ReadonlySet<string>, defined: (name: string) => boolean): T {
  const it = new Queries(functions, defined), f = it.visitor();
  const out = !Array.isArray(x) ? rewriteExpr(x as unknown as Expr, NONE, f)
    : x.some((s) => QUERY.has((s as BodyItem).k)) ? rewriteBody(x as BodyItem[], NONE, f.query!(x as BodyItem[])) : rewriteStmts(x as Stmt[], NONE, f);
  return it.changed ? out as unknown as T : x;
}
const QUERY = new Set<TestQuery["k"]>(["atom", "not", "bind", "in", "guard", "forall", "at", "given"]);

class Queries {
  changed = false;
  constructor(private readonly functions: ReadonlySet<string>, private readonly defined: (n: string) => boolean) {}

  /** `bound`: what the queries around bind. */
  visitor(bound: ReadonlySet<string> = NONE, inQuery = false): Rewrite {
    const visit: Rewrite = (e, hidden) => {
      // what is called is a function already, or a relation in a condition: `strategy(copy) or strategy(sly)`
      if (e.k === "call" && e.fn.k === "var") return { ...e, args: e.args.map((a) => rewriteExpr(a, hidden, visit)) };
      if (!inQuery || e.k !== "var" || e.fn || hidden.has(e.name) || !this.functions.has(e.name)) return null;
      this.changed = true;
      return { ...e, fn: true };
    };
    visit.query = (body) => this.visitor(this.binds(body, new Set(bound)), true);
    visit.items = (body, hidden) => body.map((it) => this.item(it, bound, hidden));
    return visit;
  }

  private item(it: TestQuery, bound: ReadonlySet<string>, hidden: ReadonlySet<string>): TestQuery {
    if ((it.k !== "atom" && it.k !== "not") || it.prev || it.once) return it;
    const { rel, args, loc } = it.atom;
    if ((!bound.has(rel) && !hidden.has(rel)) || this.defined(rel)) return it;
    this.changed = true;
    const call: Expr = { k: "call", fn: { k: "var", name: rel, loc }, args, loc };
    return { k: "guard", e: it.k === "atom" ? call : { k: "unary", op: "not", e: call, loc: it.loc }, loc: it.loc };
  }

  private binds(body: TestQuery[], out: Set<string>): Set<string> {
    const pat = (e: Expr) => {
      if (!isPattern(e)) return;
      const names = new Set<string>();
      patNames(e, names);
      for (const n of names) if (!this.functions.has(n)) out.add(n);
    };
    for (const it of body) {
      switch (it.k) {
        case "atom": if (this.defined(it.atom.rel)) it.atom.args.forEach(pat); break;
        case "bind": pat(it.pat); pat(it.e); break;
        case "in": pat(it.pat); break;
        case "forall": this.binds(it.cond, out); break;
        case "at": this.binds(it.items, out); pat(it.tick); break;
        case "gather": out.add(it.name); break;
        case "asked": it.names.forEach((n) => out.add(n)); break;
      }
    }
    return out;
  }
}

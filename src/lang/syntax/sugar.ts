// Scope-aware rewriting of actor handlers, shared by the parser and the printer.
//
// In the "self" assignment style an actor's fields are written `self.balance`. In the
// model they are plain names. The printer turns a field name into `self.name` where
// the name isn't shadowed by a local; the parser turns `self.name` back. Both use
// the walker in core/rewrite.ts, so they agree on what is shadowed.

import { rewriteExpr, rewriteStmts } from "../core/rewrite.ts";
import type { Expr, Stmt } from "../core/model.ts";

/** `self.f` (for a field f) to the plain name f. */
export function desugarSelf(stmts: Stmt[], fields: ReadonlySet<string>, params: string[]): Stmt[] {
  return rewriteStmts(stmts, new Set(params), (e, shadow) => {
    if (e.k === "field" && e.obj.k === "self" && fields.has(e.name) && !shadow.has(e.name)) {
      return { k: "var", name: e.name, loc: e.loc };
    }
    return null;
  });
}

/** `desugarSelf` for one expression, such as a handler clause's guard. */
export function desugarSelfExpr(e: Expr, fields: ReadonlySet<string>, params: string[]): Expr {
  return rewriteExpr(e, new Set(params), (x, shadow) =>
    x.k === "field" && x.obj.k === "self" && fields.has(x.name) && !shadow.has(x.name) ? { k: "var", name: x.name, loc: x.loc } : null);
}

/** `sugarSelf` for one expression. */
export function sugarSelfExpr(e: Expr, fields: ReadonlySet<string>, params: string[]): Expr {
  return rewriteExpr(e, new Set(params), (x, shadow) =>
    x.k === "var" && fields.has(x.name) && !shadow.has(x.name) ? { k: "field", obj: { k: "self", loc: x.loc }, name: x.name, loc: x.loc } : null);
}

/** The plain name f (for a field f) to `self.f`. */
export function sugarSelf(stmts: Stmt[], fields: ReadonlySet<string>, params: string[]): Stmt[] {
  return rewriteStmts(stmts, new Set(params), (e, shadow) => {
    if (e.k === "var" && fields.has(e.name) && !shadow.has(e.name)) {
      return { k: "field", obj: { k: "self", loc: e.loc }, name: e.name, loc: e.loc };
    }
    return null;
  });
}

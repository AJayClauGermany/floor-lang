// Scope-aware rewriting of actor handlers, shared by the parser and the printer.
//
// In the "self" assignment style an actor's fields are written `self.balance`. In the
// model they are plain names. The printer turns a field name into `self.name` where
// the name isn't shadowed by a local; the parser turns `self.name` back. Both use
// this walker, so they agree on what is shadowed.

import type { Arm, BodyItem, Expr, Handler, Stmt } from "../core/model.ts";

export interface Rewrite {
  (e: Expr, shadowed: ReadonlySet<string>): Expr | null;
  query?(body: BodyItem[]): Rewrite;
}

export function patNames(p: Expr, out: Set<string>) {
  switch (p.k) {
    case "var": out.add(p.name); break;
    case "ctor": p.args.forEach((a) => patNames(a, out)); break;
    case "list": p.items.forEach((a) => patNames(a, out)); if (p.rest) patNames(p.rest, out); break;
  }
}

/** Rewrite every expression in a handler body. `f` returns a replacement or null to recurse. */
export function rewriteStmts(stmts: Stmt[], shadow0: ReadonlySet<string>, f: Rewrite): Stmt[] {
  let shadow = new Set(shadow0);
  const ex = (e: Expr) => rewriteExpr(e, shadow, f);
  return stmts.map((s): Stmt => {
    switch (s.k) {
      case "assign": return { ...s, e: ex(s.e) };
      case "let": {
        const out = { ...s, e: ex(s.e) };
        shadow = new Set(shadow);
        patNames(s.pat, shadow);
        return out;
      }
      case "spawn": {
        const out = { ...s, args: s.args.map(ex) };
        shadow = new Set(shadow);
        shadow.add(s.name);
        return out;
      }
      case "insert": case "retract": return { ...s, atom: { ...s.atom, args: s.atom.args.map(ex) } };
      case "send": return { ...s, target: ex(s.target), args: s.args.map(ex) };
      case "emit": return { ...s, args: s.args.map(ex) };
      case "if": return { ...s, cond: ex(s.cond), then: rewriteStmts(s.then, shadow, f), else: s.else && rewriteStmts(s.else, shadow, f) };
      case "for": {
        const inner = f.query?.(s.body) ?? f;
        return { ...s, body: rewriteBody(s.body, shadow, inner), block: rewriteStmts(s.block, shadow, inner) };
      }
      case "match": return {
        ...s,
        e: ex(s.e),
        arms: s.arms.map((a): Arm<Stmt[]> => {
          const inner = new Set(shadow);
          patNames(a.pat, inner);
          return { ...a, guard: a.guard && rewriteExpr(a.guard, inner, f), body: rewriteStmts(a.body, inner, f) };
        }),
      };
    }
  });
}

/** Query variables that are already bound are compared, not rebound, so queries don't shadow. */
export function rewriteBody(body: BodyItem[], shadow: ReadonlySet<string>, f: Rewrite): BodyItem[] {
  const ex = (e: Expr) => rewriteExpr(e, shadow, f);
  return body.map((it): BodyItem => {
    switch (it.k) {
      case "atom": return { ...it, atom: { ...it.atom, args: it.atom.args.map(ex) }, since: it.since && { ...it.since, args: it.since.args.map(ex) } };
      case "not": return { ...it, atom: { ...it.atom, args: it.atom.args.map(ex) } };
      case "bind": case "in": return { ...it, pat: ex(it.pat), e: ex(it.e) };
      case "guard": return { ...it, e: ex(it.e) };
      case "forall": {
        const inner = f.query?.([...it.cond, ...it.then]) ?? f;
        return { ...it, cond: rewriteBody(it.cond, shadow, inner), then: rewriteBody(it.then, shadow, inner) };
      }
    }
  });
}

export function rewriteExpr(e: Expr, shadow: ReadonlySet<string>, f: Rewrite): Expr {
  const r = f(e, shadow);
  if (r) return r;
  const ex = (x: Expr) => rewriteExpr(x, shadow, f);
  switch (e.k) {
    case "str": return { ...e, parts: e.parts.map((p) => (typeof p === "string" ? p : ex(p))) };
    case "ctor": return { ...e, args: e.args.map(ex) };
    case "list": return { ...e, items: e.items.map(ex), rest: e.rest && ex(e.rest) };
    case "record": return { ...e, spread: e.spread && ex(e.spread), fields: e.fields.map((x) => ({ ...x, value: ex(x.value) })) };
    case "field": return { ...e, obj: ex(e.obj) };
    case "call": return { ...e, fn: ex(e.fn), args: e.args.map(ex) };
    case "qcall": return { ...e, args: e.args.map(ex) };
    case "unary": return { ...e, e: ex(e.e) };
    case "binary": return { ...e, l: ex(e.l), r: ex(e.r) };
    case "if": return { ...e, cond: ex(e.cond), t: ex(e.t), e: ex(e.e) };
    case "let": {
      const inner = new Set(shadow);
      patNames(e.pat, inner);
      return { ...e, value: ex(e.value), body: rewriteExpr(e.body, inner, f) };
    }
    case "match": return {
      ...e,
      e: ex(e.e),
      arms: e.arms.map((a) => {
        const inner = new Set(shadow);
        patNames(a.pat, inner);
        return { ...a, guard: a.guard && rewriteExpr(a.guard, inner, f), body: rewriteExpr(a.body, inner, f) };
      }),
    };
    case "lambda": {
      const inner = new Set(shadow);
      e.params.forEach((p) => inner.add(p));
      return { ...e, body: rewriteExpr(e.body, inner, f) };
    }
    case "comp": {
      const inner = f.query?.(e.body) ?? f;
      return { ...e, head: rewriteExpr(e.head, shadow, inner), body: rewriteBody(e.body, shadow, inner) };
    }
    case "lookup": return { ...e, keys: e.keys.map(ex) };
    default: return e;
  }
}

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

/** The names a handler (or clause) binds for its body: its parameters, or its patterns' variables. */
export function handlerNames(h: Handler): string[] {
  if (!h.pats) return h.params;
  const out = new Set<string>();
  h.pats.forEach((p) => patNames(p, out));
  return [...out];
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

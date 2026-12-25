// Scope-aware rewriting of a program: replace expressions, knowing which names something
// nearer hides. The parser, the printer, the linker and the checker's lowering share it,
// so they agree on what is hidden.

import type { Arm, Atom, BodyItem, Decl, Expr, Given, Handler, Setup, Stmt, TestQuery } from "./model.ts";

export interface Rewrite {
  (e: Expr, shadowed: ReadonlySet<string>): Expr | null;
  query?(body: TestQuery[]): Rewrite;
  /** Replaces the items of a query, or of a part of one, before the expressions in them. `hidden`: names something around it gives a meaning. */
  items?(body: TestQuery[], hidden: ReadonlySet<string>): TestQuery[];
}

export function patNames(p: Expr, out: Set<string>) {
  switch (p.k) {
    case "var": if (!p.fn) out.add(p.name); break;
    case "ctor": p.args.forEach((a) => patNames(a, out)); break;
    case "list": p.items.forEach((a) => patNames(a, out)); if (p.rest) patNames(p.rest, out); break;
    case "alt": p.alts.forEach((a) => patNames(a, out)); break;
  }
}

/** Whether anything in a test's query, comprehensions included, has one of these kinds. */
function has(x: unknown, kinds: readonly string[]): boolean {
  if (!x || typeof x !== "object") return false;
  if (Array.isArray(x)) return x.some((y) => has(y, kinds));
  const o = x as Record<string, unknown>;
  return kinds.includes(o.k as string) || Object.entries(o).some(([k, y]) => k !== "loc" && k !== "c" && k !== "setup" && has(y, kinds));
}
/** Whether a query is one `and` or `or`, which needs brackets to read as one thing after `not`. */
export const isConnective = (body: readonly TestQuery[]): boolean =>
  body.length === 1 && body[0].k === "guard" && body[0].e.k === "binary" && (body[0].e.op === "and" || body[0].e.op === "or") && !body[0].e.chain;

/** Whether some of a test's query is asked in another world. */
export const hasGiven = (x: Expr | TestQuery | TestQuery[]) => has(x, ["given"]);
/** Whether something in it says when or in which world, so that the query engine can't answer it by itself. */
export const saysWhen = (x: Expr | TestQuery | TestQuery[]) => has(x, ["at", "given"]);

/** A name for a value of the program's: one of its functions, or a constant. Inside a pattern, that part is compared with it. */
export const isGiven = (e: Expr) => (e.k === "var" && !!e.fn) || (e.k === "call" && !!e.bare);

/** Whether an expression can be matched with a value: names, values and `_`, in lists and constructors. */
export function isPattern(e: Expr): boolean {
  switch (e.k) {
    case "var": return !e.fn;
    case "wild": case "num": case "bool": case "ref": return true;
    case "str": return e.parts.every((p) => typeof p === "string");
    case "ctor": return e.args.every((a) => isPattern(a) || isGiven(a));
    case "list": return e.items.every((a) => isPattern(a) || isGiven(a)) && (!e.rest || e.rest.k === "var" || e.rest.k === "wild");
    default: return false;
  }
}

/** `f(x)` or `not f(x)` in a query, where `f` holds a function: a condition that calls it. */
export function asCall(it: Extract<BodyItem, { k: "atom" | "not" }>, fn: Expr): BodyItem {
  const call: Expr = { k: "call", fn, args: it.atom.args, loc: it.atom.loc };
  return { k: "guard", e: it.k === "atom" ? call : { k: "unary", op: "not", e: call, loc: it.loc }, loc: it.loc };
}

/** Rewrite what a pattern compares with: `limit() + 1`, but not the names it binds. */
export function rewritePat(p: Expr, shadow: ReadonlySet<string>, f: Rewrite): Expr {
  const go = (x: Expr) => rewritePat(x, shadow, f);
  switch (p.k) {
    case "var": case "wild": return p;
    case "ctor": return { ...p, args: p.args.map(go) };
    case "list": return { ...p, items: p.items.map(go), rest: p.rest && go(p.rest) };
    case "alt": return { ...p, alts: p.alts.map(go) };
    default: return rewriteExpr(p, shadow, f);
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
        const out = { ...s, pat: rewritePat(s.pat, shadow, f), e: ex(s.e) };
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
          return { ...a, pat: rewritePat(a.pat, shadow, f), guard: a.guard && rewriteExpr(a.guard, inner, f), body: rewriteStmts(a.body, inner, f) };
        }),
      };
    }
  });
}

/** Query variables that are already bound are compared, not rebound, so queries don't shadow. */
export function rewriteBody(body: BodyItem[], shadow: ReadonlySet<string>, f: Rewrite): BodyItem[];
export function rewriteBody(body: TestQuery[], shadow: ReadonlySet<string>, f: Rewrite): TestQuery[];
export function rewriteBody(body: TestQuery[], shadow: ReadonlySet<string>, f: Rewrite): TestQuery[] {
  const ex = (e: Expr) => rewriteExpr(e, shadow, f);
  return (f.items?.(body, shadow) ?? body).map((it): TestQuery => {
    switch (it.k) {
      case "atom": return { ...it, atom: { ...it.atom, args: it.atom.args.map(ex) } };
      case "not": return { ...it, atom: { ...it.atom, args: it.atom.args.map(ex) } };
      case "bind": case "in": return { ...it, pat: ex(it.pat), e: ex(it.e) };
      case "guard": return { ...it, e: ex(it.e) };
      case "at": return { ...it, items: rewriteBody(it.items, shadow, f), tick: ex(it.tick) };
      case "given": return { ...it, items: rewriteBody(it.items, shadow, f), setup: it.setup.map((s) => rewriteSetup(s, shadow, f)) };
      case "asked": return it;
      case "gather": {
        const inner = f.query?.(it.body) ?? f;
        return { ...it, head: rewriteExpr(it.head, shadow, inner), body: rewriteBody(it.body, shadow, inner) };
      }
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
      return { ...e, pat: rewritePat(e.pat, shadow, f), value: ex(e.value), body: rewriteExpr(e.body, inner, f) };
    }
    case "match": return {
      ...e,
      e: ex(e.e),
      arms: e.arms.map((a) => {
        const inner = new Set(shadow);
        patNames(a.pat, inner);
        return { ...a, pat: rewritePat(a.pat, shadow, f), guard: a.guard && rewriteExpr(a.guard, inner, f), body: rewriteExpr(a.body, inner, f) };
      }),
    };
    case "lambda": {
      const inner = new Set(shadow);
      handlerNames(e).forEach((p) => inner.add(p));
      return { ...e, ...(e.pats ? { pats: e.pats.map((p) => rewritePat(p, shadow, f)) } : {}), body: rewriteExpr(e.body, inner, f) };
    }
    case "comp": {
      const inner = f.query?.(e.body) ?? f;
      return { ...e, head: rewriteExpr(e.head, shadow, inner), body: rewriteBody(e.body, shadow, inner) };
    }
    case "lookup": return { ...e, keys: e.keys.map(ex) };
    case "alt": return { ...e, alts: e.alts.map(ex) };
    default: return e;
  }
}

/** Rewrite what a test, or one query of it, adds to the program or leaves out. */
export function rewriteSetup(it: Setup, shadow: ReadonlySet<string>, f: Rewrite): Setup {
  const ex = (e: Expr) => rewriteExpr(e, shadow, f);
  const atoms = (xs: Atom[]) => xs.map((a) => ({ ...a, args: a.args.map(ex) }));
  if (it.k === "without") return it.facts ? { ...it, facts: atoms(it.facts) } : it;
  const d = it.decl;
  const decl: Given = d.k === "fact" ? { ...d, atoms: atoms(d.atoms) } : d.k === "spawn" ? { ...d, args: d.args.map(ex) } : { ...d, block: rewriteStmts(d.block, shadow, f) };
  return { ...it, decl };
}

/** Rewrite every expression of a declaration. A query's own `f.query`, if there is one, decides what its names are. */
export function rewriteDecl(d: Decl, f: Rewrite): Decl {
  const none: ReadonlySet<string> = new Set();
  const ex = (e: Expr) => rewriteExpr(e, none, f);
  const query = <T extends TestQuery[]>(body: T) => rewriteBody(body, none, f.query?.(body) ?? f) as T;
  const clause = <C extends Pick<Handler, "params" | "pats" | "guard">>(c: C, outer: Iterable<string> = []) => {
    const locals = new Set([...outer, ...handlerNames(c)]);
    return { locals, clause: { ...c, ...(c.pats ? { pats: c.pats.map((p) => rewritePat(p, new Set(outer), f)) } : {}), ...(c.guard ? { guard: rewriteExpr(c.guard, locals, f) } : {}) } };
  };
  switch (d.k) {
    case "fn": { const c = clause(d); return { ...c.clause, body: rewriteExpr(d.body, c.locals, f) }; }
    case "show": return { ...d, body: query(d.body) };
    case "at": return { ...d, block: rewriteStmts(d.block, none, f) };
    case "spawn": return { ...d, args: d.args.map(ex) };
    case "fact": return { ...d, atoms: d.atoms.map((a) => ({ ...a, args: a.args.map(ex) })) };
    case "test": return { ...d, items: d.items.map((it) => (it.k === "expect" ? { ...it, body: query(it.body) } : rewriteSetup(it, none, f))) };
    case "rule": case "when": case "check": {
      const inner = f.query?.(d.body) ?? f;
      const body = rewriteBody(d.body, none, inner);
      if (d.k === "rule") return { ...d, body, head: { ...d.head, args: d.head.args.map((x) => rewriteExpr(x, none, inner)) } };
      if (d.k === "when") return { ...d, body, block: rewriteStmts(d.block, none, inner) };
      return { ...d, body, message: rewriteExpr(d.message, none, inner) };
    }
    case "actor": {
      const params = new Set(d.params), fields = [...d.params, ...d.state.map((s) => s.name), "sender"];
      return {
        ...d,
        // a field's first value can use the parameters and the fields above it
        state: d.state.map((s) => { const init = rewriteExpr(s.init, new Set(params), f); params.add(s.name); return { ...s, init }; }),
        handlers: d.handlers.map((h) => { const c = clause(h, fields); return { ...c.clause, body: rewriteStmts(h.body, c.locals, f) }; }),
      };
    }
    default: return d;
  }
}

/** Names bound in the guard and body of a handler or function clause. */
export function handlerNames(h: Pick<Handler, "params" | "pats">): string[] {
  if (!h.pats) return h.params;
  const out = new Set<string>();
  h.pats.forEach((p) => patNames(p, out));
  return [...out];
}

/** Whether a value is named after a message or an effect (semantics/events.ts), not a constructor: those start with a capital. A private name has its file in front, dice/Face. */
export const isEvent = (name: string) => /^(.*\/)?[a-z_][^/]*$/.test(name);

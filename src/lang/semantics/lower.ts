// Notation that is a shorter way to write something the language has already. The checker
// writes it out before anything else reads the program:
//
//   let limit is 5                 a function without parameters, called wherever it is named
//   n < limit                      n < limit()
//   show p(x), big(x)              … (big())(x): a constant is no relation, so this calls what it holds
//   xs.map(([x, y]) => x * y)      xs.map(p => let [x, y] is p in x * y)
//   "UUU" | "UUC" => Phe           two arms, one after the other
//   on go(Home | Work) { … }       two clauses
//   rule age(x, now - t) if …      … now(t'), with t' for the clock
//   received(@ben, go("cave"))     the message as a value (events.ts)
//
// A constant is a name from around the query, so a query compares with it, as it does with a
// handler's parameter: `score(p, limit)` is the rows with that score. A parameter, `let` or
// pattern of the same name hides it.

import type { Arm, BodyItem, Decl, Expr, Handler, Program, Stmt } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { inMainFile } from "./functions.ts";
import { eventArgs, eventNames, type EventNames } from "./events.ts";
import { asCall, patNames, rewriteBody, rewriteDecl, rewriteExpr, rewriteStmts, type Rewrite } from "../core/rewrite.ts";

type Report = (e: FloorError) => void;
type Node = Record<string, unknown>;

/** The most alternatives one pattern may stand for: each is an arm of its own. */
const MOST = 1000;

export function lower(ast: Program, report: Report): { ast: Program; written: Map<Decl, Decl>; constants: ReadonlySet<string>; events: EventNames } {
  const constants = new Set<string>(), written = new Map<Decl, Decl>();
  for (const d of ast.decls) {
    if (d.k !== "fn" || !d.constant) continue;
    if (constants.has(d.name) || ast.decls.some((x) => x.k === "fn" && x !== d && x.name === d.name && !x.constant)) report(new FloorError(`'${d.name}' is defined twice`, d.loc, "check"));
    constants.add(d.name);
  }
  for (const [name, loc] of circular(ast.decls, constants)) report(new FloorError(`'${name}' is defined in terms of itself`, loc, "check"));
  const events = eventNames(ast);
  // linking has written out those that other files name, where a variable can have the name of one of this file's
  const main = new Lower(constants, events, report), other = new Lower(new Set(), events, report);
  const decls = ast.decls.flatMap((d) => {
    const out = (inMainFile(d) ? main : other).decl(d);
    for (const x of out) if (x !== d) written.set(x, d);
    return out;
  });
  return { ast: written.size ? { ...ast, decls } : ast, written, constants, events };
}

/** The same for a query, statements or an expression from outside the program. */
export function lowerInput<T extends object>(x: T, constants: ReadonlySet<string>, events: EventNames): T {
  const it = new Lower(constants, events, (e) => { throw e; });
  const none = new Set<string>();
  const isStmts = (xs: unknown[]) => xs.some((s) => STATEMENTS.has((s as Stmt).k));
  const named = !constants.size ? x
    : !Array.isArray(x) ? rewriteExpr(x as unknown as Expr, none, it.names)
    : isStmts(x) ? rewriteStmts(x as Stmt[], none, it.names) : rewriteBody(x as BodyItem[], none, it.names);
  return it.go(named) as T;
}
const STATEMENTS = new Set<Stmt["k"]>(["assign", "let", "spawn", "insert", "retract", "send", "emit", "if", "for", "match"]);

class Lower {
  constructor(private readonly constants: ReadonlySet<string>, private readonly events: EventNames, private readonly report: Report) {}

  /** A constant's name, wherever nothing hides it, calls it. */
  readonly names: Rewrite = Object.assign<Rewrite, Pick<Rewrite, "items">>((e, hidden) =>
    e.k === "call" && e.bare ? e
    : e.k === "var" && this.constants.has(e.name) && !hidden.has(e.name) ? { k: "call", fn: e, args: [], bare: true, loc: e.loc } : null, {
    items: (body) => body.map((it) => {
      if ((it.k !== "atom" && it.k !== "not") || it.prev || it.once || !this.constants.has(it.atom.rel)) return it;
      return asCall(it, { k: "var", name: it.atom.rel, loc: it.atom.loc }); // its name is written out with the others, unless a parameter hides it
    }),
  });

  /** What a declaration is written out as: itself if there is nothing to write out, and several for clauses with alternatives. */
  decl(d: Decl): Decl[] {
    let out = d;
    if (this.constants.size && mentions(d, this.constants)) out = rewriteDecl(out, this.names);
    if (out.k === "rule") out = this.clock(out);
    if (out.k === "actor") {
      const order: ("s" | "h")[] = [], handlers: Handler[] = [];
      let i = 0;
      const members = out.order ?? [...out.state.map(() => "s" as const), ...out.handlers.map(() => "h" as const)];
      for (const m of members) {
        if (m === "s") { order.push("s"); continue; }
        for (const h of this.clauses(out.handlers[i++])) { order.push("h"); handlers.push(h); }
      }
      if (handlers.length !== out.handlers.length) out = { ...out, handlers, order };
    }
    return (out.k === "fn" ? this.clauses(out) : [out]).map((x) => this.go(x) as Decl);
  }

  private clauses<C extends Pick<Handler, "pats" | "loc">>(c: C): C[] {
    if (!c.pats?.some(hasAlt)) return [c];
    return this.each(c.pats, c.loc).map((pats) => ({ ...c, pats }));
  }

  /** `now` in a rule is a variable that the clock's relation binds. */
  private clock(d: Extract<Decl, { k: "rule" }>): Decl {
    if (d.head.rel === "now") return d;
    let loc: Loc | undefined;
    const used = new Set<string>();
    visit(d, (o) => { if (o.k === "now") loc ??= o.loc as Loc; if (o.k === "var") used.add(o.name as string); });
    if (!loc) return d;
    let name = "_now";
    while (used.has(name)) name = `_${name}`;
    const clock: Rewrite = (e) => (e.k === "now" ? { k: "var", name, loc: e.loc } : null);
    const out = rewriteDecl(d, clock) as typeof d;
    return { ...out, body: [...out.body, { k: "atom", atom: { rel: "now", args: [{ k: "var", name, loc }], loc }, loc }] };
  }

  /** Match arms and lambdas, everywhere inside. What has none is returned as it is. */
  go(x: unknown): unknown {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) {
      let same = true;
      const out = x.map((e) => { const y = this.go(e); if (y !== e) same = false; return y; });
      return same ? x : out;
    }
    const o = x as Node;
    if (o.k === "alt") {
      this.report(new FloorError("'|' between patterns can only be in a match arm, or in the parameters of a function or a handler", o.loc as Loc, "check"));
      return { k: "wild", loc: o.loc };
    }
    let out = o;
    const rel = typeof o.rel === "string" ? o.rel : o.k === "call" && (o.fn as Expr).k === "var" ? (o.fn as Extract<Expr, { k: "var" }>).name : undefined;
    if (rel && Array.isArray(o.args)) {
      const args = eventArgs(rel, o.args as Expr[], this.events, this.report);
      if (args !== o.args) out = { ...o, args };
    }
    if (o.k === "match" && (o.arms as Arm<unknown>[]).some((a) => hasAlt(a.pat))) {
      out = { ...o, arms: (o.arms as Arm<unknown>[]).flatMap((a) => this.each([a.pat], a.pat.loc).map(([pat]) => ({ ...a, pat }))) };
    }
    if (o.k === "lambda" && o.pats) out = this.lambda(o as Extract<Expr, { k: "lambda" }>) as unknown as Node;
    for (const [k, v] of Object.entries(out)) {
      if (k === "loc" || k === "c") continue;
      const y = this.go(v);
      if (y !== v) { if (out === o) out = { ...o }; out[k] = y; }
    }
    return out;
  }

  private lambda(e: Extract<Expr, { k: "lambda" }>): Expr {
    let body = e.body;
    const params = e.params.map((n, i) => (e.pats![i].k === "var" ? n : `%${i + 1}`));
    for (let i = params.length - 1; i >= 0; i--) {
      const pat = e.pats![i];
      if (pat.k !== "var" && pat.k !== "wild") body = { k: "let", pat, value: { k: "var", name: params[i], loc: pat.loc }, body, loc: e.loc };
    }
    return { k: "lambda", params, body, loc: e.loc };
  }

  /** Every way to choose one of each pattern's alternatives, in the order they are written. */
  private each(pats: Expr[], loc: Loc): Expr[][] {
    let out: Expr[][] = [[]];
    for (const p of pats) {
      const choices = this.choices(p);
      if (out.length * choices.length > MOST) {
        this.report(new FloorError(`These patterns stand for more than ${MOST} alternatives. Match one part at a time.`, loc, "check"));
        return [pats.map(() => ({ k: "wild", loc }))];
      }
      out = out.flatMap((before) => choices.map((c) => [...before, c]));
    }
    return out;
  }

  private choices(p: Expr): Expr[] {
    if (!hasAlt(p)) return [p];
    switch (p.k) {
      case "alt": {
        const names = p.alts.map((a) => { const s = new Set<string>(); patNames(a, s); return s; });
        const all = new Set(names.flatMap((s) => [...s]));
        for (const n of all) {
          const i = names.findIndex((s) => !s.has(n));
          if (i >= 0) this.report(new FloorError(`Patterns joined with '|' must name the same things: this one has no '${n}'`, p.alts[i].loc, "check"));
        }
        return p.alts.flatMap((a) => this.choices(a));
      }
      case "ctor": return this.each(p.args, p.loc).map((args) => ({ ...p, args }));
      case "list": return this.each(p.items, p.loc).map((items) => ({ ...p, items }));
      default: return [p];
    }
  }
}

function hasAlt(p: Expr): boolean {
  return p.k === "alt" || (p.k === "ctor" && p.args.some(hasAlt)) || (p.k === "list" && p.items.some(hasAlt));
}

/** Constants whose value needs their own value first, directly or through others. */
function circular(decls: Decl[], constants: ReadonlySet<string>): [string, Loc][] {
  const uses = new Map<string, Set<string>>(), at = new Map<string, Loc>();
  for (const d of decls) {
    if (d.k !== "fn" || !d.constant) continue;
    const used = new Set<string>();
    rewriteDecl(d, (e, hidden) => { if (e.k === "var" && constants.has(e.name) && !hidden.has(e.name)) used.add(e.name); return null; });
    uses.set(d.name, used);
    at.set(d.name, d.loc);
  }
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean =>
    [...uses.get(from) ?? []].some((n) => n === to || (!seen.has(n) && !!seen.add(n) && reaches(n, to, seen)));
  return [...uses.keys()].filter((n) => reaches(n, n)).map((n) => [n, at.get(n)!]);
}

function mentions(d: Decl, names: ReadonlySet<string>): boolean {
  let found = false;
  visit(d, (o) => { if ((o.k === "var" && names.has(o.name as string)) || (typeof o.rel === "string" && names.has(o.rel))) found = true; });
  return found;
}

function visit(x: unknown, f: (o: Node) => void) {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) { for (const e of x) visit(e, f); return; }
  f(x as Node);
  for (const [k, v] of Object.entries(x)) if (k !== "loc" && k !== "c") visit(v, f);
}

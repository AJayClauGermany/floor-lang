// Queries and statements in the Lisp surface syntax.
import type { Arm, Atom, BodyItem, Expr, Stmt } from "../core/model.ts";
import { block, check, fail, head, list, name, type Form } from "./lisp-reader.ts";
import { ex, expr, pat, pattern, special } from "./lisp-expr.ts";

// Facts, rule heads, messages and effects all have the same (name args...) shape.
export function atom(f: Form): Atom {
  const [rel, ...args] = list(f);
  if (!rel) fail(f, "Expected a name and arguments, like (parent a b)");
  return { rel: name(rel), args: args.map(expr), loc: f.loc };
}

function call(fn: string, args: Expr[]): string {
  return `(${[fn, ...args.map(ex)].join(" ")})`;
}

export function atomText(a: Atom): string { return call(a.rel, a.args); }

// ---------- queries ----------

export function body(fs: Form[]): BodyItem[] { return fs.map(goal); }
export function goals(bs: BodyItem[]): string[] { return bs.map(goalText); }

function query(bs: BodyItem[]): string { return `[${goals(bs).join(" ")}]`; }

// Only in a goal position do names like `once` or `lookup` need escaping.
function reserved(h: string): boolean {
  return special(h) || ["atom", "query", "guard", "in", "forall", "prev", "once", "historically", "since"].includes(h);
}

function relation(f: Form): Atom {
  const h = f.text === "(" ? head(f) : "";
  if (h === "atom") { check(f, 2); return atom(f.items[1]); }
  if (reserved(h)) fail(f, "Expected a plain relation, like (parent a b)");
  return atom(f);
}

function goal(f: Form): BodyItem {
  const { loc } = f;
  const neg = f.text === "(" && head(f) === "not";
  if (neg) check(f, 2);
  const q = neg ? f.items[1] : f;
  const h = q.text === "(" ? head(q) : "";
  const [, a, b] = q.items;
  const k = neg ? "not" : "atom";
  switch (h) {
    case "prev": case "once": case "historically":
      check(q, 2);
      return h === "prev" ? { k, atom: relation(a), prev: true, loc } : { k, atom: relation(a), past: h, loc };
    case "since":
      if (neg) fail(q, "'since' requires a positive query");
      check(q, 3);
      return { k: "atom", atom: relation(a), since: relation(b), loc };
    case "forall":
      if (neg) fail(q, "'forall' cannot be negated directly");
      check(q, 3);
      return { k: "forall", cond: body(list(a, "[")), then: body(list(b, "[")), loc };
    case "=": case "in":
      if (neg && h === "=") break; // (not (= x y)) tests equality rather than binding a pattern.
      if (neg) fail(q, "'in' cannot be negated directly");
      check(q, 3);
      return { k: h === "=" ? "bind" : "in", pat: pattern(a), e: expr(b), loc };
    case "guard":
      check(q, 2);
      return { k: "guard", e: neg ? { k: "unary", op: "not", e: expr(a), loc } : expr(a), loc };
    case "atom": return { k, atom: relation(q), loc };
  }
  // As in the other syntaxes, Character(x) is a constructor guard until
  // resolution, but Character.field(x, y) and not Character(x) are atoms.
  if (/^[A-Za-z_]/.test(h) && !reserved(h) && (neg || !/^[A-Z][^.]*$/.test(h))) {
    return { k, atom: atom(q), loc };
  }
  return { k: "guard", e: expr(f), loc };
}

function goalText(b: BodyItem): string {
  switch (b.k) {
    case "atom": case "not": {
      const rel = (a: Atom) => reserved(a.rel) ? `(atom ${atomText(a)})` : atomText(a);
      const op = b.prev ? "prev" : b.past;
      let text = rel(b.atom);
      if (op) text = `(${op} ${text})`;
      else if (b.k === "atom" && b.since) text = `(since ${text} ${rel(b.since)})`;
      else if (b.k === "atom" && /^[A-Z][^.]*$/.test(b.atom.rel)) text = `(atom ${text})`;
      return b.k === "not" ? `(not ${text})` : text;
    }
    case "forall": return `(forall ${query(b.cond)} ${query(b.then)})`;
    case "bind": case "in": return `(${b.k === "bind" ? "=" : "in"} ${pat(b.pat)} ${ex(b.e)})`;
    case "guard": {
      const e = b.e;
      const neg = e.k === "unary" && e.op === "not";
      const inner = neg ? e.e : e;
      const ambiguous = inner.k === "call" || inner.k === "qcall" || (neg && inner.k === "ctor");
      return ambiguous ? `(guard ${ex(e)})` : ex(e);
    }
  }
}

// ---------- statements ----------

function branch(f: Form, keyword: string): Stmt[] {
  const fs = list(f);
  if (head(f) !== keyword) fail(f, `Expected a '${keyword}' block`);
  return fs.slice(1).map(stmt);
}

function arm(f: Form): Arm<Stmt[]> {
  const [, p, ...fs] = list(f);
  if (head(f) !== "case" || !p) fail(f, "Expected (case pattern statements...)");
  let guard: Expr | undefined;
  if (fs[0]?.text === "(" && head(fs[0]) === "guard") {
    const g = fs.shift()!;
    check(g, 2);
    guard = expr(g.items[1]);
  }
  return { pat: pattern(p), guard, body: fs.map(stmt) };
}

export function stmt(f: Form): Stmt {
  const { loc } = f;
  const fs = list(f);
  const [, a, b, c] = fs;
  const k = head(f);
  switch (k) {
    case "set!":
      check(f, 3);
      return { k: "assign", name: name(a), e: expr(b), loc };
    case "let":
      check(f, 3);
      return { k, pat: pattern(a), e: expr(b), loc };
    case "spawn": {
      check(f, 3);
      const { rel: cls, args } = atom(b);
      return { k, name: name(a), cls, args, loc };
    }
    case "insert": case "retract":
      check(f, 2);
      return { k, atom: atom(a), loc };
    case "send": {
      check(f, 3);
      const { rel: msg, args } = atom(b);
      return { k, target: expr(a), msg, args, loc };
    }
    case "emit": {
      check(f, 2);
      const { rel, args } = atom(a);
      return { k, name: rel, args, loc };
    }
    case "if":
      check(f, 3, 4);
      return { k, cond: expr(a), then: branch(b, "then"), else: c && branch(c, "else"), loc };
    case "for":
      check(f, 2, Infinity);
      return { k, body: body(list(a, "[")), block: fs.slice(2).map(stmt), loc };
    case "match":
      check(f, 2, Infinity);
      return { k, e: expr(a), arms: fs.slice(2).map(arm), loc };
    default: return fail(f, "Expected a statement, like (set! place to) or (send a (go))");
  }
}

export function statement(s: Stmt): string {
  switch (s.k) {
    case "assign": return `(set! ${s.name} ${ex(s.e)})`;
    case "let": return `(let ${pat(s.pat)} ${ex(s.e)})`;
    case "spawn": return `(spawn ${s.name} ${call(s.cls, s.args)})`;
    case "insert": case "retract": return `(${s.k} ${atomText(s.atom)})`;
    case "send": return `(send ${ex(s.target)} ${call(s.msg, s.args)})`;
    case "emit": return `(emit ${call(s.name, s.args)})`;
    case "if": {
      const branches = [block("(then", s.then.map(statement))];
      if (s.else) branches.push(block("(else", s.else.map(statement)));
      return block(`(if ${ex(s.cond)}`, branches);
    }
    case "for": return block(`(for ${query(s.body)}`, s.block.map(statement));
    case "match": return block(`(match ${ex(s.e)}`, s.arms.map(a => {
      const guard = a.guard ? ` (guard ${ex(a.guard)})` : "";
      return block(`(case ${pat(a.pat)}${guard}`, a.body.map(statement));
    }));
  }
}

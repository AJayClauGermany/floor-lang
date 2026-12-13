// Recursive-descent parser for Floor.

import { lex, FloorError, type Loc, type Token } from "./lexer.ts";
import type { Atom, BodyItem, Decl, Expr, Handler, Program, Stmt } from "./ast.ts";

export function parse(src: string): Program {
  const p = new Parser(lex(src), src);
  return { decls: p.program(), src };
}

/** Parse a stand-alone query body, e.g. for the playground console. */
export function parseBody(src: string): BodyItem[] {
  const p = new Parser(lex(src), src);
  const body = p.body();
  p.expectEof();
  return body;
}

/** Parse a stand-alone expression. */
export function parseExpr(src: string): Expr {
  const p = new Parser(lex(src), src);
  const e = p.expr();
  p.expectEof();
  return e;
}

/** Parse statements (used by the console to send messages). */
export function parseStmts(src: string): Stmt[] {
  const p = new Parser(lex(src), src);
  const out: Stmt[] = [];
  while (!p.atEof()) out.push(p.stmt());
  return out;
}

const TOP_KW = new Set(["type", "fn", "rel", "fact", "rule", "never", "warn", "when", "actor", "interface", "spawn"]);
const CONTEXTUAL_TOP = new Set(["at", "show", "watch"]);

class Parser {
  i = 0;
  constructor(private toks: Token[], private src: string) {}

  // ----- token helpers -----
  get t(): Token { return this.toks[this.i]; }
  peek(n = 1): Token { return this.toks[Math.min(this.i + n, this.toks.length - 1)]; }
  atEof() { return this.t.kind === "eof"; }
  is(kind: Token["kind"], value?: string, tok = this.t) {
    return tok.kind === kind && (value === undefined || tok.value === value);
  }
  isP(v: string, tok = this.t) { return this.is("punct", v, tok); }
  isKw(v: string, tok = this.t) { return this.is("kw", v, tok); }
  next(): Token { const t = this.t; if (t.kind !== "eof") this.i++; return t; }
  err(msg: string, tok = this.t): never {
    throw new FloorError(msg, tok.loc, "syntax");
  }
  describe(t: Token) {
    if (t.kind === "eof") return "end of input";
    if (t.kind === "string") return "a string";
    return `'${t.value}'`;
  }
  expectP(v: string, what?: string): Token {
    if (!this.isP(v)) this.err(`Expected '${v}'${what ? " " + what : ""} but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectKw(v: string): Token {
    if (!this.isKw(v)) this.err(`Expected '${v}' but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectIdent(what = "a name"): Token {
    if (this.t.kind !== "ident") this.err(`Expected ${what} but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectUpper(what = "a capitalised name"): Token {
    if (this.t.kind !== "upper") this.err(`Expected ${what} but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectEof() { if (!this.atEof()) this.err(`Unexpected ${this.describe(this.t)}`); }
  span(start: Loc): Loc {
    const prev = this.toks[Math.max(0, this.i - 1)];
    return { ...start, end: prev.loc.end };
  }
  commaList<T>(close: string, item: () => T): T[] {
    const out: T[] = [];
    if (this.isP(close)) { this.next(); return out; }
    while (true) {
      out.push(item());
      if (this.isP(",")) { this.next(); if (this.isP(close)) break; continue; }
      break;
    }
    this.expectP(close);
    return out;
  }
  params(): string[] {
    this.expectP("(");
    return this.commaList(")", () => this.expectIdent("a parameter name").value);
  }

  // ----- program -----
  program(): Decl[] {
    const out: Decl[] = [];
    while (!this.atEof()) {
      if (this.isP(";")) { this.next(); continue; }
      out.push(this.decl());
    }
    return out;
  }

  atTopStart(): boolean {
    const t = this.t;
    if (t.kind === "eof") return true;
    if (t.kind === "kw" && TOP_KW.has(t.value)) return true;
    if (t.kind === "ident" && CONTEXTUAL_TOP.has(t.value)) {
      const n = this.peek();
      if (t.value === "at") return n.kind === "number";
      return true;
    }
    return false;
  }

  decl(): Decl {
    const t = this.t;
    const start = t.loc;
    if (t.kind === "kw") {
      switch (t.value) {
        case "type": {
          this.next();
          const name = this.expectUpper("a type name").value;
          this.expectP("=");
          const ctors: { name: string; fields: string[] }[] = [];
          if (this.isP("|")) this.next();
          do {
            const c = this.expectUpper("a constructor name").value;
            const fields = this.isP("(") ? this.params() : [];
            ctors.push({ name: c, fields });
          } while (this.isP("|") && this.next());
          return { k: "type", name, ctors, loc: this.span(start) };
        }
        case "fn": {
          this.next();
          const name = this.expectIdent("a function name").value;
          const params = this.params();
          this.expectP("=", "before the function body");
          const body = this.expr();
          return { k: "fn", name, params, body, loc: this.span(start) };
        }
        case "rel": {
          this.next();
          const name = this.expectIdent("a relation name").value;
          const cols = this.params();
          return { k: "rel", name, cols, loc: this.span(start) };
        }
        case "fact": {
          this.next();
          const atoms: Atom[] = [this.atom()];
          while (this.isP(",")) { this.next(); atoms.push(this.atom()); }
          return { k: "fact", atoms, loc: this.span(start) };
        }
        case "rule": {
          this.next();
          const head = this.atom();
          this.expectP(":-", "between the rule head and its body");
          const body = this.body();
          return { k: "rule", head, body, loc: this.span(start) };
        }
        case "never":
        case "warn": {
          this.next();
          if (this.t.kind !== "string") this.err(`Expected a message string after '${t.value}', e.g. ${t.value} "no one is in two places" :- ...`);
          const msgTok = this.next();
          const message = msgTok.parts!.map((p) => (typeof p === "string" ? p : `{${p.src}}`)).join("");
          this.expectP(":-", "after the message");
          const body = this.body();
          return { k: "check", level: t.value as "never" | "warn", message, body, loc: this.span(start) };
        }
        case "when": {
          this.next();
          const body = this.body();
          const block = this.block();
          return { k: "when", body, block, loc: this.span(start) };
        }
        case "interface": {
          this.next();
          const name = this.expectUpper("an interface name").value;
          this.expectP("{");
          const msgs: { name: string; params: string[] }[] = [];
          while (!this.isP("}")) {
            const m = this.expectIdent("a message name").value;
            msgs.push({ name: m, params: this.params() });
            if (this.isP(",") || this.isP(";")) this.next();
          }
          this.expectP("}");
          return { k: "interface", name, msgs, loc: this.span(start) };
        }
        case "actor":
          return this.actor();
        case "spawn": {
          this.next();
          if (this.t.kind !== "ref") this.err("Expected an actor name like @ana after 'spawn'");
          const name = this.next().value;
          this.expectP("=");
          const cls = this.expectUpper("an actor class").value;
          this.expectP("(");
          const args = this.commaList(")", () => this.expr());
          return { k: "spawn", name, cls, args, loc: this.span(start) };
        }
      }
    }
    if (t.kind === "ident" && t.value === "at" && this.peek().kind === "number") {
      this.next();
      const tickTok = this.next();
      const tick = tickTok.num!;
      if (!Number.isInteger(tick) || tick < 1) this.err("'at' needs a whole tick number of 1 or more (tick 0 is the initial state)", tickTok);
      let label: string | undefined;
      if (this.t.kind === "string") label = this.next().parts!.filter((p) => typeof p === "string").join("");
      const block = this.block();
      return { k: "at", tick, label, block, loc: this.span(start) };
    }
    if (t.kind === "ident" && t.value === "show") {
      this.next();
      return { k: "show", e: this.expr(), loc: this.span(start) };
    }
    if (t.kind === "ident" && t.value === "watch") {
      this.next();
      const from = this.t.loc.offset;
      const body = this.body();
      const src = this.src.slice(from, this.toks[this.i - 1].loc.end);
      return { k: "watch", body, src, loc: this.span(start) };
    }
    this.err(
      `Expected a declaration (fn, type, rel, fact, rule, never, warn, when, actor, interface, spawn, at, show, watch) but found ${this.describe(t)}`,
    );
  }

  actor(): Decl {
    const start = this.next().loc; // 'actor'
    const name = this.expectUpper("an actor class name").value;
    const params = this.isP("(") ? this.params() : [];
    const impls: string[] = [];
    if (this.isP(":")) {
      this.next();
      impls.push(this.expectUpper("an interface name").value);
      while (this.isP(",")) { this.next(); impls.push(this.expectUpper("an interface name").value); }
    }
    this.expectP("{");
    const state: { name: string; init: Expr; priv: boolean; loc: Loc }[] = [];
    const handlers: Handler[] = [];
    while (!this.isP("}")) {
      if (this.atEof()) this.err("Unclosed actor body: expected '}'");
      if (this.isP(";")) { this.next(); continue; }
      const mstart = this.t.loc;
      let priv = false;
      if (this.is("ident", "private")) { this.next(); priv = true; }
      if (this.is("ident", "state")) {
        this.next();
        const f = this.expectIdent("a state field name").value;
        this.expectP("=", "(state fields need an initial value)");
        const init = this.expr();
        state.push({ name: f, init, priv, loc: this.span(mstart) });
        continue;
      }
      if (priv) this.err("Only 'state' fields can be private");
      if (this.is("ident", "on")) {
        this.next();
        const m = this.expectIdent("a message name").value;
        const ps = this.isP("(") ? this.params() : [];
        const body = this.block();
        handlers.push({ name: m, params: ps, body, loc: this.span(mstart) });
        continue;
      }
      this.err(`Inside an actor, expected 'state' or 'on' but found ${this.describe(this.t)}`);
    }
    this.expectP("}");
    return { k: "actor", name, params, implements: impls, state, handlers, loc: this.span(start) };
  }

  // ----- atoms & bodies -----
  relName(): { name: string; loc: Loc } {
    const t = this.t;
    if (t.kind === "upper" && this.isP(".", this.peek()) && this.peek(2).kind === "ident") {
      this.next(); this.next();
      const f = this.next();
      return { name: `${t.value}.${f.value}`, loc: t.loc };
    }
    if (t.kind === "ident" || this.isKw("now")) { this.next(); return { name: t.value, loc: t.loc }; }
    this.err(`Expected a relation name but found ${this.describe(t)}`);
  }

  atom(): Atom {
    const start = this.t.loc;
    const { name } = this.relName();
    this.expectP("(", `after relation name '${name}'`);
    const args = this.commaList(")", () => this.expr());
    return { rel: name, args, loc: this.span(start) };
  }

  body(): BodyItem[] {
    const items: BodyItem[] = [this.bodyItem()];
    while (this.isP(",")) { this.next(); items.push(this.bodyItem()); }
    return items;
  }

  bodyItem(): BodyItem {
    const start = this.t.loc;
    if (this.isKw("not") && (this.peek().kind === "ident" || this.peek().kind === "upper" || this.isKw("now", this.peek()))) {
      // `not rel(...)` is negation; `not expr` (e.g. not (a > b)) is a guard.
      const save = this.i;
      this.next();
      const e = this.expr();
      if (e.k === "call" && e.fn.k === "var") {
        return { k: "not", atom: { rel: e.fn.name, args: e.args, loc: e.loc }, loc: this.span(start) };
      }
      if (e.k === "qcall") {
        return { k: "not", atom: { rel: `${e.cls}.${e.name}`, args: e.args, loc: e.loc }, loc: this.span(start) };
      }
      if (e.k === "ctor") {
        return { k: "not", atom: { rel: e.name, args: e.args, loc: e.loc }, loc: this.span(start) };
      }
      this.i = save;
    }
    const e = this.expr();
    if (this.isP("=")) {
      this.next();
      const r = this.expr();
      return { k: "bind", pat: e, e: r, loc: this.span(start) };
    }
    if (this.isKw("in")) {
      this.next();
      const r = this.expr();
      return { k: "in", pat: e, e: r, loc: this.span(start) };
    }
    // A bare call of a lowercase name is (tentatively) an atom. The checker turns it
    // back into a guard if the name is a function rather than a relation.
    if (e.k === "call" && e.fn.k === "var") {
      return { k: "atom", atom: { rel: e.fn.name, args: e.args, loc: e.loc }, loc: e.loc };
    }
    if (e.k === "qcall") {
      return { k: "atom", atom: { rel: `${e.cls}.${e.name}`, args: e.args, loc: e.loc }, loc: e.loc };
    }
    return { k: "guard", e, loc: this.span(start) };
  }

  // ----- statements -----
  block(): Stmt[] {
    this.expectP("{");
    const out: Stmt[] = [];
    while (!this.isP("}")) {
      if (this.atEof()) this.err("Unclosed block: expected '}'");
      if (this.isP(";")) { this.next(); continue; }
      out.push(this.stmt());
    }
    this.expectP("}");
    return out;
  }

  stmt(): Stmt {
    const t = this.t;
    const start = t.loc;
    if (t.kind === "kw") {
      switch (t.value) {
        case "let": {
          this.next();
          const pat = this.expr();
          this.expectP("=");
          if (this.isKw("spawn")) {
            this.next();
            if (pat.k !== "var") this.err("'spawn' must be bound to a simple name: let x = spawn Class(...)");
            const cls = this.expectUpper("an actor class").value;
            this.expectP("(");
            const args = this.commaList(")", () => this.expr());
            return { k: "spawn", name: pat.name, cls, args, loc: this.span(start) };
          }
          return { k: "let", pat, e: this.expr(), loc: this.span(start) };
        }
        case "insert":
        case "retract": {
          this.next();
          const atom = this.atom();
          return { k: t.value, atom, loc: this.span(start) } as Stmt;
        }
        case "emit": {
          this.next();
          const name = this.expectIdent("an effect name").value;
          this.expectP("(");
          const args = this.commaList(")", () => this.expr());
          return { k: "emit", name, args, loc: this.span(start) };
        }
        case "if": {
          this.next();
          const c = this.expr();
          const then = this.block();
          let els: Stmt[] | undefined;
          if (this.isKw("else")) {
            this.next();
            els = this.isKw("if") ? [this.stmt()] : this.block();
          }
          return { k: "if", c, then, else: els, loc: this.span(start) };
        }
        case "for": {
          this.next();
          const body = this.body();
          const block = this.block();
          return { k: "for", body, block, loc: this.span(start) };
        }
        case "match": {
          this.next();
          const e = this.expr();
          this.expectP("{");
          const arms: { pat: Expr; guard?: Expr; body: Stmt[] }[] = [];
          while (!this.isP("}")) {
            const pat = this.binary(0);
            let guard: Expr | undefined;
            if (this.isKw("if")) { this.next(); guard = this.expr(); }
            this.expectP("=>");
            const body = this.isP("{") ? this.block() : [this.stmt()];
            arms.push({ pat, guard, body });
            if (this.isP(",")) this.next();
          }
          this.expectP("}");
          return { k: "match", e, arms, loc: this.span(start) };
        }
      }
    }
    if (t.kind === "ident" && this.isP(":=", this.peek())) {
      this.next(); this.next();
      return { k: "assign", name: t.value, e: this.expr(), loc: this.span(start) };
    }
    const target = this.expr();
    if (this.isP("<-")) {
      this.next();
      const msg = this.expectIdent("a message name").value;
      const args = this.isP("(") ? (this.next(), this.commaList(")", () => this.expr())) : [];
      return { k: "send", target, msg, args, loc: this.span(start) };
    }
    if (this.isP("=")) this.err("Use 'let x = ...' for a local name, or 'field := ...' to update actor state");
    this.err(
      "Expected a statement: let, x := ..., insert, retract, target <- message(...), emit, if, for, or match. " +
        "Bare expressions do nothing because expressions are pure.",
      { ...t, loc: start },
    );
  }

  // ----- expressions -----
  expr(): Expr {
    const t = this.t;
    const start = t.loc;
    // lambdas: x => e, (a, b) => e, () => e
    if (t.kind === "ident" && this.isP("=>", this.peek())) {
      this.next(); this.next();
      return { k: "lambda", params: [t.value], body: this.expr(), loc: this.span(start) };
    }
    if (this.isP("(") && this.looksLikeLambda()) {
      const params = this.params();
      this.expectP("=>");
      return { k: "lambda", params, body: this.expr(), loc: this.span(start) };
    }
    if (this.isKw("if")) {
      this.next();
      const c = this.expr();
      this.expectKw("then");
      const th = this.expr();
      this.expectKw("else");
      const el = this.expr();
      return { k: "if", c, t: th, e: el, loc: this.span(start) };
    }
    if (this.isKw("let")) {
      this.next();
      const pat = this.expr();
      this.expectP("=");
      const value = this.expr();
      this.expectKw("in");
      const body = this.expr();
      return { k: "let", pat, value, body, loc: this.span(start) };
    }
    if (this.isKw("match")) {
      this.next();
      const e = this.binary(0);
      this.expectP("{");
      const arms: { pat: Expr; guard?: Expr; body: Expr }[] = [];
      while (!this.isP("}")) {
        const pat = this.binary(0);
        let guard: Expr | undefined;
        if (this.isKw("if")) { this.next(); guard = this.expr(); }
        this.expectP("=>");
        arms.push({ pat, guard, body: this.expr() });
        if (this.isP(",")) this.next();
        else if (!this.isP("}")) this.err("Expected ',' or '}' after a match arm");
      }
      this.expectP("}");
      return { k: "match", e, arms, loc: this.span(start) };
    }
    return this.binary(0);
  }

  looksLikeLambda(): boolean {
    // ( ident, ident ) =>   or  ( ) =>
    let j = this.i + 1;
    while (true) {
      const tk = this.toks[j];
      if (this.isP(")", tk)) return this.isP("=>", this.toks[j + 1]);
      if (tk.kind !== "ident") return false;
      j++;
      if (this.isP(",", this.toks[j])) { j++; continue; }
      if (this.isP(")", this.toks[j])) return this.isP("=>", this.toks[j + 1]);
      return false;
    }
  }

  static PREC: Record<string, number> = {
    "|>": 1, or: 2, and: 3,
    "==": 4, "!=": 4, "<": 4, "<=": 4, ">": 4, ">=": 4,
    "++": 5, "+": 6, "-": 6, "*": 7, "/": 7, "%": 7,
  };

  binOp(): string | null {
    const t = this.t;
    if (t.kind === "punct" && t.value in Parser.PREC) return t.value;
    if (t.kind === "kw" && (t.value === "and" || t.value === "or")) return t.value;
    return null;
  }

  binary(minPrec: number): Expr {
    let left = this.unary();
    while (true) {
      const op = this.binOp();
      if (!op) break;
      const prec = Parser.PREC[op];
      if (prec <= minPrec) break;
      const opTok = this.next();
      const right = this.binary(prec);
      if (prec === 4 && this.binOp() && Parser.PREC[this.binOp()!] === 4) {
        this.err("Comparisons can't be chained; use 'and', e.g. a < b and b < c");
      }
      left = { k: "binary", op, l: left, r: right, loc: { ...left.loc, end: right.loc.end } };
      void opTok;
    }
    return left;
  }

  unary(): Expr {
    const start = this.t.loc;
    if (this.isP("-")) {
      this.next();
      const e = this.unary();
      return { k: "unary", op: "-", e, loc: this.span(start) };
    }
    if (this.isKw("not")) {
      this.next();
      const e = this.binary(3); // binds tighter than and/or, looser than comparisons
      return { k: "unary", op: "not", e, loc: this.span(start) };
    }
    return this.postfix(this.primary());
  }

  postfix(e: Expr): Expr {
    while (true) {
      if (this.isP("(") ) {
        // calls only directly follow the callee (no newline-sensitivity needed: Floor has no juxtaposition)
        this.next();
        const args = this.commaList(")", () => this.expr());
        e = { k: "call", fn: e, args, loc: { ...e.loc, end: this.toks[this.i - 1].loc.end } };
        continue;
      }
      if (this.isP(".") && this.peek().kind === "ident") {
        this.next();
        const name = this.next().value;
        e = { k: "field", obj: e, name, loc: { ...e.loc, end: this.toks[this.i - 1].loc.end } };
        continue;
      }
      break;
    }
    return e;
  }

  primary(): Expr {
    const t = this.t;
    const start = t.loc;
    switch (t.kind) {
      case "number":
        this.next();
        return { k: "num", v: t.num!, loc: t.loc };
      case "string": {
        this.next();
        const parts: (string | Expr)[] = t.parts!.map((p) => {
          if (typeof p === "string") return p;
          const sub = new Parser(lex(p.src, p.loc), this.src);
          const e = sub.expr();
          sub.expectEof();
          return e;
        });
        return { k: "str", parts, loc: t.loc };
      }
      case "ref":
        this.next();
        return { k: "ref", name: t.value, loc: t.loc };
      case "ident":
        this.next();
        return { k: "var", name: t.value, loc: t.loc };
      case "upper": {
        this.next();
        if (this.isP(".") && this.peek().kind === "ident") {
          // Class.field(args) — a query of an actor's public state
          this.next();
          const f = this.next().value;
          this.expectP("(", `after ${t.value}.${f}`);
          const args = this.commaList(")", () => this.expr());
          return { k: "qcall", cls: t.value, name: f, args, loc: this.span(start) };
        }
        let args: Expr[] = [];
        if (this.isP("(")) { this.next(); args = this.commaList(")", () => this.expr()); }
        return { k: "ctor", name: t.value, args, loc: this.span(start) };
      }
      case "kw":
        switch (t.value) {
          case "true": case "false":
            this.next();
            return { k: "bool", v: t.value === "true", loc: t.loc };
          case "self":
            this.next();
            return { k: "self", loc: t.loc };
          case "now":
            this.next();
            if (this.isP("(")) {
              // now(t) used as a relation inside a query
              return { k: "var", name: "now", loc: t.loc };
            }
            return { k: "now", loc: t.loc };
        }
        break;
      case "punct":
        if (t.value === "_") { this.next(); return { k: "wild", loc: t.loc }; }
        if (t.value === "(") {
          this.next();
          const e = this.expr();
          this.expectP(")");
          return e;
        }
        if (t.value === "[") return this.listOrComp();
        if (t.value === "{") return this.record();
        break;
    }
    if (t.kind === "kw" && t.value === "spawn") this.err("'spawn' is only allowed as 'let x = spawn Class(...)' inside a handler, or 'spawn @name = Class(...)' at top level");
    this.err(`Expected an expression but found ${this.describe(t)}`);
  }

  listOrComp(): Expr {
    const start = this.next().loc; // [
    if (this.isP("]")) { this.next(); return { k: "list", items: [], loc: this.span(start) }; }
    const first = this.expr();
    if (this.isP("|")) {
      this.next();
      const body = this.body();
      this.expectP("]", "to close the comprehension");
      return { k: "comp", head: first, body, loc: this.span(start) };
    }
    const items = [first];
    let rest: Expr | undefined;
    while (this.isP(",")) {
      this.next();
      if (this.isP("]")) break;
      if (this.isP("...")) { this.next(); rest = this.expr(); break; }
      items.push(this.expr());
    }
    this.expectP("]");
    return { k: "list", items, rest, loc: this.span(start) };
  }

  record(): Expr {
    const start = this.next().loc; // {
    let spread: Expr | undefined;
    const fields: { name: string; value: Expr }[] = [];
    if (this.isP("...")) {
      this.next();
      spread = this.expr();
      if (this.isP(",")) this.next();
    }
    while (!this.isP("}")) {
      const name = this.expectIdent("a field name").value;
      if (this.isP(":")) {
        this.next();
        fields.push({ name, value: this.expr() });
      } else {
        fields.push({ name, value: { k: "var", name, loc: this.toks[this.i - 1].loc } }); // {x} shorthand
      }
      if (this.isP(",")) this.next();
      else break;
    }
    this.expectP("}");
    return { k: "record", spread, fields, loc: this.span(start) };
  }
}

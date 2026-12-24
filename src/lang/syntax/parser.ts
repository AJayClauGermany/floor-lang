// Recursive-descent parser: source text in any syntax → the semantic model.
//
// Everything notational is decided here and nowhere else: which keywords and
// operators exist, how blocks are delimited, and how sugar (pipes, method calls,
// `<=`, `!=`, `self.field`) becomes plain model nodes.

import { EFFECTS, IN, isIn, isRelationType } from "../core/model.ts";
import type { Annotations, Arm, Atom, BinOp, BodyItem, Decl, EffectKind, Expr, Handler, Given, ImportItem, Lattice, MessageSig, Program, StateField, Table, Setup, Stmt, TestItem, TestQuery, Trivia, TypeExpr } from "../core/model.ts";
import { lex, FloorError, type Lexed, type Loc, type Token } from "./lexer.ts";
import { activeWords, computedArrow, LAST_OLDER, recordWord, type SyntaxOptions, type Word } from "./options.ts";
import { handlerNames, hasGiven, patNames } from "../core/rewrite.ts";
import { numberScenes } from "../core/scenes.ts";
import { askedIn, by, leadsTo, nextState, onlyAfter, PastRules, type Fresh, type Nested } from "./older.ts";
import { insteadOf, insteadOfDecl } from "./instead.ts";
import { desugarSelf, desugarSelfExpr } from "./sugar.ts";
import { Sigils, type Marks } from "./sigils.ts";

/** Words that are keywords only in certain places, so they stay usable as names elsewhere. */
const CONTEXTUAL: Word[] = ["show", "watch", "state", "on", "implements"];

/** What a test can add to the program, besides `at` blocks. */
const GIVEN: Word[] = ["fact", "spawn"];
const NOT_GIVEN = "A test can add facts, actors and 'at' blocks, for itself. Everything else belongs to the program";

/** `rule` and the rest, or only the rest where the notation has no such word. */
const example = (word: string, rest: string) => `'${word ? `${word} ` : ""}${rest}'`;

/** Declarations another file can import, and an import that passes on what it brings. */
const PUBLIC: Decl["k"][] = ["fn", "rel", "alias", "fact", "rule", "type", "typealias", "interface", "actor", "import"];

export function reservedWords(o: SyntaxOptions): Set<string> {
  const out = new Set<string>(["in", "if"]);
  for (const [word, cs] of activeWords(o)) {
    if (cs.some((c) => !CONTEXTUAL.includes(c as Word))) out.add(word);
  }
  if (o.blocks === "end") { out.add("do"); out.add("end"); }
  if (o.blocks === "indent") out.add("pass");
  if (o.lambda === "python") out.add("lambda");
  return out;
}

type Ctx = { o: SyntaxOptions; reserved: Set<string>; marks: Marks; subject: string };

function context(o: SyntaxOptions, src: string): Ctx {
  // A printable, capture-free guard binding, including inside interpolations.
  let subject = "matchedValue";
  while (src.includes(subject)) subject += "_";
  return { o, reserved: reservedWords(o), marks: new Map(), subject };
}

function lexWith(src: string, c: Ctx, base?: Loc, layout = true): Lexed {
  return lex(src, c.o, { reserved: c.reserved, layout, base });
}

export function parseProgram(src: string, o: SyntaxOptions): Program {
  const c = context(o, src);
  const program = new Parser(lexWith(src, c), c).program();
  if (c.marks.size) {
    const sigils = new Sigils(o.sigils === "explicit", program.decls, c.marks);
    program.decls.forEach(d => sigils.decl(d));
    sigils.check();
  }
  return program;
}

export const parseQuery = (src: string, o: SyntaxOptions): BodyItem[] => queryFrom(src, o, (p) => p.body());
/** A query as in a test: it can say when, and in which world. */
export const parseQuestion = (src: string, o: SyntaxOptions): TestQuery[] => queryFrom(src, o, (p) => p.testQuery(true));

function queryFrom<T extends TestQuery>(src: string, o: SyntaxOptions, read: (p: Parser) => T[]): T[] {
  const c = context(o, src);
  const p = new Parser(lexWith(src, c), c);
  p.skipSeps();
  const body = read(p);
  p.skipSeps();
  p.expectEof();
  if (c.marks.size) {
    const sigils = new Sigils(false, undefined, c.marks);
    sigils.query(body);
    sigils.check();
  }
  return body;
}

export function parseExpr(src: string, o: SyntaxOptions): Expr {
  const c = context(o, src);
  const p = new Parser(lexWith(src, c), c);
  p.skipSeps();
  const e = p.expr();
  p.skipSeps();
  p.expectEof();
  if (c.marks.size) {
    const sigils = new Sigils(false, undefined, c.marks);
    sigils.expr(e);
    sigils.check();
  }
  return e;
}

export function parseStmts(src: string, o: SyntaxOptions): Stmt[] {
  const c = context(o, src);
  const p = new Parser(lexWith(src, c), c);
  const out: Stmt[] = [];
  while (true) {
    p.skipSeps();
    if (p.atEof()) break;
    out.push(p.stmt());
  }
  if (c.marks.size) {
    const sigils = new Sigils(false, undefined, c.marks);
    sigils.stmts(out);
    sigils.check();
  }
  return out;
}

const LAYOUT = new Set(["newline", "indent", "dedent"]);
const CMP = 5;

type OpInfo = { op: BinOp | "|>" | "!=" | "<=" | ">=" | "in"; prec: number };

class Parser {
  i = 0;
  private ci = 0; // next unclaimed comment
  private nest = 0; // bracket nesting, for python-style conditionals inside for-comprehensions
  private noCondAt = -1;
  private noIn = false; // `in` ends the value of a `let`, unless it is in brackets
  private definitionAt = -1; // an unparenthesised '=' ends a guard in an '=' definition
  private parens = new WeakSet<Expr>();
  private methods = new WeakSet<Expr>();
  private toks: Token[];
  private o: SyntaxOptions;

  constructor(private lx: Lexed, private c: Ctx) {
    this.toks = lx.toks;
    this.o = c.o;
  }

  // ----- tokens -----
  get t(): Token { return this.toks[this.i]; }
  peek(n = 1): Token { return this.toks[Math.min(this.i + n, this.toks.length - 1)]; }
  atEof() { return this.t.kind === "eof"; }
  /** The current token's kind (a method, so checks aren't narrowed across next()). */
  tk(): Token["kind"] { return this.toks[this.i].kind; }
  next(): Token { const t = this.t; if (t.kind !== "eof") this.i++; return t; }
  isP(v: string, tok = this.t) { return tok.kind === "punct" && tok.value === v; }
  isK(kind: Token["kind"], tok = this.t) { return tok.kind === kind; }
  /** A fixed word (in, if, at, of, do, end, pass, lambda). */
  isFixed(v: string, tok = this.t) { return (tok.kind === "kw" || tok.kind === "ident") && tok.value === v; }

  // Contextual: existing identifiers named 'is' and old '=' definitions still work.
  isDefinition(tok = this.t) {
    return this.isP("=", tok) || (this.o.definition === "is" && this.isFixed("is", tok));
  }

  expectDefinition(what?: string) {
    if (this.o.definition === "is" && !this.isP("=")) this.expectFixed("is", what);
    else this.expectP("=", what);
  }
  w(c: Word): string { return this.o.words[c]; }
  isWord(c: Word, tok = this.t) {
    const word = this.o.words[c];
    return !!word && (tok.kind === "kw" || tok.kind === "ident") && tok.value === word;
  }
  /** A word that may be a phrase, like `leads to`: its words, in order, from the current token. */
  isPhrase(c: Word) {
    const words = (this.o.words[c] ?? "").split(" ").filter(Boolean);
    return words.length > 0 && words.every((v, i) => this.isFixed(v, this.peek(i)));
  }
  skipPhrase(c: Word) { for (let n = this.o.words[c].split(" ").filter(Boolean).length; n > 0; n--) this.next(); }
  err(msg: string, tok = this.t): never {
    if (tok === this.t && /^(Expected .* but found|Unexpected )/.test(msg) && this.isWord("given") && this.isP("{", this.peek())) {
      const g = this.o.words.given;
      msg = `'${g} { … }' asks one part of a test's query in another world, so it goes right after that part: '${this.o.words.expect} p(x), q(x) ${g} { … }'. It can't be in brackets with it, in a list by itself, or in the program, outside a test`;
    }
    else if (tok === this.t && /^(Expected .* but found|Unexpected |'.*' is a keyword in this syntax and can't start)/.test(msg)) {
      const start = / a declaration |, an actor /.test(msg) ? insteadOfDecl(tok.value, this.o) : undefined;
      const [shown, instead] = start ? [tok.value, start] : insteadOf(tok, this.prevReal(), this.peek(), / an expression/.test(msg), this.o) ?? [];
      if (instead) msg = `There is no '${shown}' here. ${instead}`;
    }
    throw new FloorError(msg, tok.loc, "syntax");
  }
  describe(t: Token) {
    if (t.kind === "eof") return "end of input";
    if (t.kind === "string") return "a string";
    if (t.kind === "newline") return "a line break";
    if (t.kind === "indent") return "an indented line";
    if (t.kind === "dedent") return "the end of the block";
    return `'${t.value}'`;
  }
  expectP(v: string, what?: string): Token {
    if (!this.isP(v)) this.err(`Expected '${v}'${what ? " " + what : ""} but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectFixed(v: string, what?: string): Token {
    if (!this.isFixed(v)) this.err(`Expected '${v}'${what ? " " + what : ""} but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectWord(c: Word): Token {
    if (!this.isWord(c)) this.err(`Expected '${this.w(c)}' but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectIdent(what = "a name"): Token {
    if (this.t.kind !== "ident") {
      if (this.t.kind === "kw") this.err(`'${this.t.value}' is a keyword in this syntax, so it can't be used as ${what}`);
      this.err(`Expected ${what} but found ${this.describe(this.t)}`);
    }
    return this.next();
  }
  // Parse punctuation only at a name position: '?' and '&' can also be infix.
  private marked(mark: string, at = 0): boolean {
    const t = this.peek(at), id = this.peek(at + 1);
    return (mark === "$" ? this.o.sigils === "explicit" : this.o.sigils === "minimal" || this.o.sigils === "explicit")
      && this.isP(mark, t) && id.kind === "ident" && id.loc.offset === t.loc.end;
  }
  expectUpper(what = "a capitalised name"): Token {
    if (this.t.kind !== "upper") this.err(`Expected ${what} but found ${this.describe(this.t)}`);
    return this.next();
  }
  expectEof() { if (!this.atEof()) this.err(`Unexpected ${this.describe(this.t)}`); }
  /** Skip separators: ';' and line breaks. */
  skipSeps() { while (this.isP(";") || this.t.kind === "newline") this.next(); }
  prevReal(): Token | null {
    for (let k = this.i - 1; k >= 0; k--) if (!LAYOUT.has(this.toks[k].kind)) return this.toks[k];
    return null;
  }
  span(start: Loc): Loc {
    const prev = this.prevReal();
    return { ...start, end: prev ? prev.loc.end : start.end };
  }
  /** Whether `in` ends an expression, while `f` reads one. */
  private endsAtIn<T>(ends: boolean, f: () => T): T {
    const outer = this.noIn;
    this.noIn = ends;
    try { return f(); } finally { this.noIn = outer; }
  }
  commaList<T>(close: string, item: () => T): T[] { return this.endsAtIn(false, () => this.commas(close, item)); }
  private commas<T>(close: string, item: () => T): T[] {
    const out: T[] = [];
    this.nest++;
    try {
      if (this.isP(close)) { this.next(); return out; }
      while (true) {
        out.push(item());
        if (this.isP(",")) { this.next(); if (this.isP(close)) break; continue; }
        break;
      }
      this.expectP(close);
      return out;
    } finally {
      this.nest--;
    }
  }

  /** `(a: T, b)`: names, and their annotations if any is annotated. `keys`: allow the key modifier. */
  typedParams(what = "a parameter name", keys = false, pub = false): { names: string[]; types?: Annotations; pubs?: number[]; keys?: number[]; lattice?: Lattice; marked?: Token } {
    this.expectP("(");
    const types: Annotations = [];
    const keyCols: number[] = [], pubs: number[] = [];
    let lattice: Lattice | undefined;
    let marked: Token | undefined;
    const names = this.commaList(")", () => {
      if (keys && this.marked("?")) marked = this.next();
      if (pub && this.atPub()) { this.next(); pubs.push(types.length); }
      const n = this.expectIdent(what).value;
      let ty: TypeExpr | null = null;
      if (this.isP(":")) {
        this.next();
        // `d: min` / `d: max` on a relation column: a lattice column (min and max are never types)
        if (keys && this.t.kind === "ident" && (this.t.value === "min" || this.t.value === "max")) {
          if (lattice) this.err(`A relation can have only one min or max column`);
          lattice = { col: types.length, fn: this.t.value };
          this.next();
        } else ty = this.typeExpr();
      }
      if (keys && this.t.kind !== "punct" && this.t.value === this.o.words.key) { this.next(); keyCols.push(types.length); }
      types.push(ty);
      return n;
    });
    return { names, marked, ...(types.some((t) => t) ? { types } : {}), ...(keyCols.length ? { keys: keyCols } : {}), ...(lattice ? { lattice } : {}), ...(pubs.length ? { pubs } : {}) };
  }

  /**
   * Function and handler clauses: optionally typed names or patterns (`on go(Place(p), _)`).
   * `pats` is set only when some parameter is not a plain name.
   */
  clauseParams(computed = false): { names: string[]; types?: Annotations; pats?: Expr[] } {
    this.expectP("(");
    const types: Annotations = [];
    const pats: Expr[] = [];
    const names = this.commaList(")", () => {
      if (computed && this.marked("?")) this.err("Use '?' in a rule, not in a column or parameter declaration");
      const p = this.pattern("either");
      let ty: TypeExpr | null = null;
      if (this.isP(":")) {
        if (p.k !== "var") this.err("Only a named parameter can have a type");
        this.next();
        if (computed && (this.isFixed("min") || this.isFixed("max"))) this.err("A computed relation is keyed by all its inputs");
        ty = this.typeExpr();
      }
      if (computed && this.isWord("key")) this.err("A computed relation is keyed by all its inputs");
      types.push(ty);
      pats.push(p);
      return p.k === "var" ? p.name : "_";
    });
    const plain = pats.every((p) => p.k === "var");
    return { names, ...(types.some((t) => t) ? { types } : {}), ...(plain ? {} : { pats }) };
  }

  /**
   * What `type Name is` is followed by: constructors, or one type to give a second name. `Circle(r) | Square` are
   * constructors, `Result(String, Fault)` a type. One constructor is a record; `| Loss(of)` says so too.
   */
  private typeRest(name: string, params: string[], start: Loc): Decl {
    const ctors: { name: string; fields: string[]; types?: Annotations }[] = [];
    const bar = this.isP("|") && !!this.next(), first = this.t;
    /** `Loss(of)` and `Pair(left: Number)` have fields, `Result(String, Fault)` types. */
    const fields = () => this.isP("(", this.peek()) && this.peek(2).kind !== "upper" && !["[", "{", "("].some((p) => this.isP(p, this.peek(2)));
    const several = () => this.err(`One of several types is written in brackets: ${this.o.words.type} ${name} ${this.o.definition === "is" ? "is" : "="} (Number | [Number]). Without them, '|' is between constructors`);
    const alias = this.t.kind !== "upper" || (this.isP("(", this.peek()) ? !fields() : !this.isP("|", this.peek()) && !this.o.older);
    if (!bar && alias) {
      const of = this.typeAtom();
      if (this.isP("|")) several();
      return { k: "typealias", name, params, of, loc: this.span(start) };
    }
    if (params.length) this.err(`Only a second name for a type can have parameters, like ${this.o.words.type} ${name}(${params.join(", ")}) ${this.o.definition === "is" ? "is" : "="} Option(${params[0]})`, first);
    do {
      if (this.t.kind !== "upper" ? ["[", "{", "("].some((p) => this.isP(p)) : this.isP("(", this.peek()) && !fields()) several();
      const c = this.expectUpper("a constructor name").value;
      const f = this.isP("(") ? this.typedParams("a field name") : { names: [] };
      ctors.push({ name: c, fields: f.names, ...(f.types ? { types: f.types } : {}) });
    } while (this.isP("|") && this.next());
    const [one] = ctors;
    if (!bar && ctors.length === 1 && one.fields.length) {
      this.older("A type with one constructor", `it is a record, '${recordWord(this.o)} ${one.name}(${one.fields.join(", ")})'`, first);
      if (one.name === name) return { k: "type", name, ctors: [{ name, fields: one.fields, types: one.types }], asRecord: true, loc: this.span(start) };
    }
    return { k: "type", name, ctors, loc: this.span(start) };
  }

  /** A type: `Number`, `[String]`, `[Number, String]`, `{name: String}`, `Option(Number)`, `Shape | Number`. */
  typeExpr(): TypeExpr {
    const start = this.t.loc;
    const first = this.typeAtom();
    if (!this.isP("|")) return first;
    const alts = [first];
    while (this.isP("|")) { this.next(); alts.push(this.typeAtom()); }
    return { k: "tunion", alts, loc: this.span(start) };
  }

  typeAtom(): TypeExpr {
    const start = this.t.loc;
    if (this.isP("[")) {
      this.next();
      this.nest++;
      const elem = this.typeExpr(), items = [elem];
      while (this.isP(",")) {
        this.next();
        if (this.isP("]")) break;
        items.push(this.typeExpr());
      }
      this.nest--;
      this.expectP("]");
      return items.length > 1 ? { k: "tfixed", items, loc: this.span(start) } : { k: "tlist", elem, loc: this.span(start) };
    }
    if (this.isP("{")) {
      this.next();
      const fields = this.commaList("}", () => {
        const name = this.expectIdent("a field name").value;
        this.expectP(":");
        return { name, ty: this.typeExpr() };
      });
      return { k: "trec", fields, open: false, loc: this.span(start) };
    }
    if (this.isP("(")) {
      this.next();
      this.nest++;
      const t = this.typeExpr();
      this.nest--;
      this.expectP(")");
      return t;
    }
    if (this.t.kind !== "upper") this.err(`Expected a type, like Number, String, [Number] or a type's name, but found ${this.describe(this.t)}`);
    const name = this.next().value;
    const args = this.isP("(") ? (this.next(), this.commaList(")", () => this.typeExpr())) : [];
    return { k: "tname", name, args, loc: this.span(start) };
  }

  // ----- comments -----
  private endLine(t: Token | null) { return t ? this.lx.lineOf(Math.max(t.loc.offset, t.loc.end - 1)) : 0; }

  /** Claim the comments before the current token as a node's leading trivia. */
  leading(): Trivia | undefined {
    const start = this.t.loc.offset;
    const startLine = this.t.kind === "eof" ? this.lx.lineOf(start) : this.t.loc.line;
    let last = this.endLine(this.prevReal());
    const before: (string | null)[] = [];
    const cs = this.lx.comments;
    while (this.ci < cs.length && cs[this.ci].loc.offset < start) {
      const cm = cs[this.ci++];
      if (last && cm.loc.line - last > 1) before.push(null);
      before.push(cm.text);
      last = cm.endLine;
    }
    if (last && startLine - last > 1 && this.t.kind !== "eof") before.push(null);
    return before.length ? { before } : undefined;
  }

  /** Comments before the current token, at or right of `minCol` (any column if 0). */
  rest(minCol = 0): (string | null)[] {
    const out: (string | null)[] = [];
    const cs = this.lx.comments;
    const start = this.t.loc.offset;
    let last = this.endLine(this.prevReal());
    while (this.ci < cs.length && cs[this.ci].loc.offset < start && cs[this.ci].loc.col >= minCol) {
      const cm = cs[this.ci++];
      if (last && cm.loc.line - last > 1) out.push(null);
      out.push(cm.text);
      last = cm.endLine;
    }
    return out;
  }

  /** Attach leading trivia and a same-line trailing comment to a node. */
  trivia<T extends { c?: Trivia }>(node: T, lead: Trivia | undefined, claimAfter = true): T {
    const c: Trivia = { ...(node.c ?? {}), ...(lead ?? {}) };
    const end = this.prevReal();
    const cs = this.lx.comments;
    if (claimAfter && end && this.ci < cs.length) {
      const cm = cs[this.ci];
      if (cm.loc.line === this.endLine(end) && cm.loc.offset >= end.loc.end && cm.loc.offset < this.t.loc.offset) {
        c.after = cm.text;
        this.ci++;
      }
    }
    if (c.before || c.after !== undefined || c.trailing) node.c = c;
    return node;
  }

  // ----- blocks -----
  /**
   * A delimited sequence of items: `{ … }`, `do … end`, or an indented block after ':'.
   * `opener` replaces the opening token (`case e of …`).
   */
  block<T extends { c?: Trivia }>(item: () => T | null, opener?: "of" | "consumed"): T[] {
    const out: T[] = [];
    const o = this.o;
    // In a one-line block a comment at the end of the line belongs to the enclosing node.
    const add = (claimAfter = true) => {
      const lead = this.leading();
      const it = item();
      // a separator ends the item, so a comment after it is still the item's (`a = 1;  // note`)
      if (claimAfter && (this.isP(";") || this.isP(","))) this.next();
      if (it) out.push(this.trivia(it, lead, claimAfter));
    };
    const finish = (minCol = 0) => {
      const rest = this.rest(minCol);
      if (rest.length && out.length) {
        const last = out[out.length - 1];
        last.c = { ...(last.c ?? {}), trailing: [...(last.c?.trailing ?? []), ...rest] };
      }
    };
    if (o.blocks === "braces") {
      if (opener === "of") this.expectFixed(opener);
      this.expectP("{");
      this.nest++;
      while (true) {
        while (this.isP(";") || this.isP(",")) this.next();
        if (this.isP("}")) break;
        if (this.atEof()) this.err("Unclosed block: expected '}'");
        this.endsAtIn(false, add);
      }
      finish();
      this.nest--;
      this.next();
      return out;
    }
    if (o.blocks === "end") {
      this.expectFixed(opener === "of" ? "of" : "do");
      while (true) {
        while (this.isP(";") || this.isP(",")) this.next();
        if (this.isFixed("end")) break;
        if (this.atEof()) this.err("Unclosed block: expected 'end'");
        this.endsAtIn(false, add);
      }
      finish();
      this.next();
      return out;
    }
    // indentation
    if (opener === "of") this.expectFixed(opener); else if (opener !== "consumed") this.expectP(":", "to start a block");
    if (this.t.kind === "indent") {
      this.next();
      const col = this.t.loc.col;
      while (true) {
        while (this.isP(";") || this.isP(",") || this.tk() === "newline") this.next();
        if (this.tk() === "dedent") break;
        if (this.atEof()) this.err("Unclosed block");
        if (this.isFixed("pass")) { this.next(); continue; }
        this.endsAtIn(false, add);
      }
      finish(col);
      this.next();
      return out;
    }
    // inline: `if c: a; b` up to the end of the line or a closing bracket
    const ends = () => this.t.kind === "newline" || this.t.kind === "dedent" || this.atEof() || this.isP(")") || this.isP("]") || this.isP("}");
    while (!ends()) {
      if (this.isFixed("pass")) { this.next(); } else add(false);
      if (this.isP(";") || this.isP(",")) { this.next(); continue; }
      break;
    }
    return out;
  }

  /** Whether the current token opens a block. */
  atBlock(): boolean {
    const b = this.o.blocks;
    return b === "braces" ? this.isP("{") : b === "end" ? this.isFixed("do") : this.isP(":");
  }

  // ----- program -----
  private sceneName(): string {
    const token = this.next();
    const parts = token.parts!;
    if (!parts.length || parts.some(p => typeof p !== "string") || !parts.join("").trim()) {
      this.err("An 'at' block needs a name that isn't empty, without interpolation", token);
    }
    return parts.join("");
  }

  // ----- what older versions could also write (older.ts) -----
  private inProgram = false;
  /** Every name in the file, once something needs one that isn't there. */
  private names?: Set<string>;
  private fresh: Fresh = (name) => {
    if (!this.names) {
      const names = this.names = new Set<string>();
      for (const t of this.toks) {
        if (t.kind === "string") for (const p of t.parts!) { if (typeof p !== "string") for (const w of p.src.match(/\w+/g) ?? []) names.add(w); }
        else names.add(t.value);
      }
    }
    let out = name;
    for (let i = 2; this.names.has(out); i++) out = `${name}${i}`;
    this.names.add(out);
    return out;
  };
  /** A name for a tick, which only its own query and the file's constants can have taken. */
  private freshIn(...queries: TestQuery[][]): Fresh {
    const taken = new Set<string>();
    const visit = (x: unknown) => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { x.forEach(visit); return; }
      for (const [k, y] of Object.entries(x)) if (k === "name") taken.add(y as string); else if (k !== "loc") visit(y);
    };
    visit(queries);
    this.toks.forEach((t, i) => { if (this.isWord("let", t) && this.toks[i + 1]) taken.add(this.toks[i + 1].value); });
    return (name) => {
      let out = name;
      for (let i = 2; taken.has(out) || this.c.reserved.has(out); i++) out = `${name}${i}`;
      taken.add(out);
      return out;
    };
  }
  private pastRules = new PastRules((name) => this.fresh(name));
  /** The names in the head of the rule being read: some may stand for relations. */
  private head: ReadonlySet<string> = new Set();
  /** Something only older versions read: this one says what to write instead. */
  private older(what: string, instead: string, tok = this.t) {
    if (!this.o.older) this.err(`${what} is written another way now: ${instead}. (A file that starts with 'syntax: ${LAST_OLDER}' in its front matter can still use it.)`, tok);
  }

  program(): Program {
    this.inProgram = true;
    const decls: Decl[] = [];
    while (true) {
      this.skipSeps();
      if (this.t.kind === "indent") this.err("Unexpected indentation");
      if (this.atEof()) break;
      const lead = this.leading();
      const d = this.decl();
      decls.push(this.trivia(d, lead), ...this.pastRules.take());
    }
    const rest = this.rest();
    numberScenes(decls);
    const prog: Program = { decls };
    if (rest.length) prog.c = { trailing: rest };
    return prog;
  }

  neck(what: string) {
    if (this.o.rules === "neck") this.expectP(":-", what);
    else this.expectFixed("if", what);
  }
  isNeck(tok = this.t) { return this.o.rules === "neck" ? this.isP(":-", tok) : this.isFixed("if", tok); }

  /** Index of the token following `name(...)`. */
  afterParens(): number {
    return this.isP("(", this.peek()) ? this.closing(this.i + 1) + 1 : this.i + 1;
  }

  /** The bracket that closes the one at `j`, or the end. */
  private closing(j: number): number {
    let depth = 0;
    for (; j < this.toks.length; j++) {
      const tk = this.toks[j];
      if (tk.kind === "punct" && (tk.value === "(" || tk.value === "[" || tk.value === "{")) depth++;
      if (tk.kind === "punct" && (tk.value === ")" || tk.value === "]" || tk.value === "}")) { depth--; if (depth === 0) return j; }
      if (tk.kind === "eof") break;
    }
    return this.toks.length - 2;
  }

  /** `if` also starts a rule. Probe just one guard, without claiming comments or sigils. */
  private afterGuard(at: number): Token {
    const probe = new Parser(this.lx, { ...this.c, marks: new Map() });
    probe.i = at + 1;
    probe.ci = this.ci;
    try {
      probe.binary(0);
      // In subject-first notation `is(...)` can start the next declaration.
      if (probe.isFixed("is") && probe.isP("(", probe.peek()) && probe.t.loc.line > probe.endLine(probe.prevReal())) return this.toks[at];
      return probe.t;
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      return this.toks[at]; // not a binary expression, e.g. a query starting with `forall`
    }
  }

  /** The relation an alias stands for: `trusts`, or an actor's own, `Desk.loan`. */
  private aliased(): string {
    if (this.t.kind !== "upper" || !this.isP(".", this.peek())) return this.expectIdent("the name of the relation it stands for").value;
    const cls = this.next().value;
    this.next();
    return `${cls}.${this.expectIdent("the name of the table").value}`;
  }

  /** A column, or a relation given to a definition: `trusts`, `Character`, `Character.place`. */
  private aliasArg(): string {
    if (this.t.kind === "upper") {
      const cls = this.next().value;
      if (!this.isP(".")) return cls;
      this.next();
      return `${cls}.${this.expectIdent("a field name").value}`;
    }
    return this.expectIdent("a column or relation name").value;
  }

  decl(): Decl {
    const t = this.t;
    const start = t.loc;
    const o = this.o;
    const bare = o.clauseKeywords === false || o.words.fn === "";
    const ctxWord = (c: Word) => this.isWord(c) && !(bare && this.isP("(", this.peek()));
    if (this.atImport()) return this.importRest(start);
    if (this.atPub()) {
      this.next();
      const d = this.decl();
      if (!PUBLIC.includes(d.k)) {
        throw new FloorError(`'${o.words.pub}' lets other files import a definition: a function, relation, type, interface or actor class. There is nothing here to import.`, start, "syntax");
      }
      return { ...d, pub: true, loc: this.span(start) };
    }
    if (this.isFixed(recordWord(o)) && this.peek().kind === "upper") {
      this.next();
      const name = this.next().value;
      const fields = this.typedParams("a field name");
      if (new Set(fields.names).size !== fields.names.length) this.err(`Duplicate field in record '${name}'`, t);
      return { k: "type", name, ctors: [{ name, fields: fields.names, types: fields.types }], asRecord: true, loc: this.span(start) };
    }
    const bareType = o.subjectFirst && t.kind === "upper" && this.isDefinition(this.peek());
    if (bareType || this.isWord("type")) {
      if (!bareType) this.next();
      const name = this.expectUpper("a type name").value;
      const params = this.isP("(") ? (this.next(), this.commaList(")", () => this.expectUpper("a type parameter, like T").value)) : [];
      this.expectDefinition();
      return this.typeRest(name, params, start);
    }
    if (o.words.fn && this.isWord("fn")) {
      this.next();
      return this.fnRest(start);
    }
    if (this.isWord("let")) {
      this.next();
      const name = this.expectIdent("the name of a constant").value;
      let ret: TypeExpr | undefined;
      if (this.isP(":")) { this.next(); ret = this.typeExpr(); }
      this.expectDefinition("(a constant needs a value)");
      return { k: "fn", name, params: [], constant: true, ...(ret ? { ret } : {}), body: this.expr(), loc: this.span(start) };
    }
    // Only aliases without a column list are unambiguous without 'relation'.
    const bareAlias = o.subjectFirst && t.kind === "ident" && this.isDefinition(this.peek());
    if (bareAlias || this.isWord("rel")) {
      if (!bareAlias) this.next();
      if (this.isP("(", this.peek())) {
        const i = this.afterParens(), after = this.toks[i];
        if (this.isP(computedArrow(o, false), after) || this.isP("!", after) || this.isP(":", after) ||
            (this.isFixed("if", after) && this.isP(computedArrow(o, true), this.afterGuard(i)))) {
          this.older(`'${o.words.rel} ${this.t.value}(…) ${computedArrow(o, false)} …'`, `a relation that is computed is a function, ${example(o.words.fn, `${this.t.value}(…) ${o.definition === "is" ? "is" : "="} …`)}`, t);
          return this.fnRest(start, "relation");
        }
      }
      const name = this.expectIdent("a relation name").value;
      if (this.isDefinition()) {
        this.next();
        const of = this.aliased();
        if (!this.isP("(")) return { k: "alias", name, of, loc: this.span(start) };
        // relation trust_reach = reach(trusts): a definition given the relations it takes
        this.next();
        const args = this.commaList(")", () => this.aliasArg());
        return { k: "alias", name, of, args, loc: this.span(start) };
      }
      const cols = this.typedParams("a column name", true);
      if (cols.marked && !this.isNeck()) this.err("Use '?' in a rule, not in a column or parameter declaration", cols.marked);
      if (this.isNeck()) {
        this.older(`'${o.words.rel} ${name}(…) ${this.t.value} …'`, `'${o.words.rel}' only says which columns there are, and a rule is ${example(o.clauseKeywords ? o.words.rule : "", `${name}(…) ${this.t.value} …`)}`, t);
        // a rule may mark which columns take relations; value types belong on a signature
        if (cols.keys || cols.lattice || cols.types?.some((t) => t && !isRelationType(t))) {
          this.err("Declare column types, keys and min/max on a separate relation signature (a rule can only mark a column that takes relations, like edge: Relation)");
        }
        const args = cols.names.map(name => ({ k: "var" as const, name, loc: start }));
        const head = { rel: name, args, loc: this.span(start) };
        this.next();
        this.head = new Set(cols.names);
        return { k: "rule", head, body: this.body(), ...(cols.types ? { types: cols.types } : {}), loc: this.span(start) };
      }
      if (this.isDefinition()) {
        // relation child_of(c, p) = parent(p, c)
        if (cols.types || cols.keys || cols.lattice) this.err(`An alias can't declare types or keys: they belong to the relation it stands for`);
        this.next();
        const of = this.aliased();
        this.expectP("(", `after '${of}': give its columns, like ${of}(${cols.names.join(", ")})`);
        const args = this.commaList(")", () => this.aliasArg());
        return { k: "alias", name, of, cols: cols.names, args, loc: this.span(start) };
      }
      return { k: "rel", name, cols: cols.names, ...(cols.types ? { types: cols.types } : {}), ...(cols.keys ? { keys: cols.keys } : {}), ...(cols.lattice ? { lattice: cols.lattice } : {}), loc: this.span(start) };
    }
    if (o.clauseKeywords && this.isWord("fact")) { this.next(); return this.factRest(start); }
    if (o.clauseKeywords && this.isWord("rule")) { this.next(); return this.ruleRest(start); }
    if (this.isWord("never") || this.isWord("warn")) {
      const level = this.isWord("never") ? "never" : "warn";
      this.next();
      if (this.t.kind !== "string") this.err(`Expected a message string after '${t.value}', e.g. ${t.value} "no one is in two places" ${o.rules === "neck" ? ":-" : "if"} ...`);
      const message = this.primary();
      this.neck("after the message");
      return { k: "check", level, message, body: this.body(), loc: this.span(start) };
    }
    if (this.isWord("when") && !this.isP("(", this.peek())) {
      this.next();
      const body = this.body();
      return { k: "when", body, block: this.stmtBlock(), loc: this.span(start) };
    }
    if (this.isWord("interface")) {
      this.next();
      const name = this.expectUpper("an interface name").value;
      const msgs = this.block<MessageSig>(() => {
        const m = this.expectIdent("a message name").value;
        const ps = this.typedParams();
        return { name: m, params: ps.names, ...(ps.types ? { types: ps.types } : {}) };
      });
      return { k: "interface", name, msgs, loc: this.span(start) };
    }
    if (this.isWord("actor")) return this.actor();
    if (o.spawn === "decl" && this.isWord("spawn")) {
      this.next();
      if (this.t.kind !== "ref") this.err(`Expected an actor name like @ana after '${t.value}'`);
      const name = this.next().value;
      this.expectDefinition();
      return { k: "spawn", ...this.spawnRest(), name, loc: this.span(start) };
    }
    if ((o.subjectFirst || o.spawn === "assign") && t.kind === "ref" && this.isDefinition(this.peek())) {
      const name = this.next().value;
      this.next();
      if (!o.subjectFirst || this.isWord("spawn")) this.expectWord("spawn");
      return { k: "spawn", ...this.spawnRest(), name, loc: this.span(start) };
    }
    if ((this.isFixed("scene") || this.isFixed("at")) && this.peek().kind === "string") {
      if (this.isFixed("scene")) this.older(`'scene "…"'`, `'at "…"'`);
      this.next();
      const label = this.sceneName();
      return { k: "at", scene: true, tick: 0, label, block: this.stmtBlock(), loc: this.span(start) };
    }
    if (this.isFixed("at") && this.peek().kind === "number") {
      this.next();
      const tickTok = this.next();
      const tick = tickTok.num!;
      if (!Number.isInteger(tick) || tick < 1) this.err("'at' needs a whole tick number of 1 or more (tick 0 is the initial state)", tickTok);
      let label: string | undefined;
      if (this.t.kind === "string") label = this.next().parts!.filter((p) => typeof p === "string").join("");
      return { k: "at", tick, label, block: this.stmtBlock(), loc: this.span(start) };
    }
    if (ctxWord("show") || ctxWord("watch")) {
      if (!this.isWord("show")) this.older(`'${o.words.watch}'`, `'${o.words.show}' takes a query too`);
      this.next();
      return { k: "show", body: this.body(), loc: this.span(start) };
    }
    if (t.kind === "ident" && t.value === o.words.test && this.peek().kind === "string") {
      this.next();
      const name = this.next().parts!.filter((p) => typeof p === "string").join("");
      return { k: "test", name, items: this.block<TestItem | Nested>(() => this.testItem()).flatMap((it) => (it.k === "nested" ? askedIn(it) : [it])), loc: this.span(start) };
    }
    if ((bare || o.subjectFirst) && (t.kind === "ident" || this.isWord("now")) && this.isP("(", this.peek())) {
      const i = this.afterParens(), after = this.toks[i];
      const guarded = this.isFixed("if", after);
      const sep = guarded && (o.subjectFirst || !o.words.fn) ? this.afterGuard(i) : after;
      const annotated = this.isP(":", after) || this.isP("!", after);
      if (o.subjectFirst && (this.isP(computedArrow(o, guarded), sep) || annotated)) return this.fnRest(start, "bare");
      if (!o.words.fn && (this.isDefinition(sep) || annotated)) return this.fnRest(start);
      if (!o.clauseKeywords) return this.isNeck(after) ? this.ruleRest(start) : this.factRest(start);
    }
    // Desk.loan(@desk, "Dune"): a fact in an actor's table
    if (!o.clauseKeywords && this.atTable()) return this.factRest(start);
    const kinds = [o.words.fn, o.words.let, o.words.type, o.words.rel, o.clauseKeywords ? o.words.fact : "", o.clauseKeywords ? o.words.rule : "",
      o.words.never, o.words.warn, o.words.when, o.words.actor, o.words.interface, o.words.spawn, "at", o.words.show, o.words.from].filter(Boolean);
    this.err(`Expected a declaration (${kinds.join(", ")}) but found ${this.describe(t)}`);
  }

  /**
   * `from` and `use` are only words here, so both can still be names. Either order is read
   * in every syntax: `from "dice.floor" use roll`, `use roll from "dice.floor"`.
   */
  private atImport(): boolean {
    const a = this.peek(), b = this.peek(2);
    if (this.isWord("from")) return a.kind === "string" || (a.kind === "ident" && (this.isWord("use", b) || !this.isDefinition(a)));
    if (!this.isWord("use")) return false;
    return a.kind === "upper" || a.kind === "ref" || (a.kind === "ident" && (!this.isDefinition(a) || this.isP(",", b) || this.isFixed("as", b) || this.isWord("from", b)));
  }

  /** `Desk.loan(` */
  private atTable() { return this.t.kind === "upper" && this.isP(".", this.peek()) && this.peek(2).kind === "ident" && this.isP("(", this.peek(3)); }

  /** `pub` is only a word right before what it makes public, so it can still be a name. */
  private atPub(): boolean {
    const t = this.peek();
    return this.isWord("pub") && !this.isDefinition(t) && (this.marked("$", 1) || ["ident", "upper", "ref"].includes(t.kind) || (t.kind === "kw" && t.value !== "if" && t.value !== "in"));
  }

  private importRest(start: Loc): Decl {
    const { from, use } = this.o.words;
    let source: { from: string; lib?: true };
    let items: ImportItem[];
    if (this.isWord("from")) {
      this.next();
      source = this.importSource();
      if (!this.isWord("use")) this.err(`Expected '${use}' and the names to import, like ${from} "dice.floor" ${use} roll, but found ${this.describe(this.t)}`);
      this.next();
      items = this.importItems();
    } else {
      this.next();
      items = this.importItems();
      if (!this.isWord("from")) this.err(`Expected '${from}' and where the names are defined, like ${use} roll ${from} "dice.floor", but found ${this.describe(this.t)}`);
      this.next();
      source = this.importSource();
    }
    return { k: "import", ...source, items, loc: this.span(start) };
  }

  /** A file in quotes, or the bare name of a standard library. */
  private importSource(): { from: string; lib?: true } {
    if (this.t.kind !== "string") return { from: this.expectIdent("a file in quotes or the name of a library").value, lib: true };
    const parts = this.t.parts!;
    if (parts.length !== 1 || typeof parts[0] !== "string" || !parts[0].trim()) this.err(`Give the file's path as a plain string, like "dice.floor"`);
    this.next();
    return { from: parts[0] as string };
  }

  private importItems(): ImportItem[] {
    const items: ImportItem[] = [];
    const name = (): string => {
      if (this.t.kind === "ref") this.err(`@${this.t.value} is a particular actor, which belongs to the program that spawns it. Import its class and spawn one here.`);
      return this.t.kind === "upper" ? this.next().value : this.expectIdent("the name of a definition to import").value;
    };
    while (true) {
      const loc = this.t.loc;
      const n = name();
      let as: string | undefined;
      if (this.isFixed("as")) {
        this.next();
        const tok = this.t;
        as = name();
        if (/^[A-Z]/.test(as) !== /^[A-Z]/.test(n)) this.err(`'${as}' and '${n}' must both start with a capital, or neither: capitals mark types, actor classes and interfaces`, tok);
      }
      items.push({ name: n, ...(as !== undefined && as !== n ? { as } : {}), loc: this.span(loc) });
      if (!this.isP(",")) return items;
      this.next();
    }
  }

  /** A whole tick number, after `at`, `by` or `within`. */
  private tickNumber(what: string): number {
    const tok = this.t;
    if (tok.kind !== "number" || !Number.isInteger(tok.num!) || tok.num! < 0) this.err(`'${what}' needs a whole tick number`, tok);
    this.next();
    return tok.num!;
  }

  /** Whether `at` starts a block of the test's own setup, on the next line: `at 3 {`, `at "The storm" {`. */
  private atSetup(): boolean {
    const block = (n: number) => {
      const i = this.i;
      this.i += n;
      const is = this.atBlock();
      this.i = i;
      return is;
    };
    const literal = this.peek().kind === "string" || this.peek().kind === "number";
    return this.isFixed("at") && literal && (block(2) || (this.peek(2).kind === "string" && block(3)));
  }

  /** Whether a test's query is being read, so that a comprehension in it can say when and in which world. */
  private asking = false;
  private whileAsking<T>(asking: boolean, f: () => T): T {
    const saved = this.asking;
    this.asking = asking;
    try { return f(); } finally { this.asking = saved; }
  }

  /** A test's query. `inside` something, no block of the test can follow it. */
  testQuery(inside = false): TestQuery[] {
    return this.whileAsking(true, () => {
      const out: TestQuery[] = [];
      for (let since = 0; ; this.next()) {
        since = this.testItems(out, since, inside);
        if (!this.isP(",")) return out;
      }
    });
  }

  /**
   * One item of a test's query, and what follows it: `at t` says when everything before it held, back to
   * the `at` or `given` before it (`since`), and `given { … }` in which world the item was asked.
   */
  private testItems(out: TestQuery[], since: number, inside: boolean): number {
    out.push(this.bodyItem(true));
    let when: Omit<Extract<TestQuery, { k: "at" }>, "items" | "loc"> | undefined, end = 0;
    const until = (items: TestQuery[]) => ({ ...items[0].loc, end });
    const { given } = this.o.words;
    const atGiven = () => this.isWord("given") && this.isP("{", this.peek());
    if (this.isFixed("at") && (inside || !this.atSetup())) {
      const start = this.next().loc;
      if (this.t.kind === "string") {
        const { loc } = this.t;
        when = { k: "at", sceneName: this.sceneName(), tick: { k: "num", v: 0, loc } };
      } else {
        if (this.t.kind === "number" && !Number.isInteger(this.t.num!)) this.tickNumber("at");
        when = { k: "at", tick: this.binary(CMP) };
      }
      end = this.span(start).end;
      // of `p(x), q(x) at t given { … }`, only q(x) is asked in the other world
      const items = out.splice(since), rest = atGiven() ? items.splice(0, items.length - 1) : [];
      for (const xs of [rest, items]) if (xs.length) out.push({ ...when, items: xs, loc: until(xs) });
      since = out.length;
    }
    if (!atGiven()) return since;
    const start = this.next().loc, it = out.pop()!;
    if (hasGiven(it)) this.err(`A query is asked in one other world, so there is no '${given}' inside another. Put both setups in one '${given} { … }'`, this.toks[this.i - 1]);
    this.next();
    this.nest++;
    const setup: Setup[] = [];
    const { o } = this;
    // indentation says nothing inside braces, so what is in there has braces too
    if (o.blocks === "indent") this.o = { ...o, blocks: "braces" };
    this.whileAsking(false, () => {
      while (true) {
        while (this.isP(";") || this.isP(",")) this.next();
        if (this.isP("}")) break;
        if (this.atEof()) this.err("Unclosed block: expected '}'");
        const lead = this.leading();
        if (this.isWord("expect")) this.err(`'${given}' says how another world is different: with facts, actors and 'at' blocks of its own, or '${this.o.words.without}' some of the program's. What to expect there goes before it`);
        const x = this.testItem();
        if (x.k === "given" || x.k === "without") setup.push(this.trivia(x, lead));
        else throw new FloorError(`Only the setup of the other world goes here`, x.loc, "syntax");
      }
      const rest = this.rest(0);
      if (rest.length && setup.length) { const last = setup.at(-1)!; last.c = { ...(last.c ?? {}), trailing: [...(last.c?.trailing ?? []), ...rest] }; }
    });
    this.o = o;
    this.nest--;
    this.next();
    if (!setup.length) this.err(`'${given} { }' says nothing, so this is the same world. Say what is different in it, like ${given} { ${this.o.words.without} seen(@ana) }`, this.toks[this.i - 1]);
    end = this.span(start).end;
    out.push({ k: "given", items: [it], setup, loc: until([it]) });
    if (this.isFixed("at") && (inside || !this.atSetup())) this.err(`Say when before '${given}': the tick is one of the other world's, like 'q at 3 ${given} { … }'`);
    if (atGiven()) this.err(`A query is asked in one other world. Put both setups in one '${given} { … }'`);
    return out.length;
  }

  testItem(): TestItem | Nested {
    const start = this.t.loc;
    const w = this.o.words;
    if (this.t.kind === "ident" && this.t.value === w.expect) {
      this.next();
      // `always` and `eventually` are only words here, before a query (not `always(...)`)
      const over = this.isWord("always") && !this.isP("(", this.peek()) ? "always"
        : this.isWord("eventually") && !this.isP("(", this.peek()) ? "eventually" : undefined;
      if (over) this.next();
      const neg = this.isNot();
      if (neg) this.next();
      const body = this.testQuery();
      const older = this.olderExpectation(body, neg, over, start);
      if (older) return older;
      // `always q given { … }`: at every tick of that world's run
      const world = body.length === 1 && body[0].k === "given" ? body[0].items : body;
      const when = world.find((it) => it.k === "at");
      if (over && when) throw new FloorError(`'${w[over]}' looks at every tick, so its query can't say when`, when.loc, "syntax");
      const other = over && world.find(hasGiven);
      if (other) throw new FloorError(`'${w[over]}' looks at every tick of one world, so '${w.given}' has to be about the whole query: '${w.expect} ${w[over]} q ${w.given} { … }'`, other.loc, "syntax");
      const only = body.length === 1 && body[0].k === "at" && body[0].tick.k === "num" ? body[0] : null;
      if (only) {
        const { items, sceneName, tick } = only;
        return { k: "expect", neg, body: items, at: (tick as Extract<Expr, { k: "num" }>).v, ...(sceneName !== undefined ? { sceneName } : {}), loc: this.span(start) };
      }
      return { k: "expect", neg, body, ...(over ? { over } : {}), loc: this.span(start) };
    }
    if (this.t.kind === "ident" && this.t.value === w.without) {
      this.next();
      let what: { tick: number; sceneName?: string } | { facts: Atom[] };
      if (this.tk() === "string") what = { tick: 0, sceneName: this.sceneName() };
      else if (this.isFixed("at")) { this.next(); what = { tick: this.tickNumber("at") }; }
      else {
        const facts = [this.atom()];
        while (this.isP(",")) { this.next(); facts.push(this.atom()); }
        what = { facts };
      }
      const out: Extract<Setup, { k: "without" }> = { k: "without", ...what, loc: this.span(start) };
      if (!this.atBlock()) return out;
      this.older(`'${w.without} … { ${w.expect} q }'`, `ask the query in that world, '${w.expect} q ${w.given} { ${w.without} … }'`);
      return { k: "nested", setup: out, items: this.block<TestItem | Nested>(() => this.testItem()), loc: this.span(start) };
    }
    if (GIVEN.some((c) => this.isWord(c)) || this.isFixed("at") || this.t.kind === "ref" || (!this.o.clauseKeywords && (this.atTable() || (this.t.kind === "ident" && this.isP("(", this.peek()))))) {
      const decl = this.decl();
      if (decl.k !== "fact" && decl.k !== "spawn" && decl.k !== "at") throw new FloorError(NOT_GIVEN, decl.loc, "syntax");
      return { k: "given", decl: decl satisfies Given, loc: decl.loc };
    }
    if ((["fn", "let", "type", "rel", "rule", "never", "warn", "when", "actor", "interface", "show"] as const).some((c) => this.isWord(c))) this.err(NOT_GIVEN);
    this.err(`Expected '${w.expect}', '${w.without}', a fact, an actor or an 'at' block in a test, but found ${this.describe(this.t)}`);
  }

  /** `by 6`, `leads to … within 2` or `only after …`, if one follows. */
  private olderExpectation(body: TestQuery[], neg: boolean, over: "always" | "eventually" | undefined, start: Loc): Extract<TestItem, { k: "expect" }> | null {
    const w = this.o.words;
    const two = (word: string, how: string) => {
      this.older(`'${word}'`, `say when with 'at', like '${w.expect} ${w.forall} ${how}'`);
      if (over || neg) this.err(`'${word}' compares two queries: write '${w.expect} p ${word} q', without '${over ? w[over] : "not"}'`);
    };
    const done = (body: TestQuery[]) => ({ k: "expect" as const, neg: false, body, loc: this.span(start) });
    if (this.isPhrase("leads_to")) {
      two(w.leads_to, "asked(c) at t { answered(c) at u, u >= t }");
      this.skipPhrase("leads_to");
      const then = this.body();
      let within: number | undefined;
      if (this.isWord("within") && this.peek().kind === "number") { this.next(); within = this.tickNumber(w.within); }
      return done(leadsTo(body, then, within, this.span(start), this.freshIn(body, then)));
    }
    if (this.isPhrase("only_after")) {
      two(w.only_after, "answered(c) at t { asked(c) at u, u <= t }");
      this.skipPhrase("only_after");
      const first = this.body();
      return done(onlyAfter(body, first, this.span(start), this.freshIn(body, first)));
    }
    if (this.isFixed("by") && this.peek().kind === "number") {
      this.older("'by'", `give the tick a name, '${w.expect} … at t, t <= ${this.peek().value}'`);
      if (over) this.err(`'${w[over]}' looks at every tick, so leave out 'by'`);
      this.next();
      return done(by(body, neg, this.tickNumber("by"), this.span(start), this.freshIn(body)));
    }
    return null;
  }

  fnRest(start: Loc, kind: "fn" | "relation" | "bare" = "fn"): Decl {
    const name = this.expectIdent("a function name").value;
    const ps = this.clauseParams(kind === "relation");
    let ret: TypeExpr | undefined;
    if (this.isP(":")) { this.next(); ret = this.typeExpr(); }
    const effects = this.effects();
    let guard: Expr | undefined;
    if (this.isFixed("if")) {
      if (kind !== "relation" && this.o.equality === "single") {
        const sep = this.afterGuard(this.i);
        if (!this.isFixed("is", sep) && !(kind === "bare" && this.isP(computedArrow(this.o, true), sep))) this.definitionAt = this.nest;
      }
      this.next();
      guard = this.binary(0);
      this.definitionAt = -1;
    }
    const arrow = computedArrow(this.o, !!guard);
    if (kind === "bare" && this.isP(arrow)) this.older(`'${name}(…) ${arrow} …'`, `a relation that is computed is a function, '${name}(…) ${this.o.definition === "is" ? "is" : "="} …'`);
    if (kind === "relation" || (kind === "bare" && this.isP(arrow))) this.expectP(arrow);
    else this.expectDefinition("before the function body");
    return { k: "fn", name, params: ps.names, ...(ps.types ? { types: ps.types } : {}), ...(ps.pats ? { pats: ps.pats } : {}),
      ...(ret ? { ret } : {}), ...(effects ? { effects } : {}), ...(guard ? { guard } : {}),
      body: this.expr(), loc: this.span(start) };
  }
  /** `! reads, time`: the effects a function or handler declares (checked in semantics/effects.ts). */
  effects(): EffectKind[] | undefined {
    if (!this.isP("!")) return undefined;
    this.next();
    const out: EffectKind[] = [];
    do {
      const t = this.t;
      if (t.kind !== "ident" && t.kind !== "kw") this.err(`Expected an effect (${EFFECTS.join(", ")}) after '!' but found ${this.describe(t)}`);
      this.next();
      out.push(t.value as EffectKind);
    } while (this.isP(",") && this.next());
    return out;
  }
  factRest(start: Loc): Decl {
    const atoms: Atom[] = [this.atom()];
    while (this.isP(",")) { this.next(); atoms.push(this.atom()); }
    return { k: "fact", atoms, loc: this.span(start) };
  }
  ruleRest(start: Loc): Decl {
    const { types, ...head } = this.ruleHead();
    this.neck("between the rule head and its body");
    const names = new Set<string>();
    head.args.forEach((a) => patNames(a, names));
    this.head = names;
    return { k: "rule", head, body: this.body(), ...(types ? { types } : {}), loc: this.span(start) };
  }
  /** A rule's head: a relation it is given can say so, `reach(edge: Relation, x, y)`. */
  private ruleHead(): Atom & { types?: Annotations } {
    if (!(this.t.kind === "ident" && this.isP("(", this.peek()))) return this.atom();
    const start = this.t.loc, name = this.next().value;
    this.next();
    const types: Annotations = [];
    const args = this.commaList(")", () => {
      const e = this.expr();
      let ty: TypeExpr | null = null;
      if (this.isP(":")) {
        const colon = this.next();
        ty = this.typeExpr();
        if (e.k !== "var" || !isRelationType(ty)) this.err(`Only a relation that a rule is given can be marked here, like edge: Relation. The types of its columns belong in '${this.o.words.rel} ${name}(…)'`, colon);
      }
      types.push(ty);
      return e;
    });
    return { rel: name, args, ...(types.some((t) => t) ? { types } : {}), loc: this.span(start) };
  }
  spawnRest(): { cls: string; args: Expr[] } {
    const cls = this.expectUpper("an actor class").value;
    this.expectP("(");
    return { cls, args: this.commaList(")", () => this.expr()) };
  }

  actor(): Decl {
    const start = this.next().loc;
    const o = this.o;
    const name = this.expectUpper("an actor class name").value;
    const ps = this.isP("(") ? this.typedParams("a parameter name", false, true) : { names: [] as string[], types: undefined, pubs: undefined };
    const params = ps.names;
    const impls: string[] = [];
    const hasImpl = o.implements === "colon" ? this.isP(":") && this.peek().kind === "upper" : this.isWord("implements");
    if (hasImpl) {
      this.next();
      impls.push(this.expectUpper("an interface name").value);
      while (this.isP(",")) { this.next(); impls.push(this.expectUpper("an interface name").value); }
    }
    const state: StateField[] = [];
    const handlers: Handler[] = [];
    const tables: Table[] = [];
    const order: ("s" | "t" | "h")[] = [];
    type Member = { c?: Trivia; m: StateField | Table | Handler; kind: "s" | "t" | "h" };
    const members = this.block<Member>(() => {
      const mstart = this.t.loc;
      if (this.t.kind === "ident" && this.t.value === "private" && this.peek().kind !== "punct" && !this.isDefinition(this.peek())) {
        this.err(`Everything in an actor is private unless it says '${o.words.pub}', so leave out 'private'`);
      }
      const pub = this.atPub() ? { pub: true as const } : {};
      if (pub.pub) this.next();
      if (this.isWord("rel") && this.peek().kind === "ident") {
        this.next();
        const table = this.expectIdent("a relation name").value;
        const cols = this.typedParams("a column name", true);
        if (cols.lattice) this.err(`A min or max column is for rules to compute, and an actor's table is written by its handlers. Declare it outside the actor`);
        if (this.isFixed("if") || this.isDefinition() || this.isP("=>")) this.err(`A table in an actor only says which columns there are. A rule or a function goes outside the actor, and reads it as ${name}.${table}(…)`);
        return { kind: "t", m: { name: table, cols: cols.names, ...(cols.types ? { types: cols.types } : {}), ...(cols.keys ? { keys: cols.keys } : {}), ...pub, loc: this.span(mstart) } };
      }
      if (this.isWord("fact") && this.peek().kind === "ident") this.err(`Facts go outside the actor, and say whose they are: ${o.words.fact} ${name}.${this.peek().value}(@someone, …)`);
      const stateKw = o.words.state ? this.isWord("state") : this.marked("$") || this.t.kind === "ident" && (this.isDefinition(this.peek()) || this.isP(":", this.peek()));
      if (stateKw) {
        if (o.words.state) this.next();
        if (this.marked("$")) this.next();
        const f = this.expectIdent("a state field name").value;
        let ty: TypeExpr | undefined;
        if (this.isP(":")) { this.next(); ty = this.typeExpr(); }
        this.expectDefinition("(state fields need an initial value)");
        const init = this.expr();
        return { kind: "s", m: { name: f, ...(ty ? { ty } : {}), init, ...pub, loc: this.span(mstart) } };
      }
      const onKw = o.words.on ? this.isWord("on") : this.t.kind === "ident";
      if (onKw) {
        if (o.words.on) this.next();
        const m = this.expectIdent("a message name").value;
        const ps = this.isP("(") ? this.clauseParams() : { names: [] as string[], types: undefined };
        const effects = this.effects();
        let guard: Expr | undefined;
        if (this.isFixed("if")) { this.next(); guard = this.binary(0); }
        const body = this.isP("=>") || this.isP("=") ? this.transition() : this.stmtBlock();
        return { kind: "h", m: { ...pub, name: m, params: ps.names, ...(ps.types ? { types: ps.types } : {}), ...(effects ? { effects } : {}), ...(ps.pats ? { pats: ps.pats } : {}), ...(guard ? { guard } : {}), body, loc: this.span(mstart) } };
      }
      const st = o.words.state ? `'${o.words.state}'` : "a field";
      const on = o.words.on ? `'${o.words.on}'` : "a handler";
      this.err(`Inside an actor, expected ${st}, '${o.words.rel}' or ${on} but found ${this.describe(this.t)}`);
    });
    for (const mem of members) {
      mem.m.c = mem.c;
      if (!mem.m.c) delete mem.m.c;
      if (mem.kind === "s") state.push(mem.m as StateField); else if (mem.kind === "t") tables.push(mem.m as Table); else handlers.push(mem.m as Handler);
      order.push(mem.kind);
    }
    if (o.assign === "self") {
      const fields = new Set([...params, ...state.map((s) => s.name)]);
      for (const h of handlers) {
        const names = handlerNames(h);
        h.body = desugarSelf(h.body, fields, names);
        if (h.guard) h.guard = desugarSelfExpr(h.guard, fields, names);
      }
    }
    return { k: "actor", name, params, ...(ps.pubs ? { pubs: ps.pubs } : {}), ...(ps.types ? { types: ps.types } : {}), implements: impls, state, ...(tables.length ? { tables } : {}), handlers, order, loc: this.span(start) };
  }

  /** `=> { n: n + 1 }`: the fields of the next state. */
  private transition(): Stmt[] {
    const assign = this.o.assign === "walrus" ? ":=" : "=";
    this.older("A handler that gives the next state as a record", `assign each field, '{ n ${assign} n + 1 }'`);
    this.next();
    if (!this.isP("{")) this.err("A transition needs a next-state record, like { n: n + 1 }");
    const names: Loc[] = [];
    const e = this.record(names);
    if (e.k !== "record" || e.spread) this.err("List the fields to change explicitly in a transition");
    return nextState(e.fields.map((f, i) => ({ ...f, loc: { ...names[i], end: f.value.loc.end } })), (name) => this.fresh(name));
  }

  // ----- atoms & queries -----
  relName(): string {
    const t = this.t;
    if (t.kind === "upper" && this.isP(".", this.peek()) && this.peek(2).kind === "ident") {
      this.next(); this.next();
      return `${t.value}.${this.next().value}`;
    }
    if (this.isWord("now")) { this.next(); return "now"; }
    if (t.kind === "ident") { this.next(); return t.value; }
    this.err(`Expected a relation name but found ${this.describe(t)}`);
  }

  atom(): Atom {
    const start = this.t.loc;
    // Subject first: `a.knows(b)` is knows(a, b), as for function calls.
    const prefix = (this.t.kind === "ident" || this.isWord("now")) && this.isP("(", this.peek());
    if (this.o.chains === "method" && !prefix && this.t.kind !== "upper") {
      const e = this.postfix(this.primary());
      const atom = this.callAtom(e);
      if (atom?.dot) return atom;
      throw new FloorError(`Expected a relation, like knows(a, b) or a.knows(b)`, e.loc);
    }
    const name = this.relName();
    this.expectP("(", `after relation name '${name}'`);
    return { rel: name, args: this.commaList(")", () => this.expr()), loc: this.span(start) };
  }

  /**
   * A call that reads as an atom: `knows(a, b)`, or subject first, `a.knows(b)`
   * (marked `dot`, so it prints back the way it was written). Parenthesised calls are conditions.
   */
  private callAtom(e: Expr): Atom | null {
    if (e.k !== "call" || e.fn.k !== "var" || this.parens.has(e)) return null;
    return { rel: e.fn.name, args: e.args, ...(this.methods.has(e) ? { dot: true as const } : {}), loc: e.loc };
  }

  body(): BodyItem[] {
    const items: BodyItem[] = [this.bodyItem()];
    while (this.isP(",")) { this.next(); items.push(this.bodyItem()); }
    return items;
  }

  isNot(tok = this.t) {
    return this.o.logicOps === "words" ? tok.kind === "kw" && tok.value === "not" : this.isP("!", tok);
  }

  /**
   * A contextual word before an atom (`prev`, `once`, `historically`) or between two
   * (`since`): followed by the name of a relation, not by `(`, `,` or an operator.
   */
  private ctxBefore(words: readonly Word[], at = 0): Word | null {
    const t = this.peek(at), n = this.peek(at + 1);
    if (t.kind !== "ident" || !(n.kind === "ident" || n.kind === "upper" || n.kind === "ref" || this.isWord("self", n) || this.marked("?", at + 1) || this.marked("$", at + 1))) return null;
    return words.find((w) => t.value === this.o.words[w]) ?? null;
  }
  private temporal(at = 0) { return this.ctxBefore(["prev", "once", "historically"], at) as "prev" | "once" | "historically" | null; }

  /** The atom of a body item, if it is a plain one: a kind (Character(c)) parses as a constructor. */
  private plainAtom(it: BodyItem): Atom | null {
    if (it.k === "atom") return it.prev || it.once ? null : it.atom;
    return it.k === "guard" && it.e.k === "ctor" ? { rel: it.e.name, args: it.e.args, loc: it.e.loc } : null;
  }

  /** `atom since other`, if `since` follows. */
  private since(atom: Atom, start: Loc): BodyItem {
    if (!this.ctxBefore(["since"])) return { k: "atom", atom, loc: this.span(start) };
    const word = this.o.words.since;
    this.past(word);
    this.next();
    const from = this.plainAtom(this.bodyItem());
    if (!from) throw new FloorError(`'${word}' must be followed by a relation, like ${word} went(c, "cave", t)`, this.t.loc);
    return { k: "atom", atom: this.pastRules.since(atom, from, word, this.head), loc: this.span(start) };
  }

  /** `historically` or `since`: two rules, so only a program can have it. */
  private past(word: string) {
    const { prev, rule } = this.o.words;
    this.older(`'${word}'`, `two rules, one for how it starts and one that reads '${prev}'${rule && this.o.clauseKeywords ? `, like '${rule} kept(x) ${this.o.rules === "if" ? "if" : ":-"} started(x)' and '${rule} kept(x) ${this.o.rules === "if" ? "if" : ":-"} holds(x), ${prev} kept(x)'` : ""}`);
    if (!this.inProgram) this.err(`'${word}' can only be used in the program, where it is kept from the first tick: add a rule that uses it`);
  }

  /** `test`: an item of a test's query, so one with a query inside can say when (testQuery). */
  bodyItem(): BodyItem;
  bodyItem(test: boolean): TestQuery;
  bodyItem(test = false): TestQuery {
    const start = this.t.loc;
    // `forall cond { then }`: contextual, so `forall` followed by `(` or an operator is a name
    const n = this.peek();
    if (this.t.kind === "ident" && this.t.value === this.o.words.forall && (n.kind === "ident" || n.kind === "upper" || n.kind === "ref" || this.isWord("self", n) || this.isWord("now", n) || this.isNot(n) || (this.isP("[", n) && n.loc.offset > this.t.loc.end) || this.marked("?", 1) || this.marked("$", 1))) {
      this.next();
      const query = () => (test ? this.testQuery(true) : this.body());
      const cond = query();
      if (!this.isP("{")) this.err(`Expected '{' after the query of '${this.o.words.forall}', like ${this.o.words.forall} friend(a, f) { knows(f, s) }`);
      this.next();
      const then = query();
      if (!this.isP("}")) this.err(`Expected '}' to end '${this.o.words.forall}', but found ${this.describe(this.t)}`);
      this.next();
      return { k: "forall", cond, then, loc: this.span(start) };
    }
    const pre = this.temporal() ?? (this.isNot() ? this.temporal(1) : null);
    if (pre) {
      const neg = !this.temporal();
      if (neg) this.next();
      const word = this.o.words[pre];
      if (pre === "historically") this.past(word);
      this.next();
      const it = this.bodyItem();
      const atom = this.plainAtom(it);
      if (!atom) throw new FloorError(`'${word}' must be followed by a relation, like ${word} place(c, p)`, it.loc);
      if (pre === "historically") return { k: neg ? "not" : "atom", atom: this.pastRules.always(atom, this.head), loc: this.span(start) };
      return { k: neg ? "not" : "atom", atom, ...(pre === "prev" ? { prev: true as const } : { once: true as const }), loc: this.span(start) };
    }
    if (this.isNot() && (["ident", "upper", "ref"].includes(this.peek().kind) || this.isWord("now", this.peek()) || this.isWord("self", this.peek()) || this.marked("?", 1) || this.marked("$", 1))) {
      // `not rel(...)` is negation; `not expr` (e.g. not (a > b)) is a condition.
      const save = this.i;
      this.next();
      const e = this.postfix(this.primary());
      const followed = this.binOp() || this.isP("=") || this.isP("?");
      if (!followed) {
        const atom = this.callAtom(e);
        if (atom) return { k: "not", atom, loc: this.span(start) };
        if (e.k === "qcall") return { k: "not", atom: { rel: `${e.cls}.${e.name}`, args: e.args, loc: e.loc }, loc: this.span(start) };
        if (e.k === "ctor") return { k: "not", atom: { rel: e.name, args: e.args, loc: e.loc }, loc: this.span(start) };
      }
      this.i = save;
    }
    const e = this.expr();
    if (isIn(e) && !this.parens.has(e)) return { k: "in", pat: e.args[0], e: e.args[1], loc: this.span(start) };
    if (this.o.equality === "double" && this.isP("=")) {
      this.next();
      return { k: "bind", pat: e, e: this.expr(), loc: this.span(start) };
    }
    if (this.o.equality === "single" && e.k === "binary" && e.op === "==" && !this.parens.has(e)) {
      return { k: "bind", pat: e.l, e: e.r, loc: this.span(start) };
    }
    // A bare call of a lowercase name, `knows(a, b)` or `a.knows(b)`, is (tentatively) an
    // atom; the checker turns it back into a condition if the name is a function.
    const atom = this.callAtom(e);
    if (atom) return this.ctxBefore(["since"]) ? this.since(atom, start) : { k: "atom", atom, loc: e.loc };
    if (e.k === "qcall" && !this.parens.has(e)) {
      const a = { rel: `${e.cls}.${e.name}`, args: e.args, loc: e.loc };
      return this.ctxBefore(["since"]) ? this.since(a, start) : { k: "atom", atom: a, loc: e.loc };
    }
    if (e.k === "ctor" && this.ctxBefore(["since"])) return this.since({ rel: e.name, args: e.args, loc: e.loc }, start);
    return { k: "guard", e, loc: this.span(start) };
  }

  // ----- statements -----
  stmtBlock(): Stmt[] { return this.block<Stmt>(() => this.stmt()); }

  stmt(): Stmt {
    const t = this.t;
    const start = t.loc;
    const o = this.o;
    if (this.isWord("let")) {
      this.next();
      const pat = this.pattern();
      this.expectDefinition();
      return this.letRest(pat, start);
    }
    if (o.updates === "words" && (this.isWord("insert") || this.isWord("retract"))) {
      const k = this.isWord("insert") ? "insert" : "retract";
      this.next();
      return { k, atom: this.atom(), loc: this.span(start) };
    }
    if (o.updates === "signs" && (this.isP("+") || this.isP("-"))) {
      const k = this.isP("+") ? "insert" : "retract";
      this.next();
      return { k, atom: this.atom(), loc: this.span(start) };
    }
    if (this.isWord("emit")) {
      this.next();
      const name = this.expectIdent("an effect name").value;
      this.expectP("(");
      return { k: "emit", name, args: this.commaList(")", () => this.expr()), loc: this.span(start) };
    }
    if (this.isFixed("if")) {
      this.next();
      const { e, arms, pat } = this.ifHead(() => this.armStmts());
      if (arms) return { k: "match", e, arms, loc: this.span(start) };
      const then = this.stmtBlock();
      let els: Stmt[] | undefined;
      if (this.isWord("else") || (o.blocks === "indent" && this.t.kind === "newline" && this.isWord("else", this.peek()))) {
        if (this.t.kind === "newline") this.next();
        this.next();
        els = this.isFixed("if") ? [this.stmt()] : this.stmtBlock();
      }
      if (pat) return { k: "match", e, arms: this.twoArms(pat, then, els ?? []), loc: this.span(start) };
      return { k: "if", cond: e, then, else: els, loc: this.span(start) };
    }
    if (this.isWord("for")) {
      this.next();
      const body = this.body();
      return { k: "for", body, block: this.stmtBlock(), loc: this.span(start) };
    }
    if ((o.match !== "haskell" && this.isWord("match")) || (o.match === "haskell" && this.isWord("case"))) {
      this.next();
      const e = this.binary(0);
      const arms = this.block<Arm<Stmt[]>>(() => this.arm(() => this.armStmts()), o.match === "haskell" ? "of" : undefined);
      return { k: "match", e, arms, loc: this.span(start) };
    }
    if (this.marked("$") && this.isP(o.assign === "walrus" ? ":=" : "=", this.peek(2))) {
      this.next();
      const name = this.next().value;
      this.next();
      return { k: "assign", name, e: this.expr(), loc: this.span(start) };
    }
    if (o.assign === "walrus" && t.kind === "ident" && this.isP(":=", this.peek())) {
      this.next(); this.next();
      return { k: "assign", name: t.value, e: this.expr(), loc: this.span(start) };
    }
    if (o.assign === "equals" && t.kind === "ident" && this.isP("=", this.peek())) {
      this.next(); this.next();
      return { k: "assign", name: t.value, e: this.expr(), loc: this.span(start) };
    }
    const target = this.postfix(this.primary());
    if (o.assign === "self" && this.isDefinition() && (target.k !== "field" || this.isP("="))) {
      this.next();
      if (target.k === "field" && target.obj.k === "self") return { k: "assign", name: target.name, e: this.expr(), loc: this.span(start) };
      return this.letRest(target, start);
    }
    if ((o.send === "arrow" && this.isP("<-")) || (o.send === "bang" && this.isP("!"))) {
      this.next();
      const msg = this.expectIdent("a message name").value;
      const args = this.isP("(") ? (this.next(), this.commaList(")", () => this.expr())) : [];
      return { k: "send", target, msg, args, loc: this.span(start) };
    }
    if (o.send === "dot" && target.k === "call") {
      if (this.methods.has(target) && target.fn.k === "var") {
        return { k: "send", target: target.args[0], msg: target.fn.name, args: target.args.slice(1), loc: this.span(start) };
      }
      if (target.fn.k === "field") return { k: "send", target: target.fn.obj, msg: target.fn.name, args: target.args, loc: this.span(start) };
    }
    if (this.isP("=") || this.isP(":=")) {
      const local = (o.assign === "self" ? "" : this.w("let") + " ") + `x ${o.definition === "is" ? "is" : "="} ...`;
      const update = o.assign === "walrus" ? "field :=" : o.assign === "equals" ? "field =" : `${this.w("self")}.field =`;
      this.err(`Use '${local}' for a local name, or '${update} ...' to update actor state`);
    }
    const send = o.send === "arrow" ? "target <- message(...)" : o.send === "bang" ? "target ! message(...)" : "target.message(...)";
    this.err(`Expected a statement (${[this.w("let"), o.updates === "words" ? this.w("insert") : "+fact", send, this.w("emit"), "if", this.w("for"), this.w("match")].join(", ")}). ` +
      "Bare expressions do nothing because expressions are pure.", t);
  }

  letRest(pat: Expr, start: Loc): Stmt {
    if (this.isWord("spawn")) {
      this.next();
      if (pat.k !== "var") this.err(`'${this.w("spawn")}' must be bound to a simple name`);
      return { k: "spawn", name: pat.name, ...this.spawnRest(), loc: this.span(start) };
    }
    return { k: "let", pat, e: this.expr(), loc: this.span(start) };
  }

  /** A statement match arm's body: a block, or one statement. */
  armStmts(): Stmt[] {
    if (this.o.blocks === "indent" && this.t.kind === "indent") return this.block<Stmt>(() => this.stmt(), "consumed");
    // an arm that does nothing: `case _: pass`
    if (this.o.blocks === "indent" && this.isFixed("pass")) { this.next(); return []; }
    return this.atBlock() ? this.stmtBlock() : [this.stmt()];
  }

  /** A record can itself start a condition. Its first field never starts an arm. */
  conditionBlock() {
    if (!this.isP("{")) return false;
    const first = this.peek(), next = this.peek(2);
    return !this.isSpread(first) && !this.isP("}", first) && !(first.kind === "ident" &&
      (this.isP(":", next) || this.isP(",", next) || this.isP("}", next)));
  }

  ifHead<B>(body: () => B): { e: Expr; arms?: Arm<B>[]; pat?: Expr } {
    const conditions = this.conditionBlock();
    const e: Expr = conditions ? { k: "bool", v: true, loc: this.t.loc } : this.expr();
    if (!conditions) {
      if (!this.isFixed("is")) return { e };
      this.next();
      if (!this.isP(":")) return { e, pat: this.pattern("either") };
      if (this.o.blocks !== "indent") this.next();
    }
    let fallback = false;
    const arms = this.block<Arm<B>>(() => {
      if (fallback) this.err("The else arm must be last");
      fallback = this.isWord("else");
      return this.arm(body, conditions ? "condition" : "pattern");
    });
    if (!arms.length) this.err("Expected at least one branch");
    if (conditions && !fallback) this.err("Expected a final else arm");
    return { e, arms };
  }

  twoArms<B>(pat: Expr, yes: B, no: B): Arm<B>[] {
    return [{ pat, body: yes }, { pat: { k: "wild", loc: pat.loc }, body: no }];
  }

  /** One match arm. `body` parses what follows the arrow (or ':'). */
  arm<B>(body: () => B, mode: "match" | "condition" | "pattern" = "match"): Arm<B> {
    const o = this.o;
    if (mode === "match" && o.match === "python" && o.words.case) this.expectWord("case");
    const loc = this.t.loc;
    let pat: Expr;
    let guard: Expr | undefined;
    if (mode !== "match" && this.isWord("else")) {
      this.next();
      pat = { k: "wild", loc };
    } else if (mode === "condition") {
      pat = { k: "wild", loc };
      guard = this.binary(0);
    } else if (this.isP("<") || this.isP(">") || this.isP("<=") || this.isP(">=")) {
      const op = this.binOp()!.op;
      this.next();
      pat = { k: "var", name: this.c.subject, loc };
      guard = this.mkBinary(op, { ...pat }, this.binary(CMP));
    } else {
      pat = this.pattern("either");
      if (this.isFixed("if")) { this.next(); guard = this.binary(0); }
    }
    if (mode !== "match" || o.match === "rust" || o.match === "if") this.expectP("=>");
    else if (o.match === "haskell") this.expectP("->");
    else if (!(o.blocks === "indent" && this.isP(":") && this.peek().kind === "indent")) this.expectP(":");
    return { pat, guard, body: body() };
  }

  /** How '|' is read: between patterns, as nothing (in a pattern without alternatives), or as the notation has it. */
  private bar: "either" | "none" | undefined;

  /** A pattern: `either`, where it can be `1 | 2`, is in a match arm or a clause, which can run for each. */
  pattern(bar: "either" | "none" = "none"): Expr {
    return this.reading(bar, () => this.either(() => this.binary(CMP)));
  }

  private reading<T>(bar: Parser["bar"], f: () => T): T {
    const saved = this.bar;
    this.bar = bar;
    try { return f(); } finally { this.bar = saved; }
  }

  private either(one: () => Expr): Expr {
    const start = this.t.loc;
    const first = one();
    if (this.bar !== "either" || !this.isP("|")) return first;
    const alts = [first];
    while (this.isP("|")) { this.next(); alts.push(one()); }
    return { k: "alt", alts: alts.flatMap((a) => (a.k === "alt" ? a.alts : [a])), loc: this.span(start) };
  }

  /** What a constructor or a list holds: a pattern, inside one. */
  private part(): Expr { return this.either(() => this.expr()); }

  /** The parameters of a lambda: names, `_` or patterns. */
  private lambdaParams(pats: Expr[]): { params: string[]; pats?: Expr[] } {
    return { params: pats.map((p) => (p.k === "var" ? p.name : "_")), ...(pats.every((p) => p.k === "var") ? {} : { pats }) };
  }

  // ----- expressions -----
  expr(): Expr {
    const t = this.t;
    const start = t.loc;
    const o = this.o;
    // lambdas
    if (o.lambda === "arrow") {
      if ((t.kind === "ident" || this.isP("_")) && this.isP("=>", this.peek())) {
        const ps = this.lambdaParams([this.primary()]);
        this.next();
        return { k: "lambda", ...ps, body: this.expr(), loc: this.span(start) };
      }
      if (this.isP("(") && this.isP("=>", this.toks[this.closing(this.i) + 1])) {
        this.next();
        const ps = this.lambdaParams(this.commaList(")", () => this.pattern()));
        this.expectP("=>");
        return { k: "lambda", ...ps, body: this.expr(), loc: this.span(start) };
      }
    }
    if (o.lambda === "backslash" && this.isP("\\")) {
      this.next();
      const pats: Expr[] = [];
      if (this.isP("(") && this.isP(")", this.peek())) { this.next(); this.next(); }
      else while (this.t.kind !== "eof" && !this.isP("->")) pats.push(this.reading("none", () => this.primary()));
      this.expectP("->");
      return { k: "lambda", ...this.lambdaParams(pats), body: this.expr(), loc: this.span(start) };
    }
    if (o.lambda === "python" && this.isFixed("lambda")) {
      this.next();
      const pats: Expr[] = [];
      while (!this.isP(":")) {
        pats.push(this.pattern());
        if (this.isP(",")) this.next(); else break;
      }
      this.expectP(":");
      return { k: "lambda", ...this.lambdaParams(pats), body: this.expr(), loc: this.span(start) };
    }
    if (o.lambda === "bars" && (this.isP("|") || this.isP("||"))) {
      const pats: Expr[] = [];
      if (this.isP("||")) this.next();
      else {
        this.next();
        while (!this.isP("|")) {
          pats.push(this.pattern());
          if (this.isP(",")) this.next(); else break;
        }
        this.expectP("|", "after the parameters");
      }
      return { k: "lambda", ...this.lambdaParams(pats), body: this.expr(), loc: this.span(start) };
    }
    if (this.isFixed("if")) {
      this.next();
      const { e, arms, pat } = this.ifHead(() => this.expr());
      if (arms) return { k: "match", e, arms, loc: this.span(start) };
      this.expectWord("then");
      const th = this.expr();
      this.expectWord("else");
      const other = this.expr();
      if (pat) return { k: "match", e, arms: this.twoArms(pat, th, other), loc: this.span(start) };
      return { k: "if", cond: e, t: th, e: other, loc: this.span(start) };
    }
    if (this.isWord("let")) {
      this.next();
      const pat = this.pattern();
      this.expectDefinition();
      const value = this.endsAtIn(true, () => this.expr());
      if (o.blocks === "indent" && this.t.kind === "newline" && this.isFixed("in", this.peek())) this.next();
      this.expectFixed("in");
      return { k: "let", pat, value, body: this.expr(), loc: this.span(start) };
    }
    if ((o.match !== "haskell" && this.isWord("match")) || (o.match === "haskell" && this.isWord("case"))) {
      this.next();
      const e = this.binary(0);
      const arms = this.block<Arm<Expr>>(() => this.arm(() => this.expr()), o.match === "haskell" ? "of" : undefined);
      return { k: "match", e, arms, loc: this.span(start) };
    }
    return this.cond();
  }

  /** Ternary and Python-style conditionals, around the binary operators. */
  cond(): Expr {
    const start = this.t.loc;
    const e = this.binary(0);
    const o = this.o;
    if (o.conditional === "ternary" && this.isP("?")) {
      this.next();
      this.nest++;
      const th = this.expr();
      this.nest--;
      this.expectP(":");
      return { k: "if", cond: e, t: th, e: this.expr(), loc: this.span(start) };
    }
    if (o.conditional === "python" && this.isFixed("if") && this.nest !== this.noCondAt) {
      this.next();
      const c = this.binary(0);
      this.expectWord("else");
      return { k: "if", cond: c, t: e, e: this.expr(), loc: this.span(start) };
    }
    return e;
  }

  binOp(): OpInfo | null {
    const t = this.t;
    const o = this.o;
    if (t.kind === "kw" && o.logicOps === "words") {
      if (t.value === "or") return { op: "or", prec: 2 };
      if (t.value === "and") return { op: "and", prec: 3 };
    }
    if (this.isFixed("in") && !this.noIn) return { op: "in", prec: CMP };
    if (t.kind !== "punct") return null;
    switch (t.value) {
      case "|>": return { op: "|>", prec: 1 };
      case "||": return o.logicOps === "c" ? { op: "or", prec: 2 } : null;
      case "&&": return o.logicOps === "c" ? { op: "and", prec: 3 } : null;
      case "|": return o.logicOps === "single" && !this.bar ? { op: "or", prec: 2 } : null;
      case "&": return o.logicOps === "single" ? { op: "and", prec: 3 } : null;
      case "==": return { op: "==", prec: CMP };
      case "=": return o.equality === "single" && this.nest !== this.definitionAt ? { op: "==", prec: CMP } : null;
      case "!=": return { op: "!=", prec: CMP };
      case "<": case ">": return { op: t.value, prec: CMP };
      case "<=": case ">=": return { op: t.value, prec: CMP };
      case "++": return { op: "++", prec: 6 };
      case "^": return o.concat === "caret" ? { op: "++", prec: 6 } : null;
      case "+": case "-": return { op: t.value, prec: 7 };
      case "*": case "/": case "%": return { op: t.value, prec: 8 };
    }
    return null;
  }

  binary(minPrec: number): Expr {
    let left = this.unary();
    while (true) {
      const info = this.binOp();
      if (!info || info.prec <= minPrec) break;
      this.next();
      // Equations can bind a whole conditional, match or let, not just a binary operand.
      const fullRhs = (info.op === "in" || (info.op === "==" && this.o.equality === "single")) && (
        this.isFixed("if") || this.isWord("let") ||
        this.isWord(this.o.match === "haskell" ? "case" : "match"));
      let right = fullRhs ? this.expr() : this.binary(info.prec);
      // `x in xs |> rest`: the list is all of the pipeline
      while (info.op === "in" && this.isP("|>")) { this.next(); right = this.mkBinary("|>", right, this.binary(1)); }
      left = this.mkBinary(info.op, left, right);
      if (info.prec === CMP) left = this.chained(left, info.op, right);
    }
    return left;
  }

  /** `a <= b < c`: each of its comparisons, all going the same way. `first` is the one read already, and `mid` its right side. */
  private chained(first: Expr, op: OpInfo["op"], mid: Expr): Expr {
    let all = first;
    for (let nxt = this.binOp(); nxt?.prec === CMP; nxt = this.binOp()) {
      if (!/^[<>]/.test(op) || op[0] !== nxt.op[0]) {
        const and = this.o.logicOps === "words" ? "and" : this.o.logicOps === "c" ? "&&" : "&";
        this.err(`Only comparisons that go the same way can be chained, like 0 < x <= 9. Use '${and}' between these, or brackets around one`);
      }
      this.next();
      const r = this.binary(CMP);
      all = { k: "binary", op: "and", l: all, r: this.mkBinary(nxt.op, mid, r), chain: true, loc: { ...first.loc, end: r.loc.end } };
      mid = r;
    }
    return all;
  }

  /** Build a binary node, desugaring notation (pipes and derived comparisons). */
  mkBinary(op: OpInfo["op"], l: Expr, r: Expr): Expr {
    const loc = { ...l.loc, end: r.loc.end };
    const not = (e: Expr): Expr => ({ k: "unary", op: "not", e, loc });
    switch (op) {
      case "|>":
        if (r.k === "call" && !this.parens.has(r)) return { k: "call", fn: r.fn, args: [l, ...r.args], loc };
        return { k: "call", fn: r, args: [l], loc };
      case "in": return { k: "call", fn: { k: "var", name: IN, loc }, args: [l, r], loc };
      case "!=": return not({ k: "binary", op: "==", l, r, loc });
      case "<=": return not({ k: "binary", op: ">", l, r, loc });
      case ">=": return not({ k: "binary", op: "<", l, r, loc });
      default: return { k: "binary", op, l, r, loc };
    }
  }

  unary(): Expr {
    const start = this.t.loc;
    if (this.isP("-")) {
      this.next();
      return { k: "unary", op: "-", e: this.unary(), loc: this.span(start) };
    }
    if (this.o.logicOps === "words" && this.t.kind === "kw" && this.t.value === "not") {
      this.next();
      return { k: "unary", op: "not", e: this.binary(3), loc: this.span(start) }; // looser than comparisons
    }
    if (this.o.logicOps !== "words" && this.isP("!")) {
      this.next();
      return { k: "unary", op: "not", e: this.unary(), loc: this.span(start) }; // tight, as in C
    }
    return this.postfix(this.primary());
  }

  postfix(e: Expr): Expr {
    while (true) {
      if (this.isP("(")) {
        this.next();
        const args = this.reading(undefined, () => this.commaList(")", () => this.expr()));
        e = { k: "call", fn: e, args, loc: { ...e.loc, end: this.prevReal()!.loc.end } };
        continue;
      }
      if (this.isP(".") && (this.peek().kind === "ident")) {
        this.next();
        const nameTok = this.next();
        if (this.o.chains === "method" && this.isP("(")) {
          this.next();
          const args = this.reading(undefined, () => this.commaList(")", () => this.expr()));
          const call: Expr = { k: "call", fn: { k: "var", name: nameTok.value, loc: nameTok.loc }, args: [e, ...args], loc: { ...e.loc, end: this.prevReal()!.loc.end } };
          this.methods.add(call);
          e = call;
          continue;
        }
        e = { k: "field", obj: e, name: nameTok.value, loc: { ...e.loc, end: nameTok.loc.end } };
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
          const sub = new Parser(lexWith(p.src, this.c, p.loc, false), this.c);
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
        if (this.isP("[") && this.t.loc.offset === t.loc.end) {
          // rel[key]: a lookup in a relation with key columns (the bracket touches the name)
          this.next();
          const keys = this.commaList("]", () => this.expr());
          return { k: "lookup", rel: t.value, keys, loc: this.span(start) };
        }
        return { k: "var", name: t.value, loc: t.loc };
      case "upper": {
        this.next();
        if (this.isP(".") && this.peek().kind === "ident" && this.isP("[", this.peek(2)) && this.peek(2).loc.offset === this.peek().loc.end) {
          this.next();
          const field = this.next().value;
          this.next();
          const keys = this.commaList("]", () => this.expr());
          return { k: "lookup", rel: `${t.value}.${field}`, keys, loc: this.span(start) };
        }
        if (this.isP(".") && this.peek().kind === "ident" && this.isP("(", this.peek(2))) {
          this.next();
          const f = this.next().value;
          this.expectP("(");
          const args = this.commaList(")", () => this.expr());
          return { k: "qcall", cls: t.value, name: f, args, loc: this.span(start) };
        }
        let args: Expr[] = [];
        if (this.isP("(")) { this.next(); args = this.commaList(")", () => this.part()); }
        return { k: "ctor", name: t.value, args, loc: this.span(start) };
      }
      case "kw":
        if (this.isWord("true") || this.isWord("false")) { this.next(); return { k: "bool", v: this.isWord("true", t), loc: t.loc }; }
        if (this.isWord("self")) { this.next(); return { k: "self", loc: t.loc }; }
        if (this.isWord("now")) {
          this.next();
          if (this.isP("(")) return { k: "var", name: "now", loc: t.loc }; // now(t) as a relation in a query
          return { k: "now", loc: t.loc };
        }
        break;
      case "punct":
        if (this.marked("?") || this.marked("&") || this.marked("$")) {
          this.next();
          const name = this.next().value;
          const loc = this.span(start);
          this.c.marks.set(loc.offset, { mark: t.value, name, loc });
          return { k: "var", name, loc };
        }
        if (t.value === "_") { this.next(); return { k: "wild", loc: t.loc }; }
        if (t.value === "(") {
          this.next();
          this.nest++;
          const e = this.endsAtIn(false, () => this.part());
          this.nest--;
          this.expectP(")");
          this.parens.add(e);
          return e;
        }
        if (t.value === "[") return this.endsAtIn(false, () => this.listOrComp());
        if (t.value === "{") return this.endsAtIn(false, () => this.record());
        break;
    }
    if (this.isWord("spawn")) this.err(`'${this.w("spawn")}' is only allowed when naming a new actor`);
    if (t.kind === "kw") this.err(`'${t.value}' is a keyword in this syntax and can't start an expression`);
    this.err(`Expected an expression but found ${this.describe(t)}`);
  }

  isSpread(tok = this.t) { return this.o.spread === "dots" ? this.isP("...", tok) : this.isP("*", tok); }

  listOrComp(): Expr {
    const start = this.next().loc; // [
    const o = this.o;
    this.nest++;
    try {
      if (this.isP("]")) { this.next(); return { k: "list", items: [], loc: this.span(start) }; }
      const first = this.bar === "either" ? this.part() : o.comprehension === "bar" && o.logicOps === "single" ? this.binary(2) : this.expr();
      if (o.comprehension === "bar" && !this.bar && this.isP("|")) {
        this.next();
        const body = this.asking ? this.testQuery(true) as BodyItem[] : this.body();
        this.expectP("]", "to close the comprehension");
        return { k: "comp", head: first, body, loc: this.span(start) };
      }
      if (o.comprehension === "for" && this.isWord("for")) {
        const saved = this.noCondAt;
        this.noCondAt = this.nest;
        const body: BodyItem[] = [];
        for (let since = 0; this.isWord("for") || this.isP(",") || (body.length && this.isFixed("if"));) {
          this.next();
          // in a test's query, its items can be asked at a tick or in another world; the checker takes those out (worlds.ts)
          if (this.asking) since = this.testItems(body as TestQuery[], since, true);
          else body.push(this.bodyItem());
        }
        this.noCondAt = saved;
        this.expectP("]", "to close the comprehension");
        return { k: "comp", head: first, body, loc: this.span(start) };
      }
      const items = [first];
      let rest: Expr | undefined;
      while (this.isP(",")) {
        this.next();
        if (this.isP("]")) break;
        if (this.isSpread()) { this.next(); rest = this.expr(); break; }
        items.push(this.part());
      }
      this.expectP("]");
      return { k: "list", items, rest, loc: this.span(start) };
    } finally {
      this.nest--;
    }
  }

  /** `names`: for the next state of an actor, which is given the places of the fields' names. */
  record(names?: Loc[]): Expr {
    const start = this.next().loc; // {
    this.nest++;
    let spread: Expr | undefined;
    const fields: { name: string; value: Expr }[] = [];
    if (this.isSpread()) {
      this.next();
      spread = this.expr();
      if (this.isP(",")) this.next();
    }
    while (!this.isP("}")) {
      if (names && this.marked("$")) this.next();
      const name = this.expectIdent("a field name").value;
      names?.push(this.prevReal()!.loc);
      if (this.isP(":")) {
        this.next();
        fields.push({ name, value: this.expr() });
      } else {
        fields.push({ name, value: { k: "var", name, loc: this.prevReal()!.loc } }); // {x} shorthand
      }
      if (this.isP(",")) this.next();
      else break;
    }
    this.expectP("}");
    this.nest--;
    return { k: "record", spread, fields, loc: this.span(start) };
  }
}

// A surface syntax for Floor: a parser and printer for one set of options, packaged
// as the Frontend the semantic layer talks to.

import type { Concept, Frontend } from "../core/frontend.ts";
import { FloorError } from "../core/errors.ts";
import type { BodyItem, Decl, Expr, Program, Stmt, TestQuery, TypeExpr } from "../core/model.ts";
import { CLASSIC, PRESETS, RECOMMENDED, sameOptions, validate, type SyntaxOptions } from "./options.ts";
import { parseExpr, parseProgram, parseQuery, parseQuestion, parseStmts, reservedWords } from "./parser.ts";
import { Printer } from "./printer.ts";
import { lisp } from "./lisp.ts";
import { Sigils } from "./sigils.ts";
import { tokens, type SourceToken } from "./tokens.ts";
import { frontMatterOptions, parseFrontMatter, printFrontMatter, stripFrontMatter, withoutFrontMatter, type FrontMatter, type FrontMatterOptions } from "./frontmatter.ts";

export * from "./options.ts";
export { SYNTAX_VERSIONS, SYNTAX_VERSION, parseFrontMatter, printFrontMatter, isDefault } from "./frontmatter.ts";
export type { FrontMatter, FrontMatterOptions } from "./frontmatter.ts";
export { reservedWords } from "./parser.ts";
export { METHOD_NAMES } from "./printer.ts";
export type { SourceToken, SourceTokenKind } from "./tokens.ts";

export class Syntax implements Frontend {
  readonly name: string;
  private printer: Printer;
  private _reserved?: Set<string>;

  constructor(readonly options: SyntaxOptions = RECOMMENDED, name?: string) {
    this.name = name ?? PRESETS.find((p) => sameOptions(p.options, options))?.id ?? "custom";
    this.printer = new Printer(options);
  }

  /** Problems with these options (e.g. two concepts spelled the same). Empty if usable. */
  problems(): string[] { return validate(this.options); }

  get reserved(): Set<string> { return (this._reserved ??= this.options.lisp ? new Set<string>() : reservedWords(this.options)); }

  parse(src: string): Program { return this.options.lisp ? lisp.parse(src) : parseProgram(src, this.options); }
  /** The words of a text, for tools (see tokens.ts). Never throws. */
  tokens(src: string): SourceToken[] { return tokens(src, this.options); }
  private sigils(decls?: Decl[]) {
    const mode = this.options.sigils;
    return mode && mode !== "current" ? new Sigils(mode === "explicit", decls) : undefined;
  }
  print(p: Program): string {
    if (this.options.lisp) return lisp.print(p);
    const marks = this.sigils(p.decls);
    return this.printer.program(marks ? { ...p, decls: p.decls.map(d => marks.decl(d)) } : p);
  }

  word(c: Concept): string {
    const o = this.options;
    if (o.lisp) return lisp.word(c);
    switch (c) {
      case "not": return o.logicOps === "words" ? "not" : "!";
      case "and": return o.logicOps === "words" ? "and" : o.logicOps === "c" ? "&&" : "&";
      case "or": return o.logicOps === "words" ? "or" : o.logicOps === "c" ? "||" : "|";
      case "assign": return o.assign === "walrus" ? ":=" : o.assign === "equals" ? "=" : `${o.words.self}.field =`;
      case "send": return o.send === "arrow" ? "<-" : o.send === "bang" ? "!" : ".";
      case "neck": return o.rules === "neck" ? ":-" : "if";
      case "spread": return o.spread === "dots" ? "..." : "*";
      case "concat": return o.concat === "plusplus" ? "++" : "^";
      case "eq": return o.equality === "double" ? "==" : "=";
      case "wild": return "_";
      case "implements": return o.implements === "colon" ? ":" : o.words.implements;
      default: return o.words[c];
    }
  }

  parseQuery(src: string): BodyItem[] { return this.options.lisp ? lisp.parseQuery(src) : parseQuery(src, this.options); }
  parseQuestion(src: string): TestQuery[] { return this.options.lisp ? lisp.parseQuestion(src) : parseQuestion(src, this.options); }
  parseExpr(src: string): Expr { return this.options.lisp ? lisp.parseExpr(src) : parseExpr(src, this.options); }
  parseStmts(src: string): Stmt[] { return this.options.lisp ? lisp.parseStmts(src) : parseStmts(src, this.options); }
  printQuery(q: TestQuery[]): string { return this.options.lisp ? lisp.printQuery(q) : this.printer.shownQuery(this.sigils()?.query(q) ?? q); }
  printExpr(e: Expr): string { return this.options.lisp ? lisp.printExpr(e) : this.printer.ex(this.sigils()?.expr(e) ?? e, { lvl: 0, min: 0, tail: false, oneLine: true }); }
  printType(t: TypeExpr): string { return this.options.lisp ? lisp.printType(t) : this.printer.type(t); }
  printStmts(ss: Stmt[]): string { return this.options.lisp ? lisp.printStmts(ss) : this.printer.stmts(this.sigils()?.stmts(ss) ?? ss, 0).join("\n"); }
  printHeader(d: Decl): string { return this.options.lisp ? lisp.printHeader(d) : this.printer.header(this.sigils([d])?.decl(d) ?? d); }

  /** Names in a program that are keywords in this syntax, so it can't be written in it. */
  clashes(p: Program): string[] {
    const reserved = this.reserved;
    return [...namesOf(p)].filter((n) => reserved.has(n)).sort();
  }
}

export const CLASSIC_SYNTAX = new Syntax(CLASSIC, "classic");
/** The syntax programs are written in unless another is chosen. */
export const DEFAULT_SYNTAX = new Syntax(RECOMMENDED, "recommended");

export interface Source {
  /** The syntax the file is written in: its front matter's, or else the one the caller gave. */
  syntax: Syntax;
  /** The text to parse: the front matter's lines are blank, so line numbers are the file's. */
  body: string;
  /** The front matter, if the file starts with one. */
  frontMatter: FrontMatter | null;
}

/**
 * Read a file's front matter (see frontmatter.ts) and pick its syntax: the one the front
 * matter names, or `fallback` (the latest default) if it has none. Throws FloorError.
 */
export function readSource(src: string, fallback: Syntax = DEFAULT_SYNTAX): Source {
  const frontMatter = parseFrontMatter(src);
  if (!frontMatter) return { syntax: fallback, body: src, frontMatter };
  const options = frontMatterOptions(frontMatter, src);
  const syntax = sameOptions(options, fallback.options) ? fallback : new Syntax(options);
  return { syntax, body: withoutFrontMatter(src, frontMatter), frontMatter };
}

/** Front matter that says a file is in this syntax. */
export function frontMatterFor(syntax: Syntax, opts: FrontMatterOptions = {}): string {
  return printFrontMatter(syntax.options, opts);
}

export interface ConvertOptions extends FrontMatterOptions {
  /**
   * Start the result with front matter naming its syntax. By default it has front matter
   * when the source did. `false` leaves it out.
   */
  frontMatter?: boolean;
}

/**
 * Rewrite source text from one syntax into another. The program's meaning is unchanged.
 * If the source has front matter, it says what `from` is. Without any, the source may use
 * what older versions could write (older.ts): this is how to bring it up to date.
 */
export function convert(src: string, from: Syntax, to: Syntax, opts: ConvertOptions = {}): string {
  const read = readSource(src, from.options.lisp || from.options.older ? from : new Syntax({ ...from.options, older: true }));
  const prog = read.syntax.parse(read.frontMatter ? stripFrontMatter(src, read.frontMatter) : src);
  const clash = to.clashes(prog);
  if (clash.length) {
    throw new FloorError(`This program uses ${clash.map((n) => `'${n}'`).join(", ")} as ${clash.length > 1 ? "names" : "a name"}, but ${clash.length > 1 ? "they are keywords" : "it is a keyword"} in the other syntax. Rename ${clash.length > 1 ? "them" : "it"} first.`, undefined, "syntax");
  }
  const text = to.print(prog);
  return (opts.frontMatter ?? !!read.frontMatter) ? frontMatterFor(to, { effects: read.frontMatter?.effects, steps: read.frontMatter?.steps, ...opts }) + text : text;
}

/** Every lowercase name a program writes: variables, functions, relations, fields, messages. */
export function namesOf(p: Program): Set<string> {
  const out = new Set<string>();
  const visit = (x: unknown, key?: string) => {
    if (Array.isArray(x)) {
      if (key === "params" || key === "cols" || key === "fields") for (const s of x) if (typeof s === "string") out.add(s);
      x.forEach((v) => visit(v));
      return;
    }
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (typeof o.as === "string" && /^[a-z_]/.test(o.as)) out.add(o.as); // an import's new name
    const skipName = o.k === "ref" || (key === "decl" && o.k === "spawn"); // @names can't clash with keywords
    for (const k of skipName ? ["rel", "msg"] : ["name", "rel", "msg"]) {
      const v = o[k];
      if (typeof v === "string" && /^[a-z_]/.test(v) && !v.includes(".")) out.add(v);
    }
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") visit(v, k);
  };
  for (const d of p.decls) visit(d, "decl");
  out.delete("now");
  return out;
}

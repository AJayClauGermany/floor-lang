// Printer: the semantic model → source text in a given syntax.
//
// The inverse of the parser: for any options, parse(print(model)) gives back the
// same model. Sugar is chosen here (pipes or method chains, <= and !=, self.field),
// and comments and blank lines are put back where they were.

import { isIn } from "../core/model.ts";
import type { Annotations, Arm, Atom, BodyItem, Decl, Expr, Handler, Lattice, Program, Setup, StateField, Table, Stmt, TestItem, TestQuery, Trivia, TypeExpr } from "../core/model.ts";
import { recordWord, type SyntaxOptions } from "./options.ts";
import { handlerNames, isConnective, isEvent } from "../core/rewrite.ts";
import { sugarSelf, sugarSelfExpr } from "./sugar.ts";

/** Builtins printed as methods (`xs.map(f)`) when chains are "method". */
export const METHOD_NAMES = new Set([
  "map", "filter", "fold", "any", "all", "find", "contains", "sort", "sortBy", "take", "drop", "reverse",
  "unique", "zip", "flatten", "first", "last", "nth", "rest", "split", "join", "upper", "lower", "trim",
  "startsWith", "getOr", "get", "has", "keys", "and_then", "or_error",
  "chars", "digit", "replace", "repeat", "pad_left", "pad_right", "numbered", "windows",
]);

const CMP = 5;

/** Characters that don't show in a file, or would end the line: printed as `\u{…}`. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

interface Ctx {
  lvl: number; // indentation level of the current line
  min: number; // minimum precedence that needs no parentheses
  tail: boolean; // nothing follows on this line (outside brackets)
  oneLine: boolean; // inside a string: no line breaks
  noIn?: boolean; // the value of a `let`, which an `in` outside brackets would end
}

export class Printer {
  private ind: string;
  constructor(private o: SyntaxOptions) {
    this.ind = o.blocks === "indent" ? "    " : "  ";
  }

  private pad(lvl: number) { return this.ind.repeat(lvl); }
  private get w() { return this.o.words; }
  private kw(word: string, rest: string) { return word ? `${word} ${rest}` : rest; }
  private stateName(name: string) { return this.o.sigils === "explicit" ? `$${name}` : name; }

  // ---------- program and trivia ----------

  program(p: Program): string {
    const lines = this.nodes(p.decls, 0, (d) => this.decl(d, 0), true);
    if (p.c?.trailing) lines.push(...this.commentLines(p.c.trailing, 0, lines.length > 0));
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    return lines.join("\n") + "\n";
  }

  private comment(text: string): string {
    if (text.includes("\n")) {
      if (this.o.comments === "slash") return `/*${text}*/`;
      const mark = this.o.comments === "hash" ? "#" : "--";
      return text.split("\n").map((l) => mark + (l && !l.startsWith(" ") ? " " : "") + l).join("\n");
    }
    // a one-line /* block */ comment prints as a line comment, which ends at the text
    return (this.o.comments === "slash" ? "//" : this.o.comments === "hash" ? "#" : "--") + text.trimEnd();
  }

  private commentLines(cs: (string | null)[], lvl: number, blankOk: boolean): string[] {
    const out: string[] = [];
    cs.forEach((c, i) => {
      if (c === null) { if (blankOk || i > 0) out.push(""); return; }
      for (const l of this.comment(c).split("\n")) out.push(this.pad(lvl) + l);
    });
    return out;
  }

  /** Print a list of nodes with their comments and blank lines. */
  private nodes<T extends { c?: Trivia }>(items: T[], lvl: number, print: (n: T, i: number) => string[], _top = false): string[] {
    const out: string[] = [];
    items.forEach((n, i) => {
      const c = n.c;
      if (c?.before) out.push(...this.commentLines(c.before, lvl, i > 0));
      const lines = print(n, i);
      if (c?.after !== undefined) lines[lines.length - 1] += "  " + this.comment(c.after);
      out.push(...lines);
      if (c?.trailing) out.push(...this.commentLines(c.trailing, lvl, true));
    });
    return out;
  }

  private hasTrivia(n: { c?: Trivia }) { return !!n.c && (!!n.c.before?.some((x) => x !== null) || n.c.after !== undefined || !!n.c.trailing?.length); }

  /**
   * A block: `header { … }`, `header do … end` or `header:` + indented lines.
   * `inner` holds the items' lines at lvl + 1. Single simple items stay on one line.
   */
  private block(header: string, inner: string[], lvl: number, simple: boolean, opener?: "of"): string[] {
    const p = this.pad(lvl);
    const b = this.o.blocks;
    const one = simple && inner.length === 1 && !inner[0].includes("\n") ? inner[0].trim() : null;
    const open = opener ? " of" : "";
    if (b === "braces") {
      const h = `${header}${open}`;
      if (!inner.length) return [`${p}${h} {}`];
      if (one !== null && (p + h + one).length <= 90) return [`${p}${h} { ${one} }`];
      return [`${p}${h} {`, ...inner, `${p}}`];
    }
    if (b === "end") {
      const h = `${header}${opener ? " of" : " do"}`;
      if (!inner.length) return [`${p}${h} end`];
      if (one !== null && (p + h + one).length <= 90) return [`${p}${h} ${one} end`];
      return [`${p}${h}`, ...inner, `${p}end`];
    }
    const h = opener ? `${header} of` : `${header}:`;
    if (!inner.length) return [`${p}${h}${opener ? " pass" : " pass"}`];
    if (one !== null && !opener && (p + h + one).length <= 90) return [`${p}${h} ${one}`];
    return [`${p}${h}`, ...inner];
  }

  // ---------- types ----------

  /** A type annotation, in the one notation every syntax shares. */
  type(t: TypeExpr): string {
    switch (t.k) {
      case "tname": return t.args.length ? `${t.name}(${t.args.map((a) => this.type(a)).join(", ")})` : t.name;
      case "tlist": return `[${this.type(t.elem)}]`;
      case "tfixed": return `[${t.items.map((x) => this.type(x)).join(", ")}]`;
      case "trec": return `{${t.fields.map((f) => `${f.name}: ${this.type(f.ty)}`).join(", ")}}`;
      case "tunion": return t.alts.map((a) => (a.k === "tunion" ? `(${this.type(a)})` : this.type(a))).join(" | ");
    }
  }

  /** `(a: T, b)`, with the key modifier on key columns. */
  private params(names: string[], types?: Annotations, keys?: number[], lattice?: Lattice, pubs?: number[]): string {
    return `(${names.map((n, i) => `${pubs?.includes(i) ? `${this.w.pub} ` : ""}${n}${lattice?.col === i ? `: ${lattice.fn}` : types?.[i] ? `: ${this.type(types[i]!)}` : ""}${keys?.includes(i) ? ` ${this.w.key}` : ""}`).join(", ")})`;
  }

  private clauseParams(h: Pick<Handler, "params" | "types" | "pats">, lvl: number): string {
    const names = h.pats?.map(p => this.ex(p, { ...this.c0(lvl), min: CMP + 1 })) ?? h.params;
    return this.params(names, h.types);
  }

  // ---------- declarations ----------

  decl(d: Decl, lvl: number): string[] {
    const p = this.pad(lvl);
    const o = this.o;
    const w = this.w;
    if (d.pub) {
      const [first, ...rest] = this.decl({ ...d, pub: undefined }, lvl);
      return [`${p}${w.pub} ${first.slice(p.length)}`, ...rest];
    }
    switch (d.k) {
      case "type":
        if (d.asRecord) return [`${p}${recordWord(o)} ${d.name}${this.params(d.ctors[0].fields, d.ctors[0].types)}`];
        return [`${p}${o.subjectFirst ? "" : w.type + " "}${d.name} ${this.definition} ${d.ctors.length === 1 ? "| " : ""}${d.ctors.map((c) => c.name + (c.fields.length ? this.params(c.fields, c.types) : "")).join(" | ")}`];
      case "typealias": {
        // its parameters keep Name(T) from reading as a fact where a type needs no word
        const of = this.type(d.of);
        return [`${p}${o.subjectFirst && !d.params.length ? "" : w.type + " "}${d.name}${d.params.length ? `(${d.params.join(", ")})` : ""} ${this.definition} ${d.of.k === "tunion" ? `(${of})` : of}`];
      }
      case "fn": {
        if (d.constant) return [`${p}${w.let} ${d.name}${d.ret ? `: ${this.type(d.ret)}` : ""} ${this.definition} ${this.ex(d.body, { ...this.c0(lvl), tail: true })}`];
        const sep = this.definition;
        const ret = d.ret ? `: ${this.type(d.ret)}` : "";
        const min = sep === "=" && o.equality === "single" ? CMP + 1 : 1;
        const guard = d.guard ? ` if ${this.ex(d.guard, { ...this.c0(lvl), min })}` : "";
        const head = this.kw(w.fn, d.name + this.clauseParams(d, lvl));
        return [`${p}${head}${ret}${effectList(d.effects)}${guard} ${sep} ${this.ex(d.body, { ...this.c0(lvl), tail: true })}`];
      }
      case "rel":
        return [`${p}${w.rel} ${d.name}${this.params(d.cols, d.types, d.keys, d.lattice)}`];
      case "alias":
        if (d.cols && d.args) return [`${p}${w.rel} ${d.name}(${d.cols.join(", ")}) ${this.definition} ${d.of}(${d.args.join(", ")})`];
        return [`${p}${o.subjectFirst ? "" : w.rel + " "}${d.name} ${this.definition} ${d.of}${d.args ? `(${d.args.join(", ")})` : ""}`];
      case "fact": {
        const atoms = d.atoms.map((a) => this.atom(a, lvl, false, o.clauseKeywords)).join(", ");
        return [`${p}${o.clauseKeywords ? `${w.fact} ` : ""}${atoms}`];
      }
      case "rule":
        return [`${p}${o.clauseKeywords ? `${w.rule} ` : ""}${this.atom(d.head, lvl, false, o.clauseKeywords, d.types)} ${this.neck()} ${this.query(d.body, lvl)}`];
      case "check":
        return [`${p}${d.level === "never" ? w.never : w.warn} ${this.ex(d.message, this.c0(lvl))} ${this.neck()} ${this.query(d.body, lvl)}`];
      case "when":
        return this.block(`${w.when} ${this.query(d.body, lvl)}`, this.stmts(d.block, lvl + 1), lvl, this.simpleStmts(d.block));
      case "interface":
        return this.block(`${w.interface} ${d.name}`, this.nodes(d.msgs, lvl + 1, (m) => [`${this.pad(lvl + 1)}${m.name}${this.params(m.params, m.types)}`]),
          lvl, d.msgs.length === 1 && !this.hasTrivia(d.msgs[0]));
      case "actor": return this.actor(d, lvl);
      case "spawn": {
        const call = `${d.cls}(${d.args.map((a) => this.ex(a, this.c0(lvl))).join(", ")})`;
        if (o.subjectFirst) return [`${p}@${d.name} ${this.definition} ${call}`];
        return [o.spawn === "decl" ? `${p}${w.spawn} @${d.name} ${this.definition} ${call}` : `${p}@${d.name} ${this.definition} ${w.spawn} ${call}`];
      }
      case "at":
        if (d.scene) return this.block(`at ${this.strLit(d.label!)}`, this.stmts(d.block, lvl + 1), lvl, this.simpleStmts(d.block));
        return this.block(`at ${d.tick}${d.label !== undefined ? ` ${this.strLit(d.label)}` : ""}`, this.stmts(d.block, lvl + 1), lvl, this.simpleStmts(d.block));
      case "show":
        return [`${p}${w.show} ${this.shown(d.body, lvl)}`];
      case "import": {
        const from = `${w.from} ${d.lib ? d.from : this.strLit(d.from)}`;
        const use = `${w.use} ${d.items.map((i) => (i.as ? `${i.name} as ${i.as}` : i.name)).join(", ")}`;
        return [p + (o.imports === "from" ? `${from} ${use}` : `${use} ${from}`)];
      }
      case "test":
        return this.block(`${w.test} ${this.strLit(d.name)}`, this.testItems(d.items, lvl + 1), lvl, false);
    }
  }

  private testItems(items: TestItem[], lvl: number): string[] {
    const w = this.w;
    return this.nodes(items, lvl, (it) => {
      const p = this.pad(lvl);
      if (it.k === "given") return this.decl(it.decl, lvl);
      if (it.k === "without") return [`${p}${w.without} ${this.leftOut(it, lvl)}`];
      const when = it.sceneName !== undefined ? ` at ${this.strLit(it.sceneName)}` : it.at !== undefined ? ` at ${it.at}` : "";
      return [`${p}${w.expect} ${it.over ? `${w[it.over]} ` : ""}${it.neg ? this.notWord() : ""}${it.neg && isConnective(it.body) ? `(${this.query(it.body, lvl)})` : this.query(it.body, lvl)}${when}`];
    });
  }

  /** A query, or a value: nothing comes after it, so `if` and `match` need no brackets. */
  private shown(body: BodyItem[], lvl: number): string {
    const e = body.length === 1 && body[0].k === "guard" ? body[0].e : null;
    return e && ["if", "let", "match", "lambda"].includes(e.k) ? this.ex(e, { lvl, min: 0, tail: true, oneLine: false }) : this.query(body, lvl);
  }

  /** Whether text is for a message, where a line break has no place. */
  private display = false;
  /** A query for display, on one line. */
  shownQuery(q: TestQuery[]): string {
    this.display = true;
    try { return this.query(q, 0, true); } finally { this.display = false; }
  }
  /** What is in the braces of `given`: on the same line, if it is short and has no comments. */
  private setup(items: Setup[], lvl: number): string {
    if (this.o.blocks === "indent") {
      // indentation says nothing inside braces, so what is in there has braces too
      const { o } = this;
      this.o = { ...o, blocks: "braces" };
      try { return this.setup(items, lvl); } finally { this.o = o; }
    }
    const lines = this.testItems(items, lvl + 1);
    const one = (this.display ? items.flatMap(({ c: _, ...it }) => this.testItems([it as Setup], 0)) : lines).map((l) => l.trim()).join(this.display ? " " : "  ");
    if (this.display) return `{ ${one.replace(/\s*\n\s*/g, " ")} }`;
    if (one.length <= 70 && !one.includes("\n") && lines.length === items.length && !commented(items)) return `{ ${one} }`;
    return `{\n${lines.join("\n")}\n${this.pad(lvl)}}`;
  }

  /** What a `without` leaves out: `at 3`, `"The storm"`, `clue(0, 0, _)`. */
  private leftOut(it: Extract<TestItem, { k: "without" }>, lvl = 0): string {
    if (it.facts) return it.facts.map((a) => this.atom(a, lvl)).join(", ");
    return it.sceneName !== undefined ? this.strLit(it.sceneName) : `at ${it.tick}`;
  }

  /** A one-line summary of a declaration, for display. */
  private get definition() { return this.o.definition === "is" ? "is" : "="; }

  header(d: Decl): string {
    const w = this.w;
    if (d.pub) return this.header({ ...d, pub: undefined });
    switch (d.k) {
      case "when": return `${w.when} ${this.query(d.body, 0, true)}`;
      case "show": return `${w.show} ${this.query(d.body, 0, true)}`;
      case "test": return `${w.test} ${this.strLit(d.name)}`;
      case "rule": return `${this.o.clauseKeywords ? `${w.rule} ` : ""}${this.atom(d.head, 0, true, this.o.clauseKeywords)} ${this.neck()} ${this.query(d.body, 0, true)}`;
      case "check": return `${d.level === "never" ? w.never : w.warn} ${this.ex(d.message, { lvl: 0, min: 0, tail: false, oneLine: true })}`;
      default: return this.decl(d, 0)[0].trim();
    }
  }

  private neck() { return this.o.rules === "neck" ? ":-" : "if"; }

  private actor(d: Extract<Decl, { k: "actor" }>, lvl: number): string[] {
    const o = this.o;
    const w = this.w;
    let header = `${w.actor} ${d.name}${d.params.length ? this.params(d.params, d.types, undefined, undefined, d.pubs) : ""}`;
    if (d.implements.length) header += o.implements === "colon" ? ` : ${d.implements.join(", ")}` : ` ${w.implements} ${d.implements.join(", ")}`;
    const fields = new Set([...d.params, ...d.state.map((s) => s.name)]);
    type M = { c?: Trivia; s?: StateField; t?: Table; h?: Handler };
    const members: M[] = [];
    const order = d.order ?? [...d.state.map(() => "s" as const), ...(d.tables ?? []).map(() => "t" as const), ...d.handlers.map(() => "h" as const)];
    let si = 0, ti = 0, hi = 0;
    for (const k of order) {
      if (k === "s") { const s = d.state[si++]; if (s) members.push({ c: s.c, s }); }
      else if (k === "t") { const t = d.tables?.[ti++]; if (t) members.push({ c: t.c, t }); }
      else { const h = d.handlers[hi++]; if (h) members.push({ c: h.c, h }); }
    }
    const inner = this.nodes(members, lvl + 1, (m) => {
      const p = this.pad(lvl + 1);
      if (m.s) {
        const s = m.s;
        const kw = [s.pub ? w.pub : "", w.state].filter(Boolean).join(" ");
        return [`${p}${kw ? kw + " " : ""}${this.stateName(s.name)}${s.ty ? `: ${this.type(s.ty)}` : ""} ${this.definition} ${this.ex(s.init, { lvl: lvl + 1, min: 0, tail: true, oneLine: false })}`];
      }
      if (m.t) return [`${p}${m.t.pub ? `${w.pub} ` : ""}${w.rel} ${m.t.name}${this.params(m.t.cols, m.t.types, m.t.keys)}`];
      const h = m.h!;
      const names = handlerNames(h);
      const body = o.assign === "self" ? sugarSelf(h.body, fields, names) : h.body;
      const params = this.clauseParams(h, lvl);
      const g = h.guard && (o.assign === "self" ? sugarSelfExpr(h.guard, fields, names) : h.guard);
      const guard = g ? ` if ${this.ex(g, { lvl, min: 1, tail: false, oneLine: false })}` : "";
      const signature = this.kw(h.pub ? w.pub : "", "") + this.kw(w.on, `${h.name}${params}${effectList(h.effects)}${guard}`);
      return this.block(signature, this.stmts(body, lvl + 2), lvl + 1, this.simpleStmts(body));
    });
    return this.block(header, inner, lvl, members.length === 1 && !members[0].h && !this.hasTrivia(members[0]));
  }

  // ---------- statements ----------

  private simpleStmts(ss: Stmt[]) {
    return ss.length === 1 && !this.hasTrivia(ss[0]) && !["if", "for", "match"].includes(ss[0].k);
  }

  stmts(ss: Stmt[], lvl: number): string[] {
    // `+p(x)` on a new line would continue the expression above, unless line breaks are tokens.
    const signs = this.o.updates === "signs" && this.o.blocks !== "indent";
    return this.nodes(ss, lvl, (s, i) => {
      const lines = this.stmt(s, lvl);
      const nxt = ss[i + 1];
      if (signs && nxt && (nxt.k === "insert" || nxt.k === "retract")) lines[lines.length - 1] += ";";
      return lines;
    });
  }

  stmt(s: Stmt, lvl: number): string[] {
    const p = this.pad(lvl);
    const o = this.o;
    const w = this.w;
    const c = { lvl, min: 0, tail: true, oneLine: false };
    const args = (xs: Expr[]) => xs.map((a) => this.ex(a, this.c0(lvl))).join(", ");
    switch (s.k) {
      case "assign":
        if (o.assign === "walrus") return [`${p}${this.stateName(s.name)} := ${this.ex(s.e, c)}`];
        if (o.assign === "equals" || o.sigils === "explicit") return [`${p}${this.stateName(s.name)} = ${this.ex(s.e, c)}`];
        return [`${p}${w.self}.${s.name} = ${this.ex(s.e, c)}`];
      case "let": {
        const lhs = this.ex(s.pat, { ...c, min: CMP + 1, tail: false });
        return [`${p}${o.assign === "self" ? "" : w.let + " "}${lhs} ${this.definition} ${this.ex(s.e, c)}`];
      }
      case "spawn":
        return [`${p}${o.assign === "self" ? "" : w.let + " "}${s.name} ${this.definition} ${w.spawn} ${s.cls}(${args(s.args)})`];
      case "insert": case "retract": {
        const a = this.atom(s.atom, lvl);
        if (o.updates === "signs") return [`${p}${s.k === "insert" ? "+" : "-"}${a}`];
        return [`${p}${s.k === "insert" ? w.insert : w.retract} ${a}`];
      }
      case "send": {
        const t = this.ex(s.target, { ...c, min: o.send === "dot" ? 10 : 6, tail: false });
        const m = `${s.msg}(${args(s.args)})`;
        return [`${p}${t}${o.send === "arrow" ? " <- " : o.send === "bang" ? " ! " : "."}${m}`];
      }
      case "emit":
        return [`${p}${w.emit} ${s.name}(${args(s.args)})`];
      case "if": {
        const lines = this.block(`if ${this.ex(s.cond, { ...c, min: 1, tail: false })}`, this.stmts(s.then, lvl + 1), lvl, this.simpleStmts(s.then));
        if (!s.else) return lines;
        let els: string[];
        if (s.else.length === 1 && s.else[0].k === "if" && !this.hasTrivia(s.else[0])) {
          els = this.stmt(s.else[0], lvl);
          els[0] = `${p}${w.else} ${els[0].trim()}`;
        } else {
          els = this.block(w.else, this.stmts(s.else, lvl + 1), lvl, this.simpleStmts(s.else));
        }
        if (o.blocks === "indent") return [...lines, ...els];
        const last = lines.pop()!;
        return [...lines, `${last} ${els[0].trim()}`, ...els.slice(1)];
      }
      case "for":
        return this.block(`${w.for} ${this.query(s.body, lvl)}`, this.stmts(s.block, lvl + 1), lvl, this.simpleStmts(s.block));
      case "match": {
        const head = this.matchHead(this.ex(s.e, { ...c, min: 1, tail: false }));
        const arms = this.nodes(s.arms, lvl + 1, (a) => this.stmtArm(a, lvl + 1));
        return this.block(head, arms, lvl, false, o.match === "haskell" ? "of" : undefined);
      }
    }
  }

  private matchHead(subject: string): string {
    if (this.o.match === "if") return `if ${subject} is${this.o.blocks === "indent" ? "" : ":"}`;
    return `${this.o.match === "haskell" ? this.w.case : this.w.match} ${subject}`;
  }

  private armHead(a: Arm<unknown>, lvl: number, commaSeparated = false): string {
    const o = this.o;
    // Only the implicit comparison operand shares the pattern's source location.
    // Without commas a leading '<' could continue the preceding expression.
    if (commaSeparated && o.match === "if" && a.pat.k === "var" && a.guard) {
      const guard = a.guard;
      const negated = guard.k === "unary" && guard.op === "not";
      const test = negated ? guard.e : guard;
      if (test.k === "binary" && test.l.loc === a.pat.loc && (test.op === "<" || test.op === ">")) {
        const op = negated ? (test.op === "<" ? ">=" : "<=") : test.op;
        return `${op} ${this.ex(test.r, { lvl, min: CMP + 1, tail: false, oneLine: false })}`;
      }
    }
    const pat = this.ex(a.pat, { lvl, min: 6, tail: false, oneLine: false });
    const guard = a.guard ? ` if ${this.ex(a.guard, { lvl, min: 1, tail: false, oneLine: false })}` : "";
    if (o.match === "python") return `${this.kw(this.w.case, pat)}${guard}`;
    return `${pat}${guard}`;
  }

  private stmtArm(a: Arm<Stmt[]>, lvl: number): string[] {
    const o = this.o;
    const p = this.pad(lvl);
    const head = this.armHead(a, lvl);
    const arrow = o.match === "python" ? ":" : o.match === "haskell" ? " ->" : " =>";
    if (a.body.length === 1 && !this.hasTrivia(a.body[0]) && this.simpleStmts(a.body)) {
      return [`${p}${head}${arrow} ${this.stmt(a.body[0], lvl).join("\n").trim()}`];
    }
    const inner = this.stmts(a.body, lvl + 1);
    if (o.match === "python") return this.block(o.blocks === "indent" ? head : `${head}:`, inner, lvl, false);
    if (o.blocks === "indent") return inner.length ? [`${p}${head}${arrow}`, ...inner] : [`${p}${head}${arrow} pass`];
    return this.block(`${head}${arrow}`, inner, lvl, false);
  }

  // ---------- queries ----------

  /** `subjectOk`: false where `a.knows(b)` can't be read back, at the start of a bare fact or rule. */
  /** `types`: a rule head's annotations, `reach(edge: Relation, x, y)`. */
  atom(a: Atom, lvl: number, oneLine = false, subjectOk = true, types?: Annotations): string {
    const name = a.rel === "now" ? this.w.now : a.rel;
    const arg = (x: Expr, i = -1) => this.ex(x, { lvl, min: 0, tail: false, oneLine }) + (types?.[i] ? `: ${this.type(types[i]!)}` : "");
    if (types) return `${name}(${a.args.map(arg).join(", ")})`;
    if (a.dot && subjectOk && this.o.chains === "method" && a.args.length && a.rel !== "now" && !a.rel.includes(".")) {
      const [s0, ...rest] = a.args;
      // `Calm.knows(x)` would read as actor state, and `3.knows(x)` as a number
      const subject = (s0.k === "ctor" && !s0.args.length) || s0.k === "num" ? `(${arg(s0)})` : this.ex(s0, { lvl, min: 10, tail: false, oneLine });
      return `${subject}.${name}(${rest.map(arg).join(", ")})`;
    }
    return `${name}(${a.args.map(arg).join(", ")})`;
  }

  query(body: TestQuery[], lvl: number, oneLine = false, inFor = false): string {
    return body.map((it) => this.item(it, lvl, oneLine, inFor)).join(", ");
  }

  /** `prev` or `once` before an atom. */
  private temporal(it: { prev?: true; once?: true }) {
    return it.prev ? `${this.o.words.prev} ` : it.once ? `${this.o.words.once} ` : "";
  }

  private notWord() { return this.o.logicOps === "words" ? "not " : "!"; }

  item(it: TestQuery, lvl: number, oneLine = false, inFor = false): string {
    const c = { lvl, min: inFor ? 1 : 0, tail: false, oneLine };
    switch (it.k) {
      case "atom": return this.temporal(it) + this.atom(it.atom, lvl, oneLine);
      case "not": return this.notWord() + this.temporal(it) + this.atom(it.atom, lvl, oneLine);
      case "bind": return `${this.ex(it.pat, { ...c, min: CMP + 1 })} = ${this.ex(it.e, { ...c, min: this.o.equality === "single" ? CMP + 1 : c.min })}`;
      case "in": {
        const { e } = it;
        // what the parser reads to its end without brackets; anything else that is looser than a comparison needs them
        const whole = (e.k === "if" && this.o.conditional === "then") || e.k === "let" || e.k === "match" || (e.k === "call" && !isIn(e));
        return `${this.ex(it.pat, { ...c, min: CMP + 1 })} in ${this.ex(e, whole ? c : { ...c, min: CMP + 1 })}`;
      }
      case "forall": return `${this.o.words.forall} ${this.query(it.cond, lvl, true)} { ${this.query(it.then, lvl, true)} }`;
      case "at": return `${this.query(it.items, lvl, oneLine, inFor)} at ${it.sceneName !== undefined ? this.strLit(it.sceneName) : this.ex(it.tick, { ...c, min: CMP + 1 })}`;
      case "given": {
        const [q] = it.items, whole = q.k === "guard" && q.e.k === "binary" && (q.e.op === "and" || q.e.op === "or");
        const text = this.query(it.items, lvl, oneLine, inFor);
        return `${whole ? `(${text})` : text} ${this.o.words.given} ${this.setup(it.setup, lvl)}`;
      }
      case "asked": case "gather": return "…";
      case "guard": {
        const e = it.e;
        // Forms the parser would read as something else get parentheses.
        const asMethod = e.k === "call" && e.fn.k === "var" && this.o.chains === "method" && METHOD_NAMES.has(e.fn.name) && e.args.length > 0;
        if (((e.k === "call" && e.fn.k === "var") || e.k === "qcall") && !asMethod) return `(${this.ex(e, c)})`;
        if ((e.k === "binary" && e.op === "==" && this.o.equality === "single") || isIn(e)) return `(${this.ex(e, c)})`;
        if (e.k === "unary" && e.op === "not" && ((e.e.k === "call" && e.e.fn.k === "var" && !isIn(e.e)) || e.e.k === "qcall" || e.e.k === "ctor")) {
          return `${this.notWord()}(${this.ex(e.e, c)})`;
        }
        return this.ex(e, c);
      }
    }
  }

  // ---------- expressions ----------

  private c0(lvl: number): Ctx { return { lvl, min: 0, tail: false, oneLine: false }; }

  /** Print with parentheses if the expression binds looser than the context allows. */
  ex(e: Expr, c: Ctx): string {
    const [text, prec] = this.raw(e, c);
    if (prec < c.min) {
      const [t2] = this.raw(e, { ...c, min: 0, tail: false, noIn: false });
      return `(${t2})`;
    }
    return text;
  }

  private str(s: string, raw = false): string {
    let out = s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/\r/g, "\\r");
    if (!raw) {
      if (this.o.interpolation === "brace") out = out.replace(/[{}]/g, (m) => "\\" + m);
      if (this.o.interpolation === "dollar") out = out.replace(/\$/g, "\\$");
      if (this.o.interpolation === "hash") out = out.replace(/#/g, "\\#");
    }
    return out.replace(UNSEEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
  }

  /** A string literal without interpolation (labels). */
  strLit(s: string) { return `"${this.str(s)}"`; }

  /** Calls `f(x, ...)` nested through their first argument: the steps of a pipeline. */
  private chain(e: Expr): { base: Expr; steps: { fn: string; args: Expr[] }[] } {
    const steps: { fn: string; args: Expr[] }[] = [];
    let cur = e;
    while (cur.k === "call" && cur.fn.k === "var" && cur.args.length >= 1) {
      steps.unshift({ fn: cur.fn.name, args: cur.args.slice(1) });
      cur = cur.args[0];
    }
    return { base: cur, steps };
  }

  private raw(e: Expr, c: Ctx): [string, number] {
    const o = this.o;
    const w = this.w;
    const sub = (x: Expr, min: number, tail = false) => this.ex(x, { ...c, min, tail: tail && c.tail });
    const inner = (x: Expr) => this.ex(x, { ...c, min: 0, tail: false });
    switch (e.k) {
      case "num": return [e.v < 0 ? `(${numText(e.v)})` : numText(e.v), 10];
      case "str": {
        const [open, close] = o.interpolation === "brace" ? ["{", "}"] : o.interpolation === "dollar" ? ["${", "}"] : ["#{", "}"];
        const parts = e.parts.map((p) => (typeof p === "string" ? this.str(p) : open + this.ex(p, { lvl: 0, min: 0, tail: false, oneLine: true }) + close));
        return [`"${parts.join("")}"`, 10];
      }
      case "bool": return [e.v ? w.true : w.false, 10];
      case "ref": return [`@${e.name}`, 10];
      case "self": return [w.self, 10];
      case "now": return [w.now, 10];
      case "wild": return ["_", 10];
      case "var": return [e.name === "now" ? w.now : e.name, 10];
      case "lookup": return [`${e.rel}[${e.keys.map(inner).join(", ")}]`, 10];
      case "ctor": return [e.name + (e.args.length || isEvent(e.name) ? `(${e.args.map(inner).join(", ")})` : ""), 10];
      case "list": {
        const items = e.items.map(inner);
        if (e.rest) items.push((o.spread === "dots" ? "..." : "*") + inner(e.rest));
        return [`[${items.join(", ")}]`, 10];
      }
      case "record": {
        const fields: string[] = [];
        if (e.spread) fields.push((o.spread === "dots" ? "..." : "*") + inner(e.spread));
        for (const f of e.fields) {
          fields.push(f.value.k === "var" && f.value.name === f.name ? f.name : `${f.name}: ${inner(f.value)}`);
        }
        return [`{${fields.join(", ")}}`, 10];
      }
      case "field": return [`${sub(e.obj, 10)}.${e.name}`, 10];
      case "qcall": return [`${e.cls}.${e.name}(${e.args.map(inner).join(", ")})`, 10];
      // only where it can be: in a match arm or a clause, with nothing on either side of it
      case "alt": return [e.alts.map((a) => sub(a, CMP + 1)).join(" | "), 10];
      case "call": {
        if (isIn(e)) {
          const text = `${sub(e.args[0], CMP + 1)} in ${sub(e.args[1], CMP + 1, true)}`;
          return c.noIn ? [`(${text})`, 10] : [text, CMP];
        }
        if (e.fn.k === "var") {
          const name = e.fn.name;
          if (e.bare) return [name, 10];
          if (o.chains === "method" && METHOD_NAMES.has(name) && e.args.length >= 1) {
            // `None.getOr(1)` would read as a query on a class called None
            const recv = e.args[0].k === "ctor" && !e.args[0].args.length ? `(${inner(e.args[0])})` : sub(e.args[0], 10);
            return [`${recv}.${name}(${e.args.slice(1).map(inner).join(", ")})`, 10];
          }
          if (o.chains === "pipe") {
            const ch = this.chain(e);
            if (ch.steps.length >= 2 && !["num", "str", "bool"].includes(ch.base.k)) {
              const steps = ch.steps.map((s) => (s.args.length ? `${s.fn}(${s.args.map(inner).join(", ")})` : s.fn));
              return [`${sub(ch.base, 2)} |> ${steps.join(" |> ")}`, 1];
            }
          }
          return [`${name}(${e.args.map(inner).join(", ")})`, 10];
        }
        // In method syntax `a.b(x)` would be a method call, so a field holding a function is parenthesised.
        const callee = e.fn.k === "field" && o.chains === "method" ? `(${inner(e.fn)})` : sub(e.fn, 10);
        return [`${callee}(${e.args.map(inner).join(", ")})`, 10];
      }
      case "unary": {
        if (e.op === "-") {
          // `- -x` must not print as `--x`, which is a comment in some syntaxes
          const operand = sub(e.e, 9);
          return [operand.startsWith("-") ? `-(${operand})` : `-${operand}`, 9];
        }
        // Derived comparisons: not (a == b) is a != b, not (a > b) is a <= b, not (a < b) is a >= b.
        if (o.comparisons === "full" && e.e.k === "binary" && (e.e.op === "==" || e.e.op === ">" || e.e.op === "<")) {
          const op = e.e.op === "==" ? "!=" : e.e.op === ">" ? "<=" : ">=";
          return [`${sub(e.e.l, CMP + 1)} ${op} ${sub(e.e.r, CMP + 1, true)}`, CMP];
        }
        if (o.logicOps === "words") return [`not ${sub(e.e, 4, true)}`, 4];
        return [`!${sub(e.e, 9)}`, 9];
      }
      case "binary": {
        const info: Record<string, [string, number]> = {
          or: [o.logicOps === "words" ? "or" : o.logicOps === "c" ? "||" : "|", 2],
          and: [o.logicOps === "words" ? "and" : o.logicOps === "c" ? "&&" : "&", 3],
          "==": [o.equality === "double" ? "==" : "=", CMP], "<": ["<", CMP], ">": [">", CMP],
          "++": [o.concat === "plusplus" ? "++" : "^", 6],
          "+": ["+", 7], "-": ["-", 7], "*": ["*", 8], "/": ["/", 8], "%": ["%", 8],
        };
        if (e.chain && o.comparisons === "full") {
          // each comparison goes on from the one before it, whose right side is its left one
          const link = (x: Expr): [Expr, string, Expr] =>
            x.k === "unary" && x.e.k === "binary" ? [x.e.l, x.e.op === ">" ? "<=" : ">=", x.e.r] : x.k === "binary" ? [x.l, x.op, x.r] : fail();
          const fail = (): never => { throw new Error("a chain is made of comparisons"); };
          const chain = (x: Expr): string => {
            if (x.k === "binary" && x.chain) { const [, op, r] = link(x.r); return `${chain(x.l)} ${op} ${sub(r, CMP + 1)}`; }
            const [l, op, r] = link(x);
            return `${sub(l, CMP + 1)} ${op} ${sub(r, CMP + 1)}`;
          };
          return [chain(e), CMP];
        }
        const [sym, prec] = info[e.op];
        const lmin = prec === CMP ? CMP + 1 : prec;
        return [`${sub(e.l, lmin)} ${sym} ${sub(e.r, prec + 1, true)}`, prec];
      }
      case "if": {
        if (o.conditional === "then") return [`if ${inner(e.cond)} ${w.then} ${inner(e.t)} ${w.else} ${sub(e.e, 0, true)}`, 0];
        if (o.conditional === "ternary") return [`${sub(e.cond, 1)} ? ${inner(e.t)} : ${sub(e.e, 0, true)}`, 0];
        return [`${sub(e.t, 1)} if ${sub(e.cond, 1)} ${w.else} ${sub(e.e, 0, true)}`, 0];
      }
      case "let":
        return [`${w.let} ${this.ex(e.pat, { ...c, min: CMP + 1, tail: false })} ${this.definition} ${this.ex(e.value, { ...c, min: 0, tail: false, noIn: true })} in ${sub(e.body, 0, true)}`, 0];
      case "lambda": {
        const body = sub(e.body, 0, true);
        const plain = !e.pats;
        const ps = e.pats?.map((p) => this.ex(p, { ...c, min: o.lambda === "backslash" ? 10 : CMP + 1, tail: false })) ?? e.params;
        switch (o.lambda) {
          case "arrow": return [`${ps.length === 1 && (plain || ps[0] === "_") ? ps[0] : `(${ps.join(", ")})`} => ${body}`, 0];
          case "backslash": return [`\\${ps.length ? ps.join(" ") : "()"} -> ${body}`, 0];
          case "python": return [`lambda${ps.length ? " " + ps.join(", ") : ""}: ${body}`, 0];
          case "bars": return [`|${ps.join(", ")}| ${body}`, 0];
        }
        break;
      }
      case "match": {
        const text = this.matchExpr(e, c);
        return [text, text.startsWith("(") ? 10 : 0];
      }
      case "comp": {
        if (o.comprehension === "bar") {
          const head = this.ex(e.head, { ...c, min: o.logicOps === "single" ? 3 : 0, tail: false });
          return [`[${head} | ${this.query(e.body, c.lvl, c.oneLine)}]`, 10];
        }
        const head = this.ex(e.head, { ...c, min: 0, tail: false });
        let s = `[${head}`;
        e.body.forEach((it, i) => {
          const sep = i === 0 ? ` ${w.for} ` : it.k === "guard" ? " if " : ", ";
          s += sep + this.item(it, c.lvl, c.oneLine, true);
        });
        return [s + "]", 10];
      }
    }
    return ["?", 10];
  }

  private matchExpr(e: Extract<Expr, { k: "match" }>, c: Ctx): string {
    const o = this.o;
    const head = this.matchHead(this.ex(e.e, { ...c, min: 1, tail: false }));
    const arrow = o.match === "python" ? ":" : o.match === "haskell" ? " ->" : " =>";
    const multi = !c.oneLine && (o.blocks !== "indent" || c.tail);
    if (multi) {
      const lvl = c.lvl + 1;
      const arms = this.nodes(e.arms, lvl, (a) => [
        `${this.pad(lvl)}${this.armHead(a, lvl, o.blocks === "braces")}${arrow} ${this.ex(a.body, { lvl, min: 0, tail: true, oneLine: false })}${o.blocks === "braces" ? "," : ""}`,
      ]);
      const lines = this.block(head, arms, c.lvl, false, o.match === "haskell" ? "of" : undefined);
      return lines.map((l, i) => (i === 0 ? l.trimStart() : l)).join("\n");
    }
    const arms = e.arms.map((a) => `${this.armHead(a, c.lvl, true)}${arrow} ${this.ex(a.body, { ...c, min: 0, tail: false })}`).join(", ");
    const of = o.match === "haskell";
    if (o.blocks === "braces") return `${head}${of ? " of" : ""} { ${arms} }`;
    if (o.blocks === "end") return `${head}${of ? " of" : " do"} ${arms} end`;
    return `(${head}${of ? " of" : ":"} ${arms})`;
  }
}

/** A number as the lexer reads it: digits and an optional fraction, never `1e-7`. */
export function numText(v: number): string {
  const s = String(v);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, int, frac = "", exp] = m;
  const digits = int + frac;
  const point = int.length + Number(exp); // where the decimal point goes in `digits`
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`.replace(/0+$/, "");
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** ` ! reads, time`, or nothing when no effects are declared. */
function effectList(effects: readonly string[] | undefined): string {
  return effects ? ` ! ${effects.join(", ")}` : "";
}

/** Whether there are comments anywhere in it, which end at the end of a line. */
function commented(x: unknown): boolean {
  if (!x || typeof x !== "object") return false;
  return Object.entries(x).some(([k, v]) => (k === "c" && v ? !!((v as Trivia).before?.some((b) => b !== null) || (v as Trivia).after !== undefined || (v as Trivia).trailing?.length) : k !== "loc" && commented(v)));
}

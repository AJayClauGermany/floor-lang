// Lexer: turns source text into tokens, following a set of syntax options.
//
// The options decide which comment style, interpolation marker and multi-character
// operators exist, which words are keywords, and whether indentation is significant.
// With indentation on, the lexer adds layout tokens: "newline" between lines at the
// same depth, "indent" after a line that ends with a block opener (':'), "dedent"
// when a block ends. A deeper line that doesn't follow an opener continues the line
// above. Inside brackets, layout is off.

import { FloorError, type Loc } from "../core/errors.ts";
import type { SyntaxOptions } from "./options.ts";
import { insteadOfChar } from "./instead.ts";

export type { Loc };
export { FloorError };

export type TokKind =
  | "ident" // lowercase-first identifier
  | "upper" // Uppercase-first identifier: constructors, classes, interfaces
  | "kw" // reserved word of this syntax
  | "number"
  | "string"
  | "ref" // @name
  | "punct"
  | "newline" | "indent" | "dedent" // layout (indentation syntax only)
  | "eof";

export interface StrPart {
  src: string; // source of an interpolated expression
  loc: Loc;
}

export interface Token {
  kind: TokKind;
  value: string;
  loc: Loc;
  num?: number;
  parts?: (string | StrPart)[]; // for strings: literal chunks and interpolations
}

export interface Comment {
  text: string; // without delimiters
  loc: Loc;
  endLine: number;
}

export interface Lexed {
  toks: Token[];
  comments: Comment[];
  /** 1-based line of a character offset. */
  lineOf(offset: number): number;
}

/** The punctuation a syntax uses, longest first. */
export function punctuation(o: SyntaxOptions): string[] {
  const multi: string[] = [];
  if (o.spread === "dots") multi.push("...");
  if (o.rules === "neck") multi.push(":-");
  if (o.assign === "walrus") multi.push(":=");
  if (o.send === "arrow") multi.push("<-");
  multi.push("=>"); // computed relations and actor transitions in every preset
  if (o.lambda === "backslash" || o.match === "haskell") multi.push("->");
  if (o.chains === "pipe") multi.push("|>");
  if (o.concat === "plusplus") multi.push("++");
  multi.push("=="); // Also accepted as an alias when the printer uses '='.
  if (o.comparisons === "full") multi.push("!=", "<=", ">=");
  if (o.logicOps === "c") multi.push("&&", "||");
  const single = ["(", ")", "[", "]", "{", "}", ",", ".", ":", ";", "=", "<", ">", "+", "-", "*", "/", "%", "|", "_", "!", "&", "^", "?"];
  if (o.lambda === "backslash") single.push("\\");
  if (o.sigils === "explicit") single.push("$");
  return [...multi.sort((a, b) => b.length - a.length), ...single];
}

export interface LexOptions {
  reserved: ReadonlySet<string>;
  /** Interpolated expressions are lexed without layout. */
  layout?: boolean;
  base?: { line: number; col: number; offset: number };
}

export function lex(src: string, o: SyntaxOptions, lo: LexOptions): Lexed {
  const toks: Token[] = [];
  const comments: Comment[] = [];
  const PUNCT = punctuation(o);
  let i = 0;
  let line = lo.base?.line ?? 1;
  let col = lo.base?.col ?? 1;
  const off0 = lo.base?.offset ?? 0;
  const lineStarts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") lineStarts.push(k + 1);
  const lineOf = (offset: number) => {
    const rel = offset - off0;
    let lo2 = 0, hi = lineStarts.length - 1;
    while (lo2 < hi) {
      const mid = (lo2 + hi + 1) >> 1;
      if (lineStarts[mid] <= rel) lo2 = mid; else hi = mid - 1;
    }
    return (lo.base?.line ?? 1) + lo2;
  };

  const here = () => ({ line, col, offset: off0 + i });
  const advance = (n: number) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === "\n") { line++; col = 1; } else { col++; }
      i++;
    }
  };
  const isIdStart = (c: string) => /[A-Za-z_]/.test(c);
  const isId = (c: string) => /[A-Za-z0-9_]/.test(c);
  const open = o.interpolation === "brace" ? "{" : o.interpolation === "dollar" ? "${" : "#{";

  const lineComment = o.comments === "slash" ? "//" : o.comments === "hash" ? "#" : "--";
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r" || c === "\n") { advance(1); continue; }
    if (src.startsWith(lineComment, i)) {
      const start = here();
      advance(lineComment.length);
      const from = i;
      while (i < src.length && src[i] !== "\n") advance(1);
      comments.push({ text: src.slice(from, i).replace(/\s+$/, ""), loc: { ...start, end: off0 + i }, endLine: line });
      continue;
    }
    if (o.comments === "slash" && c === "/" && src[i + 1] === "*") {
      const start = here();
      advance(2);
      const from = i;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) advance(1);
      if (i >= src.length) throw new FloorError("Unterminated comment", { ...start, end: start.offset + 2 }, "syntax");
      const text = src.slice(from, i);
      advance(2);
      comments.push({ text, loc: { ...start, end: off0 + i }, endLine: line });
      continue;
    }
    const start = here();
    const mk = (kind: TokKind, value: string, extra: Partial<Token> = {}): Token => ({
      kind, value, loc: { ...start, end: off0 + i }, ...extra,
    });

    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
        j++;
        while (j < src.length && /[0-9]/.test(src[j])) j++;
      }
      j += /^[eE][+-]?[0-9]+/.exec(src.slice(j, j + 24))?.[0].length ?? 0; // 1.5e-3
      const text = src.slice(i, j);
      if (!Number.isFinite(Number(text))) throw new FloorError(`${text} is too large a number`, { ...start, end: off0 + j }, "syntax");
      advance(j - i);
      toks.push(mk("number", text, { num: Number(text) }));
      continue;
    }
    if (isIdStart(c) && !(c === "_" && !isId(src[i + 1] ?? " "))) {
      let j = i;
      while (j < src.length && isId(src[j])) j++;
      const text = src.slice(i, j);
      advance(j - i);
      if (lo.reserved.has(text)) toks.push(mk("kw", text));
      else if (/[A-Z]/.test(text[0])) toks.push(mk("upper", text));
      else toks.push(mk("ident", text));
      continue;
    }
    if (c === "@") {
      let j = i + 1;
      while (j < src.length && isId(src[j])) j++;
      if (j === i + 1) throw new FloorError("Expected a name after '@'", { ...start, end: start.offset + 1 }, "syntax");
      const text = src.slice(i + 1, j);
      advance(j - i);
      toks.push(mk("ref", text));
      continue;
    }
    if (c === '"') {
      advance(1);
      const parts: (string | StrPart)[] = [];
      let buf = "";
      while (true) {
        if (i >= src.length || src[i] === "\n") {
          throw new FloorError("Unterminated string", { ...start, end: off0 + i }, "syntax");
        }
        const d = src[i];
        if (d === '"') { advance(1); break; }
        if (d === "\\") {
          const e = src[i + 1];
          if (e === "u") {
            // \u{1F44D}: a character by its Unicode number
            const m = /^\\u\{([0-9a-fA-F]{1,6})\}/.exec(src.slice(i, i + 10));
            const n = m ? parseInt(m[1], 16) : NaN;
            if (!m) throw new FloorError("Write a character by its Unicode number as \\u{1F44D}", { ...here(), end: off0 + i + 2 }, "syntax");
            if (n > 0x10ffff || (n >= 0xd800 && n < 0xe000)) throw new FloorError(`There is no character ${m[0]}`, { ...here(), end: off0 + i + m[0].length }, "syntax");
            buf += String.fromCodePoint(n);
            advance(m[0].length);
            continue;
          }
          const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "{": "{", "}": "}", $: "$", "#": "#" };
          if (!(e in map)) throw new FloorError(`Unknown escape '\\${e}'`, { ...here(), end: off0 + i + 2 }, "syntax");
          buf += map[e];
          advance(2);
          continue;
        }
        if (src.startsWith(open, i)) {
          if (buf) { parts.push(buf); buf = ""; }
          advance(open.length);
          const exprStart = here();
          let depth = 1;
          let j = i;
          while (j < src.length && depth > 0) {
            if (src[j] === "{") depth++;
            else if (src[j] === "}") depth--;
            else if (src[j] === '"') { j = skipString(src, j); continue; }
            else if (src[j] === "\n") break;
            if (depth > 0) j++;
          }
          if (depth !== 0) throw new FloorError("Unterminated interpolation in string", { ...exprStart, end: off0 + j }, "syntax");
          parts.push({ src: src.slice(i, j), loc: { ...exprStart, end: off0 + j } });
          advance(j - i + 1);
          continue;
        }
        buf += d;
        advance(1);
      }
      if (buf || parts.length === 0) parts.push(buf);
      toks.push(mk("string", src.slice(start.offset - off0, i), { parts }));
      continue;
    }
    const p = PUNCT.find((p) => src.startsWith(p, i));
    if (p) {
      advance(p.length);
      toks.push(mk("punct", p));
      continue;
    }
    const instead = insteadOfChar(c, o);
    throw new FloorError(`Unexpected character '${c}'${instead ? `. ${instead}` : ""}`, { ...start, end: start.offset + 1 }, "syntax");
  }
  const end = here();
  const eof: Token = { kind: "eof", value: "<end of input>", loc: { ...end, end: end.offset } };
  const out = o.blocks === "indent" && lo.layout !== false ? layout(toks, eof, src, off0, o) : [...toks, eof];
  return { toks: out, comments, lineOf };
}

/** Insert newline / indent / dedent tokens according to indentation. */
function layout(toks: Token[], eof: Token, src: string, off0: number, o: SyntaxOptions): Token[] {
  const out: Token[] = [];
  const stack = [0];
  let depth = 0;
  let prev: Token | null = null;
  const indentOf = (t: Token) => {
    let k = t.loc.offset - off0;
    while (k > 0 && src[k - 1] !== "\n") k--;
    let n = 0;
    while (src[k + n] === " " || src[k + n] === "\t") n++;
    return n;
  };
  // A line ending in one of these opens an indented block: ':' generally, 'of' after
  // `case e`, and a match arm's arrow when the arm's body is several statements.
  const arrow = o.match === "python" ? ":" : o.match === "haskell" ? "->" : "=>";
  const isOpener = (t: Token | null) => !!t && (
    (t.kind === "punct" && (t.value === ":" || t.value === arrow)) ||
    (o.match === "haskell" && t.value === "of" && (t.kind === "ident" || t.kind === "kw")));
  const at = (t: Token, kind: TokKind): Token => ({ kind, value: kind, loc: { ...t.loc, end: t.loc.offset } });
  for (const t of toks) {
    if (prev && depth === 0 && t.loc.line > prev.loc.line) {
      const n = indentOf(t);
      const top = stack[stack.length - 1];
      if (isOpener(prev)) {
        if (n <= top) throw new FloorError(`Expected an indented block after '${prev.value}'`, t.loc, "syntax");
        stack.push(n);
        out.push(at(t, "indent"));
      } else if (n === top) {
        out.push(at(t, "newline"));
      } else if (n < top) {
        out.push(at(t, "newline"));
        while (stack[stack.length - 1] > n) { stack.pop(); out.push(at(t, "dedent")); }
        if (stack[stack.length - 1] !== n) throw new FloorError("This line's indentation doesn't match any enclosing block", t.loc, "syntax");
      }
      // n > top without an opener: the line continues the one above
    }
    if (t.kind === "punct") {
      if (t.value === "(" || t.value === "[" || t.value === "{") depth++;
      else if (t.value === ")" || t.value === "]" || t.value === "}") depth = Math.max(0, depth - 1);
    }
    out.push(t);
    prev = t;
  }
  if (prev && isOpener(prev)) throw new FloorError(`Expected an indented block after '${prev.value}'`, eof.loc, "syntax");
  if (prev) out.push(at(eof, "newline"));
  while (stack.length > 1) { stack.pop(); out.push(at(eof, "dedent")); }
  out.push(eof);
  return out;
}

/** Index just past a string literal starting at `j` (which is a quote); handles nested interpolation. */
function skipString(src: string, j: number): number {
  j++;
  while (j < src.length && src[j] !== '"' && src[j] !== "\n") {
    if (src[j] === "\\") { j += 2; continue; }
    if (src[j] === "{") {
      let depth = 1;
      j++;
      while (j < src.length && depth > 0 && src[j] !== "\n") {
        if (src[j] === '"') { j = skipString(src, j); continue; }
        if (src[j] === "{") depth++;
        else if (src[j] === "}") depth--;
        j++;
      }
      continue;
    }
    j++;
  }
  return j + 1;
}

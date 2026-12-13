// Lexer: turns Floor source text into tokens.

export interface Loc {
  line: number; // 1-based
  col: number; // 1-based
  offset: number; // 0-based character offset
  end: number; // offset just past the token / node
}

export type TokKind =
  | "ident" // lowercase-first identifier: variables, functions, relations
  | "upper" // Uppercase-first identifier: constructors, actor classes, interfaces
  | "kw" // reserved keyword
  | "number"
  | "string"
  | "ref" // @name actor reference
  | "punct"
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
  parts?: (string | StrPart)[]; // for strings: literal chunks and {interpolations}
}

export class FloorError extends Error {
  constructor(
    message: string,
    public loc?: Loc,
    public phase: "syntax" | "check" | "runtime" = "runtime",
  ) {
    super(message);
  }
  describe(): string {
    return this.loc ? `${this.loc.line}:${this.loc.col}: ${this.message}` : this.message;
  }
}

export const KEYWORDS = new Set([
  "type", "fn", "rel", "fact", "rule", "never", "warn", "when", "actor", "interface",
  "spawn", "let", "in", "if", "then", "else", "match", "not", "and", "or",
  "true", "false", "self", "insert", "retract", "emit", "for", "now",
]);

// Longest first so that greedy matching works.
const PUNCT = [
  "...", ":-", ":=", "<-", "=>", "|>", "++", "==", "!=", "<=", ">=",
  "(", ")", "[", "]", "{", "}", ",", ".", ":", ";", "=", "<", ">", "+", "-", "*", "/", "%", "|", "_",
];

export function lex(src: string, base?: { line: number; col: number; offset: number }): Token[] {
  const toks: Token[] = [];
  let i = 0;
  let line = base?.line ?? 1;
  let col = base?.col ?? 1;
  const off0 = base?.offset ?? 0;

  const here = () => ({ line, col, offset: off0 + i });
  const advance = (n: number) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === "\n") { line++; col = 1; } else { col++; }
      i++;
    }
  };
  const isIdStart = (c: string) => /[A-Za-z_]/.test(c);
  const isId = (c: string) => /[A-Za-z0-9_]/.test(c);

  while (i < src.length) {
    const c = src[i];
    // whitespace
    if (c === " " || c === "\t" || c === "\r" || c === "\n") { advance(1); continue; }
    // comments
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") advance(1);
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const start = here();
      advance(2);
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) advance(1);
      if (i >= src.length) throw new FloorError("Unterminated comment", { ...start, end: start.offset + 2 }, "syntax");
      advance(2);
      continue;
    }
    const start = here();
    const mk = (kind: TokKind, value: string, extra: Partial<Token> = {}): Token => ({
      kind, value, loc: { ...start, end: off0 + i }, ...extra,
    });

    // numbers
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9]/.test(src[j])) j++;
      if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
        j++;
        while (j < src.length && /[0-9]/.test(src[j])) j++;
      }
      const text = src.slice(i, j);
      advance(j - i);
      toks.push(mk("number", text, { num: Number(text) }));
      continue;
    }
    // identifiers & keywords
    if (isIdStart(c) && !(c === "_" && !isId(src[i + 1] ?? " "))) {
      let j = i;
      while (j < src.length && isId(src[j])) j++;
      const text = src.slice(i, j);
      advance(j - i);
      if (KEYWORDS.has(text)) toks.push(mk("kw", text));
      else if (/[A-Z]/.test(text[0])) toks.push(mk("upper", text));
      else toks.push(mk("ident", text));
      continue;
    }
    // actor refs
    if (c === "@") {
      let j = i + 1;
      while (j < src.length && isId(src[j])) j++;
      if (j === i + 1) throw new FloorError("Expected a name after '@'", { ...start, end: start.offset + 1 }, "syntax");
      const text = src.slice(i + 1, j);
      advance(j - i);
      toks.push(mk("ref", text));
      continue;
    }
    // strings with {interpolation}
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
          const map: Record<string, string> = { n: "\n", t: "\t", '"': '"', "\\": "\\", "{": "{", "}": "}" };
          if (!(e in map)) throw new FloorError(`Unknown escape '\\${e}'`, { ...here(), end: off0 + i + 2 }, "syntax");
          buf += map[e];
          advance(2);
          continue;
        }
        if (d === "{") {
          if (buf) { parts.push(buf); buf = ""; }
          advance(1);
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
          if (depth !== 0) throw new FloorError("Unterminated {interpolation} in string", { ...exprStart, end: off0 + j }, "syntax");
          const exprSrc = src.slice(i, j);
          parts.push({ src: exprSrc, loc: { ...exprStart, end: off0 + j } });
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
    // punctuation
    const p = PUNCT.find((p) => src.startsWith(p, i));
    if (p) {
      advance(p.length);
      toks.push(mk("punct", p));
      continue;
    }
    throw new FloorError(`Unexpected character '${c}'`, { ...start, end: start.offset + 1 }, "syntax");
  }
  const end = here();
  toks.push({ kind: "eof", value: "<end of input>", loc: { ...end, end: end.offset } });
  return toks;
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

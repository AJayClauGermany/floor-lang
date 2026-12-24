// The words of a file, in any syntax, for tools that work on text: an editor's colours,
// and finding exactly where a name is written. The parser doesn't use this.
//
// It never throws. Text that can't be read as tokens (a string still being typed) is
// skipped up to the end of its line, and the rest is read as usual.

import { FloorError, type Loc } from "../core/errors.ts";
import { REFERENCE_WORDS } from "../core/frontend.ts";
import { lex, type Lexed } from "./lexer.ts";
import { FIXED_WORDS, OLDER_WORDS, recordWord, type SyntaxOptions } from "./options.ts";
import { reservedWords } from "./parser.ts";

export type SourceTokenKind =
  | "keyword"
  /** a lowercase name, or a word that is a keyword only in some places (`contextual`) */
  | "name"
  /** a capitalised name */
  | "type"
  /** an actor, @ana */
  | "ref"
  | "number" | "string" | "comment" | "operator";

export interface SourceToken {
  kind: SourceTokenKind;
  /** As written, without the `@` of a ref or the sigil of a name. */
  text: string;
  /** Exactly `text` for a name; with its `@` for a ref. */
  loc: Loc;
  /** A name that this syntax also uses as a keyword. Whoever knows what the names mean can tell which it is. */
  contextual?: true;
}

export function tokens(src: string, o: SyntaxOptions): SourceToken[] {
  return o.lisp ? lispTokens(src) : lexed(src, o, reservedWords(o), contextualWords(o));
}

/** Words that read as names to the lexer and are keywords where the parser expects them. */
function contextualWords(o: SyntaxOptions): Set<string> {
  return new Set([...Object.entries(o.words).flatMap(([k, w]) => (o.older || !(OLDER_WORDS as readonly string[]).includes(k) ? w.split(" ") : [])), ...FIXED_WORDS, recordWord(o), "at", "as", "is", ...(o.older ? ["scene", "by"] : [])].filter(Boolean));
}

function lexed(src: string, o: SyntaxOptions, reserved: Set<string>, contextual: Set<string>, base?: Loc): SourceToken[] {
  const off0 = base?.offset ?? 0;
  const read = (): Lexed => {
    for (;;) {
      try { return lex(src, o, { reserved, layout: false, base }); } catch (e) {
        if (!(e instanceof FloorError) || !e.loc) throw e;
        // skip the rest of the line from the text that can't be read, or the whole line if that is blank
        // already (the file ends inside "{…): each time there is less to read, so this ends
        let at = Math.min(e.loc.offset - off0, src.length);
        const nl = src.indexOf("\n", at);
        const end = nl < 0 ? src.length : nl;
        if (!src.slice(at, end).trim()) at = src.lastIndexOf("\n", at - 1) + 1;
        if (!src.slice(at, end).trim()) throw e;
        src = src.slice(0, at) + " ".repeat(end - at) + src.slice(end);
      }
    }
  };
  const lx = read();
  const out: SourceToken[] = lx.comments.map((c) => ({ kind: "comment", text: c.text, loc: c.loc }));
  for (const t of lx.toks) {
    switch (t.kind) {
      case "ident": out.push({ kind: "name", text: t.value, loc: t.loc, ...(contextual.has(t.value) ? { contextual: true as const } : {}) }); break;
      case "upper": out.push({ kind: "type", text: t.value, loc: t.loc }); break;
      case "kw": out.push({ kind: "keyword", text: t.value, loc: t.loc }); break;
      case "ref": case "number": out.push({ kind: t.kind, text: t.value, loc: t.loc }); break;
      case "punct": out.push({ kind: "operator", text: t.value, loc: t.loc }); break;
      case "string": {
        // the text around interpolated expressions, and the expressions
        let from = t.loc;
        const text = (end: number) => {
          if (end > from.offset) out.push({ kind: "string", text: src.slice(from.offset - off0, end - off0), loc: { ...from, end } });
        };
        for (const p of t.parts ?? []) {
          if (typeof p === "string") continue;
          text(p.loc.offset);
          out.push(...lexed(p.src, o, reserved, contextual, p.loc));
          from = { ...p.loc, offset: p.loc.end, col: p.loc.col + p.loc.end - p.loc.offset };
        }
        text(t.loc.end);
        break;
      }
    }
  }
  return out.sort((a, b) => a.loc.offset - b.loc.offset);
}

// Every list head Lisp's readers know that isn't also a name a program could define.
const LISP_WORDS = new Set([
  ...Object.values(REFERENCE_WORDS).filter((w) => /^[a-z]/.test(w) && !w.includes(" ")), "is",
  "interpolate", "var", "call", "send", "set!", "use", "as", "alias", "atom", "query", "guard", "lookup", "comp",
  "at", "record", "if", "in", "do", "relation", "delete",
]);

function lispTokens(src: string): SourceToken[] {
  const out: SourceToken[] = [];
  let line = 1, lineStart = 0;
  for (const m of src.matchAll(/\n|;[^\n]*|"(?:[^"\\\n]|\\.)*"?|[()[\]{}:]|[^\s;"()[\]{}:]+/g)) {
    const s = m[0], offset = m.index;
    if (s === "\n") { line++; lineStart = offset + 1; continue; }
    const add = (kind: SourceTokenKind, text: string, from = 0, len = text.length) => {
      const at = offset + from;
      out.push({ kind, text, loc: { line, col: at - lineStart + 1, offset: at, end: at + len }, ...(kind === "name" && LISP_WORDS.has(text) ? { contextual: true as const } : {}) });
    };
    if (s[0] === ";") add("comment", s.slice(1), 0, s.length);
    else if (s[0] === '"') add("string", s);
    else if (/^-?\d+(\.\d+)?$/.test(s)) add("number", s);
    else if (/^@\w+$/.test(s)) add("ref", s.slice(1), 0, s.length);
    else if (/^[?&$]?[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(s)) {
      // ?x, and both parts of Character.mood
      let from = /^[?&$]/.test(s) ? 1 : 0;
      for (const part of s.slice(from).split(".")) {
        add(/^[A-Z]/.test(part) ? "type" : "name", part, from);
        from += part.length + 1;
      }
    } else add(LISP_WORDS.has(s) ? "keyword" : "operator", s);
  }
  return out;
}

// Parsing for tools, which have to say something useful about a program that is half typed.
//
// The parser stops at the first error. This finds the declaration that has it, sets that
// one aside and parses the rest, so one mistake doesn't hide everything else in the file.
// It knows only that a declaration starts at the left margin, which is so in every syntax.

import { FloorError, type Loc, type Program, type Syntax } from "../lang/index.ts";

export interface Parsed {
  /** What could be parsed: everything, if there are no errors. */
  ast: Program;
  errors: FloorError[];
}

const MAX_ERRORS = 20;

export function parseAll(text: string, syntax: Syntax): Parsed {
  const errors: FloorError[] = [];
  const removed: string[] = [];
  const attempt = (src: string): Program | FloorError => {
    try { return syntax.parse(src); } catch (e) { if (e instanceof FloorError) return e; throw e; }
  };
  let src = text;
  let got = attempt(src);
  while (got instanceof FloorError) {
    const e: FloorError = got;
    const found = errors.length < MAX_ERRORS ? culprit(src, e, attempt) : null;
    // a test that names a scene set aside is fine. Scenes are the one thing the parser itself looks up.
    const repeats = [...e.message.matchAll(/'([^']+)'/g)].some(([, name]) => removed.some((r) => r.includes(JSON.stringify(name))));
    if (!errors.length || !repeats) errors.push(found?.error ?? e);
    if (!found) return { ast: { decls: [] }, errors };
    removed.push(src.slice(found.start, found.end));
    src = found.without;
    got = found.rest;
  }
  return { ast: got, errors };
}

interface Culprit { start: number; end: number; error: FloorError; without: string; rest: Program | FloorError }

/** The declaration an error comes from. It is often above the place the parser gave up at: an unclosed block, say. */
function culprit(src: string, e: FloorError, attempt: (src: string) => Program | FloorError): Culprit | null {
  if (!e.loc) return null;
  const at = e.loc.offset;
  const chunks = declarationsIn(src);
  for (const { start, end, line } of chunks.filter((c) => c.start <= at).reverse()) {
    const own = attempt(src.slice(start, end));
    if (!(own instanceof FloorError)) continue;
    const without = src.slice(0, start) + src.slice(start, end).replace(/[^\r\n]/g, " ") + src.slice(end);
    const rest = attempt(without);
    // It is the one if the parser now gets through, or fails somewhere else.
    if (rest instanceof FloorError && rest.loc?.offset === at && rest.message === e.message) continue;
    const inside = at >= start && at < start + src.slice(start, end).trimEnd().length;
    return { start, end, error: inside || !own.loc ? e : new FloorError(own.message, moved(own.loc, src.slice(start, end), start, line), "syntax"), without, rest };
  }
  return null;
}

/** A place in a declaration, in the file. One past its last word is moved to that word: it is where something is missing. */
function moved(loc: Loc, own: string, start: number, line: number): Loc {
  const last = own.trimEnd().length;
  if (loc.offset < last) return { ...loc, line: loc.line + line - 1, offset: loc.offset + start, end: loc.end + start };
  const above = own.slice(0, last).split("\n");
  const word = /\w+$|.$/.exec(above[above.length - 1])![0].length;
  return { line: line + above.length - 1, col: above[above.length - 1].length - word + 1, offset: start + last - word, end: start + last };
}

/** Runs of lines that start at the margin. A closing bracket or `end` there belongs to the lines above. */
export function declarationsIn(src: string): { start: number; end: number; line: number }[] {
  const out: { start: number; end: number; line: number }[] = [];
  let offset = 0, line = 1;
  for (const l of src.split("\n")) {
    if (/^[^\s)}\]]/.test(l) && !/^end\b/.test(l)) {
      if (out.length) out[out.length - 1].end = offset;
      out.push({ start: offset, end: src.length, line });
    }
    offset += l.length + 1;
    line++;
  }
  return out;
}

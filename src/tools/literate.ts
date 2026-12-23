// The Floor programs in a file.
//
// A .floor file is one program. A Markdown file has one in each block fenced as `floor`,
// and words after that say what kind of block it is:
//
//   ```floor           a program: it has to compile, and its tests have to pass
//   ```floor more      more of the program above it, so a page can build one up in steps
//   ```floor error     a program that must not compile (`more error`: added to the one above)
//   ```floor sketch    notation to look at: a fragment or a proposal, which isn't checked
//
// A block in an HTML comment is read like any other, so a page can keep out of sight what
// an example needs but a reader doesn't.
//
// A program's text is the whole file with everything else blanked out. So every line,
// column and offset in it is the file's own, and nothing after this needs to know whether
// a program came from a page.
//
// A block in a list is indented, and a declaration starts at the margin. So the spaces in
// front of each line are put at the end of the line above instead: every word keeps its
// offset and its line, and only columns have to be put right (`columnIn`).

import { DEFAULT_SYNTAX, FloorError, readSource, type Loc, type Syntax } from "../lang/index.ts";

export interface FloorSource {
  /** The text to parse, without front matter. Offsets in it are offsets in the file. */
  text: string;
  syntax: Syntax;
  /** Its front matter, if it has some. */
  needs?: { effects?: string; steps?: number };
  /** `sketch` is only coloured; `error` has to have an error. */
  kind: "program" | "error" | "sketch";
  /** The parts of the file it is made of, in order, and the line that opens each. */
  parts: { start: number; end: number; opens: Loc }[];
  /** Front matter that can't be read: the program can't be either. */
  error?: FloorError;
}

export interface FloorFile {
  sources: FloorSource[];
  /** Problems with the fences themselves. */
  problems: FloorError[];
}

const WORDS = ["more", "error", "sketch"];

export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

const blank = (s: string) => s.replace(/[^\r\n]/g, " ");

/** The programs in a file's text. `syntax` is for those without front matter. */
export function sourcesIn(text: string, markdown: boolean, syntax: Syntax = DEFAULT_SYNTAX): FloorFile {
  if (!markdown) {
    const whole = { start: 0, end: text.length, opens: { line: 1, col: 1, offset: 0, end: text.indexOf("\n") < 0 ? text.length : text.indexOf("\n") } };
    return { sources: [open(text, "program", [whole], syntax)], problems: [] };
  }
  const sources: FloorSource[] = [];
  const problems: FloorError[] = [];
  let current: { at: number; parts: FloorSource["parts"] } | null = null; // the program `more` adds to
  for (const { start, end, opens, info } of fences(text)) {
    const [language, ...words] = info.split(/\s+/);
    if (language !== "floor") continue;
    for (const w of words) {
      if (!WORDS.includes(w)) problems.push(new FloorError(`'${w}' doesn't say anything about a Floor block. Use ${WORDS.join(", ")}, or nothing for a program that stands alone.`, opens, "check"));
    }
    const part = { start, end, opens };
    if (words.includes("sketch")) { sources.push(open(text, "sketch", [part], syntax)); continue; }
    const more = words.includes("more");
    if (more && !current) problems.push(new FloorError("There is no program above this block for it to add to", opens, "check"));
    const parts: FloorSource["parts"] = more && current ? [...current.parts, part] : [part];
    if (words.includes("error")) { sources.push(open(text, "error", parts, syntax)); continue; }
    const source = open(text, "program", parts, syntax);
    if (more && current) { sources[current.at] = source; current.parts = parts; }
    else current = { at: sources.push(source) - 1, parts };
  }
  return { sources, problems };
}

/** How far a block is indented: as much as the line that opens it. */
const indentOf = (part: FloorSource["parts"][number]) => part.opens.col - 1;

/** The column of a place in the file, from its column in the program. */
export function columnIn(source: FloorSource, loc: Loc): Loc {
  const part = source.parts.find((p) => loc.offset >= p.start && loc.offset <= p.end);
  return part && indentOf(part) ? { ...loc, col: loc.col + indentOf(part) } : loc;
}

/** A file with the lines of an indented block moved to the margin, each word where it was. */
function toMargin(text: string, part: FloorSource["parts"][number]): string {
  const indent = indentOf(part);
  if (!indent) return text;
  const from = part.start - (text[part.start - 2] === "\r" ? 2 : 1); // the end of the line that opens it
  const lines = text.slice(from, part.end).replace(new RegExp(`(\\r?\\n)([ \\t]{1,${indent}})`, "g"), "$2$1");
  return text.slice(0, from) + lines + text.slice(part.end);
}

function open(file: string, kind: FloorSource["kind"], parts: FloorSource["parts"], fallback: Syntax): FloorSource {
  const text = parts.reduce(toMargin, file);
  const start = parts[0].start + (/^[ \t]*/.exec(file.slice(parts[0].start, Math.min(parts[0].start + indentOf(parts[0]), parts[0].end)))![0].length);
  let body = "", at = start;
  for (const p of parts) { const s = Math.max(p.start, start); body += blank(text.slice(at, s)) + text.slice(s, p.end); at = p.end; }
  const above = blank(text.slice(0, start));
  try {
    const read = readSource(body, fallback);
    return { text: above + read.body, syntax: read.syntax, needs: read.frontMatter ?? undefined, kind, parts };
  } catch (e) {
    if (!(e instanceof FloorError)) throw e;
    const line = above.split("\n").length - 1;
    if (e.loc) e.loc = { ...e.loc, line: e.loc.line + line, offset: e.loc.offset + start, end: e.loc.end + start };
    return { text: blank(text.slice(0, at)), syntax: fallback, kind, parts, error: e };
  }
}

/** Fenced code blocks, as in CommonMark: ``` or ~~~, closed by at least as many, or by the end of the file. */
function* fences(text: string): Generator<{ start: number; end: number; opens: Loc; info: string }> {
  let offset = 0;
  let inside: { mark: string; start: number; opens: Loc; info: string } | null = null;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[i].replace(/\r$/, ""));
    const next = offset + lines[i].length + 1;
    if (inside) {
      if (m && m[1][0] === inside.mark[0] && m[1].length >= inside.mark.length && !m[2].trim()) {
        yield { ...inside, end: offset };
        inside = null;
      }
    } else if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      const col = lines[i].indexOf(m[1]);
      inside = { mark: m[1], start: Math.min(next, text.length), info: m[2].trim(), opens: { line: i + 1, col: col + 1, offset: offset + col, end: offset + lines[i].replace(/\r$/, "").length } };
    }
    offset = next;
  }
  if (inside) yield { ...inside, end: text.length };
}

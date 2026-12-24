// Front matter: a file says which syntax it is written in.
//
//   ---
//   syntax: python        # a preset, or a version of the default syntax: 1, 2, …
//   comments: slash       # then any single option, overriding the preset
//   words:
//     fn: fun             # and any keyword's spelling
//   effects: heater(room, power), notify(text)   # what its runtime can do, besides print
//   steps: 50000000       # how many calls one call may make, if the usual limit is too low
//   ---
//
// It is the first thing in the file, between two lines of `---`, and is the same in
// every syntax: `#` comments, one `key: value` per line, values bare or in quotes. A
// file without it is in the latest default syntax. The default can change from one
// version of Floor to the next; `syntax: <version>` pins one, so a file keeps reading
// the same. Front matter never changes what a program means:
// it chooses the notation, and says what the program needs of the runtime.

import { FloorError, type Loc } from "../core/errors.ts";
import { CLASSIC, FEATURES, LAST_OLDER, OLDER_WORDS, PRESETS, RECOMMENDED, validate, type OptionKey, type SyntaxOptions, type Word } from "./options.ts";

/**
 * Every version of the default syntax, oldest first. The last is the current default.
 * When the default changes, freeze the old options here as a literal, add the new
 * ones, and existing files that say `syntax: <old version>` read as they always did.
 * (A language feature added later gets a spelling in every version, as in every preset.
 * A form that is dropped goes to older.ts, where the versions that had it still read it.)
 */
export const SYNTAX_VERSIONS: { version: number; options: SyntaxOptions; note: string }[] = [
  { version: 1, options: { ...CLASSIC, older: true }, note: "Floor's first default: Prolog-style ':-' rules, '[x | query]' comprehensions, '|>' pipes, 'rel' and 'retract' (the Classic preset)." },
  { version: 2, options: {
    ...CLASSIC, older: true, chains: "method", rules: "if", comprehension: "for",
    words: { ...CLASSIC.words, rel: "relation", retract: "delete" },
  }, note: "Rules read 'if', comprehensions read 'for', method-style calls, 'relation' and 'delete'." },
  { version: 3, options: { ...RECOMMENDED, older: true }, note: "Define with 'is', compare with '=' or '==', update state with ':='." },
  { version: 4, options: RECOMMENDED, note: "The same notation with fewer forms: 'show' for 'watch', 'at \"name\"' for 'scene', 'rule' and 'fn' for 'relation' with a body, and 'at t' in tests (Recommended)." },
];

/** The version of the current default syntax. */
export const SYNTAX_VERSION = SYNTAX_VERSIONS[SYNTAX_VERSIONS.length - 1].version;

/** What a file's front matter says, before it is turned into options. */
export interface FrontMatter {
  /** A preset id, or a version number as written. */
  syntax?: string;
  /** Where `syntax` is given (1-based line and column of its value). */
  syntaxAt?: { line: number; col: number };
  options: Partial<Record<OptionKey, string | boolean>>;
  words: Partial<Record<Word, string>>;
  /** How many calls one call may make (RuntimeOptions.stepLimit), unless the host says. */
  steps?: number;
  /** The effects of the runtime the program is for, as written (see semantics/offers.ts). */
  effects?: string;
  /** The lines it takes, both `---` lines included. */
  lines: number;
}

const FENCE = /^---[ \t]*\r?$/;

/** Where the front matter's line `n` (1-based) is in the file. */
function lineLoc(src: string, n: number, col = 1): Loc {
  let offset = 0;
  for (let i = 1; i < n; i++) offset = src.indexOf("\n", offset) + 1;
  const end = src.indexOf("\n", offset);
  return { line: n, col, offset: offset + col - 1, end: end < 0 ? src.length : end };
}

function unquote(v: string, src: string, line: number, col: number): string {
  if (v.startsWith('"') || v.startsWith("'")) {
    if (v.length < 2 || v[v.length - 1] !== v[0]) throw new FloorError(`This value's quote isn't closed`, lineLoc(src, line, col), "syntax");
    return v.slice(1, -1);
  }
  return v;
}

/** Read the front matter at the start of `src`, if there is one. Throws FloorError on a malformed one. */
export function parseFrontMatter(src: string): FrontMatter | null {
  const text = src.startsWith("﻿") ? src.slice(1) : src;
  const lines = text.split("\n");
  if (!FENCE.test(lines[0])) return null;
  const close = lines.findIndex((l, i) => i > 0 && FENCE.test(l));
  if (close < 0) throw new FloorError("The front matter starting here has no closing '---' line", lineLoc(src, 1), "syntax");
  const fm: FrontMatter = { options: {}, words: {}, lines: close + 1 };
  const seen = new Set<string>(), older: (() => FloorError)[] = [];
  let inWords = false;
  for (let i = 1; i < close; i++) {
    const n = i + 1;
    const raw = lines[i].replace(/\r$/, "");
    const body = raw.replace(/(^|\s)#.*$/, "").trimEnd();
    if (!body.trim()) continue;
    const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(body);
    if (!m) throw new FloorError(`Expected 'key: value' in the front matter, like 'syntax: python'`, lineLoc(src, n), "syntax");
    const [, indent, key, rawValue] = m;
    const col = indent.length + 1;
    const vcol = body.indexOf(rawValue, indent.length + key.length) + 1;
    const value = unquote(rawValue, src, n, vcol);
    if (indent && inWords) {
      if (!(key in CLASSIC.words)) {
        throw new FloorError(`'${key}' is not a keyword Floor lets you respell. Those are: ${Object.keys(CLASSIC.words).join(", ")}`, lineLoc(src, n, col), "syntax");
      }
      if ((OLDER_WORDS as readonly string[]).includes(key)) older.push(() => new FloorError(`'${key}' is a keyword only up to 'syntax: ${LAST_OLDER}'`, lineLoc(src, n, col), "syntax"));
      if (fm.words[key as Word] !== undefined) throw new FloorError(`'${key}' is spelled twice`, lineLoc(src, n, col), "syntax");
      fm.words[key as Word] = value;
      continue;
    }
    if (indent) throw new FloorError(`Only the spellings under 'words:' are indented`, lineLoc(src, n, col), "syntax");
    inWords = false;
    if (seen.has(key)) throw new FloorError(`'${key}' is given twice in the front matter`, lineLoc(src, n, col), "syntax");
    seen.add(key);
    if (key === "words") {
      if (rawValue) throw new FloorError(`Put each spelling on its own indented line under 'words:', like '  fn: fun'`, lineLoc(src, n, vcol), "syntax");
      inWords = true;
      continue;
    }
    if (key === "syntax") {
      if (!value) throw new FloorError(`Name a syntax: ${syntaxNames()}`, lineLoc(src, n, col), "syntax");
      fm.syntax = value;
      fm.syntaxAt = { line: n, col: vcol };
      continue;
    }
    if (key === "effects") {
      if (!value) throw new FloorError(`Name the effects of the runtime this program is for, like 'effects: heater(room, power), notify(text)'`, lineLoc(src, n, col), "syntax");
      fm.effects = value;
      continue;
    }
    if (key === "steps") {
      fm.steps = Number(value.replaceAll("_", ""));
      if (!(Number.isInteger(fm.steps) && fm.steps > 0)) throw new FloorError(`'steps' is how many calls one call may make: a whole number above 0, like 50000000`, lineLoc(src, n, vcol), "syntax");
      continue;
    }
    const feat = FEATURES.find((f) => f.key === key);
    if (!feat) {
      throw new FloorError(`'${key}' is not something front matter can set. It takes syntax, words, effects, steps, and the options ${FEATURES.map((f) => f.key).join(", ")}`, lineLoc(src, n, col), "syntax");
    }
    const choice = feat.choices.find((c) => String(c.value) === value);
    if (!choice) {
      throw new FloorError(`'${value}' is not a choice for ${key}: use ${feat.choices.map((c) => `${c.value} (${c.label})`).join(", ")}`, lineLoc(src, n, vcol), "syntax");
    }
    fm.options[key as OptionKey] = choice.value;
  }
  if (older.length && !baseOf(fm)?.older) throw older[0]();
  return fm;
}

const syntaxNames = () => `a preset (${PRESETS.map((p) => p.id).join(", ")}) or a version of the default syntax (${SYNTAX_VERSIONS.map((v) => v.version).join(", ")})`;

/** What `syntax` names, if it is something. */
function baseOf(fm: FrontMatter): SyntaxOptions | undefined {
  if (fm.syntax === undefined) return RECOMMENDED;
  return (/^\d+$/.test(fm.syntax) ? SYNTAX_VERSIONS.find((x) => x.version === Number(fm.syntax)) : undefined)?.options ?? PRESETS.find((x) => x.id === fm.syntax)?.options;
}

/** The options a front matter stands for. Throws FloorError (at its first line) if they can't be used. */
export function frontMatterOptions(fm: FrontMatter, src = ""): SyntaxOptions {
  const base = baseOf(fm);
  if (!base) {
    const at = fm.syntaxAt ?? { line: 1, col: 1 };
    throw new FloorError(`'${fm.syntax}' is not a syntax Floor knows. Use ${syntaxNames()}`, lineLoc(src, at.line, at.col), "syntax");
  }
  const o: SyntaxOptions = { ...base, ...fm.options, words: { ...base.words, ...fm.words } } as SyntaxOptions;
  if (base.lisp && !same(base, o)) throw new FloorError("Lisp uses fixed notation; remove syntax overrides", lineLoc(src, 1), "syntax");
  const problems = validate(o);
  if (problems.length) throw new FloorError(`The front matter asks for a syntax that can't be used: ${problems.join("; ")}`, lineLoc(src, 1), "syntax");
  return o;
}

/** The body of `src` without its front matter: those lines are blanked with spaces, so everything after keeps its line and offset. */
export function withoutFrontMatter(src: string, fm: FrontMatter | null): string {
  if (!fm) return src;
  const lines = src.split("\n");
  return lines.map((l, i) => (i < fm.lines ? l.replace(/[^\r]/g, " ") : l)).join("\n");
}

/** The front matter of `src` removed altogether, for text that will be printed again. */
export function stripFrontMatter(src: string, fm: FrontMatter | null): string {
  if (!fm) return src;
  return src.split("\n").slice(fm.lines).join("\n").replace(/^\s*\n/, "");
}

const same = (a: SyntaxOptions, b: SyntaxOptions) => JSON.stringify(a) === JSON.stringify(b);

function differences(base: SyntaxOptions, o: SyntaxOptions): { options: OptionKey[]; words: Word[] } {
  return {
    options: FEATURES.map((f) => f.key).filter((k) => base[k] !== o[k]),
    // what is printed never uses the older words
    words: (Object.keys(CLASSIC.words) as Word[]).filter((w) => base.words[w] !== o.words[w] && !(OLDER_WORDS as readonly Word[]).includes(w)),
  };
}

export interface FrontMatterOptions {
  /** For the default syntax, name its version so the file keeps it when the default changes. */
  pin?: boolean;
  /** What the file says of its runtime, to keep. */
  effects?: string;
  steps?: number;
}

/** Front matter for a syntax: the nearest preset, then the options and spellings that differ from it. */
export function printFrontMatter(o: SyntaxOptions, opts: FrontMatterOptions = {}): string {
  const needs = (opts.effects === undefined ? "" : `effects: ${opts.effects}\n`) + (opts.steps === undefined ? "" : `steps: ${opts.steps}\n`);
  if (o.lisp) return `---\nsyntax: lisp\n${needs}---\n`;
  let best = PRESETS[0], diff = differences(best.options, o);
  for (const p of PRESETS.slice(1)) {
    if (p.options.lisp) continue;
    const d = differences(p.options, o);
    if (d.options.length + d.words.length < diff.options.length + diff.words.length) { best = p; diff = d; }
  }
  const name = opts.pin && same(best.options, RECOMMENDED) ? String(SYNTAX_VERSION) : best.id;
  const word = (s: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) ? s : JSON.stringify(s));
  const lines = ["---", `syntax: ${name}`];
  for (const k of diff.options) lines.push(`${k}: ${o[k]}`);
  if (diff.words.length) {
    lines.push("words:");
    for (const w of diff.words) lines.push(`  ${w}: ${word(o.words[w])}`);
  }
  return lines.join("\n") + `\n${needs}---\n`;
}

/** Whether a syntax is the current default, which a file without front matter is in. */
export function isDefault(o: SyntaxOptions): boolean { return same(o, RECOMMENDED); }

// The grammar in spec/1-notation.md, as a program: it reads the specification's own text and
// says whether a file is a program by it. So the grammar can be tested against real programs,
// and against the parser of the JavaScript runtime, which shares nothing with this.
// It is for tests, and doesn't try to be fast or to say what is wrong.

type Kind = "name" | "Name" | "number" | "text" | "ref" | "punct" | "end";
interface Word { kind: Kind; text: string; at: number; end: number; /** The expressions in a text. */ inside?: string[] }

const RESERVED = new Set("in if type fn let else match true false relation never warn for actor interface spawn self emit when now then fact rule insert delete not and or".split(" "));
const PUNCT = ["...", ":=", "<-", "=>", "++", "==", "!=", "<=", ">=", ..."()[]{},.:;=<>+-*/%|!_"];

/** The words of a program, or null if it has something that isn't one. */
function wordsOf(src: string): Word[] | null {
  const out: Word[] = [];
  let i = 0;
  const take = (re: RegExp) => { re.lastIndex = i; return re.exec(src)?.[0]; };
  if (/^---[ \t]*\r?\n/.test(src)) i = /^---[ \t]*\r?\n(?:.*\r?\n)*?---[ \t]*(?:\r?\n|$)/.exec(src)?.[0].length ?? 0;
  while (i < src.length) {
    const skip = take(/[ \t\r\n]+|\/\/[^\n]*|\/\*[^]*?\*\//y);
    if (skip) { i += skip.length; continue; }
    if (src.startsWith("/*", i)) return null;
    if (src[i] === '"') {
      const inside: string[] = [], end = endOfText(src, i, inside);
      if (end < 0) return null;
      out.push({ kind: "text", text: src.slice(i, end), at: i, end, inside });
      i = end;
      continue;
    }
    const word = take(/(?!_(?![A-Za-z0-9_]))[A-Za-z_][A-Za-z0-9_]*/y), number = take(/[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?/y), ref = take(/@[A-Za-z0-9_]+/y);
    const text = word ?? number ?? ref ?? PUNCT.find((p) => src.startsWith(p, i));
    if (!text || (number && !Number.isFinite(Number(number)))) return null;
    out.push({ kind: word ? (/[A-Z]/.test(word[0]) ? "Name" : "name") : number ? "number" : ref ? "ref" : "punct", text, at: i, end: i + text.length });
    i += text.length;
  }
  return [...out, { kind: "end", text: "", at: i, end: i }];
}

/** Where the text that starts at `i` ends, or -1. */
function endOfText(src: string, i: number, inside: string[]): number {
  for (i++; i < src.length && src[i] !== "\n";) {
    if (src[i] === '"') return i + 1;
    if (src[i] === "\\") {
      const escape = /^\\(?:[ntr"\\{}$#]|u\{([0-9a-fA-F]{1,6})\})/.exec(src.slice(i, i + 11));
      const n = parseInt(escape?.[1] ?? "0", 16);
      if (!escape || n > 0x10ffff || (n >= 0xd800 && n < 0xe000)) return -1;
      i += escape[0].length;
    } else if (src[i] === "{") {
      const from = ++i;
      for (let depth = 1; depth;) {
        if (i >= src.length || src[i] === "\n") return -1;
        if (src[i] === '"') { i = endOfText(src, i, []); if (i < 0) return -1; continue; }
        depth += src[i] === "{" ? 1 : src[i] === "}" ? -1 : 0;
        i++;
      }
      inside.push(src.slice(from, i - 1));
    } else i++;
  }
  return -1;
}

type Peg =
  | { k: "word"; text: string }
  | { k: "ref"; name: string }
  | { k: "seq" | "or"; of: Peg[] }
  | { k: "some"; of: Peg; min: number; max: number; by?: "," | ";" }
  | { k: "look"; of: Peg; is: boolean }
  | { k: "touch"; of: Peg };

export class Grammar {
  private rules = new Map<string, Peg>();

  /** `text`: the chapter. Without `extra`, the lines marked so are left out. */
  constructor(text: string, extra = true) {
    const peg = /```peg\n([^]*?)```/.exec(text)![1].split("\n")
      .map((l) => (!extra && /# extra$/.test(l) ? /^\w+ +<-|/.exec(l)![0] : l.replace(/\s+#.*$/, ""))).join("\n");
    for (const [, name, body] of peg.matchAll(/^(\w+) +<-([^]*?)(?=^\w+ +<-|(?![^]))/gm)) {
      const rest = body.trim().replace(/^\/\s*/, ""); // its first lines can be extra, or all of them
      if (rest) this.rules.set(name, this.read(rest));
    }
    for (const r of this.used) if (!this.rules.has(r) && !["name", "Name", "number", "text", "ref", "End", "ExprBeforeIn", "InExpect"].includes(r)) throw new Error(`the grammar uses ${r}, and doesn't say what it is`);
  }

  get names() { return [...this.rules.keys()]; }
  private used = new Set<string>();

  private read(body: string): Peg {
    const toks = body.match(/"[^"]*"|\w+|,[*+]|;\*|[*+?&!~()/]/g) ?? [];
    let i = 0;
    const or = (): Peg => {
      const of = [seq()];
      while (toks[i] === "/") { i++; of.push(seq()); }
      return of.length > 1 ? { k: "or", of } : of[0];
    };
    const seq = (): Peg => {
      const of: Peg[] = [];
      while (i < toks.length && toks[i] !== "/" && toks[i] !== ")") of.push(prefix());
      return { k: "seq", of };
    };
    const prefix = (): Peg => {
      const t = toks[i];
      if (t === "&" || t === "!") { i++; return { k: "look", of: prefix(), is: t === "&" }; }
      if (t === "~") { i++; return { k: "touch", of: prefix() }; }
      return suffix();
    };
    const suffix = (): Peg => {
      const t = toks[i++];
      let e: Peg;
      if (t === "(") { e = or(); i++; } else if (t[0] === '"') e = { k: "word", text: t.slice(1, -1) };
      else { this.used.add(t); e = { k: "ref", name: t }; }
      const some: Record<string, Omit<Extract<Peg, { k: "some" }>, "k" | "of">> = {
        "*": { min: 0, max: Infinity }, "+": { min: 1, max: Infinity }, "?": { min: 0, max: 1 },
        ",*": { min: 0, max: Infinity, by: "," }, ",+": { min: 1, max: Infinity, by: "," }, ";*": { min: 0, max: Infinity, by: ";" },
      };
      while (toks[i] in some) e = { k: "some", of: e, ...some[toks[i++]] };
      return e;
    };
    return or();
  }

  /** The furthest place a word fitted, in the last text that was read: about where it went wrong. */
  reached = 0;

  /** Whether `src` is what the rule describes, all of it. */
  accepts(src: string, rule = "Program"): boolean {
    const words = wordsOf(src);
    if (rule === "Program") this.reached = 0;
    if (!words) return false;
    const seen = new Map<string, number>();
    const named = (name: string, i: number, noIn: boolean, asked: boolean): number => {
      const w = words[i];
      if (name === "End") return w.kind === "end" ? i : -1;
      if (name === "ExprBeforeIn") return named("Expr", i, true, asked);
      if (name === "InExpect") return asked ? i : -1;
      if (name === "text") return w.kind === "text" && w.inside!.every((e) => this.accepts(e, "Expr")) ? i + 1 : -1;
      if (["name", "Name", "number", "ref"].includes(name)) return w.kind === name && !RESERVED.has(w.text) ? i + 1 : -1;
      const id = `${name} ${i} ${noIn} ${asked}`;
      const known = seen.get(id);
      if (known !== undefined) return known;
      const end = match(this.rules.get(name)!, i, noIn, asked);
      seen.set(id, end);
      return end;
    };
    /** The place after `p` from `i`, or -1. `noIn`: `in` isn't a comparison here. `asked`: this is what a test asks. */
    const match = (p: Peg, i: number, noIn: boolean, asked: boolean): number => {
      switch (p.k) {
        case "word":
          if (rule === "Program") this.reached = Math.max(this.reached, words[i].at);
          return words[i].text === p.text && words[i].kind !== "text" && !(p.text === "in" && noIn) ? i + 1 : -1;
        case "ref": return named(p.name, i, noIn, asked);
        case "look": return (match(p.of, i, noIn, asked) >= 0) === p.is ? i : -1;
        case "touch": return i > 0 && words[i - 1].end === words[i].at ? match(p.of, i, noIn, asked) : -1;
        case "or": for (const x of p.of) { const end = match(x, i, noIn, asked); if (end >= 0) return end; } return -1;
        case "seq": {
          // inside brackets `in` is a comparison again, and the word after a bracketed value isn't
          const open: boolean[] = [];
          for (const x of p.of) {
            const bracket = x.k === "word" ? x.text : x.k === "touch" && x.of.k === "word" ? x.of.text : "";
            if (/^[)\]}]$/.test(bracket)) noIn = open.pop() ?? noIn;
            // the `in` of a `let` ends its value, whatever it is in itself
            i = x.k === "word" && x.text === "in" && p.of.some((y) => y.k === "ref" && y.name === "ExprBeforeIn") ? match(x, i, false, asked) : match(x, i, noIn, asked);
            if (i < 0) return -1;
            if (x.k === "word" && (x.text === "expect" || x.text === "given")) asked = x.text === "expect";
            if (/^[([{]$/.test(bracket)) { open.push(noIn); noIn = false; }
          }
          return i;
        }
        case "some": {
          let n = 0;
          const seps = () => { if (p.by === ";") while (words[i].text === ";" || words[i].text === ",") i++; };
          for (seps(); n < p.max; n++) {
            const from = n && p.by === "," ? (words[i].text === "," ? i + 1 : -1) : i;
            const end = from < 0 ? -1 : match(p.of, from, noIn, asked);
            if (end < 0 || end === i) break;
            i = end;
            seps();
          }
          if (n < p.min) return -1;
          return p.by === "," && p.min === 0 && n && words[i].text === "," ? i + 1 : i;
        }
      }
    };
    const end = named(rule, 0, false, false);
    return end >= 0 && words[end].kind === "end";
  }
}

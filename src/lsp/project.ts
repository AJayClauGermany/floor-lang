// Questions about a name that take more than one file to answer: everywhere it is used,
// and giving it another name. Like document.ts, nothing here knows the protocol, and
// nothing runs a program.
//
// Which files there are is the editor's to say. Those that import from each other, however
// far apart, are read; the rest are skipped after a look for the words that would matter.

import type { Loc, ReadFile } from "../lang/index.ts";
import { isMarkdown, type FloorSource } from "../tools/literate.ts";
import type { FloorSymbol, SymbolIndex } from "../tools/symbols.ts";
import { FloorDocument, type OpenFile } from "./document.ts";

/** A place in a file; no path for the file that was asked about. */
export interface Use { path?: string; loc: Loc }
export interface FileEdits { path?: string; /** What to replace with the new name, in order. */ places: Loc[] }

/** Why a name can't be changed, for the reader. */
export class CannotRename extends Error {}

export class Project {
  private docs = new Map<string, FloorDocument>();

  /** `files`: full paths, which may include the file asked about. `read` gives their current text. */
  constructor(private files: () => Iterable<string>, private read: ReadFile) {}

  private open: OpenFile = (path) => {
    const text = this.read(path);
    if (typeof text !== "string") return null;
    let doc = this.docs.get(path);
    if (doc?.text !== text) this.docs.set(path, (doc = new FloorDocument(text, path, isMarkdown(path))));
    return doc;
  };

  /** Everywhere the name at an offset is used. */
  references(doc: FloorDocument, offset: number, declaration = true): Use[] {
    const out: Use[] = [];
    for (const { doc: d, source, symbol } of this.same(doc, offset)) {
      const defs = new Set(symbol.defs.map((x) => x.loc.offset));
      for (const loc of symbol.uses) if (inOwnBlock(d.sources[source], loc) && (declaration || !defs.has(loc.offset))) out.push({ path: d === doc ? undefined : d.path, loc });
    }
    return out;
  }

  /** Each program's symbol for the name at an offset, in every file. */
  private same(doc: FloorDocument, offset: number): { doc: FloorDocument; source: number; symbol: FloorSymbol }[] {
    const hit = doc.find(offset);
    if (!hit) return [];
    const { symbol: s, i } = hit;
    const out = [{ doc, source: i, symbol: s }];
    // an `error` block shows the program above it again, with its own text added
    const beside = (d: FloorDocument, j: number, id: string) => {
      const starts = new Set(d.sources[j].parts.map((p) => p.start));
      d.sources.forEach((other, k) => {
        const there = k !== j && other.parts.some((p) => starts.has(p.start)) ? d.index(k).symbols.get(id) : undefined;
        if (there) out.push({ doc: d, source: k, symbol: there });
      });
    };
    if (s.id.includes("#")) return out;
    if (s.kind === "message" || s.kind === "effect") {
      // any class can handle a message of this name, so it is one name among files that go together
      for (const d of this.together(doc)) d.sources.forEach((src, j) => {
        const there = (d !== doc || j !== i) && src.kind === "program" && (d !== doc || !d.markdown) ? d.index(j).symbols.get(s.id) : undefined;
        if (there) out.push({ doc: d, source: j, symbol: there });
      });
      beside(doc, i, s.id);
      return out;
    }
    const origins = doc.origins(s, i, this.opener(doc));
    const key = (d: FloorDocument, j: number, x: FloorSymbol) => `${d.path ?? ""} ${j} ${x.id}`;
    const wanted = new Set(origins.map((o) => key(o.doc, o.source, o.symbol)));
    if (!wanted.size) { beside(doc, i, s.id); return out; }
    const words = new Set(origins.map((o) => o.symbol.name));
    const seen = new Set([key(doc, i, s)]);
    const open = this.opener(doc);
    const paths = new Set([...origins.map((o) => o.doc.path), doc.path, ...this.files()].filter((p) => p !== undefined));
    for (const p of paths) {
      const d = open(p);
      if (!d || ![...words].some((w) => d.text.includes(w))) continue;
      d.sources.forEach((src, j) => {
        if (src.kind === "sketch") return;
        for (const x of d.index(j).symbols.values()) {
          if (x.id.includes("#") || !words.has(x.from?.name ?? x.name) || seen.has(key(d, j, x))) continue;
          if (!d.origins(x, j, open).some((o) => wanted.has(key(o.doc, o.source, o.symbol)))) continue;
          seen.add(key(d, j, x));
          out.push({ doc: d, source: j, symbol: x });
        }
      });
    }
    if (doc.markdown) beside(doc, i, s.id);
    return out;
  }

  /** Files as they are, but the one asked about as it was given. */
  private opener(doc: FloorDocument): OpenFile { return (path) => (path === doc.path ? doc : this.open(path)); }

  /** This file, and every file that imports from it or that it imports from, and so on. */
  private together(doc: FloorDocument): FloorDocument[] {
    if (doc.path === undefined) return [doc];
    const open = this.opener(doc);
    const links = new Map<string, Set<string>>();
    const link = (a: string, b: string) => { for (const [x, y] of [[a, b], [b, a]]) { let l = links.get(x); if (!l) links.set(x, (l = new Set())); l.add(y); } };
    for (const p of new Set([doc.path, ...this.files()])) {
      const d = open(p);
      if (d?.text.includes(".floor")) for (const to of d.importsFrom()) link(p, to);
    }
    const found = new Set([doc.path]);
    for (const p of found) for (const q of links.get(p) ?? []) found.add(q);
    return [...found].flatMap((p) => open(p) ?? []);
  }

  // ---- renaming ----

  /** The name at an offset, if it can be given another. */
  renames(doc: FloorDocument, offset: number): Loc {
    const hit = doc.find(offset);
    if (!hit) throw new CannotRename("There is no name here that can be changed. (Fields of records can't be yet.)");
    const { symbol: s, loc, i } = hit;
    if (s.kind === "library" || s.from?.lib) throw new CannotRename(`'${s.name}' comes from a library. To use another name here, write 'as' after it in the import.`);
    if (s.kind === "file") throw new CannotRename("This is the path of a file");
    if (s.kind === "scene" || s.kind === "test") throw new CannotRename("Only names can be renamed, not text in quotes");
    if (s.kind === "effect") throw new CannotRename(`The host handles '${s.name}' by its name, so it can't be changed here alone`);
    if (s.id === "sender") throw new CannotRename("'sender' is the language's own name for whoever sent the message");
    if (s.id.startsWith("?")) throw new CannotRename(`'${s.name}' isn't defined`);
    if (!s.id.includes("#") && !doc.origins(s, i, this.opener(doc)).length) throw new CannotRename(`'${s.name}' isn't defined in this project`);
    return doc.text[loc.offset] === "@" ? { ...loc, offset: loc.offset + 1, col: loc.col + 1 } : loc;
  }

  /** What to change to give the name at an offset another, so that everything still means what it did. */
  rename(doc: FloorDocument, offset: number, to: string): FileEdits[] {
    const at = this.renames(doc, offset);
    const hit = doc.find(offset)!;
    const from = doc.text.slice(at.offset, at.end);
    if (hit.symbol.kind === "actor") to = to.replace(/^@/, "");
    if (to === from) return [];
    const lower = /^[a-z_]\w*$/, upper = /^[A-Z]\w*$/;
    const like = upper.test(from) ? upper : lower;
    if (!like.test(to)) throw new CannotRename(`'${to}' can't replace '${from}': it has to be one word that starts with ${like === upper ? "a capital" : "a small letter"}`);
    // `use points as worth`: worth is this file's own name for it
    const own = hit.symbol.from && hit.symbol.name === from && hit.symbol.from.name !== from;
    const places = new Map<FloorDocument, Map<number, Loc>>();
    for (const { doc: d, symbol } of own ? [{ doc, symbol: hit.symbol }] : this.same(doc, offset)) {
      for (const loc of symbol.uses) {
        const start = d.text[loc.offset] === "@" ? loc.offset + 1 : loc.offset;
        if (d.text.slice(start, loc.end) !== from) continue; // where it goes by its name in another file
        let l = places.get(d);
        if (!l) places.set(d, (l = new Map()));
        l.set(start, { ...loc, offset: start, col: loc.col + start - loc.offset });
      }
    }
    this.dotted(hit.symbol, from, doc, places.keys());
    const out: FileEdits[] = [];
    for (const [d, l] of places) {
      const sorted = [...l.values()].sort((a, b) => a.offset - b.offset);
      this.verify(d, sorted, from, to);
      out.push({ path: d === doc ? undefined : d.path, places: sorted });
    }
    if (hit.symbol.kind === "constructor") this.clash(doc, hit.symbol, hit.i, to);
    return out;
  }

  /** `c.mood` reads a field of whatever c is, which only the checker knows. */
  private dotted(s: FloorSymbol, name: string, doc: FloorDocument, changed: Iterable<FloorDocument>) {
    const declares = s.kind === "field" || (s.kind === "parameter" && s.uses.length === 1);
    if (!declares) return;
    for (const d of new Set([doc, ...changed, ...(s.kind === "field" ? this.together(doc) : [])])) {
      const hit = new RegExp(`((?<![\\w@.])[a-z_@]\\w*|[)\\]])\\.${name}(?!\\w)(?!\\s*\\()`).exec(d.text);
      if (hit) throw new CannotRename(`'${hit[0]}' may read this field, on line ${d.text.slice(0, hit.index).split("\n").length}${d === doc ? "" : ` of ${d.path}`}. Fields that are read with a dot can't be renamed yet.`);
    }
  }

  /** Constructors come along with their type, so another of the new name would clash in a file that says neither. */
  private clash(doc: FloorDocument, s: FloorSymbol, i: number, to: string) {
    const [origin] = doc.origins(s, i, this.opener(doc));
    for (const d of this.together(origin.doc)) {
      if (!d.importsFrom().includes(origin.doc.path ?? "")) continue;
      d.sources.forEach((_, j) => { if (d.index(j).symbols.get(to)?.defs.length) throw new CannotRename(`'${to}' is already a name in ${d.path}`); });
    }
  }

  /** Every name has to mean the same afterwards: the same ones written alike, in every program of the file. */
  private verify(d: FloorDocument, places: Loc[], from: string, to: string) {
    let text = "", at = 0;
    for (const p of places) { text += d.text.slice(at, p.offset) + to; at = p.end; }
    text += d.text.slice(at);
    const next = new FloorDocument(text, d.path, d.markdown);
    const where = d.path === undefined ? "here" : `in ${d.path.split("/").pop()}`;
    d.sources.forEach((s, j) => {
      const s2 = next.sources[j];
      if (s.kind !== "program" || !s2) return;
      const errors = next.parsed(j).errors;
      if (errors.length > d.parsed(j).errors.length) throw new CannotRename(`'${to}' can't be a name ${where}: ${errors[0].message}`);
      if (shape(d.index(j)) !== shape(next.index(j))) throw new CannotRename(`'${to}' already means something ${where}, so '${from}' can't be called that`);
    });
  }
}

/** In a page, an `error` block's program repeats the blocks above it, which report their own names. */
const inOwnBlock = (s: FloorSource, loc: Loc) => s.kind !== "error" || loc.offset >= s.parts[s.parts.length - 1].start;

/** Which of a program's names are the same one, by their order in the text. */
function shape(ix: SymbolIndex): string {
  const uses = [...ix.symbols.values()].flatMap((s, n) => s.uses.map((l) => ({ at: l.offset, n, kind: s.kind }))).sort((a, b) => a.at - b.at || (a.kind < b.kind ? -1 : 1));
  const order = new Map<number, number>();
  return uses.map(({ n, kind }) => { if (!order.has(n)) order.set(n, order.size); return `${order.get(n)}${kind}`; }).join(" ");
}

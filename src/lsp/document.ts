// What an editor can ask about an open file, answered from its text alone. Nothing here
// runs the program or knows the protocol: places are offsets, and results plain data.
// The checker's findings (tools/check.ts) are passed in where they add something.

import { BUILTIN_NAMES, JS_ENV, PRELUDE, RELATIONS_LIBRARY, resolvePath, STD, stdNames, type Loc, type ReadFile, type SourceToken } from "../lang/index.ts";
import type { Fact } from "../tools/check.ts";
import { sourcesIn, type FloorSource } from "../tools/literate.ts";
import { declarationsIn, parseAll, type Parsed } from "../tools/parse.ts";
import { indexProgram, isLibraryRelation, libraryOf, type FloorSymbol, type OutlineItem, type Place, type SymbolIndex, type SymbolKind } from "../tools/symbols.ts";

export interface Hover { /** Floor code */ code?: string; /** Markdown */ text: string[]; loc: Loc }
export interface Target { /** Absent for this file. */ path?: string; place: Place }
export interface Suggestion { name: string; kind: SymbolKind | "keyword"; detail?: string; doc?: string }
export interface Coloured { loc: Loc; kind: SymbolKind | SourceToken["kind"]; defines?: true; library?: true }

const KIND_NAMES: Partial<Record<SymbolKind, string>> = { class: "actor class", field: "actor state", effect: "effect for the host", constructor: "constructor" };

/** Names are the program's, so one can be `constructor`, which every object has. */
const factFor = (facts: Record<string, Fact> | undefined, id: string) => (facts && Object.hasOwn(facts, id) ? facts[id] : undefined);

/** Another file, by its full path. */
export type OpenFile = (path: string) => FloorDocument | null;

export class FloorDocument {
  readonly sources: FloorSource[];
  private parses: (Parsed | undefined)[] = [];
  private indexes: (SymbolIndex | undefined)[] = [];

  constructor(readonly text: string, readonly path: string | undefined, readonly markdown: boolean) {
    this.sources = sourcesIn(text, markdown).sources;
  }

  /** Program `i` as far as it can be read, and what can't be. */
  parsed(i: number): Parsed { return (this.parses[i] ??= parseAll(this.sources[i].text, this.sources[i].syntax)); }

  index(i: number): SymbolIndex {
    return (this.indexes[i] ??= indexProgram(this.parsed(i).ast, this.sources[i].text, this.sources[i].syntax));
  }

  /** The program an offset is in. In a page, blocks of one program are in only one, unless one is an error on purpose. */
  sourceAt(offset: number): number {
    return this.sources.findIndex((s) => s.parts.some((p, i) => offset >= p.start && offset <= p.end && (s.kind !== "error" || i === s.parts.length - 1)));
  }

  /** The name at an offset, and the program it is in. */
  find(offset: number) {
    const i = this.sourceAt(offset);
    const hit = i < 0 ? undefined : this.index(i).at(offset);
    return hit && { ...hit, i };
  }

  /** Whether the file imports from any other file. */
  get imports(): boolean {
    return this.sources.some((_, i) => [...this.index(i).symbols.values()].some((s) => s.kind === "file"));
  }

  /** Where the name at an offset gets its meaning, following imports. */
  definition(offset: number, read: ReadFile): Target[] {
    const hit = this.find(offset);
    return hit ? this.targets(hit.symbol, hit.i, read) : [];
  }

  private targets(s: FloorSymbol, i: number, read: ReadFile): Target[] {
    const open: OpenFile = (path) => { const text = read(path); return typeof text === "string" ? new FloorDocument(text, path, false) : null; };
    if (s.kind === "file") {
      const start: Loc = { line: 1, col: 1, offset: 0, end: 0 }, path = resolvePath(s.from!.path, this.path);
      return open(path) ? [{ path, place: { loc: start, whole: start } }] : [];
    }
    return this.origins(s, i, open).flatMap(({ doc, symbol }) => symbol.defs.map((place) => ({ path: doc === this ? undefined : doc.path, place })));
  }

  /** The symbols a symbol of program `i` stands for, in the files that define them: itself, unless it is imported. */
  origins(s: FloorSymbol, i: number, open: OpenFile, seen = new Set<string>()): { doc: FloorDocument; source: number; symbol: FloorSymbol }[] {
    if (s.defs.length && !s.from) return [{ doc: this, source: i, symbol: s }];
    const imports = (path: string) => {
      const at = resolvePath(path, this.path);
      const key = `${at} ${s.from?.name ?? s.name}`;
      if (seen.has(key)) return null; // files that import from each other
      seen.add(key);
      return open(at);
    };
    if (s.from && !s.from.lib) {
      const doc = s.kind === "file" ? null : imports(s.from.path);
      const there = doc?.index(0).symbols.get(s.from.name);
      return doc && there ? doc.origins(there, 0, open, seen) : [];
    }
    if (s.from || (s.kind !== "constructor" && s.kind !== "field" && s.kind !== "message")) return [];
    // constructors, state and messages come along with an imported type or class
    for (const x of this.index(i).symbols.values()) {
      if (!x.from || x.from.lib || x.kind === "file" || !/^[A-Z]/.test(x.name)) continue;
      const doc = imports(x.from.path);
      const id = s.kind === "field" ? s.id.replace(`${x.name}.`, `${x.from.name}.`) : s.id;
      const there = doc?.index(0).symbols.get(id);
      if (doc && there?.defs.length) return [{ doc, source: 0, symbol: there }];
    }
    return [];
  }

  /** The files a program of this file imports from. */
  importsFrom(): string[] {
    return this.sources.flatMap((_, i) => [...this.index(i).symbols.values()].flatMap((s) => (s.kind === "file" ? [resolvePath(s.from!.path, this.path)] : [])));
  }

  references(offset: number, declaration = true): Loc[] {
    const hit = this.find(offset);
    if (!hit) return [];
    const defs = new Set(hit.symbol.defs.map((d) => d.loc.offset));
    return hit.symbol.uses.filter((l) => declaration || !defs.has(l.offset));
  }

  hover(offset: number, read: ReadFile, facts: Record<string, Fact>[] = []): Hover | null {
    const hit = this.find(offset);
    if (!hit) return null;
    const { symbol: s, loc, i } = hit;
    if (s.kind === "variable" || s.kind === "parameter") return null;
    const fact = factFor(facts[i], s.id);
    const text: string[] = [];
    const target = this.targets(s, i, read)[0];
    let code: string | undefined;
    if (target) {
      const src = target.path === undefined ? this.text : read(target.path);
      if (typeof src === "string" && s.kind !== "file") code = heading(src, target.place, s.kind);
      if (target.path !== undefined) text.push(`From \`${target.path.split("/").pop()}\``);
      if (target.place.doc) text.push(target.place.doc);
    } else {
      const lib = s.kind === "library" ? undefined : s.from?.lib ? s.from.path : libraryOf(s.name);
      const name = s.from?.name || s.name;
      if (s.kind === "library") text.push(`Library with ${Object.hasOwn(STD, s.name) ? stdNames(s.name).map((n) => `\`${n}\``).join(", ") : "nothing: there is none by this name"}`);
      else if (lib) { code = libraryCode(lib, name); text.push(`From the library \`${lib}\``); }
      else if (PRELUDE.includes(name)) text.push(`\`${name}\` is in the prelude, which every program has`);
      else text.push(`${KIND_NAMES[s.kind] ?? s.kind} \`${s.name}\``);
    }
    if (fact?.type) text.push(s.kind === "function" ? `Gives \`${fact.type}\`` : s.kind === "field" ? `Holds \`${fact.type}\`` : `\`${fact.type}\``);
    if (fact?.effects?.length) text.push(`Effects: ${fact.effects.join(", ")}`);
    return { code, text, loc };
  }

  outline(): OutlineItem[] {
    return this.sources.flatMap((s, i) => (s.kind === "program" ? this.index(i).outline : [])).sort((a, b) => a.whole.offset - b.whole.offset);
  }

  complete(offset: number, facts: Record<string, Fact>[] = []): Suggestion[] {
    const i = this.sourceAt(offset);
    if (i < 0) return [];
    const s = this.sources[i], ix = this.index(i);
    const out = new Map<string, Suggestion>();
    const add = (x: Suggestion) => { if (x.name && !out.has(x.name)) out.set(x.name, x); };
    const own = [...ix.symbols.values()].filter((x) => x.defs.length || x.from);
    const suggest = (x: FloorSymbol): Suggestion => ({ name: x.name, kind: x.kind, detail: factFor(facts[i], x.id)?.type, doc: x.defs[0]?.doc });
    const before = /(@|\b([A-Z]\w*)\.|\.|)(\w*)$/.exec(s.text.slice(Math.max(0, offset - 200), offset))!;
    if (before[1] === "@") {
      own.filter((x) => x.kind === "actor").forEach((x) => add(suggest(x)));
      return [...out.values()];
    }
    if (before[2]) {
      own.filter((x) => x.kind === "field" && x.id.startsWith(`${before[2]}.`)).forEach((x) => add(suggest(x)));
      return [...out.values()];
    }
    // what is being typed may not parse, so names near it come from its words
    const here = declarationsIn(s.text).filter((c) => c.start <= offset).pop();
    if (here) {
      for (const t of ix.tokens) {
        if (t.kind !== "name" || t.contextual || t.loc.offset < here.start || t.loc.offset >= here.end || t.loc.end === offset) continue;
        const known = ix.symbols.get(t.text);
        add(known ? suggest(known) : { name: t.text, kind: "variable" });
      }
    }
    own.filter((x) => !x.id.includes("#") && !["actor", "field", "scene", "file", "library"].includes(x.kind)).forEach((x) => add(suggest(x)));
    for (const n of PRELUDE) add({ name: n, kind: "function", detail: "prelude" });
    for (const lib of JS_ENV) for (const n of stdNames(lib)) add({ name: n, kind: isLibraryRelation(n) ? "relation" : "function", detail: lib });
    if (before[1] !== ".") {
      const words = s.syntax.options.lisp ? [] : [...Object.values(s.syntax.options.words)];
      for (const w of words) if (w && !w.includes(" ")) add({ name: w, kind: "keyword" });
    }
    return [...out.values()];
  }

  /** Every word, by what it means where that is known, and by how it looks otherwise. */
  colours(): Coloured[] {
    const out: Coloured[] = [];
    this.sources.forEach((s, i) => {
      const ix = this.index(i);
      const parts = s.kind === "error" ? s.parts.slice(-1) : s.parts; // the parts above are another program's too
      for (const t of ix.tokens) {
        if (!parts.some((p) => t.loc.offset >= p.start && t.loc.offset < p.end)) continue;
        const hit = t.kind === "comment" || t.kind === "operator" || t.kind === "number" ? undefined : ix.at(t.loc.offset);
        if (hit && hit.loc.offset === t.loc.offset && t.kind !== "string") {
          out.push({
            loc: t.loc, kind: hit.symbol.kind,
            ...(hit.symbol.defs.some((d) => d.loc.offset === t.loc.offset) ? { defines: true as const } : {}),
            ...(!hit.symbol.defs.length && !hit.symbol.from && BUILTIN_NAMES.includes(hit.symbol.name) ? { library: true as const } : {}),
          });
        } else out.push({ loc: t.loc, kind: t.contextual ? "keyword" : t.kind });
      }
    });
    return out.sort((a, b) => a.loc.offset - b.loc.offset);
  }
}

/** A definition as its file writes it: its first lines, or all of a short one. */
function heading(src: string, { loc, whole }: Place, kind: SymbolKind): string {
  const lines = src.slice(kind === "constructor" ? loc.offset : whole.offset, Math.max(whole.end, loc.end)).split("\n");
  return lines.length <= 6 ? lines.join("\n") : `${lines[0]}\n…`;
}

function libraryCode(lib: string, name: string): string | undefined {
  const src = lib === "unstable_relations" ? RELATIONS_LIBRARY : STD[lib]?.source;
  if (src === undefined) return undefined;
  const lines = src.split("\n").filter((l) => new RegExp(`^(pub )?(relation|fn|rule|type) ${name}\\b`).test(l));
  return lines.join("\n") || undefined;
}

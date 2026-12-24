// What every name in a program means, and where: the index behind go to definition,
// references, hover, completion, the outline and colours by meaning.
//
// It is built from the semantic model, so it is the same whichever syntax a program is
// written in. The model says that a declaration has a name and roughly where it is; the
// exact place is the next token with that text (syntax/tokens.ts). Nothing here knows
// what a declaration looks like.
//
// It needs only a parsed program, not one that passes the checker, and never runs any of it.

import { BUILTIN_NAMES, stdNames, STD, type Atom, type BodyItem, type Decl, type Expr, type Given, type Handler, type Loc, type Program, type SourceToken, type Stmt, type Syntax, type TestItem, type TestQuery, type Trivia, type TypeExpr } from "../lang/index.ts";
import { declaredParams, relationParams, relationRefs } from "../lang/semantics/generics.ts";
import { EVENT_NAMES } from "../lang/semantics/events.ts";
import { isPattern, patVars } from "../lang/semantics/interp.ts";

export type SymbolKind =
  | "function" | "relation" | "type" | "constructor" | "interface" | "class" | "actor"
  | "field" | "message" | "effect" | "scene" | "test" | "parameter" | "variable" | "file" | "library";

export interface Place {
  /** The name itself. */
  loc: Loc;
  /** All of what it names. */
  whole: Loc;
  /** The comment right above it. */
  doc?: string;
}

export interface FloorSymbol {
  /** Unique in the program: `knows`, `@ana`, `Character.mood`, `<-go`, `!print`; `x#3` for a local name. */
  id: string;
  name: string;
  kind: SymbolKind;
  /** Where it gets its meaning. A relation can have many facts and rules, and a message many handlers. */
  defs: Place[];
  /** Everywhere it is written, definitions included, in order. */
  uses: Loc[];
  /** Where it comes from, if this file imports it. */
  from?: { path: string; lib: boolean; name: string };
}

/** An entry of the outline. */
export interface OutlineItem { name: string; kind: SymbolKind; loc: Loc; whole: Loc; children: OutlineItem[] }

export interface SymbolIndex {
  symbols: Map<string, FloorSymbol>;
  tokens: SourceToken[];
  outline: OutlineItem[];
  /** The symbol written at an offset, or right before it. */
  at(offset: number): { symbol: FloorSymbol; loc: Loc } | undefined;
}

/** The names functions and relations of the libraries have, and the library each is in. */
const LIBRARY = new Map(Object.keys(STD).flatMap((lib) => stdNames(lib).map((n) => [n, lib] as const)));
const LIBRARY_RELATIONS = new Set(stdNames("unstable_relations"));

/** The library a name is in; undefined for a name in the prelude or in none. */
export const libraryOf = (name: string): string | undefined => LIBRARY.get(name);
export const isLibraryRelation = (name: string) => LIBRARY_RELATIONS.has(name);

class Scope {
  readonly names = new Map<string, string>();
  constructor(readonly parent?: Scope, /** A query, which can bind any name it uses. */ readonly query = false) {}
  find(name: string): string | undefined { return this.names.get(name) ?? this.parent?.find(name); }
  nearestQuery(): Scope | undefined { return this.query ? this : this.parent?.nearestQuery(); }
}

const isUpper = (n: string) => /^[A-Z]/.test(n);

export function indexProgram(ast: Program, text: string, syntax: Syntax): SymbolIndex {
  const toks = syntax.tokens(text);
  const byText = new Map<string, SourceToken[]>();
  for (const t of toks) {
    if (t.kind === "comment" || t.kind === "operator" || t.kind === "number") continue;
    const k = t.kind === "ref" ? `@${t.text}` : t.text;
    const l = byText.get(k);
    if (l) l.push(t); else byText.set(k, [t]);
  }
  /** The first token that is `name`, inside `within` and not before `from`. */
  const find = (name: string, within: Loc, from = within.offset): Loc | undefined => {
    const all = byText.get(name) ?? [];
    let lo = 0, hi = all.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].loc.offset < from) lo = mid + 1; else hi = mid; }
    const t = all[lo];
    return t && t.loc.end <= Math.max(within.end, within.offset + name.length) ? t.loc : undefined;
  };

  const symbols = new Map<string, FloorSymbol>();
  const outline: OutlineItem[] = [];
  let locals = 0;

  const symbol = (id: string, name: string, kind: SymbolKind): FloorSymbol => {
    let s = symbols.get(id);
    if (!s) symbols.set(id, (s = { id, name, kind, defs: [], uses: [] }));
    return s;
  };
  const use = (id: string, name: string, kind: SymbolKind, loc: Loc | undefined) => {
    const s = symbol(id, name, kind);
    // `{ n }` is a field and a variable in one word: once is enough
    if (loc && s.uses.at(-1)?.offset !== loc.offset) s.uses.push(loc);
    return s;
  };
  const define = (id: string, name: string, kind: SymbolKind, loc: Loc | undefined, whole: Loc, c?: Trivia) => {
    const s = use(id, name, kind, loc);
    s.kind = kind;
    if (loc) { const doc = docOf(c); s.defs.push({ loc, whole, ...(doc ? { doc } : {}) }); }
    return s;
  };
  const local = (scope: Scope, name: string, loc: Loc | undefined, kind: SymbolKind = "variable") => {
    if (name === "_" || name.startsWith("%")) return;
    const id = `${name}#${++locals}`;
    scope.names.set(name, id);
    if (loc) define(id, name, kind, loc, loc);
  };

  // ---- what the file defines at the top ----
  const globals = new Map<string, SymbolKind>();
  const claim = (name: string, kind: SymbolKind) => { if (!name.includes(".") && (!globals.has(name) || kind !== "relation")) globals.set(name, kind); };
  for (const d of ast.decls) {
    switch (d.k) {
      case "fn": claim(d.name, "function"); break;
      case "rel": case "alias": claim(d.name, "relation"); break;
      case "rule": claim(d.head.rel, "relation"); break;
      case "fact": for (const a of d.atoms) claim(a.rel, "relation"); break;
      case "type": for (const c of d.ctors) claim(c.name, "constructor"); claim(d.name, "type"); break;
      case "typealias": claim(d.name, "type"); break;
      case "interface": claim(d.name, "interface"); break;
      case "actor": claim(d.name, "class"); break;
      case "import": for (const i of d.items) if (!globals.has(i.as ?? i.name)) {
        const k: SymbolKind = isUpper(i.name) ? "type" : LIBRARY_RELATIONS.has(i.name) && d.lib ? "relation" : "function";
        globals.set(i.as ?? i.name, k);
      } break;
    }
    const own = new Set(d.k === "actor" ? d.tables?.map((t) => t.name) : []);
    walk(d, (o) => { if (o.k === "insert" || o.k === "retract") { const n = (o.atom as Atom).rel; if (!globals.has(n) && !own.has(n)) claim(n, "relation"); } });
  }
  const rules = ast.decls.filter((d): d is Extract<Decl, { k: "rule" }> => d.k === "rule");
  const { params: relational } = relationParams(rules, declaredParams(ast.decls));
  const events = EVENT_NAMES.filter((n) => !globals.has(n));
  const known = new Set(["now", ...events, ...globals.keys()]);
  const isFn = (n: string) => (globals.has(n) ? globals.get(n) === "function" : BUILTIN_NAMES.includes(n));
  /** Expressions that name a relation rather than a value: what a definition over relations is given. */
  let relNames: ReadonlySet<Expr> = new Set();

  /** Relations that are used as such, wherever an import doesn't say whether it brings one or a function. */
  const asRelation = (name: string) => { const s = symbols.get(name); if (s?.from && !s.from.lib) s.kind = "relation"; };

  const lower = (name: string, loc: Loc | undefined, kind?: SymbolKind) => {
    use(name, name, globals.get(name) ?? kind ?? (LIBRARY_RELATIONS.has(name) ? "relation" : "function"), loc);
    if (kind === "relation") asRelation(name);
  };
  const upper = (name: string, loc: Loc | undefined, kind: SymbolKind = "type") => { use(name, name, globals.get(name) ?? kind, loc); };

  // ---- expressions ----
  const varAt = (e: Extract<Expr, { k: "var" }>, scope: Scope, within?: Loc, from?: number) => {
    // what a notation leaves out has the place of its declaration instead of its own
    const loc = find(e.name, e.loc) ?? (within && find(e.name, within, from));
    const id = relNames.has(e) && globals.has(e.name) && !scope.names.has(e.name) ? undefined : scope.find(e.name);
    if (id) {
      const s = symbols.get(id);
      if (s) { if (loc) s.uses.push(loc); } else if (loc) define(id, e.name, "variable", loc, loc);
      return;
    }
    if (relNames.has(e)) { lower(e.name, loc, "relation"); return; }
    if (globals.has(e.name) || BUILTIN_NAMES.includes(e.name) || e.name.startsWith("%")) { if (!e.name.startsWith("%")) lower(e.name, loc); return; }
    const q = scope.nearestQuery();
    if (q) local(q, e.name, loc);
    else if (loc) use(`?${e.name}`, e.name, "variable", loc); // not defined anywhere
  };
  const bindPattern = (p: Expr, scope: Scope, kind: SymbolKind = "variable") => {
    switch (p.k) {
      case "var": local(scope, p.name, find(p.name, p.loc), kind); break;
      case "ctor": upper(p.name, find(p.name, p.loc), "constructor"); p.args.forEach((a) => bindPattern(a, scope, kind)); break;
      case "list": p.items.forEach((a) => bindPattern(a, scope, kind)); if (p.rest) bindPattern(p.rest, scope, kind); break;
      // every alternative binds the same names: one of each, wherever it is written
      case "alt":
        p.alts.forEach((a, i) => {
          if (!i) { bindPattern(a, scope, kind); return; }
          const again = new Scope(scope);
          bindPattern(a, again, kind);
          for (const [n, id] of again.names) {
            const s = symbols.get(id), first = symbols.get(scope.names.get(n) ?? "");
            if (s && first) { first.uses.push(...s.uses); symbols.delete(id); }
          }
        });
        break;
      default: expr(p, scope);
    }
  };
  const ownField = (cls: string, name: string, node: Loc) => {
    const c = find(cls, node);
    upper(cls, c, "class");
    use(`${cls}.${name}`, name, "field", find(name, node, c?.end));
  };
  const relation = (name: string, scope: Scope, node: Loc, from?: number): Loc | undefined => {
    if (name.includes(".")) { const [cls, field] = name.split("."); ownField(cls, field, node); return; }
    const loc = find(name, node, from);
    if (isUpper(name)) upper(name, loc);
    else {
      const id = scope.find(name); // a relation this definition is given, or a table of this actor
      if (id && (id.includes(".") || !globals.has(name))) { const s = symbols.get(id); if (s) { if (loc) s.uses.push(loc); } else if (loc) define(id, name, "parameter", loc, loc); }
      else if (name !== "now" && !events.includes(name)) lower(name, loc, isFn(name) ? undefined : "relation");
    }
    return loc;
  };
  const atom = (a: Atom, scope: Scope) => {
    const loc = relation(a.rel, scope, a.loc, a.dot && a.args[0] ? a.args[0].loc.end : undefined);
    let from = loc?.end;
    for (const x of a.args) {
      if (event(a.rel, x, a.args, scope)) continue;
      if (x.k === "var") varAt(x, scope, a.loc, from); else expr(x, scope);
      if (x.k === "var" && from !== undefined) from = find(x.name, a.loc, from)?.end ?? from;
    }
  };

  /** `received(@ben, learn(_))`: its last argument names a message or an effect, not a function. */
  const event = (rel: string, x: Expr, args: Expr[], scope: Scope): boolean => {
    if (!events.includes(rel) || x !== args.at(-1) || x.k !== "call" || x.fn.k !== "var") return false;
    const name = x.fn.name, loc = find(name, x.fn.loc) ?? find(name, x.loc);
    if (rel === "received") use(`<-${name}`, name, "message", loc); else use(`!${name}`, name, "effect", loc);
    x.args.forEach((y) => expr(y, scope));
    return true;
  };

  function expr(e: Expr, scope: Scope): void {
    const go = (x: Expr) => expr(x, scope);
    switch (e.k) {
      case "var": varAt(e, scope); break;
      case "ref": use(`@${e.name}`, e.name, "actor", find(`@${e.name}`, e.loc)); break;
      case "str": e.parts.forEach((p) => { if (typeof p !== "string") go(p); }); break;
      case "ctor": upper(e.name, find(e.name, e.loc), "constructor"); e.args.forEach(go); break;
      case "list": e.items.forEach(go); if (e.rest) go(e.rest); break;
      case "record": if (e.spread) go(e.spread); e.fields.forEach((f) => go(f.value)); break;
      case "field": go(e.obj); break;
      case "call": {
        const rel = e.fn.k === "var" ? e.fn.name : "";
        if (!events.includes(rel)) go(e.fn);
        for (const a of e.args) if (!event(rel, a, e.args, scope)) go(a);
        break;
      }
      case "qcall": ownField(e.cls, e.name, e.loc); e.args.forEach(go); break;
      case "unary": go(e.e); break;
      case "binary": go(e.l); go(e.r); break;
      case "if": go(e.cond); go(e.t); go(e.e); break;
      case "let": {
        go(e.value);
        const inner = new Scope(scope);
        bindPattern(e.pat, inner);
        expr(e.body, inner);
        break;
      }
      case "match":
        go(e.e);
        for (const a of e.arms) {
          const inner = new Scope(scope);
          bindPattern(a.pat, inner);
          if (a.guard) expr(a.guard, inner);
          expr(a.body, inner);
        }
        break;
      case "lambda": {
        const inner = new Scope(scope);
        if (e.pats) e.pats.forEach((p) => bindPattern(p, inner, "parameter"));
        else names(e.params, e.loc, e.loc.offset, inner);
        expr(e.body, inner);
        break;
      }
      case "comp": { const inner = query(e.body, scope); expr(e.head, inner); break; }
      case "lookup": relation(e.rel, scope, e.loc); e.keys.forEach(go); break;
      case "alt": e.alts.forEach(go); break;
    }
  }

  // ---- queries ----
  /** What a query's names can't stand for, as they mean something in the file: its constants and functions, and those it imports from other files. */
  const fixed = new Set(ast.decls.flatMap((d) => (d.k === "fn" ? [d.name] : d.k === "import" && !d.lib ? d.items.map((i) => i.as ?? i.name) : [])));
  /** Names a query binds. They are its own even if a function of the library's has the same one. */
  const bound = (body: readonly TestQuery[], out = new Set<string>()): Set<string> => {
    const pats = (args: Expr[]) => args.forEach((a) => { if (isPattern(a) && !relNames.has(a)) patVars(a, out); });
    for (const it of body) {
      if (it.k === "atom") {
        if (!isFn(it.atom.rel)) pats(it.atom.args);
      } else if (it.k === "bind" || it.k === "in") {
        if (isPattern(it.pat)) patVars(it.pat, out);
        else if (it.k === "bind" && isPattern(it.e)) patVars(it.e, out);
      } else if (it.k === "given") {
        bound(it.items, out);
      } else if (it.k === "at") {
        bound(it.items, out);
        if (it.tick.k === "var" && !relNames.has(it.tick)) out.add(it.tick.name);
      }
    }
    return out;
  };
  const items = (body: readonly TestQuery[], scope: Scope) => {
    for (const it of body) {
      switch (it.k) {
        case "atom": atom(it.atom, scope); break;
        case "at": items(it.items, scope); expr(it.tick, scope); break;
        case "given": items(it.items, scope); testItems(it.setup, scope); break;
        case "not": atom(it.atom, scope); break;
        case "bind": case "in": expr(it.pat, scope); expr(it.e, scope); break;
        case "guard": expr(it.e, scope); break;
        case "forall": { const inner = open([...it.cond, ...it.then], scope); items(it.cond, inner); items(it.then, inner); break; }
      }
    }
  };
  const open = (body: readonly TestQuery[], parent: Scope | undefined, more: Iterable<string> = []): Scope => {
    const scope = new Scope(parent, true);
    for (const n of [...[...bound(body)].filter((n) => !fixed.has(n)), ...more]) if (!parent?.find(n) && n !== "_") scope.names.set(n, `${n}#${++locals}`);
    return scope;
  };
  function query(body: readonly TestQuery[], parent?: Scope): Scope {
    const scope = open(body, parent);
    items(body, scope);
    return scope;
  }

  // ---- parameters and types ----
  /** Names the model has without a place, in the order they are written. */
  function names(list: readonly string[], within: Loc, from: number, scope: Scope, types?: readonly (TypeExpr | null)[]): number {
    list.forEach((n, i) => {
      const loc = n === "_" ? undefined : find(n, within, from);
      if (n !== "_") local(scope, n, loc, "parameter");
      const t = types?.[i];
      if (t) type(t);
      from = t?.loc.end ?? loc?.end ?? from;
    });
    return from;
  }
  /** `params`: the types that a second name takes, as in `type Load(T) is Result(T, Fault)`. */
  function type(t: TypeExpr, params?: Scope): void {
    const go = (x: TypeExpr) => type(x, params);
    switch (t.k) {
      case "tname": {
        const at = find(t.name, t.loc), id = params?.find(t.name);
        if (id) use(id, t.name, "parameter", at); else upper(t.name, at);
        t.args.forEach(go);
        break;
      }
      case "tlist": go(t.elem); break;
      case "tfixed": t.items.forEach(go); break;
      case "trec": t.fields.forEach((f) => go(f.ty)); break;
      case "tunion": t.alts.forEach(go); break;
    }
  }
  const clause = (d: Pick<Handler, "params" | "pats" | "types" | "guard">, whole: Loc, from: number, scope: Scope) => {
    if (d.pats) { d.pats.forEach((p) => bindPattern(p, scope, "parameter")); d.types?.forEach((t) => t && type(t)); }
    else names(d.params, whole, from, scope, d.types);
    if (d.guard) expr(d.guard, scope);
  };

  // ---- statements ----
  const block = (ss: readonly Stmt[], outer: Scope) => {
    let scope = new Scope(outer);
    for (const s of ss) {
      switch (s.k) {
        case "assign": {
          const loc = find(s.name, s.loc);
          const id = scope.find(s.name);
          if (id) use(id, s.name, "field", loc); else if (loc) use(`?${s.name}`, s.name, "variable", loc);
          expr(s.e, scope);
          break;
        }
        case "let": expr(s.e, scope); scope = new Scope(scope); bindPattern(s.pat, scope); break;
        case "spawn":
          upper(s.cls, find(s.cls, s.loc), "class");
          s.args.forEach((a) => expr(a, scope));
          scope = new Scope(scope);
          local(scope, s.name, find(s.name, s.loc));
          break;
        case "insert": case "retract": atom(s.atom, scope); break;
        case "send":
          expr(s.target, scope);
          use(`<-${s.msg}`, s.msg, "message", find(s.msg, s.loc, s.target.loc.end));
          s.args.forEach((a) => expr(a, scope));
          break;
        case "emit": use(`!${s.name}`, s.name, "effect", find(s.name, s.loc)); s.args.forEach((a) => expr(a, scope)); break;
        case "if": expr(s.cond, scope); block(s.then, scope); if (s.else) block(s.else, scope); break;
        case "for": block(s.block, query(s.body, scope)); break;
        case "match":
          expr(s.e, scope);
          for (const a of s.arms) {
            const inner = new Scope(scope);
            bindPattern(a.pat, inner);
            if (a.guard) expr(a.guard, inner);
            block(a.body, inner);
          }
          break;
      }
    }
  };

  // ---- declarations ----
  const sceneUse = (name: string, within: Loc) => use(`scene ${name}`, name, "scene", find(JSON.stringify(name), within));
  /** What a test adds. It is found where it is used, and isn't part of the outline. */
  const given = (d: Given, scope?: Scope) => {
    const top = new Scope(scope);
    if (d.k === "fact") for (const a of d.atoms) atom(a, top);
    else if (d.k === "at") block(d.block, top);
    else {
      define(`@${d.name}`, d.name, "actor", find(`@${d.name}`, d.loc), d.loc, d.c);
      upper(d.cls, find(d.cls, d.loc), "class");
      d.args.forEach((a) => expr(a, top));
    }
  };
  /** `scope`: the names of the query that this is the setup of another world for. */
  function testItems(list: readonly TestItem[], scope?: Scope) {
    for (const it of list) {
      if (it.k === "given") {
        // a test's own block with a name of the program's stands in for it
        if (it.decl.k === "at" && it.decl.scene) sceneUse(it.decl.label!, it.loc);
        given(it.decl, scope);
        continue;
      }
      if (it.sceneName !== undefined) sceneUse(it.sceneName, it.loc);
      if (it.k === "expect") query(it.body);
      else it.facts?.forEach((a) => query([{ k: "atom", atom: a, loc: a.loc }], scope));
    }
  }
  const entry = (name: string, kind: SymbolKind, loc: Loc | undefined, whole: Loc, into = outline): OutlineItem => {
    const o: OutlineItem = { name, kind, loc: loc ?? { ...whole, end: whole.offset }, whole, children: [] };
    into.push(o);
    return o;
  };

  for (const d of ast.decls) {
    relNames = relationRefs(d, relational, known, isFn);
    const top = new Scope();
    switch (d.k) {
      case "fn": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "function", loc, d.loc, d.c);
        entry(d.name, "function", loc, d.loc);
        const scope = new Scope(top);
        clause(d, d.loc, loc?.end ?? d.loc.offset, scope);
        if (d.ret) type(d.ret);
        expr(d.body, scope);
        break;
      }
      case "rel": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "relation", loc, d.loc, d.c);
        entry(d.name, "relation", loc, d.loc);
        names(d.cols, d.loc, loc?.end ?? d.loc.offset, top, d.types);
        break;
      }
      case "alias": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "relation", loc, d.loc, d.c);
        entry(d.name, "relation", loc, d.loc);
        const from = names(d.cols ?? [], d.loc, loc?.end ?? d.loc.offset, top);
        let at = relation(d.of, new Scope(), d.loc, from)?.end ?? from;
        for (const a of d.args ?? []) {
          if (a.includes(".")) { ownField(...(a.split(".") as [string, string]), { ...d.loc, offset: at }); continue; }
          const l = find(a, d.loc, at);
          at = l?.end ?? at;
          const id = top.find(a);
          if (id) use(id, a, "parameter", l); else if (isUpper(a)) upper(a, l); else lower(a, l, "relation");
        }
        break;
      }
      case "fact":
        for (const a of d.atoms) {
          if (a.rel.includes(".")) { atom(a, top); continue; } // a row of an actor's table, which its class declares
          const loc = find(a.rel, a.loc, a.dot && a.args[0] ? a.args[0].loc.end : undefined);
          if (!symbols.get(a.rel)?.defs.length) entry(a.rel, "relation", loc, d.loc);
          symbol(a.rel, a.rel, globals.get(a.rel) ?? "relation").defs.push(...(loc ? [{ loc, whole: d.loc, ...docIf(d.c) }] : []));
          atom(a, top);
        }
        break;
      case "rule": {
        const rel = d.head.rel;
        const loc = find(rel, d.head.loc, d.head.dot && d.head.args[0] ? d.head.args[0].loc.end : undefined);
        if (!symbols.get(rel)?.defs.length) entry(rel, "relation", loc, d.loc);
        symbol(rel, rel, "relation").defs.push(...(loc ? [{ loc, whole: d.loc, ...docIf(d.c) }] : []));
        const heads = d.head.args.flatMap((a) => (isPattern(a) ? [...patVars(a)] : []));
        const scope = open(d.body, undefined, heads);
        atom(d.head, scope);
        d.types?.forEach((t) => t && type(t));
        items(d.body, scope);
        break;
      }
      case "type": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "type", loc, d.loc, d.c);
        const o = entry(d.name, "type", loc, d.loc);
        let from = loc?.end ?? d.loc.offset;
        for (const c of d.ctors) {
          const at = d.asRecord ? loc : find(c.name, d.loc, from);
          if (!d.asRecord) { define(c.name, c.name, c.name === d.name ? "type" : "constructor", at, at ?? d.loc); entry(c.name, "constructor", at, at ?? d.loc, o.children); }
          from = names(c.fields, d.loc, at?.end ?? from, new Scope(), c.types);
        }
        break;
      }
      case "typealias": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "type", loc, d.loc, d.c);
        entry(d.name, "type", loc, d.loc);
        const scope = new Scope();
        names(d.params, d.loc, loc?.end ?? d.loc.offset, scope);
        type(d.of, scope);
        break;
      }
      case "interface": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "interface", loc, d.loc, d.c);
        const o = entry(d.name, "interface", loc, d.loc);
        let from = loc?.end ?? d.loc.offset;
        for (const m of d.msgs) {
          const at = find(m.name, d.loc, from);
          from = names(m.params, d.loc, at?.end ?? from, new Scope(), m.types);
          const whole = at ? { ...at, end: from } : d.loc;
          define(`<-${m.name}`, m.name, "message", at, whole, m.c);
          entry(m.name, "message", at, whole, o.children);
        }
        break;
      }
      case "actor": {
        const loc = find(d.name, d.loc);
        define(d.name, d.name, "class", loc, d.loc, d.c);
        const o = entry(d.name, "class", loc, d.loc);
        const fields = new Scope(top);
        const field = (name: string, at: Loc | undefined, whole: Loc, c?: Trivia) => {
          define(`${d.name}.${name}`, name, "field", at, whole, c);
          fields.names.set(name, `${d.name}.${name}`);
        };
        let from = loc?.end ?? d.loc.offset;
        d.params.forEach((p, i) => {
          const at = find(p, d.loc, from);
          field(p, at, at ?? d.loc);
          const t = d.types?.[i];
          if (t) type(t);
          from = t?.loc.end ?? at?.end ?? from;
        });
        for (const i of d.implements) { const at = find(i, d.loc, from); upper(i, at, "interface"); from = at?.end ?? from; }
        for (const s of d.state) { const at = find(s.name, s.loc); field(s.name, at, s.loc, s.c); entry(s.name, "field", at, s.loc, o.children); }
        for (const t of d.tables ?? []) {
          const at = find(t.name, t.loc), id = `${d.name}.${t.name}`;
          define(id, t.name, "relation", at, t.loc, t.c);
          entry(t.name, "relation", at, t.loc, o.children);
          fields.names.set(t.name, id);
          names(t.cols, t.loc, at?.end ?? t.loc.offset, new Scope(), t.types);
        }
        for (const s of d.state) { if (s.ty) type(s.ty); expr(s.init, fields); }
        for (const h of d.handlers) {
          const at = find(h.name, h.loc);
          define(`<-${h.name}`, h.name, "message", at, h.loc, h.c);
          entry(h.name, "message", at, h.loc, o.children);
          const scope = new Scope(fields);
          scope.names.set("sender", "sender");
          clause(h, h.loc, at?.end ?? h.loc.offset, scope);
          block(h.body, scope);
        }
        break;
      }
      case "spawn": {
        const loc = find(`@${d.name}`, d.loc);
        define(`@${d.name}`, d.name, "actor", loc, d.loc, d.c);
        entry(`@${d.name}`, "actor", loc, d.loc);
        upper(d.cls, find(d.cls, d.loc), "class");
        d.args.forEach((a) => expr(a, top));
        break;
      }
      case "at": {
        const loc = d.label === undefined ? undefined : find(JSON.stringify(d.label), d.loc);
        if (d.scene) define(`scene ${d.label}`, d.label!, "scene", loc, d.loc, d.c);
        entry(d.label ?? `${d.tick}`, "scene", loc, d.loc);
        block(d.block, top);
        break;
      }
      case "when": block(d.block, query(d.body)); break;
      case "check": { const scope = query(d.body); expr(d.message, scope); break; }
      case "show": query(d.body); break;
      case "test": entry(d.name, "test", find(JSON.stringify(d.name), d.loc), d.loc); testItems(d.items); break;
      case "import": {
        const id = `from ${d.from}`;
        const path = find(d.lib ? d.from : JSON.stringify(d.from), d.loc);
        use(id, d.from, d.lib ? "library" : "file", path).from = { path: d.from, lib: !!d.lib, name: "" };
        for (const i of d.items) {
          const name = i.as ?? i.name;
          const at = find(i.name, i.loc);
          const s = use(name, name, globals.get(name)!, at);
          s.from = { path: d.from, lib: !!d.lib, name: i.name };
          if (i.as) { const as = find(i.as, i.loc, at?.end); if (as) s.uses.push(as); }
        }
        break;
      }
    }
  }

  // ---- in order, once each ----
  const all: { loc: Loc; symbol: FloorSymbol }[] = [];
  for (const s of symbols.values()) {
    const seen = new Set<number>();
    s.uses = s.uses.sort((a, b) => a.offset - b.offset).filter((l) => !seen.has(l.offset) && !!seen.add(l.offset));
    s.defs.sort((a, b) => a.loc.offset - b.loc.offset);
    if (s.id.includes("#") && s.uses.length) s.defs = [{ loc: s.uses[0], whole: s.uses[0] }]; // a query's variable is defined where it is first written
    for (const loc of s.uses) all.push({ loc, symbol: s });
  }
  all.sort((a, b) => a.loc.offset - b.loc.offset);
  outline.sort((a, b) => a.whole.offset - b.whole.offset);
  return {
    symbols, tokens: toks, outline,
    at(offset) {
      let lo = 0, hi = all.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].loc.offset <= offset) lo = mid + 1; else hi = mid; }
      const hit = all[lo - 1];
      return hit && offset <= hit.loc.end ? hit : undefined;
    },
  };
}

function walk(x: unknown, f: (o: Record<string, unknown>) => void) {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) { for (const e of x) walk(e, f); return; }
  f(x as Record<string, unknown>);
  for (const [k, v] of Object.entries(x)) if (k !== "loc" && k !== "c") walk(v, f);
}

/** The comment right above something, up to a blank line. */
function docOf(c?: Trivia): string | undefined {
  const lines = c?.before ?? [];
  const own = lines.slice(lines.lastIndexOf(null) + 1);
  return own.length ? own.map((l) => l!.replace(/^ /, "")).join("\n") : c?.after?.trim();
}
const docIf = (c?: Trivia) => { const doc = docOf(c); return doc ? { doc } : {}; };

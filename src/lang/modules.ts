// Imports: `from "dice.floor" use roll` and `from unstable_random use roll`.
//
// Linking turns a program and the files it imports from into one program without imports,
// so the checker and the engine never know a program came in pieces. An imported file is
// not run: only the definitions asked for, and what those need, are added.
//
//   - What can be imported is what has a name and only says what something means:
//     functions, relations (with their facts and rules), types, interfaces and actor
//     classes. Particular actors, `at`, `when`, checks, watches, shows and tests belong
//     to the program that runs, so an import never brings them.
//   - Imports are lists of names, never everything. An imported definition has the name
//     the list gives it. One that only comes along is private: `roll` from dice.floor is
//     named `dice/roll`, which no program can write.
//   - A name in an imported file means what it means there. If the program gives a
//     builtin's or a library relation's name to something of its own, that file still
//     gets the original.
//   - A relation is one relation wherever it is imported: a fact or rule for it in any of
//     the program's files adds to it.

import type { Atom, BodyItem, Decl, Expr, ImportItem, Program, Stmt, TypeExpr } from "./core/model.ts";
import { FloorError, lineOf, type Loc } from "./core/errors.ts";
import type { SyntaxOptions } from "./syntax/options.ts";
import { BUILTINS, BUILTIN_CTORS } from "./semantics/builtins.ts";
import { BUILTIN_TYPES } from "./semantics/checker.ts";
import { declaredParams, relationParams, relationRefs } from "./semantics/generics.ts";
import { editDistance, isPattern, patVars } from "./semantics/interp.ts";
import { DEFAULT_SYNTAX, Syntax, readSource } from "./syntax/index.ts";
import { handlerNames, rewriteBody, rewriteExpr, rewriteStmts, type Rewrite } from "./syntax/sugar.ts";
import { STD } from "./std/index.ts";

/** The text of an imported file, or null if there is none. */
export type ReadFile = (path: string) => string | null | undefined;

export interface LinkOptions {
  /** The program's own path: its imports are found from there. */
  file?: string;
  read?: ReadFile;
  /** What the program is written in: for messages, and for imported files without front matter. */
  syntax?: Syntax;
  /** Definitions a program may use without importing them (lang/library.ts). */
  library?: Program;
}

export interface Linked {
  ast: Program;
  /** `message` without the names linking made up, for one about a place in an imported file. */
  clean(message: string): string;
  /** For a name the program uses without having it: where it could import it from, if somewhere. */
  offer(name: string): string | undefined;
}

type DeclOf<K extends Decl["k"]> = Extract<Decl, { k: K }>;
type Kind = "function" | "relation" | "type" | "interface" | "actor class";

/** A definition: a name, and the file that gives it its meaning. */
interface Def {
  mod: Module;
  name: string;
  kind: Kind;
  loc: Loc;
  /** A declaration, a fact or a rule: something an import can bring. */
  defined: boolean;
  /** For a function: how many arguments it takes. */
  arity?: number;
  /** The name it has in the linked program. */
  global: string;
  /** The program can name it: it is its own, or it imports it. */
  visible: boolean;
}

interface Module {
  /** Its path, or its name in the standard library. */
  id: string;
  prefix: string;
  ast: Program;
  root?: true;
  lib?: true;
  library?: true;
  natives?: Readonly<Record<string, string>>;
  own: Map<string, Def>;
  imports: Map<string, Def>;
  /** Constructors it can name: its own types', and those of the types it imports. */
  ctors: Map<string, { type: Def; name: string }>;
  spawned: Set<string>;
}

const upper = (n: string) => /^[A-Z]/.test(n);

export const hasImports = (ast: Program) => ast.decls.some((d) => d.k === "import");

/** A path as written, from the file that writes it: `./dice.floor` in `lib/a.floor` is `lib/dice.floor`. */
export function resolvePath(path: string, from = ""): string {
  const abs = path.startsWith("/");
  const base = abs ? [] : from.split("/").slice(0, -1);
  const out: string[] = [];
  for (const part of [...base, ...path.split("/")]) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else if (part !== ".." || !(abs || from.startsWith("/"))) out.push(part);
  }
  return (abs || from.startsWith("/") ? "/" : "") + out.join("/");
}

const stdAsts = new Map<string, Program>();

function stdProgram(name: string): Program {
  let ast = stdAsts.get(name);
  if (!ast) {
    const read = readSource(STD[name].source);
    ast = placed(read.syntax.parse(read.body), name);
    stdAsts.set(name, ast);
  }
  return ast;
}

/** The names a module of the standard library defines, for tools. */
export const stdNames = (name: string): string[] => [...ownNames(stdProgram(name)).entries()].filter(([, d]) => d.defined).map(([n]) => n);

/** Says in every place of a parsed file which file it is. Nodes that share a place still do. */
function placed(ast: Program, file: string): Program {
  walk(ast, (o) => { if (o.loc) (o.loc as Loc).file = file; });
  return ast;
}

function walk(x: unknown, f: (o: Record<string, unknown>) => void) {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) { for (const e of x) walk(e, f); return; }
  const o = x as Record<string, unknown>;
  f(o);
  for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") walk(v, f);
}

const isAtom = (o: Record<string, unknown>): boolean => o.k === undefined && typeof o.rel === "string" && Array.isArray(o.args);

type Named = Pick<Def, "kind" | "loc" | "defined" | "arity">;

/** The names a file gives meaning to. `Class.field` belongs to its class. */
function ownNames(ast: Program): Map<string, Named> {
  const out = new Map<string, Named>();
  const add = (name: string, d: Named) => {
    if (name.includes(".")) return;
    const old = out.get(name);
    if (!old || (d.defined && !old.defined)) out.set(name, d);
  };
  for (const d of ast.decls) {
    switch (d.k) {
      case "fn": add(d.name, { kind: "function", loc: d.loc, defined: true, arity: d.params.length }); break;
      case "rel": case "alias": add(d.name, { kind: "relation", loc: d.loc, defined: true }); break;
      case "rule": add(d.head.rel, { kind: "relation", loc: d.head.loc, defined: true }); break;
      case "fact": for (const a of d.atoms) add(a.rel, { kind: "relation", loc: a.loc, defined: true }); break;
      case "type": case "interface": add(d.name, { kind: d.k, loc: d.loc, defined: true }); break;
      case "actor": add(d.name, { kind: "actor class", loc: d.loc, defined: true }); break;
    }
    // a relation nothing declares, that only handlers write
    walk(d, (o) => { if (o.k === "insert" || o.k === "retract") add((o.atom as Atom).rel, { kind: "relation", loc: (o.atom as Atom).loc, defined: false }); });
  }
  return out;
}

/** Replaces a program's imports with the definitions they name. Problems are reported, and the rest linked. */
export function link(program: Program, opts: LinkOptions, report: (e: FloorError) => void): Linked {
  const syntax = opts.syntax ?? DEFAULT_SYNTAX;
  const fromStd = (name: string) => {
    const from = Object.keys(STD).find((m) => stdNames(m).includes(name));
    return from && `It is in ${from}. To import it: ${example(from, name)}`;
  };
  const lisp = !!syntax.options.lisp;
  const words = (syntax.options as SyntaxOptions).words;
  const example = (source: string, names: string) =>
    lisp ? `(use ${source} ${names.replace(/^(\w+) as (\w+)$/, "(as $1 $2)").replaceAll(",", "")})`
      : syntax.options.imports === "names" ? `${words.use} ${names} ${words.from} ${source}` : `${words.from} ${source} ${words.use} ${names}`;
  const fail = (msg: string, loc?: Loc) => report(new FloorError(msg, loc, "check"));
  if (!hasImports(program)) return { ast: program, clean: (m) => m, offer: fromStd };

  // ---- load every file, following its imports ----
  const modules = new Map<string, Module>();
  const prefixes = new Set<string>(["relations"]);
  const load = (id: string, ast: Program, more: Partial<Module> = {}): Module => {
    const stem = id.split("/").pop()!.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_]/g, "_") || "file";
    let prefix = more.library ? "relations" : stem;
    for (let n = 2; !more.library && prefixes.has(prefix); n++) prefix = `${stem}${n}`;
    prefixes.add(prefix);
    const mod: Module = { id, prefix, ast, own: new Map(), imports: new Map(), ctors: new Map(), spawned: new Set(), ...more };
    for (const [name, d] of ownNames(ast)) mod.own.set(name, { ...d, mod, name, global: more.root ? name : `${prefix}/${name}`, visible: !!more.root });
    for (const d of ast.decls) {
      if (d.k === "type") for (const c of d.ctors) mod.ctors.set(c.name, { type: mod.own.get(d.name)!, name: c.name });
      if (d.k === "spawn") mod.spawned.add(d.name);
    }
    return mod;
  };
  const rootId = opts.file === undefined ? "" : resolvePath(opts.file);
  const root = load(rootId || "main", program, { root: true });
  modules.set(`file:${rootId}`, root);

  /** The module an import names, or null once the problem is reported. */
  const find = (d: DeclOf<"import">, by: Module): Module | null => {
    if (d.lib) {
      const known = modules.get(`lib:${d.from}`);
      if (known) return known;
      if (!Object.hasOwn(STD, d.from)) {
        const near = Object.hasOwn(STD, `unstable_${d.from}`) ? `unstable_${d.from}` : closest(d.from, Object.keys(STD));
        fail(`There is no '${d.from}' in the standard library, which has ${Object.keys(STD).join(", ")}.${near ? ` Did you mean ${near}?` : ""} A file's name goes in quotes: ${example(`"${d.from}.floor"`, itemText(d.items[0]))}`, d.loc);
        return null;
      }
      const mod = load(d.from, stdProgram(d.from), { lib: true, natives: STD[d.from].natives });
      modules.set(`lib:${d.from}`, mod);
      follow(mod);
      return mod;
    }
    const path = resolvePath(d.from, by.lib ? "" : by.id === "main" && by.root ? "" : by.id);
    const key = `file:${path}`;
    if (modules.has(key)) return modules.get(key)!;
    if (failed.has(key)) return null;
    failed.add(key);
    if (!opts.read) { fail(`This program imports from "${d.from}", but it was started without a way to read other files`, d.loc); return null; }
    const text = opts.read(path);
    if (text === null || text === undefined) {
      const lib = d.from.replace(/\.floor$/, "");
      const hint = !path.endsWith(".floor") && typeof opts.read(`${path}.floor`) === "string" ? ` Did you mean "${d.from}.floor"?`
        : Object.hasOwn(STD, lib) ? ` A library's name has no quotes: ${example(lib, itemText(d.items[0]))}` : "";
      fail(`There is no file ${path}.${hint}`, d.loc);
      return null;
    }
    let ast: Program;
    try {
      const read = readSource(text, syntax);
      ast = read.syntax.parse(read.body);
    } catch (e) {
      if (!(e instanceof FloorError)) throw e;
      if (e.loc) e.loc = { ...e.loc, file: path };
      report(e);
      return null;
    }
    failed.delete(key);
    const mod = load(path, placed(ast, path));
    modules.set(key, mod);
    follow(mod);
    return mod;
  };
  const failed = new Set<string>();
  const targets = new Map<Decl, Module>();
  const follow = (mod: Module) => {
    for (const d of mod.ast.decls) {
      if (d.k !== "import") continue;
      const m = find(d, mod);
      if (m) targets.set(d, m);
    }
  };
  follow(root);

  // ---- what each import names ----
  const where = (m: Module) => (m.root && !rootId ? "the program" : m.id);
  for (const mod of modules.values()) {
    const lines = new Map<string, ImportItem>();
    for (const d of mod.ast.decls) {
      if (d.k !== "import") continue;
      const from = targets.get(d);
      if (!from) continue;
      if (from === mod) { fail(`A file can't import from itself: '${d.items[0].name}' can be used here as it is`, d.loc); continue; }
      const source = d.lib ? d.from : JSON.stringify(d.from);
      for (const item of d.items) {
        const local = item.as ?? item.name;
        const def = from.own.get(item.name);
        if (!def || !def.defined) { fail(whyNot(item.name, from, source), item.loc); continue; }
        const twice = lines.get(local);
        if (twice) { fail(`'${local}' is imported twice (the other is on ${lineOf(twice.loc)})${mod.imports.get(local) === def ? "" : `. Give one of them another name: ${item.name} as …`}`, item.loc); continue; }
        const other = [...mod.imports].find(([, x]) => x === def);
        if (other) { fail(`'${item.name}' is already imported, as '${other[0]}'`, item.loc); continue; }
        lines.set(local, item);
        mod.imports.set(local, def);
        // facts and rules add to an imported relation; anything else would be a second meaning
        const clash = mod.ast.decls.find((x) =>
          ((x.k === "fn" || x.k === "rel" || x.k === "alias" || x.k === "type" || x.k === "interface" || x.k === "actor") && x.name === local)
          || (def.kind !== "relation" && ((x.k === "rule" && x.head.rel === local) || (x.k === "fact" && x.atoms.some((a) => a.rel === local)))));
        if (clash) fail(`'${local}' is imported from ${where(from)} on ${lineOf(item.loc)}, so it can't be defined here too. Import it under another name: ${example(source, `${item.name} as ${upper(local) ? "Other" : "other"}${upper(local) ? "" : "_"}${local}`)}`, clash.loc);
        mod.own.delete(local);
        for (const t of def.mod.ast.decls) {
          if (t.k !== "type" || t.name !== def.name) continue;
          for (const c of t.ctors) {
            const name = c.name === t.name ? local : c.name;
            const had = mod.ctors.get(name);
            if (had && had.type !== def) fail(`'${item.name}' has a constructor ${name}, but so does ${had.type.mod === mod ? `this file's type '${had.type.name}'` : `'${had.type.name}', imported from ${where(had.type.mod)}`}`, item.loc);
            else mod.ctors.set(name, { type: def, name: c.name });
          }
        }
      }
    }
  }

  function whyNot(name: string, from: Module, source: string): string {
    const place = where(from);
    const via = from.imports.get(name) ?? importOf(from, name);
    if (via) return `'${name}' isn't defined in ${place}, which imports it itself. Import it from ${where(via.mod)}, where it is '${via.name}'.`;
    const ctor = from.ctors.get(name);
    if (ctor) return `${name} is a constructor of ${ctor.type.name}. Import the type, and its constructors come with it: ${example(source, ctor.type.name)}`;
    if (from.spawned.has(name)) return `'${name}' is a particular actor, which belongs to the program that spawns it. Import its class and spawn one here.`;
    if (from.own.has(name)) return `'${name}' has no definition to import from ${place}: its handlers write it, but nothing declares it. Declare it there as a relation with its columns.`;
    const names = [...from.own.values()].filter((d) => d.defined).map((d) => d.name);
    const near = closest(name, names);
    return `${place} doesn't define '${name}'.${near ? ` Did you mean '${near}'?` : names.length ? ` It defines ${list(names)}.` : " It has no definitions to import."}`;
  }
  function importOf(mod: Module, name: string): Def | undefined {
    for (const d of mod.ast.decls) {
      if (d.k !== "import") continue;
      const it = d.items.find((i) => (i.as ?? i.name) === name);
      const def = it && targets.get(d)?.own.get(it.name);
      if (def) return def;
    }
  }

  // ---- the names of the linked program ----
  for (const [local, def] of root.imports) { def.global = local; def.visible = true; }
  /** Names the program means something by, so an imported file can't mean something else by them. */
  const taken = new Set([...root.own.keys(), ...root.imports.keys(), ...root.ctors.keys()]);
  const library = opts.library && load("the library", opts.library, { library: true });
  for (const def of library?.own.values() ?? []) if (!taken.has(def.name)) def.global = def.name; // the checker adds these itself

  const lower = (mod: Module, n: string): { name: string; def?: Def } => {
    const def = mod.own.get(n) ?? mod.imports.get(n) ?? undefined;
    if (def) return { name: def.global, def };
    const native = mod.natives?.[n];
    if (native) return { name: native };
    if (BUILTINS.has(n)) return { name: taken.has(n) ? `%${n}` : n };
    const lib = library?.own.get(n);
    if (lib) return { name: lib.global, def: lib };
    return { name: taken.has(n) ? `${mod.prefix}/${n}` : n };
  };
  const cls = (mod: Module, n: string): { name: string; def?: Def } => {
    const def = mod.own.get(n) ?? mod.imports.get(n);
    if (def) return { name: def.global, def };
    return { name: taken.has(n) && !BUILTIN_TYPES.has(n) && n !== "Relation" ? `${mod.prefix}/${n}` : n };
  };
  const ctor = (mod: Module, n: string): { name: string; def?: Def } => {
    const c = mod.ctors.get(n);
    if (c) return { name: ctorName(c.type, c.name), def: c.type };
    if (Object.hasOwn(BUILTIN_CTORS, n)) return { name: n };
    return cls(mod, n); // Character(c), a condition on what an actor is
  };
  const ctorName = (type: Def, c: string) => (c === type.name ? type.global : type.visible ? c : `${type.mod.prefix}/${c}`);
  const relation = (mod: Module, n: string): { name: string; def?: Def } => {
    const dot = n.indexOf(".");
    if (dot >= 0) { const r = cls(mod, n.slice(0, dot)); return { ...r, name: r.name + n.slice(dot) }; }
    return upper(n) ? cls(mod, n) : lower(mod, n);
  };

  // ---- which columns take relations, over all the files at once (semantics/generics.ts) ----
  const everything = [...modules.values(), ...(library ? [library] : [])];
  const roughly = (mod: Module, d: Decl): Decl => {
    // only names of relations matter here, and a rule's head variables are the only ones that can hide them
    const heads = new Set(d.k === "rule" ? d.head.args.flatMap((a) => (a.k === "var" ? [a.name] : [])) : []);
    const go = (x: unknown): unknown => {
      if (!x || typeof x !== "object") return x;
      if (Array.isArray(x)) return x.map(go);
      const o = x as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o)) out[k] = k === "loc" || k === "c" ? v : go(v);
      if (isAtom(o) && !heads.has(o.rel as string)) out.rel = relation(mod, o.rel as string).name;
      if ((o.k === "var" || o.k === "rel") && !heads.has(o.name as string)) out.name = lower(mod, o.name as string).name;
      return out;
    };
    return go(d) as Decl;
  };
  const relational = everything.flatMap((m) => m.ast.decls.flatMap((d) => (d.k === "rule" || d.k === "rel" ? [m.root ? d : roughly(m, d)] : [])));
  const { params } = relationParams(relational.filter((d): d is DeclOf<"rule"> => d.k === "rule"), declaredParams(relational));

  // ---- definitions, renamed to what they are called in the linked program ----
  interface Scope { params: Map<string, number[]>; names: Set<string>; isFn(n: string): boolean }
  const scopes = new Map<Module, Scope>();
  const scopeOf = (mod: Module): Scope => {
    let s = scopes.get(mod);
    if (!s) {
      const names = new Set(["now", ...mod.own.keys(), ...mod.imports.keys(), ...(library?.own.keys() ?? [])]);
      const local = new Map<string, number[]>();
      for (const n of names) { const p = params.get(relation(mod, n).name); if (p) local.set(n, p); }
      s = { params: local, names, isFn: (n) => { const r = lower(mod, n); return r.def ? r.def.kind === "function" : r.name !== n || BUILTINS.has(n); } };
      scopes.set(mod, s);
    }
    return s;
  };

  const rename = (mod: Module, d: Decl, need: (def: Def) => void): Decl => {
    const scope = scopeOf(mod);
    const use = (r: { name: string; def?: Def }) => { if (r.def) need(r.def); return r.name; };
    const relNames = relationRefs(d, scope.params, scope.names, scope.isFn);
    // a rule's relation parameters are its own names
    const own = new Set<string>();
    if (d.k === "rule") for (const i of scope.params.get(d.head.rel) ?? []) { const a = d.head.args[i]; if (a?.k === "var") own.add(a.name); }

    /** Variables a query binds, which are its own names even if a function has the same one. */
    const bindings = (body: BodyItem[], out: Set<string>) => {
      const pats = (args: Expr[]) => args.forEach((a) => { if (isPattern(a) && !relNames.has(a)) patVars(a, out); });
      const condition = (e: Expr) => {
        if (e.k === "binary" && (e.op === "and" || e.op === "or")) { condition(e.l); condition(e.r); }
        else if (e.k === "unary") condition(e.e);
        else if (e.k === "ctor" || e.k === "qcall") pats(e.args);
        else if (e.k === "call" && e.fn.k === "var" && !scope.isFn(e.fn.name)) pats(e.args);
      };
      for (const it of body) {
        if (it.k === "atom") {
          if (own.has(it.atom.rel) || !scope.isFn(it.atom.rel)) pats(it.atom.args);
          else {
            // a function is a relation between its arguments and its result, which it binds
            const r = lower(mod, it.atom.rel), b = BUILTINS.get(r.name)?.arity;
            const arity = r.def?.arity ?? (typeof b === "number" ? b : -1);
            if (it.atom.args.length === arity + 1) pats(it.atom.args.slice(-1));
          }
          if (it.since) pats(it.since.args);
        } else if (it.k === "bind" || it.k === "in") {
          if (isPattern(it.pat)) patVars(it.pat, out);
          else if (it.k === "bind" && isPattern(it.e)) patVars(it.e, out);
        } else if (it.k === "guard") {
          if (it.e.k === "binary" && it.e.op === "==") pats(isPattern(it.e.l) ? [it.e.l] : [it.e.r]);
          else condition(it.e);
        }
      }
      return out;
    };
    const visitor = (bound: ReadonlySet<string>): Rewrite => {
      const visit: Rewrite = (e, locals) => {
        if (e.k === "call" && e.fn.k === "var") {
          const n = e.fn.name;
          const fn = locals.has(n) || own.has(n) ? e.fn : { ...e.fn, name: use(lower(mod, n)) };
          return { ...e, fn, args: e.args.map((a) => rewriteExpr(a, locals, visit)) };
        }
        if (e.k !== "var" || locals.has(e.name) || own.has(e.name) || (bound.has(e.name) && !relNames.has(e))) return null;
        const name = use(lower(mod, e.name));
        return name === e.name ? null : { ...e, name };
      };
      visit.query = (body) => visitor(bindings(body, new Set(bound)));
      return visit;
    };
    const top = visitor(new Set());
    const none: ReadonlySet<string> = new Set();
    const ex = (e: Expr, locals = none) => rewriteExpr(e, locals, top);

    const scoped = (): Decl => {
      switch (d.k) {
        case "fn": {
          const locals = new Set(handlerNames(d));
          return { ...d, name: lower(mod, d.name).name, guard: d.guard && ex(d.guard, locals), body: ex(d.body, locals) };
        }
        case "rel": return { ...d, name: lower(mod, d.name).name };
        case "alias": return { ...d, name: lower(mod, d.name).name, of: use(relation(mod, d.of)) };
        case "fact": return { ...d, atoms: d.atoms.map((a) => ({ ...a, args: a.args.map((x) => ex(x)) })) };
        case "rule": {
          const visit = top.query!(d.body);
          return { ...d, body: rewriteBody(d.body, none, visit), head: { ...d.head, args: d.head.args.map((x) => rewriteExpr(x, none, visit)) } };
        }
        case "type": {
          const def = mod.own.get(d.name)!;
          return { ...d, name: def.global, ctors: d.ctors.map((c) => ({ ...c, name: ctorName(def, c.name) })) };
        }
        case "interface": return { ...d, name: cls(mod, d.name).name };
        case "actor": {
          const params = new Set(d.params);
          const fields = new Set([...params, ...d.state.map((s) => s.name), "sender"]);
          return {
            ...d,
            name: cls(mod, d.name).name,
            implements: d.implements.map((i) => use(cls(mod, i))),
            state: d.state.map((s) => ({ ...s, init: ex(s.init, params) })),
            handlers: d.handlers.map((h) => {
              const locals = new Set([...fields, ...handlerNames(h)]);
              return { ...h, guard: h.guard && ex(h.guard, locals), body: rewriteStmts(h.body, locals, top) as Stmt[] };
            }),
          };
        }
        default: return d;
      }
    };
    // names that can't be anything but a relation, a type, a class or a constructor
    const fixed = (x: unknown): unknown => {
      if (!x || typeof x !== "object") return x;
      if (Array.isArray(x)) return x.map(fixed);
      const o = x as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o)) out[k] = k === "loc" ? (mod.library ? { ...(v as Loc), file: mod.id } : v) : k === "c" ? v : fixed(v);
      if (isAtom(o) && !own.has(o.rel as string)) out.rel = use(relation(mod, o.rel as string));
      switch (o.k) {
        case "lookup": if (!own.has(o.rel as string)) out.rel = use(relation(mod, o.rel as string)); break;
        case "ctor": out.name = use(ctor(mod, o.name as string)); break;
        case "tname": out.name = use(cls(mod, (o as unknown as Extract<TypeExpr, { k: "tname" }>).name)); break;
        case "qcall": case "spawn": out.cls = use(cls(mod, o.cls as string)); break;
        case "ref":
          fail(`This mentions @${o.name as string}, a particular actor, so it can't be imported: only the program that spawns @${o.name as string} knows it. Take the actor as an argument, or keep its facts out of this file.`, o.loc as Loc);
          break;
      }
      return out;
    };
    return fixed(scoped()) as Decl;
  };

  // ---- everything the imports need, and nothing else ----
  const added: Decl[] = [];
  const queue: Def[] = [];
  const seen = new Set<Def>();
  const need = (def: Def) => {
    if (seen.has(def) || def.mod.root || (def.mod.library && def.global === def.name)) return;
    seen.add(def);
    queue.push(def);
  };
  root.imports.forEach(need);
  // facts and rules, by the relation they add to
  const adds = new Map<Def, { mod: Module; decl: Decl }[]>();
  for (const mod of everything) {
    if (mod.root) continue;
    const add = (rel: string, decl: Decl) => {
      const def = relation(mod, rel).def;
      if (def) adds.set(def, [...(adds.get(def) ?? []), { mod, decl }]);
    };
    for (const d of mod.ast.decls) {
      if (d.k === "rule") add(d.head.rel, d);
      if (d.k === "fact") for (const a of d.atoms) add(a.rel, d.atoms.length === 1 ? d : { ...d, atoms: [a] });
    }
  }
  while (queue.length) {
    const def = queue.shift()!;
    for (const d of def.mod.ast.decls) if ("name" in d && d.k !== "spawn" && d.k !== "test" && d.name === def.name) added.push(rename(def.mod, d, need));
    for (const { mod, decl } of adds.get(def) ?? []) added.push(rename(mod, decl, need));
  }

  const made = new RegExp(`(?<![A-Za-z0-9_])(?:(?:${[...prefixes].join("|")})/|%)(?=[A-Za-z_])`, "g");
  return {
    ast: { ...program, decls: [...program.decls.filter((d) => d.k !== "import"), ...added] },
    clean: (m) => m.replace(made, ""),
    offer: (name) => {
      for (const [d, from] of targets) {
        if (!root.ast.decls.includes(d) || d.k !== "import") continue;
        const def = from.own.get(name);
        if (def && !def.defined) return whyNot(name, from, "");
        if (def || from.ctors.has(name)) return def ? `It is in ${where(from)}. To import it: ${example(d.lib ? d.from : JSON.stringify(d.from), name)}` : whyNot(name, from, JSON.stringify(d.from));
      }
      return fromStd(name);
    },
  };
}

const itemText = (i: ImportItem) => (i.as ? `${i.name} as ${i.as}` : i.name);

const closest = (name: string, names: string[]): string | undefined =>
  names.map((n) => [n, editDistance(n, name)] as const).filter(([, d]) => d <= Math.max(1, Math.min(3, Math.floor(name.length / 3)))).sort((a, b) => a[1] - b[1])[0]?.[0];

const list = (names: string[]) => (names.length <= 8 ? names.join(", ") : `${names.slice(0, 8).join(", ")} and ${names.length - 8} more`);

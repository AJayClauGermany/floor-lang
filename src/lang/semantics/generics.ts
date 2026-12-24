// Relation parameters: one definition, several relations.
//
//   relation reach(edge, x, y) if edge(x, y)
//   relation reach(edge, x, z) if reach(edge, x, y), edge(y, z)
//   rule trusted(a, b) if reach(trusts, a, b)
//   relation road_trip = reach(road)
//
// A column of a rule head that its body uses as a relation (and never as a value) is a
// relation parameter. Each use names the relations it passes, so every use is known
// before the program runs: `reach(trusts, a, b)` becomes the ordinary relation
// `reach[trusts](a, b)`, with its own copy of reach's rules. This is HiLog's reading
// (Chen, Kifer and Warren 1993): higher-order syntax, first-order meaning. After this
// pass nothing else in the language knows parameters exist, so stratification, types,
// effects, incremental maintenance and explanations treat an instance like a rule the
// programmer wrote out by hand.
//
// What a parameter can't be: a value chosen at run time (a variable bound by a query, or
// a string), a relation written to (rules derive only their own head), or a private field.

import { givenRelations } from "./events.ts";
import { isRelationType, type Atom, type Decl, type Expr, type Program, type TypeExpr } from "../core/model.ts";
import { FloorError, lineOf, type Loc } from "../core/errors.ts";

type RuleDecl = Extract<Decl, { k: "rule" }>;
type AliasDecl = Extract<Decl, { k: "alias" }>;
type RelDecl = Extract<Decl, { k: "rel" }>;

/** A definition with relation parameters. `params`: the head columns that are relations. */
export interface Generic {
  name: string;
  params: number[];
  /** Columns of the head, relation parameters included. */
  arity: number;
  rules: RuleDecl[];
  /** The parameters' names in the first rule, for messages. */
  names: string[];
  /**
   * What each parameter was declared as, by parameter: `edge: Relation` gives `[]` (any
   * columns), `edge: Relation(String, String)` its column types; null where it was inferred.
   */
  declared: (TypeExpr[] | null)[];
  /** `relation reach(edge: Relation, x: String, y: String)`: the signature, if it has one. */
  signature?: RelDecl;
  /** It is the library's: its rules' places are in the library's text, not the program's. */
  library?: true;
}

/** One use of a generic definition: the relation it became. */
export interface Instance {
  /** Its relation name, `reach[trusts]`. Not writable in source: it is reached through `reach(trusts, …)`. */
  name: string;
  of: string;
  /** The relations passed, by name (instances by their own name). */
  args: string[];
  /** The same as they are written, `inverse(trusts)` for a nested instance. */
  shown: string[];
  /** Columns it has: the generic's other columns. */
  arity: number;
  /** Where it was first asked for. */
  loc: Loc;
  /** Its definition is the library's, not the program's: its rules have no line in the program. */
  library?: true;
}

export interface Generics {
  generics: Map<string, Generic>;
  instances: Map<string, Instance>;
}

export interface Expanded extends Generics {
  ast: Program;
  /** Generated or rewritten declaration -> the declaration to show for it. */
  written: Map<Decl, Decl>;
  /** Each rule written for an instance -> that instance. */
  origin: Map<Decl, Instance>;
  /** Each rule written for an instance of a library definition -> the library's rule, as the library has it. */
  library: Map<Decl, RuleDecl>;
  /** Names the program gives something of its own that the library also defines: the program's wins. */
  shadowed: { name: string; loc: Loc; lib: RuleDecl }[];
}

/** How deeply instances may nest, `reach[inverse[inverse[…]]]`, before expansion is said not to end. */
const MAX_DEPTH = 8;

/** The relation name of an instance. */
export const instanceName = (of: string, args: readonly string[]) => `${of}[${args.join(", ")}]`;

/** The arguments of an instance's atom with its relations put back, as written: `reach(trusts, x, y)`. */
export function withParams<T>(g: Generic, rels: readonly T[], cols: readonly T[]): T[] {
  const out: T[] = [];
  let r = 0, c = 0;
  for (let i = 0; i < g.arity; i++) out.push(g.params.includes(i) ? rels[r++] : cols[c++]);
  return out;
}

// ---------- reading a body ----------

/** Calls `f` on every object node under `x`, outermost first; return false to skip a node's children. */
function walk(x: unknown, f: (o: Record<string, unknown>) => boolean | void) {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) { for (const e of x) walk(e, f); return; }
  const o = x as Record<string, unknown>;
  if (f(o) === false) return;
  for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") walk(v, f);
}

const isAtom = (o: Record<string, unknown>): o is Record<string, unknown> & Atom =>
  o.k === undefined && typeof o.rel === "string" && Array.isArray(o.args);

/**
 * Is `name` used as a relation, and as a value, under `x`? `params` says which columns of
 * which definitions take relations; `arity`, how many columns each relation has, so that a
 * definition given fewer arguments (`inverse(edge)`) is read as a relation argument.
 */
function uses(x: unknown, name: string, params: ReadonlyMap<string, readonly number[]>, arity: ReadonlyMap<string, number>) {
  let rel = false, value = false;
  const relArg = (e: Expr) => {
    // a relation argument: a name, or a definition given relations, `inverse(edge)`
    if (e.k === "var") { if (e.name === name) rel = true; return; }
    if (e.k === "call" && e.fn.k === "var" && params.has(e.fn.name) && e.args.length < (arity.get(e.fn.name) ?? 0)) { e.args.forEach(relArg); return; }
    scan(e);
  };
  const scan = (y: unknown) => walk(y, (o) => {
    if (isAtom(o) || o.k === "call") {
      const fn = o.k === "call" ? (o.fn as Expr) : null;
      const callee = isAtom(o) ? o.rel : fn!.k === "var" ? fn!.name : null;
      const args = o.args as Expr[];
      if (callee === name) { rel = true; scan(args); return false; }
      if (fn && callee === null) scan(fn);
      const ps = callee !== null ? params.get(callee) : undefined;
      args.forEach((a, i) => (ps?.includes(i) ? relArg(a) : scan(a)));
      return false;
    }
    if (o.k === "lookup" && o.rel === name) rel = true;
    if (o.k === "lambda" && (o.params as string[]).includes(name)) return false;
    if (o.k === "var" && o.name === name) value = true;
  });
  scan(x);
  return { rel, value };
}

/**
 * The columns a program says take relations: `relation reach(edge: Relation, x, y) if …`
 * in a rule, or `relation reach(edge: Relation, x: String, y: String)` as a signature. Each
 * maps to its annotation. A column marked in any rule is marked for the whole definition.
 */
export function declaredParams(decls: readonly Decl[]): Map<string, Map<number, Extract<TypeExpr, { k: "tname" }>>> {
  const out = new Map<string, Map<number, Extract<TypeExpr, { k: "tname" }>>>();
  for (const d of decls) {
    const name = d.k === "rule" ? d.head.rel : d.k === "rel" ? d.name : null;
    const types = d.k === "rule" || d.k === "rel" ? d.types : undefined;
    if (name === null || !types) continue;
    types.forEach((t, i) => {
      if (!isRelationType(t)) return;
      const m = out.get(name) ?? new Map();
      if (!m.has(i)) m.set(i, t);
      out.set(name, m);
    });
  }
  return out;
}

/**
 * Which head columns of which rules take relations. A column does if no rule uses it as a
 * value, treating what it is passed to as relations too (the largest such set), and some
 * rule uses it as a relation, directly or by passing it on to another such column.
 * A column `declared` as a relation takes relations whatever the rules do with it: a rule
 * that uses it as a value is then reported, not reread. `heads`: each head's number of columns.
 */
export function relationParams(rules: readonly RuleDecl[], declared: ReadonlyMap<string, ReadonlyMap<number, unknown>> = declaredParams(rules)): { params: Map<string, number[]>; heads: Map<string, number> } {
  const has = (m: Map<string, number[]>, rel: string, i: number) => m.get(rel)?.includes(i) ?? false;
  const add = (m: Map<string, number[]>, rel: string, i: number) => m.set(rel, [...(m.get(rel) ?? []), i].sort((x, y) => x - y));
  const headVar = (r: RuleDecl, i: number) => { const a = r.head.args[i]; return a?.k === "var" ? a.name : null; };
  const isDeclared = (rel: string, i: number) => declared.get(rel)?.has(i) ?? false;
  const heads = new Map<string, number>();
  for (const r of rules) if (!heads.has(r.head.rel)) heads.set(r.head.rel, r.head.args.length);
  let params = new Map<string, number[]>();
  for (;;) {
    // the largest set of columns no rule uses as a value
    let cand = new Map<string, number[]>();
    for (const r of rules) r.head.args.forEach((_, i) => { if (!has(cand, r.head.rel, i)) add(cand, r.head.rel, i); });
    for (let changed = true; changed;) {
      changed = false;
      const next = new Map<string, number[]>();
      for (const [rel, ps] of cand) {
        for (const i of ps) {
          const ok = isDeclared(rel, i) || rules.filter((r) => r.head.rel === rel).every((r) => {
            const v = headVar(r, i);
            // a constant there is reported below, if the column turns out to take relations
            return v === null || !uses([r.body, r.head.args.filter((_, j) => j !== i)], v, cand, heads).value;
          });
          if (ok) add(next, rel, i); else changed = true;
        }
      }
      cand = next;
    }
    // of those, the ones declared, and the ones some rule uses as a relation
    const found = new Map<string, number[]>();
    for (const [rel, ps] of cand) for (const i of ps) if (isDeclared(rel, i)) add(found, rel, i);
    for (let changed = true; changed;) {
      changed = false;
      for (const [rel, ps] of cand) {
        for (const i of ps) {
          if (has(found, rel, i)) continue;
          const used = rules.some((r) => {
            if (r.head.rel !== rel) return false;
            const v = headVar(r, i);
            return v !== null && uses(r.body, v, found, heads).rel;
          });
          if (used) { add(found, rel, i); changed = true; }
        }
      }
    }
    const same = found.size === params.size && [...found].every(([k, v]) => params.get(k)?.join() === v.join());
    params = found;
    if (same) break;
  }
  return { params, heads };
}

// ---------- the pass ----------

/**
 * Find the program's generic definitions and replace every use with an instance: an
 * ordinary relation with its own rules. Problems are reported and the use left as it is.
 * `offer` says where a missing name could come from.
 */
export function expandGenerics(ast: Program, report: (e: FloorError) => void, library?: Program, offer?: (name: string, file?: string) => string | undefined): Expanded {
  const own = ast.decls.filter((d): d is RuleDecl => d.k === "rule");
  // the library's definitions, for the names the program doesn't give anything itself
  const taken = definedNames(ast);
  for (const r of own) taken.add(r.head.rel);
  const offered = (library?.decls ?? []).filter((d): d is RuleDecl => d.k === "rule" && !taken.has(d.head.rel));
  // a name of the program's own that the library also has: the program's wins, which a tool can point out
  const shadowed: Expanded["shadowed"] = [];
  for (const lib of library?.decls ?? []) {
    if (lib.k !== "rule" || !taken.has(lib.head.rel) || shadowed.some((x) => x.name === lib.head.rel)) continue;
    const loc = definitionLoc(ast, lib.head.rel);
    if (loc) shadowed.push({ name: lib.head.rel, loc, lib });
  }
  const empty: Expanded = { ast, generics: new Map(), instances: new Map(), written: new Map(), origin: new Map(), library: new Map(), shadowed };
  // only what the program names, and what that uses in turn
  const wanted = new Set<string>();
  const want = (x: unknown) => walk(x, (o) => {
    if (isAtom(o)) wanted.add(o.rel);
    else if (o.k === "var") wanted.add(o.name as string);
    else if (o.k === "alias") wanted.add(o.of as string);
  });
  if (offered.length) want(ast.decls);
  const borrowed = new Set<RuleDecl>();
  for (let changed = true; changed;) {
    changed = false;
    for (const r of offered) {
      if (borrowed.has(r) || !wanted.has(r.head.rel)) continue;
      borrowed.add(r);
      want(r.body);
      changed = true;
    }
  }
  const rules = [...own, ...borrowed];

  const fail = (msg: string, loc: Loc) => report(new FloorError(msg, loc));
  // `Relation` marks a column that takes relations; it is not the type of a value
  const userTypes = new Set(ast.decls.flatMap((d) => (d.k === "type" ? [d.name] : [])));
  if (!userTypes.has("Relation")) {
    const misplaced = (x: unknown) => walk(x, (o) => {
      if (o.k === "tname" && o.name === "Relation") {
        fail("Relation isn't the type of a value: it marks a relation's column that takes a relation, like relation reach(edge: Relation, x, y)", o.loc as Loc);
        return false;
      }
    });
    for (const d of [...ast.decls, ...borrowed]) {
      const types = d.k === "rule" || d.k === "rel" ? d.types : undefined;
      if (d.k === "rule" || d.k === "rel") (types ?? []).forEach((t) => misplaced(isRelationType(t) ? t.args : t));
      else misplaced(d);
    }
  }
  const declared = userTypes.has("Relation") ? new Map() : declaredParams([...ast.decls, ...borrowed]);
  const signatures = new Map<string, RelDecl>();
  for (const d of ast.decls) {
    if (d.k !== "rel" || !declared.has(d.name)) continue;
    if (signatures.has(d.name)) continue; // a second signature is reported as for any relation
    signatures.set(d.name, d);
    if (!rules.some((r) => r.head.rel === d.name)) fail(`'${d.name}' takes relations, so it needs rules that say what it holds for them`, d.loc);
  }

  const { params, heads } = relationParams(rules, declared);
  const has = (m: Map<string, number[]>, rel: string, i: number) => m.get(rel)?.includes(i) ?? false;
  const headVar = (r: RuleDecl, i: number) => { const a = r.head.args[i]; return a?.k === "var" ? a.name : null; };
  for (const r of borrowed) if (!params.has(r.head.rel)) borrowed.delete(r);
  rules.splice(0, rules.length, ...own, ...borrowed);
  // a column used as a relation in one rule and as a value in another is a mistake, not a value
  const defined = definedNames(ast);
  for (const n of signatures.keys()) defined.delete(n);
  const mixed = new Set<string>();
  for (const r of rules) {
    r.head.args.forEach((a, i) => {
      if (a.k !== "var" || has(params, r.head.rel, i) || defined.has(a.name) || mixed.has(`${r.head.rel}/${i}`)) return;
      const { rel, value } = uses(r.body, a.name, params, heads);
      if (!rel || value) return; // `op(f), y = f(2)`: a function out of a row, which is a value
      const other = rules.find((o) => o.head.rel === r.head.rel && (() => { const v = headVar(o, i); return v !== null && uses([o.body, o.head.args.filter((_, j) => j !== i)], v, params, heads).value; })());
      if (!other) return;
      mixed.add(`${r.head.rel}/${i}`);
      fail(`'${a.name}' is used as a relation here, so ${r.head.rel}'s ${ordinal(i)} column would take relations, but the rule on ${lineOf(other.loc)} uses that column as a value`, a.loc);
    });
  }
  if (!params.size) return empty;

  // 2. the definitions, each rule checked against its parameters
  const generics = new Map<string, Generic>();
  const bad = new Set<string>();
  for (const [name, ps] of params) {
    const own = rules.filter((r) => r.head.rel === name);
    const sig = signatures.get(name);
    const g: Generic = {
      name, params: ps, arity: own[0].head.args.length, rules: own, names: [],
      declared: ps.map((i) => declared.get(name)?.get(i)?.args ?? null),
      ...(sig ? { signature: sig } : {}),
      ...(own.some((r) => borrowed.has(r)) ? { library: true as const } : {}),
    };
    g.names = ps.map((i) => { const a = own[0].head.args[i]; return a.k === "var" ? a.name : `#${i + 1}`; });
    if (sig && sig.cols.length !== g.arity) { fail(`'${name}' has ${sig.cols.length} columns in its signature, but ${g.arity} in its rules (${lineOf(own[0].loc)})`, sig.loc); bad.add(name); }
    if (sig) ps.forEach((i, j) => {
      if (!isRelationType(sig.types?.[i])) { fail(`${name}'s ${ordinal(i)} column takes relations (it is used as one on ${lineOf(own[0].loc)}), so the signature must mark it: ${sig.cols[i]}: Relation`, sig.loc); bad.add(name); }
      else if (sig.keys?.includes(i) || sig.lattice?.col === i) { fail(`'${g.names[j]}' takes relations, so it can't be a key or a min or max column`, sig.loc); bad.add(name); }
    });
    for (const r of own) {
      const names: string[] = [];
      for (const i of ps) {
        const a = r.head.args[i];
        const label = `${name}'s ${ordinal(i)} column`;
        if (a?.k !== "var") { fail(`${label} is a relation (it is used as one on ${lineOf(own.find((o) => o.head.args[i]?.k === "var")!.loc)}), so every rule for '${name}' must name it there`, (a ?? r.head).loc); bad.add(name); continue; }
        if (names.includes(a.name)) { fail(`'${a.name}' names two relation parameters of '${name}': give each its own name`, a.loc); bad.add(name); }
        names.push(a.name);
        const u = uses([r.body, r.head.args.filter((_, j) => j !== i)], a.name, params, heads);
        if (u.value) { fail(`'${a.name}' is used here as a value, but ${label} is a relation`, a.loc); bad.add(name); }
      }
      if (r.head.args.length !== g.arity) { fail(`'${name}' has ${g.arity} columns, but here it has ${r.head.args.length}`, r.head.loc); bad.add(name); }
    }
    generics.set(name, g);
  }

  // 3. what a relation argument may name
  const given = givenRelations(ast);
  const known = new Set<string>(given.keys());
  const arity = new Map<string, number>([...given].map(([n, cols]) => [n, cols.length]));
  const aliases = new Map<string, AliasDecl>();
  /** A function given only its inputs is a test: `big(x)` holds when big returns true. */
  const tests = new Map<string, number>();
  const fix = (n: string, k: number) => { if (!arity.has(n)) arity.set(n, k); };
  for (const d of ast.decls) {
    switch (d.k) {
      case "rel": if (!signatures.has(d.name)) { known.add(d.name); arity.set(d.name, d.cols.length); } break;
      case "fn": known.add(d.name); fix(d.name, d.params.length + 1); tests.set(d.name, d.params.length); break;
      case "alias": aliases.set(d.name, d); known.add(d.name); if (d.cols) fix(d.name, d.cols.length); break;
      case "interface": known.add(d.name); fix(d.name, 1); break;
      case "actor":
        known.add(d.name); fix(d.name, 1);
        for (const p of (d.pubs ?? []).map((i) => d.params[i])) { known.add(`${d.name}.${p}`); fix(`${d.name}.${p}`, 2); }
        for (const s of d.state) if (s.pub) { known.add(`${d.name}.${s.name}`); fix(`${d.name}.${s.name}`, 2); }
        break;
      case "rule": if (!generics.has(d.head.rel)) { known.add(d.head.rel); fix(d.head.rel, d.head.args.length); } break;
      case "fact": for (const a of d.atoms) { known.add(a.rel); fix(a.rel, a.args.length); } break;
    }
    walk(d, (o) => {
      if ((o.k === "insert" || o.k === "retract") && o.atom) {
        const a = o.atom as Atom;
        if (generics.has(a.rel)) fail(`'${a.rel}' is computed by its rules for each relation it is given, so it can't be changed with ${o.k === "insert" ? "an insert" : "a delete"}`, a.loc);
        known.add(a.rel); fix(a.rel, a.args.length);
      }
    });
    if (d.k === "fact") for (const a of d.atoms) if (generics.has(a.rel)) fail(`'${a.rel}' is computed by its rules for each relation it is given, so it can't have facts`, a.loc);
    if (d.k === "fn" && generics.has(d.name)) fail(`'${d.name}' takes relations as parameters, so it can't also be declared as a function`, d.loc);
    if (d.k === "rel" && generics.has(d.name) && !signatures.has(d.name)) {
      const g = generics.get(d.name)!;
      fail(`'${d.name}' takes relations as parameters, so it can't also be declared as a table. To give its other columns types, mark the relations: relation ${d.name}(${d.cols.map((c, i) => (g.params.includes(i) ? `${c}: Relation` : c)).join(", ")})`, d.loc);
    }
  }

  // 4. instances, made on demand
  const instances = new Map<string, Instance>();
  const queue: Instance[] = [];
  const depth = new Map<string, number>();
  type Arg = { name: string; text: string };
  /** A relation argument, resolved: `env` holds the parameters in scope. */
  const relArg = (e: Expr, env: ReadonlyMap<string, Arg>, g: Generic, pos: number): Arg => {
    const want = () => `${g.name}(…) takes a relation as '${g.names[g.params.indexOf(pos)]}'`;
    if (e.k === "var") {
      const p = env.get(e.name);
      if (p) return p;
      if (generics.has(e.name)) throw new FloorError(`'${e.name}' needs ${generics.get(e.name)!.params.length === 1 ? "a relation" : "relations"} of its own here, like ${e.name}(${generics.get(e.name)!.names.join(", ")})`, e.loc);
      if (!known.has(e.name)) throw new FloorError(`${want()}, but there is no relation '${e.name}'. ${offer?.(e.name, e.loc.file) ?? "A relation is chosen when the program is written, not by a query."}`, e.loc);
      return { name: canon(e.name), text: e.name };
    }
    if (e.k === "ctor" && !e.args.length && known.has(e.name)) return { name: e.name, text: e.name };
    if (e.k === "ctor" && !e.args.length && ["Number", "String", "Bool", "Any"].includes(e.name)) {
      throw new FloorError(`${want()}, but ${e.name} is a type: it says which values are allowed, not which ones there are. Pass a relation of the values you mean, or a function that tests them.`, e.loc);
    }
    if (e.k === "field" && e.obj.k === "ctor" && !e.obj.args.length) {
      const n = `${e.obj.name}.${e.name}`;
      if (known.has(n)) return { name: n, text: n };
      throw new FloorError(`${want()}, but ${isPrivate(ast, e.obj.name, e.name) ? `'${e.name}' is private to ${e.obj.name}. Write pub before it to let rules read it` : `${e.obj.name} has no field '${e.name}'`}`, e.loc);
    }
    if (e.k === "call" && e.fn.k === "var" && generics.has(e.fn.name)) {
      const h = generics.get(e.fn.name)!;
      if (e.args.length !== h.params.length && e.args.length < h.arity) {
        throw new FloorError(`'${h.name}' takes ${h.params.length} relation${h.params.length === 1 ? "" : "s"} (${h.names.join(", ")}), but here it has ${e.args.length}`, e.loc);
      }
      if (e.args.length === h.params.length) {
        const args = e.args.map((a, i) => relArg(a, env, h, h.params[i]));
        return { name: instantiate(h, args, e.loc).name, text: `${h.name}(${args.map((a) => a.text).join(", ")})` };
      }
    }
    if (e.k === "call" && e.fn.k === "var" && !known.has(e.fn.name)) {
      const from = offer?.(e.fn.name, e.loc.file);
      if (from) throw new FloorError(`${want()}, but there is no relation '${e.fn.name}'. ${from}`, e.loc);
    }
    throw new FloorError(`${want()}: give a relation's name here, like ${g.name}(${withParams(g, g.names, Array(g.arity - g.params.length).fill("…")).join(", ")})`, e.loc);
  };
  /** A plain alias stands for the same rows, so it gives the same instance. */
  const canon = (n: string, seen = new Set<string>()): string => {
    const a = aliases.get(n);
    if (!a || a.cols || seen.has(n)) return n;
    seen.add(n);
    if (generics.has(a.of) && a.args) {
      const g = generics.get(a.of)!;
      if (a.args.length !== g.params.length) return n;
      try { return instantiate(g, a.args.map((x) => ({ name: canon(x, seen), text: x })), a.loc).name; } catch { return n; }
    }
    return a.args ? n : canon(a.of, seen);
  };
  const instantiate = (g: Generic, args: Arg[], loc: Loc): Instance => {
    const name = instanceName(g.name, args.map((a) => a.name));
    const have = instances.get(name);
    if (have) return have;
    const d = 1 + Math.max(0, ...args.map((a) => depth.get(a.name) ?? 0));
    if (d > MAX_DEPTH) throw new FloorError(`Making '${g.name}' for these relations never ends: its rules pass it ever larger relations (${args.map((a) => a.text).join(", ")})`, loc);
    // `edge: Relation(String, String)` says how many columns the relation it is given has
    g.declared.forEach((cols, j) => {
      const n = arity.get(args[j].name);
      if (!cols?.length || n === undefined || n === cols.length || tests.get(args[j].name) === cols.length) return;
      throw new FloorError(`${g.name}(…) declares '${g.names[j]}' as a relation with ${cols.length} column${cols.length === 1 ? "" : "s"}, but '${args[j].text}' has ${n}`, loc);
    });
    // the parameter's arity, wherever the definition uses it as an atom, must be the argument's
    for (const r of g.rules) {
      g.params.forEach((pos, j) => {
        const p = r.head.args[pos];
        if (p?.k !== "var") return;
        const n = arity.get(args[j].name);
        if (n === undefined) return;
        walk(r.body, (o) => {
          if (!isAtom(o) || o.rel !== p.name || o.args.length === n || o.args.length === tests.get(args[j].name)) return;
          throw new FloorError(`${g.name}(…) uses '${p.name}' with ${o.args.length} column${o.args.length === 1 ? "" : "s"} (${lineOf(o.loc)}), but '${args[j].text}' has ${n}`, loc);
        });
      });
    }
    const inst: Instance = {
      name, of: g.name, args: args.map((a) => a.name), shown: args.map((a) => a.text), arity: g.arity - g.params.length, loc,
      ...(g.rules.some((r) => borrowed.has(r)) ? { library: true as const } : {}),
    };
    instances.set(name, inst);
    depth.set(name, d);
    arity.set(name, inst.arity);
    known.add(name);
    queue.push(inst);
    return inst;
  };

  /**
   * `x` with its parameters replaced and every use of a definition made an instance.
   * `show`: write uses back in their generic form, for messages and explanations.
   */
  const subst = <T>(x: T, env: ReadonlyMap<string, Arg>, show: boolean): T => {
    const go = (v: unknown, env: ReadonlyMap<string, Arg>): unknown => {
      if (!v || typeof v !== "object") return v;
      if (Array.isArray(v)) {
        let changed = false;
        const out = v.map((e) => { const n = go(e, env); if (n !== e) changed = true; return n; });
        return changed ? out : v;
      }
      const o = v as Record<string, unknown>;
      if (o.k === "alias") return o;
      if (o.k === "lambda" && (o.params as string[]).some((p) => env.has(p))) {
        env = new Map([...env].filter(([k]) => !(o.params as string[]).includes(k)));
      }
      const rename = (n: string) => { const p = env.get(n); return p ? (show ? p.text : p.name) : n; };
      // a use of a definition: as an atom, or as a call in an expression
      const callee = isAtom(o) ? o.rel : o.k === "call" && (o.fn as Expr).k === "var" ? (o.fn as Extract<Expr, { k: "var" }>).name : null;
      const g = callee !== null ? generics.get(callee) : undefined;
      // a relation the program doesn't have, given one: say that, not that its argument isn't a value
      if (!g && isAtom(o) && !known.has(o.rel) && !env.has(o.rel) && (o.args as Expr[]).some((a) => a.k === "call" && a.fn.k === "var" && generics.get(a.fn.name)?.params.length === a.args.length)) {
        const from = offer?.(o.rel, (o.loc as Loc).file);
        if (from) throw new FloorError(`Unknown relation '${o.rel}'. ${from}`, o.loc as Loc);
      }
      if (g && !bad.has(g.name)) {
        const args = o.args as Expr[];
        const loc = o.loc as Loc;
        if (args.length !== g.arity) {
          if (o.k === "call" && args.length === g.params.length) {
            throw new FloorError(`'${g.name}(…)' with only its relations is a relation, not a value: give its columns too, like ${g.name}(${withParams(g, args.map(() => "…"), Array(g.arity - g.params.length).fill("_")).join(", ")})`, loc);
          }
          throw new FloorError(`'${g.name}' has ${g.arity} columns (${withParams(g, g.names.map((n) => `${n}: a relation`), Array(g.arity - g.params.length).fill("…")).join(", ")}), but here it has ${args.length}`, loc);
        }
        const rels = g.params.map((i) => relArg(args[i], env, g, i));
        const rest = args.filter((_, i) => !g.params.includes(i)).map((a) => go(a, env) as Expr);
        if (show) {
          const shown = withParams(g, rels.map((r) => ({ k: "var", name: r.text, loc }) as Expr), rest);
          return isAtom(o) ? { ...o, args: shown } : { ...o, args: shown };
        }
        const inst = instantiate(g, rels, loc);
        if (isAtom(o)) { const out: Record<string, unknown> = { ...o, rel: inst.name, args: rest }; delete out.dot; delete out.written; return out; }
        return { ...o, fn: { ...(o.fn as object), name: inst.name }, args: rest };
      }
      let out: Record<string, unknown> | null = null;
      for (const [k, val] of Object.entries(o)) {
        if (k === "loc" || k === "c") continue;
        const n = go(val, env);
        if (n !== val) (out ??= { ...o })[k] = n;
      }
      const cur = out ?? o;
      if (isAtom(o) && env.has(o.rel)) out = { ...cur, rel: rename(o.rel) };
      if (o.k === "lookup" && generics.has(o.rel as string)) throw new FloorError(`'${o.rel}' has no key columns, so it can't be looked up with ${o.rel}[…]`, o.loc as Loc);
      if (o.k === "lookup" && env.has(o.rel as string)) out = { ...cur, rel: rename(o.rel as string) };
      if (o.k === "call" && (o.fn as Expr).k === "var" && env.has(callee!)) out = { ...cur, fn: { ...(o.fn as object), name: rename(callee!) } };
      return out ?? o;
    };
    return go(x, env) as T;
  };
  const attempt = <T>(f: () => T, otherwise: T): T => {
    try { return f(); } catch (e) { if (e instanceof FloorError) { report(e); return otherwise; } throw e; }
  };

  // 5. rewrite the program; then write each instance's rules, which may ask for more
  const written = new Map<Decl, Decl>();
  const origin = new Map<Decl, Instance>();
  const fromLibrary = new Map<Decl, RuleDecl>();
  const decls: Decl[] = [];
  for (const d of ast.decls) {
    if (d.k === "rule" && generics.has(d.head.rel)) continue; // a definition: only its instances run
    if (d.k === "rel" && signatures.has(d.name) && generics.has(d.name)) continue; // given to each instance below
    if (d.k === "alias" && !d.args && generics.has(d.of)) {
      const g = generics.get(d.of)!;
      fail(`'${d.of}' takes ${g.params.length === 1 ? "a relation" : "relations"}, so an alias must give ${g.params.length === 1 ? "it" : "them"}: relation ${d.name} = ${d.of}(${g.names.join(", ")})`, d.loc);
      continue;
    }
    if (d.k === "alias" && d.args && (generics.has(d.of) || !d.cols)) {
      const named = attempt(() => nameInstance(d), d);
      decls.push(named);
      if (named !== d) written.set(named, d);
      continue;
    }
    const out = attempt(() => subst(d, new Map(), false), d);
    if (out !== d) written.set(out, d);
    decls.push(out);
  }
  function nameInstance(d: AliasDecl): Decl {
    const g = generics.get(d.of);
    if (!g) throw new FloorError(`'${d.of}' takes no relations as parameters, so name it with ${d.of} alone`, d.loc);
    const args = d.args!;
    const want = d.cols ? g.arity : g.params.length;
    if (args.length !== want) {
      throw new FloorError(d.cols
        ? `'${g.name}' has ${g.arity} columns, ${g.params.length} of them relations, but here it has ${args.length}`
        : `'${g.name}' takes ${g.params.length} relation${g.params.length === 1 ? "" : "s"} (${g.names.join(", ")}), but here it has ${args.length}`, d.loc);
    }
    const relNames = d.cols ? g.params.map((i) => args[i]) : args;
    const rels = relNames.map((n, j) => relArg({ k: "var", name: n, loc: d.loc }, new Map(), g, g.params[j]));
    const inst = instantiate(g, rels, d.loc);
    if (!d.cols) return { k: "alias", name: d.name, of: inst.name, loc: d.loc, ...(d.c ? { c: d.c } : {}) };
    return { k: "alias", name: d.name, of: inst.name, cols: d.cols, args: args.filter((_, i) => !g.params.includes(i)), loc: d.loc, ...(d.c ? { c: d.c } : {}) };
  }
  for (let i = 0; i < queue.length; i++) {
    const inst = queue[i];
    const g = generics.get(inst.of)!;
    // the signature's other columns, with their types, keys and min or max, are the instance's
    const sig = g.signature;
    if (sig && !bad.has(g.name) && (sig.types?.some((t, k) => t && !g.params.includes(k)) || sig.keys || sig.lattice)) {
      const keep = sig.cols.map((_, k) => k).filter((k) => !g.params.includes(k));
      const at = (k: number) => keep.indexOf(k);
      const types = keep.map((k) => sig.types?.[k] ?? null);
      const keys = sig.keys?.map(at);
      const decl: RelDecl = {
        k: "rel", name: inst.name, cols: keep.map((k) => sig.cols[k]), loc: sig.loc,
        ...(types.some((t) => t) ? { types } : {}),
        ...(keys?.length ? { keys } : {}),
        ...(sig.lattice ? { lattice: { ...sig.lattice, col: at(sig.lattice.col) } } : {}),
      };
      written.set(decl, sig);
      decls.push(decl);
    }
    for (const rule0 of g.rules) {
      const env = new Map<string, Arg>();
      // the library's text isn't the program's: its rules are placed where they are used
      const r = borrowed.has(rule0) ? relocate(rule0, inst.loc) : rule0;
      g.params.forEach((pos, j) => {
        const p = r.head.args[pos];
        if (p?.k === "var") env.set(p.name, { name: inst.args[j], text: inst.shown[j] });
      });
      const rule = attempt((): RuleDecl | null => {
        const body = subst(r.body, env, false);
        const head = { ...r.head, rel: inst.name, args: r.head.args.filter((_, k) => !g.params.includes(k)) };
        delete (head as { dot?: true }).dot;
        return { ...r, head, body, types: undefined };
      }, null);
      if (!rule) continue;
      delete rule.types;
      const shownHead = { ...r.head, args: withParams(g, inst.shown.map((t) => ({ k: "var", name: t, loc: r.loc }) as Expr), r.head.args.filter((_, k) => !g.params.includes(k))) };
      written.set(rule, { ...r, head: shownHead, body: attempt(() => subst(r.body, env, true), r.body) });
      origin.set(rule, inst);
      if (borrowed.has(rule0)) fromLibrary.set(rule, rule0);
      decls.push(rule);
    }
  }
  const same = decls.length === ast.decls.length && decls.every((d, i) => d === ast.decls[i]);
  return { ast: same ? ast : { ...ast, decls }, generics, instances, written, origin, library: fromLibrary, shadowed };
}

const isPrivate = (ast: Program, cls: string, field: string) => ast.decls.some((d) => d.k === "actor" && d.name === cls && (d.params.includes(field) || d.state.some((s) => s.name === field)));

/** Where a program first gives `name` a meaning of its own. */
function definitionLoc(ast: Program, name: string): Loc | undefined {
  for (const d of ast.decls) {
    if ((d.k === "rel" || d.k === "fn" || d.k === "alias" || d.k === "interface" || d.k === "actor") && d.name === name) return d.loc;
    if (d.k === "rule" && d.head.rel === name) return d.head.loc;
    if (d.k === "fact") { const a = d.atoms.find((x) => x.rel === name); if (a) return a.loc; }
    if (d.k === "actor") { const f = [...d.params, ...d.state.map((x) => x.name)].find((x) => `${d.name}.${x}` === name); if (f) return d.loc; }
  }
  let at: Loc | undefined;
  for (const d of ast.decls) {
    walk(d, (o) => { if (!at && (o.k === "insert" || o.k === "retract") && (o.atom as Atom | undefined)?.rel === name) at = (o.atom as Atom).loc; });
    if (at) return at;
  }
  return undefined;
}

/**
 * A query from outside the program (the console, a host) with its uses of definitions
 * read as the instances the program has. A query can't make a new instance: that would
 * add rules to a running program.
 */
export function resolveInstances<T>(x: T, g: Generics, alias: (name: string) => string = (n) => n): T {
  if (!g.generics.size) return x;
  const go = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) {
      let changed = false;
      const out = v.map((e) => { const n = go(e); if (n !== e) changed = true; return n; });
      return changed ? out : v;
    }
    const o = v as Record<string, unknown>;
    const callee = isAtom(o) ? o.rel : o.k === "call" && (o.fn as Expr).k === "var" ? (o.fn as Extract<Expr, { k: "var" }>).name : null;
    const gen = callee !== null ? g.generics.get(callee) : undefined;
    if (!gen) {
      let out: Record<string, unknown> | null = null;
      for (const [k, val] of Object.entries(o)) {
        if (k === "loc" || k === "c") continue;
        const n = go(val);
        if (n !== val) (out ??= { ...o })[k] = n;
      }
      return out ?? o;
    }
    const cur = o;
    const args = o.args as Expr[];
    if (args.length !== gen.arity) throw new FloorError(`'${gen.name}' has ${gen.arity} columns, ${gen.params.length} of them relations, but here it has ${args.length}`, o.loc as Loc);
    const relOf = (e: Expr): { name: string; text: string } => {
      if (e.k === "var") return { name: alias(e.name), text: e.name };
      if (e.k === "ctor" && !e.args.length) return { name: e.name, text: e.name };
      if (e.k === "field" && e.obj.k === "ctor") return { name: `${e.obj.name}.${e.name}`, text: `${e.obj.name}.${e.name}` };
      if (e.k === "call" && e.fn.k === "var" && g.generics.has(e.fn.name)) {
        const inner = e.args.map(relOf);
        const name = instanceName(e.fn.name, inner.map((a) => a.name));
        return { name, text: `${e.fn.name}(${inner.map((a) => a.text).join(", ")})` };
      }
      // A definition the program never uses (a library one it doesn't name, say) has no instance to read.
      if (e.k === "call" && e.fn.k === "var") {
        const use = `${gen.name}(${gen.params.map((i) => textOf(args[i])).join(", ")})`;
        throw new FloorError(`The program never uses ${use}, so it has no rows. Use it in a rule, or name it: relation … = ${use}`, e.loc);
      }
      throw new FloorError(`'${gen.name}' needs a relation's name here`, e.loc);
    };
    const textOf = (e: Expr): string =>
      e.k === "var" || e.k === "ctor" ? e.name : e.k === "field" && e.obj.k === "ctor" ? `${e.obj.name}.${e.name}` : e.k === "call" && e.fn.k === "var" ? `${e.fn.name}(${e.args.map(textOf).join(", ")})` : "…";
    const rels = gen.params.map((i) => relOf(args[i]));
    const name = instanceName(gen.name, rels.map((r) => r.name));
    // an alias argument names the instance its relation made
    const inst = g.instances.get(name) ?? [...g.instances.values()].find((i) => i.of === gen.name && i.shown.join("\u0001") === rels.map((r) => r.text).join("\u0001"));
    if (!inst) {
      throw new FloorError(`The program never uses ${gen.name}(${rels.map((r) => r.text).join(", ")}), so it has no rows. Use it in a rule, or name it: relation … = ${gen.name}(${rels.map((r) => r.text).join(", ")})`, o.loc as Loc);
    }
    const rest = args.filter((_, i) => !gen.params.includes(i)).map((a) => go(a) as Expr);
    if (isAtom(o)) { const a: Record<string, unknown> = { ...cur, rel: inst.name, args: rest }; delete a.dot; delete a.written; return a; }
    return { ...cur, fn: { ...(cur.fn as object), name: inst.name }, args: rest };
  };
  return go(x) as T;
}

/**
 * The relation a host names as it is written, `reach(trusts)` or `reach(inverse(road))`:
 * the instance the program made for that use. Null if `e` doesn't name a definition. Like
 * a query, this never makes an instance: one the program doesn't use is an error.
 */
export function instanceNamed(e: Expr, g: Generics, alias: (name: string) => string = (n) => n): string | null {
  if (e.k !== "call" || e.fn.k !== "var") return null;
  const gen = g.generics.get(e.fn.name);
  if (!gen) return null;
  if (e.args.length !== gen.params.length) {
    throw new FloorError(`'${gen.name}' takes ${gen.params.length} relation${gen.params.length === 1 ? "" : "s"} (${gen.names.join(", ")}), but here it has ${e.args.length}: name a use like ${gen.name}(${gen.names.join(", ")})`, e.loc);
  }
  const cols = Array.from({ length: gen.arity - gen.params.length }, (_, i): Expr => ({ k: "var", name: `%column${i}`, loc: e.loc }));
  const atom: Atom = { rel: gen.name, args: withParams(gen, e.args, cols), loc: e.loc };
  return resolveInstances(atom, g, alias).rel;
}

/**
 * The expressions under `x` that name relations rather than values: a definition's
 * relation parameters in its heads, and what is passed at those columns. A callee the
 * program doesn't define (one from the library) is taken to take relations wherever it
 * is given the name of one. Notation uses this, to leave relation names unmarked.
 */
export function relationRefs(x: unknown, params: ReadonlyMap<string, readonly number[]>, defined: ReadonlySet<string>, isFn: (n: string) => boolean): Set<Expr> {
  const out = new Set<Expr>();
  const named = (e: Expr): boolean =>
    (e.k === "var" && defined.has(e.name)) || (e.k === "call" && e.fn.k === "var" && !defined.has(e.fn.name) && !isFn(e.fn.name) && e.args.some(named));
  const relArg = (e: Expr) => {
    if (e.k === "var") out.add(e);
    else if (e.k === "call" && e.fn.k === "var") e.args.forEach(relArg);
  };
  walk(x, (o) => {
    if (o.k === "rule") {
      const head = o.head as Atom;
      params.get(head.rel)?.forEach((i) => { if (head.args[i]?.k === "var") out.add(head.args[i]); });
    }
    if (!isAtom(o) && o.k !== "call") return;
    const fn = o.k === "call" ? (o.fn as Expr) : null;
    const callee = isAtom(o) ? o.rel : fn!.k === "var" ? fn!.name : null;
    if (callee === null) return;
    const args = o.args as Expr[];
    const ps = params.get(callee) ?? (!defined.has(callee) && !isFn(callee) ? args.flatMap((a, i) => (named(a) ? [i] : [])) : []);
    ps.forEach((i) => { if (args[i]) relArg(args[i]); });
  });
  return out;
}

/** `x` with every location in it moved to `loc`. */
function relocate<T>(x: T, loc: Loc): T {
  const go = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(go);
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = k === "loc" ? loc : k === "c" ? undefined : go(val);
    delete out.c;
    return out;
  };
  return go(x) as T;
}

/** Names a program gives relations, before any definition is expanded. */
export function definedNames(ast: Program): Set<string> {
  const out = new Set<string>(["now"]);
  for (const d of ast.decls) {
    if (d.k === "rel" || d.k === "fn" || d.k === "alias" || d.k === "interface" || d.k === "actor") out.add(d.name);
    if (d.k === "fact") d.atoms.forEach((a) => out.add(a.rel));
    if (d.k === "actor") [...d.params, ...d.state.map((x) => x.name)].forEach((f) => out.add(`${d.name}.${f}`));
    walk(d, (o) => { if ((o.k === "insert" || o.k === "retract") && o.atom) out.add((o.atom as Atom).rel); });
  }
  return out;
}

/** `x` with each instance written as its definition given relations: reach[road](a, b) as reach(road, a, b). */
export function showInstances<T>(x: T, g: Generics): T {
  if (!g.instances.size) return x;
  const go = (v: unknown): unknown => {
    if (!v || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(go);
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) out[k] = k === "loc" || k === "c" ? val : go(val);
    const inst = isAtom(o) ? g.instances.get(o.rel) : undefined;
    const def = inst && g.generics.get(inst.of);
    if (inst && def) {
      out.rel = inst.of;
      out.args = withParams(def, inst.shown.map((name) => ({ k: "var", name, loc: o.loc }) as Expr), out.args as Expr[]);
      delete out.written;
    }
    return out;
  };
  return go(x) as T;
}

function ordinal(i: number) {
  return ["first", "second", "third", "fourth", "fifth", "sixth"][i] ?? `${i + 1}th`;
}

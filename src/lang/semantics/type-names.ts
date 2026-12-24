// Second names for types.
//
//   type Load(T) is Result(T, LoadFault)
//   fn read(text): Load(Number) is …          fn read(text): Result(Number, LoadFault) is …
//
// `type` with one thing after `is` gives that type another name, as `relation name is other`
// does for a relation. It is only a name: each use is written out before anything else reads
// the program, so the two mean the same everywhere, and what Floor says about a value uses
// the type itself. A type of its own, that can't be mixed with another, is a `record`.

import type { Decl, Program, TypeExpr } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { ownName } from "./values.ts";

type Alias = Extract<Decl, { k: "typealias" }>;
type Named = Extract<TypeExpr, { k: "tname" }>;

export interface TypeNames {
  ast: Program;
  /** each declaration that changed -> as it was written */
  written: Map<Decl, Decl>;
  /** what each name stands for, with Any for its parameters */
  meaning: Map<string, TypeExpr>;
}

/** The place of a parameter in what a name stands for. No type can have such a name. */
const place = (i: number) => `%${i}`;

export function expandTypeNames(ast: Program, builtin: ReadonlyMap<string, number>, report: (e: FloorError) => void): TypeNames {
  const written = new Map<Decl, Decl>(), meaning = new Map<string, TypeExpr>();
  const aliases = new Map<string, Alias>();
  const fail = (message: string, loc: Loc) => report(new FloorError(message, loc, "check"));
  for (const d of ast.decls) {
    if (d.k !== "typealias") continue;
    const name = ownName(d.name);
    if (builtin.has(d.name)) fail(`'${name}' is a built-in type; give this one another name`, d.loc);
    const same = ast.decls.find((x) => x !== d && (x.k === "typealias" || x.k === "type" || x.k === "actor" || x.k === "interface") && x.name === d.name);
    if (same) { if (!aliases.has(d.name)) fail(`'${name}' is also the name of ${same.k === "actor" ? "an actor class" : same.k === "interface" ? "an interface" : "another type"}. Give this one another name.`, d.loc); }
    d.params.forEach((p, i) => {
      if (d.params.indexOf(p) !== i) fail(`${name} has two parameters called ${p}`, d.loc);
      if (builtin.has(p)) fail(`'${p}' is a built-in type, so a parameter can't have that name. Call it T, for example.`, d.loc);
    });
    aliases.set(d.name, d);
  }
  if (!aliases.size) return { ast, written, meaning };

  /** `t` with each named type replaced by what `f` gives for it, if anything. The same object if nothing is. */
  const map = (t: TypeExpr, f: (t: Named) => TypeExpr | null): TypeExpr => {
    const each = (ts: TypeExpr[]) => { const out = ts.map((x) => map(x, f)); return out.every((x, i) => x === ts[i]) ? ts : out; };
    switch (t.k) {
      case "tname": { const to = f(t); if (to) return to; const args = each(t.args); return args === t.args ? t : { ...t, args }; }
      case "tlist": { const elem = map(t.elem, f); return elem === t.elem ? t : { ...t, elem }; }
      case "tfixed": { const items = each(t.items); return items === t.items ? t : { ...t, items }; }
      case "tunion": { const alts = each(t.alts); return alts === t.alts ? t : { ...t, alts }; }
      case "trec": {
        const tys = each(t.fields.map((x) => x.ty));
        return tys.every((x, i) => x === t.fields[i].ty) ? t : { ...t, fields: t.fields.map((x, i) => ({ ...x, ty: tys[i] })) };
      }
    }
  };
  const any = (loc: Loc): TypeExpr => ({ k: "tname", name: "Any", args: [], loc });

  /** What an alias stands for, with places for its parameters. */
  const bodies = new Map<string, TypeExpr>();
  const open = new Set<string>();
  const body = (d: Alias): TypeExpr => {
    let out = bodies.get(d.name);
    if (out) return out;
    open.add(d.name);
    out = write(d.of, d.params);
    open.delete(d.name);
    bodies.set(d.name, out);
    return out;
  };
  /** A type as it is written in the program, with every second name written out. */
  const write = (t: TypeExpr, params: readonly string[] = []): TypeExpr => map(t, (x) => {
    const i = params.indexOf(x.name);
    if (i >= 0) {
      if (x.args.length) fail(`${x.name} stands for a type here, so it takes no arguments`, x.loc);
      return { ...x, name: place(i), args: [] };
    }
    if (x.name === "Relation" && open.size) {
      fail("'Relation' marks a column that takes a relation. It is no type of a value, so it can't have a second name", x.loc);
      return any(x.loc);
    }
    const d = aliases.get(x.name);
    if (!d) return null;
    const name = ownName(d.name), n = d.params.length;
    if (open.has(d.name)) {
      fail(`'${name}' stands for itself. A type that contains itself needs constructors, like Leaf | Node(left, right)`, d.loc);
      return any(x.loc);
    }
    const args = x.args.map((a) => write(a, params));
    if (args.length !== n) {
      fail(n ? `${name} needs ${n} type argument${n === 1 ? "" : "s"}: ${name}(${d.params.join(", ")})` : `'${name}' takes no type arguments`, x.loc);
      return any(x.loc);
    }
    // what is wrong with a use is said of the use, not of the declaration
    const at = (y: TypeExpr): TypeExpr => map({ ...y, loc: x.loc }, (z) => (/^%\d+$/.test(z.name) ? args[Number(z.name.slice(1))] : { ...z, args: z.args.map(at), loc: x.loc }));
    return at(body(d));
  });

  for (const d of aliases.values()) meaning.set(d.name, map(body(d), (x) => (/^%\d+$/.test(x.name) ? any(x.loc) : null)));

  const isType = (o: { k?: unknown }): o is TypeExpr => o.k === "tname" || o.k === "tlist" || o.k === "tfixed" || o.k === "trec" || o.k === "tunion";
  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) { const out = x.map(go); return out.every((v, i) => v === x[i]) ? x : out; }
    if (isType(x)) return write(x);
    let out: Record<string, unknown> | undefined;
    for (const [k, v] of Object.entries(x)) {
      if (k === "loc" || k === "c") continue;
      const to = go(v);
      if (to !== v) (out ??= { ...x })[k] = to;
    }
    return out ?? x;
  };
  const decls = ast.decls.flatMap((d) => {
    if (d.k === "typealias") return [];
    const out = go(d) as Decl;
    if (out !== d) written.set(out, d);
    return [out];
  });
  return { ast: { ...ast, decls }, written, meaning };
}

/** Every type that is named in one. */
export function namesIn(t: TypeExpr): string[] {
  switch (t.k) {
    case "tname": return [t.name, ...t.args.flatMap(namesIn)];
    case "tlist": return namesIn(t.elem);
    case "tfixed": return t.items.flatMap(namesIn);
    case "tunion": return t.alts.flatMap(namesIn);
    case "trec": return t.fields.flatMap((f) => namesIn(f.ty));
  }
}

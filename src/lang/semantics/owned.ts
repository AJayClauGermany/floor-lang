// Tables that belong to an actor.
//
//   actor Desk() {
//     pub relation loan(title key, who)       relation Desk.loan(desk key, title key, who)
//     pub on lend(title, who) {
//       insert loan(title, who)               insert Desk.loan(self, title, who)
//     }
//   }
//   rule busy(who) if Desk.loan(_, _, who)    as it is
//
// A `relation` inside an actor is that actor's own, as its `state` is. It is written out as
// one relation for all actors of the class, whose first column says whose row it is. In the
// actor, the table's name means its own rows. So the engine, explanations and tests see an
// ordinary relation, and the checker only has to say who may write it (checker.ts).
//
// This comes first, before a file is linked with others, so that everything after it finds
// `Desk.loan` where it looks for a relation.

import type { Atom, Decl, Expr, Program, Table } from "../core/model.ts";
import { rewriteDecl, type Rewrite } from "../core/rewrite.ts";

type Actor = Extract<Decl, { k: "actor" }>;
type Rel = Extract<Decl, { k: "rel" }>;

/** What the first column is called: the class, in small letters, unless the table has a column of that name. */
export function ownerColumn(cls: string, cols: readonly string[]): string {
  let name = cls.slice(0, 1).toLowerCase() + cls.slice(1);
  while (cols.includes(name)) name = `_${name}`;
  return name;
}

/** A relation as the program names it: an actor's own table without the owner it stands for, which `less` counts. */
export function asNamed(rel: string, args: readonly Expr[]): { name: string; less: 0 | 1 } {
  const own = args[0]?.k === "self" && args[0].implied;
  return own ? { name: rel.slice(rel.lastIndexOf(".") + 1), less: 1 } : { name: rel, less: 0 };
}

/** What to say of a relation that is given another number of columns than it has. */
export function wrongColumns(rel: string, has: number, args: readonly Expr[]): string {
  const { name, less } = asNamed(rel, args), n = has - less;
  return `Relation '${name}' has ${n} column${n === 1 ? "" : "s"} but here it has ${args.length - less}`;
}

/** Write out the tables in actors. A program that has none is returned as it is. */
export function writeOutTables(ast: Program): Program {
  if (!ast.decls.some((d) => d.k === "actor" && d.tables?.length)) return ast;
  return { ...ast, decls: ast.decls.flatMap((d) => (d.k === "actor" && d.tables?.length ? [...d.tables.map((t) => relation(d, t)), inside(d)] : [d])) };
}

function relation(d: Actor, t: Table): Rel {
  const none = t.cols.map(() => null);
  return {
    k: "rel", name: `${d.name}.${t.name}`, cols: [ownerColumn(d.name, t.cols), ...t.cols],
    types: [{ k: "tname", name: d.name, args: [], loc: t.loc }, ...(t.types ?? none)],
    ...(t.keys ? { keys: [0, ...t.keys.map((i) => i + 1)] } : {}),
    owner: d.name, ...(t.pub ? { shown: true as const } : {}), loc: t.loc,
  };
}

/** The actor without its tables, and with its handlers naming them in full. */
function inside(d: Actor): Actor {
  const { tables, ...rest } = d;
  const own = new Set(tables!.map((t) => t.name));
  const me = (loc: Expr["loc"]): Expr => ({ k: "self", loc, implied: true });
  // `if loan(title, who)`: a table as a condition
  const calls: Rewrite = (e, hidden) => {
    if (e.k !== "call" || e.fn.k !== "var" || !own.has(e.fn.name) || hidden.has(e.fn.name)) return null;
    return { k: "qcall", cls: d.name, name: e.fn.name, args: [me(e.loc), ...e.args], loc: e.loc };
  };
  const go = (x: unknown): unknown => {
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x)) return x.map(go);
    const o = x as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) out[k] = k === "loc" || k === "c" ? v : go(v);
    if (typeof o.rel === "string" && own.has(o.rel)) {
      out.rel = `${d.name}.${o.rel}`;
      if (o.k === "lookup") out.keys = [me(o.loc as Expr["loc"]), ...(out.keys as Expr[])];
      else { delete out.dot; out.args = [me(o.loc as Expr["loc"]), ...(out as unknown as Atom).args]; }
    }
    return out;
  };
  const made = rewriteDecl(rest, calls) as Actor;
  return { ...made, order: made.order?.filter((m) => m !== "t"), handlers: go(made.handlers) as Actor["handlers"] };
}

/**
 * Where a declaration, or a question from outside, reads a table that is private to an actor. The actor reads its own
 * rows; writing isn't reading, so the author can still set a private table up.
 */
export function privateReads(d: Decl | object, hidden: ReadonlyMap<string, string>): { rel: string; loc: Expr["loc"] }[] {
  const out: { rel: string; loc: Expr["loc"] }[] = [];
  const cls = "k" in d && d.k === "actor" ? d.name : undefined;
  const at = (rel: string, first: Expr | undefined, loc: Expr["loc"]) => {
    if (hidden.get(rel) === "table" && !(cls && rel.startsWith(`${cls}.`) && first?.k === "self")) out.push({ rel, loc });
  };
  const go = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(go); return; }
    const o = x as Record<string, unknown>, loc = o.loc as Expr["loc"];
    if (o.k === "insert" || o.k === "retract") { go((o.atom as Atom).args); return; }
    if (o.k === "fact") { (o.atoms as Atom[]).forEach((a) => go(a.args)); return; }
    if (o.k === "without" && o.facts) { (o.facts as Atom[]).forEach((a) => go(a.args)); go(o.items); return; }
    if (o.k === "lookup") at(o.rel as string, (o.keys as Expr[])[0], loc);
    else if (o.k === "qcall") at(`${o.cls as string}.${o.name as string}`, (o.args as Expr[])[0], loc);
    else if (o.k === undefined && typeof o.rel === "string" && Array.isArray(o.args)) at(o.rel, o.args[0] as Expr, loc);
    for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") go(v);
  };
  go(d);
  return out;
}

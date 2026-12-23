// EXPERIMENTAL. Not part of Floor: the parser doesn't read this notation.
//
// Tables that belong to an actor (docs/ownership.md). A `relation` inside an actor is that
// actor's own, as its `state` is, and is lowered to one ordinary relation whose first
// column says whose row it is. So the engine, explanations and tests need nothing new.
//
//   actor Desk() {
//     pub relation loan(title key, who)       relation Desk.loan(desk key, title key, who)
//     pub on lend(title, who) {
//       insert loan(title, who)               insert Desk.loan(self, title, who)
//     }
//   }
//   rule busy(who) if Desk.loan(_, _, who)    as it is
//
// Three things are checked:
//   - a handler writes only its own tables: not the world's, nor another actor's;
//   - a table without `pub` is read only by the actor it belongs to;
//   - `at` blocks and facts, which the author writes, may set up any of them.

import { DEFAULT_SYNTAX, FloorError, compileModel, type CompileOptions, type CompiledProgram, type Decl, type Program } from "../src/lang/index.ts";

type Rel = Extract<Decl, { k: "rel" }>;
interface Table { cls: string; pub: boolean; decl: Rel }

const TABLE = /^(\s+)(pub )?relation (\w+)\((.*)\)\s*(\/\/.*)?$/;

/** Read a program with tables inside its actors, and give the program it stands for. */
export function lowerOwned(source: string): Program {
  const tables: Table[] = [];
  let cls: string | undefined;
  const rest = source.split("\n").map((line) => {
    const opens = /^(?:pub )?actor (\w+)/.exec(line);
    if (opens) cls = /\}\s*$/.test(line) ? undefined : opens[1];
    else if (line.startsWith("}")) cls = undefined;
    const m = cls ? TABLE.exec(line) : null;
    if (!m) return line;
    const keyed = /\bkey\b/.test(m[4]);
    const decl = DEFAULT_SYNTAX.parse(`relation ${m[3]}(owner${keyed ? " key" : ""}, ${m[4]})`).decls[0] as Rel;
    tables.push({ cls: cls!, pub: !!m[2], decl: { ...decl, name: `${cls}.${m[3]}` } });
    return "";
  }).join("\n");

  const ast = DEFAULT_SYNTAX.parse(rest);
  const owned = new Map(tables.map((t) => [t.decl.name, t]));
  const decls = ast.decls.map((d): Decl => {
    const inside = d.k === "actor" ? d.name : undefined;
    return visit(d, inside, owned) as Decl;
  });
  return { ...ast, decls: [...tables.map((t) => t.decl), ...decls] };
}

/** Rename an actor's own tables in it, and check who writes and who reads. */
function visit(node: unknown, inside: string | undefined, owned: Map<string, Table>): unknown {
  if (Array.isArray(node)) return node.map((x) => visit(x, inside, owned));
  if (!node || typeof node !== "object") return node;
  const n = node as Record<string, any>;
  const mine = (name: string) => (inside && owned.has(`${inside}.${name}`) ? `${inside}.${name}` : undefined);
  const self = { k: "self", loc: n.loc };
  const kids = () => Object.fromEntries(Object.entries(n).map(([k, v]) => [k, k === "loc" ? v : visit(v, inside, owned)])) as any;
  const mayRead = (name: string) => {
    const t = owned.get(name);
    if (t && !t.pub && t.cls !== inside) throw new FloorError(`'${name}' is private to ${t.cls}: mark it 'pub' to let others read it`, n.loc);
  };

  if (inside && (n.k === "insert" || n.k === "retract") && !mine(n.atom.rel)) {
    throw new FloorError(owned.has(n.atom.rel)
      ? `${inside} can't change '${n.atom.rel}': it belongs to ${owned.get(n.atom.rel)!.cls}. Send it a message`
      : `${inside} can't change '${n.atom.rel}': it belongs to the world. Declare it inside ${inside}, or send its owner a message`, n.atom.loc);
  }
  if (typeof n.rel === "string" && Array.isArray(n.args)) { // an atom
    const own = mine(n.rel);
    if (own) return { ...kids(), rel: own, args: [self, ...(visit(n.args, inside, owned) as unknown[])] };
    mayRead(n.rel);
  }
  if (n.k === "lookup") {
    const own = mine(n.rel);
    if (own) return { ...kids(), rel: own, keys: [self, ...(visit(n.keys, inside, owned) as unknown[])] };
    mayRead(n.rel);
  }
  if (n.k === "call" && n.fn.k === "var" && mine(n.fn.name)) { // a table as a condition
    return { k: "qcall", cls: inside, name: n.fn.name, args: [self, ...(visit(n.args, inside, owned) as unknown[])], loc: n.loc };
  }
  if (n.k === "qcall") mayRead(`${n.cls}.${n.name}`);
  return kids();
}

export const compileOwned = (source: string, opts: CompileOptions = {}): CompiledProgram => compileModel(lowerOwned(source), opts);

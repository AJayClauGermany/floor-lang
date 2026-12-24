// Function and handler clauses: ordered patterns and guards on the arguments.
//
//   on go(Home) { ... }
//   on go(Place(p)) if p != "cave" { ... }
//   on go(to) { ... }
//
// The clauses are tried in order and the first whose patterns match the arguments and
// whose guard holds runs. The checker merges them, before anything else reads the
// program, into one handler whose body is a `match` on the arguments:
//
//   on go(to) { match to { Home: ...  Place(p) if p != "cave": ...  to: ...  _: %noclause } }
//
// A message no clause matches fails like any handler error (Erlang's function_clause):
// the message is logged with the error and the actor's state is unchanged.

import { FloorError, lineOf, type Loc } from "../core/errors.ts";
import type { Annotations, Arm, Decl, EffectKind, Expr, Handler, Program, Stmt } from "../core/model.ts";
import { EFFECTS } from "../core/model.ts";
import { canonical } from "../core/compare.ts";
import { patVars, refs } from "./interp.ts";

/** The name a handler reads the actor that sent its message by: Some(@actor), or None from outside any actor. */
export const SENDER = "sender";

type Fn = Extract<Decl, { k: "fn" }>;
type Clause = Fn | Handler;

/** Plain names (all different) or `_`, and no guard. */
function catchAll(h: Clause): boolean {
  if (h.guard) return false;
  const names = new Set<string>();
  for (const p of h.pats ?? h.params.map((name): Expr => ({ k: "var", name, loc: h.loc }))) {
    if (p.k === "wild") continue;
    if (p.k !== "var" || names.has(p.name)) return false; // go(x, x) only matches equal arguments
    names.add(p.name);
  }
  return true;
}

const arity = (h: Clause) => (h.pats ?? h.params).length;
const isClause = (h: Clause) => !!(h.pats || h.guard || new Set(h.params).size !== h.params.length);

/** Keep the first declaration's position. Ordinary relation rules never enter these groups. */
export function mergeClauses(ast: Program, report: (e: FloorError) => void): { ast: Program; written: Map<Decl, Decl> } {
  const written = new Map<Decl, Decl>();
  const functions = new Map<string, Fn[]>();
  for (const d of ast.decls) if (d.k === "fn") {
    const group = functions.get(d.name);
    if (group) group.push(d);
    else functions.set(d.name, [d]);
  }
  const decls = ast.decls.flatMap((d): Decl | Decl[] => {
    if (d.k === "fn") {
      const group = functions.get(d.name)!;
      if (group[0] !== d) return [];
      if (group.length === 1 && !isClause(d)) return d;
      const { subject, arms, fail, ...signature } = merge<Expr>(null, group, report);
      let ret = d.ret;
      for (const c of group) {
        if (ret && c.ret && canonical(ret) !== canonical(c.ret)) {
          report(new FloorError(`The clauses of ${d.name} give different return types`, c.loc, "check"));
        }
        ret ??= c.ret;
      }
      arms.push({ pat: { k: "wild", loc: d.loc }, body: fail });
      const out: Fn = { k: "fn", ...signature, ret, body: { k: "match", e: subject, arms, loc: d.loc }, ...(d.lib ? { lib: true as const } : {}) };
      written.set(out, d);
      return out;
    }
    if (d.k !== "actor") return d;
    const groups = new Map<string, Handler[]>();
    for (const h of d.handlers) groups.set(h.name, [...(groups.get(h.name) ?? []), h]);
    if ([...groups.values()].every((g) => g.length === 1 && !isClause(g[0]))) return d;
    const handlers: Handler[] = [];
    const done = new Set<string>();
    for (const h of d.handlers) {
      if (done.has(h.name)) continue;
      done.add(h.name);
      const g = groups.get(h.name)!;
      if (g.length === 1 && !isClause(h)) { handlers.push(h); continue; }
      const { subject, arms, fail, ...signature } = merge<Stmt[]>(d.name, g, report);
      const loc = h.loc;
      arms.push({ pat: { k: "wild", loc }, body: [{ k: "let", pat: { k: "wild", loc }, e: fail, loc }] });
      handlers.push({ ...signature, ...(g.some((c) => c.pub) ? { pub: true as const } : {}), body: [{ k: "match", e: subject, arms, loc }] });
    }
    const out: Decl = { ...d, handlers, order: d.order && dropRepeats(d.order, d.handlers) };
    written.set(out, d);
    return out;
  });
  return { ast: written.size ? { ...ast, decls } : ast, written };
}

/** The member order without the later clauses, which merged into the first. */
function dropRepeats(order: ("s" | "t" | "h")[], handlers: Handler[]): ("s" | "t" | "h")[] {
  const seen = new Set<string>();
  let hi = 0;
  return order.filter((k) => {
    if (k !== "h") return true;
    const h = handlers[hi++];
    if (!h || seen.has(h.name)) return false;
    seen.add(h.name);
    return true;
  });
}

function merge<B extends Expr | Stmt[]>(actor: string | null, clauses: (Clause & { body: B })[], report: (e: FloorError) => void) {
  const first = clauses[0];
  const k = arity(first);
  const loc = first.loc;
  const what = actor ? `${actor}.${first.name}` : first.name;
  let all: Loc | null = null; // the clause that matches everything, once there is one
  for (const c of clauses) {
    if (arity(c) !== k) {
      report(new FloorError(`Every clause of ${what} must take the same number of arguments: this one takes ${arity(c)}, the first takes ${k}`, c.loc, "check"));
    } else if (all) {
      report(new FloorError(`This clause of ${what} never runs: the clause at ${lineOf(all)} handles every ${first.name} ${actor ? "message" : "call"}`, c.loc, "check"));
    } else if (catchAll(c)) all = c.loc;
  }
  const declared = clauses.filter((c) => c.effects);
  if (declared.length && declared.length < clauses.length) {
    report(new FloorError(`Declare effects (!) on every clause of ${what}, or on none`, clauses.find((c) => !c.effects)!.loc, "check"));
  }
  const effects: EffectKind[] | undefined = declared.length ? EFFECTS.filter((e) => declared.some((c) => c.effects!.includes(e))) : undefined;

  // parameters: the name the clauses give each position (the first one that names it)
  const pats = (c: Clause): Expr[] => c.pats ?? c.params.map((name) => ({ k: "var", name, loc: c.loc }));
  // These names are also public graph columns. Avoid duplicates and don't let a
  // name from one function clause capture a free reference in a different one.
  const taken = new Set<string>();
  for (const c of clauses) if ("k" in c) {
    const bound = new Set<string>();
    for (const p of pats(c)) patVars(p, bound);
    refs(c.body, taken, bound);
    if (c.guard) refs(c.guard, taken, bound);
  }
  const params = Array.from({ length: k }, (_, i) => {
    let name = `arg${i + 1}`;
    for (const c of clauses) {
      const p = pats(c)[i];
      if (p?.k === "var" && !taken.has(p.name)) { name = p.name; break; }
    }
    while (taken.has(name)) name = "_" + name;
    taken.add(name);
    return name;
  });
  const types: Annotations = Array.from({ length: k }, () => null);
  for (const c of clauses) {
    c.types?.forEach((t, i) => {
      if (!t || i >= k) return;
      if (types[i] && canonical(types[i]) !== canonical(t)) {
        report(new FloorError(`The clauses of ${what} give ${params[i]} different types: give it one type, or annotate one clause`, c.loc, "check"));
      } else types[i] ??= t;
    });
  }

  const v = (n: string): Expr => ({ k: "var", name: n, loc });
  const list = (items: Expr[]): Expr => ({ k: "list", items, loc });
  const subject = k === 1 ? v(params[0]) : list(params.map(v));
  const arms: Arm<B>[] = clauses.filter((c) => arity(c) === k).map((c) => ({
    pat: k === 1 ? pats(c)[0] : list(pats(c)),
    ...(c.guard ? { guard: c.guard } : {}),
    body: c.body,
  }));
  // The last arm fails. After a clause that matches everything it never runs, but it
  // marks the match as merged clauses, whose subject is a list of exactly k arguments.
  const fail: Expr = { k: "call", fn: v("%noclause"), args: [{ k: "str", parts: [first.name], loc }, list(params.map(v))], loc };
  return {
    name: first.name,
    params,
    ...(types.some((t) => t) ? { types } : {}),
    ...(effects ? { effects } : {}),
    subject, arms, fail,
    loc,
    ...(first.c ? { c: first.c } : {}),
  };
}

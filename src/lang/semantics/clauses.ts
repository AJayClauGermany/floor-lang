// Handler clauses, as in Erlang: several handlers for one message, with patterns and guards.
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

import { FloorError, type Loc } from "../core/errors.ts";
import type { Annotations, Arm, Decl, EffectKind, Expr, Handler, Program, Stmt } from "../core/model.ts";
import { EFFECTS } from "../core/model.ts";
import { canonical } from "../core/compare.ts";

/** The name a handler reads the actor that sent its message by: Some(@actor), or None from outside any actor. */
export const SENDER = "sender";

/** A clause that matches every message of its name: plain names (all different) or `_`, and no guard. */
function catchAll(h: Handler): boolean {
  if (h.guard) return false;
  const names = new Set<string>();
  for (const p of h.pats ?? h.params.map((name): Expr => ({ k: "var", name, loc: h.loc }))) {
    if (p.k === "wild") continue;
    if (p.k !== "var" || names.has(p.name)) return false; // go(x, x) only matches equal arguments
    names.add(p.name);
  }
  return true;
}

const arity = (h: Handler) => (h.pats ?? h.params).length;
const isClause = (h: Handler) => !!(h.pats || h.guard);

/** Merge each actor's clauses into one handler per message. */
export function mergeClauses(ast: Program, report: (e: FloorError) => void): { ast: Program; written: Map<Decl, Decl> } {
  const written = new Map<Decl, Decl>();
  const decls = ast.decls.map((d) => {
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
      handlers.push(g.length === 1 && !isClause(g[0]) ? g[0] : merge(d.name, g, report));
    }
    const out: Decl = { ...d, handlers, order: d.order && dropRepeats(d.order, d.handlers) };
    written.set(out, d);
    return out;
  });
  return { ast: written.size ? { ...ast, decls } : ast, written };
}

/** The member order without the later clauses, which merged into the first. */
function dropRepeats(order: ("s" | "h")[], handlers: Handler[]): ("s" | "h")[] {
  const seen = new Set<string>();
  let hi = 0;
  return order.filter((k) => {
    if (k === "s") return true;
    const h = handlers[hi++];
    if (!h || seen.has(h.name)) return false;
    seen.add(h.name);
    return true;
  });
}

function merge(actor: string, clauses: Handler[], report: (e: FloorError) => void): Handler {
  const first = clauses[0];
  const k = arity(first);
  const loc = first.loc;
  const what = `${actor}.${first.name}`;
  let all: Loc | null = null; // the clause that matches everything, once there is one
  for (const c of clauses) {
    if (arity(c) !== k) {
      report(new FloorError(`Every clause of ${what} must take the same number of arguments: this one takes ${arity(c)}, the first takes ${k}`, c.loc, "check"));
    } else if (all) {
      report(new FloorError(`This clause of ${what} never runs: the clause at line ${all.line} handles every ${first.name} message`, c.loc, "check"));
    } else if (catchAll(c)) all = c.loc;
  }
  const declared = clauses.filter((c) => c.effects);
  if (declared.length && declared.length < clauses.length) {
    report(new FloorError(`Declare effects (!) on every clause of ${what}, or on none`, clauses.find((c) => !c.effects)!.loc, "check"));
  }
  const effects: EffectKind[] | undefined = declared.length ? EFFECTS.filter((e) => declared.some((c) => c.effects!.includes(e))) : undefined;

  // parameters: the name the clauses give each position (the first one that names it)
  const pats = (c: Handler): Expr[] => c.pats ?? c.params.map((name) => ({ k: "var", name, loc: c.loc }));
  const params = Array.from({ length: k }, (_, i) => {
    for (const c of clauses) { const p = pats(c)[i]; if (p?.k === "var") return p.name; }
    return `arg${i + 1}`;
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
  const arms: Arm<Stmt[]>[] = clauses.filter((c) => arity(c) === k).map((c) => ({
    pat: k === 1 ? pats(c)[0] : list(pats(c)),
    ...(c.guard ? { guard: c.guard } : {}),
    body: c.body,
  }));
  // The last arm fails. After a clause that matches everything it never runs, but it
  // marks the match as merged clauses, whose subject is a list of exactly k arguments.
  const fail: Expr = { k: "call", fn: v("%noclause"), args: [{ k: "str", parts: [first.name], loc }, list(params.map(v))], loc };
  arms.push({ pat: { k: "wild", loc }, body: [{ k: "let", pat: { k: "wild", loc }, e: fail, loc }] });
  return {
    name: first.name,
    params,
    ...(types.some((t) => t) ? { types } : {}),
    ...(effects ? { effects } : {}),
    body: [{ k: "match", e: subject, arms, loc }],
    loc,
    ...(first.c ? { c: first.c } : {}),
  };
}

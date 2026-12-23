// A check that two messages can both pass.
//
//   pub on add(student, grade) if enrolled[self, student] = None {
//     insert enrolled(self, student, grade)
//   }
//
// Handlers read the tables as they were when the tick began. So two `add` messages in one
// tick both find no row, both pass, and both insert: under a key the second replaces the
// first, and otherwise both rows stay. An actor's own state has no such gap, since each
// message sees it as the last one left it. So a handler that looks a row up, and inserts
// another where it looked, gets a warning.
//
// Only what is written in the handler itself is looked at: a check behind a function or a
// rule isn't followed. A row that is the same whichever message inserts it is no problem,
// since inserting it twice is inserting it once.

import type { Expr, Program, Stmt } from "../core/model.ts";
import { canonical } from "../core/compare.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { patVars } from "./interp.ts";
import { ownName } from "./values.ts";

/** A place in a table that a condition looks at: an expression for each column it fixes, and nothing for the others. */
interface Look { rel: string; cols: (Expr | undefined)[]; loc: Loc }

/** Every table's number of columns and its key columns. */
type Tables = { get(rel: string): { arity: number; keys?: number[] } | undefined };

export function raceWarnings(ast: Program, tables: Tables, word: (w: "insert" | "state") => string): FloorError[] {
  const out: FloorError[] = [];
  for (const d of ast.decls) {
    if (d.k !== "actor") continue;
    const own = new Set(d.params);
    for (const h of d.handlers) {
      const known = new Set<string>([...own, ...d.state.map((s) => s.name), ...h.params, ...(h.pats ?? []).flatMap((p) => [...patVars(p)])]);
      const warned = new Set<string>();
      const block = (stmts: Stmt[], looks: Look[], scope: Set<string>) => {
        scope = new Set(scope);
        for (const s of stmts) switch (s.k) {
          case "let": patVars(s.pat).forEach((v) => scope.add(v)); break;
          case "if": {
            const more = [...looks, ...looked(s.cond, tables, scope)];
            block(s.then, more, scope);
            if (s.else) block(s.else, more, scope);
            break;
          }
          case "match": {
            const more = [...looks, ...looked(s.e, tables, scope)];
            for (const a of s.arms) {
              const inner = new Set([...scope, ...patVars(a.pat)]);
              block(a.body, a.guard ? [...more, ...looked(a.guard, tables, inner)] : more, inner);
            }
            break;
          }
          case "for": block(s.block, looks, new Set([...scope, ...s.body.flatMap((it) => (it.k === "atom" ? it.atom.args.flatMap((a) => [...patVars(a)]) : it.k === "in" || it.k === "bind" ? [...patVars(it.pat)] : []))])); break;
          case "insert": {
            const { rel, args } = s.atom;
            const look = looks.find((l) => l.rel === rel && sameplace(l, args, own));
            if (!look || warned.has(rel)) break;
            warned.add(rel);
            out.push(new FloorError(
              `Two ${h.name} messages in one tick can both pass this check, and both ${word("insert")} into '${ownName(rel)}': each sees the table as it was when the tick began. Keep what is checked in the actor's ${word("state")}, which each message sees as the last one left it`,
              look.loc, "check"));
          }
        }
      };
      block(h.body, h.guard ? looked(h.guard, tables, known) : [], known);
    }
  }
  return out;
}

/** Does the row go where the check looked, with something in it that another message could give differently? */
function sameplace(l: Look, args: Expr[], own: ReadonlySet<string>): boolean {
  let differs = false;
  for (const [i, a] of args.entries()) {
    const c = l.cols[i];
    if (c) { if (canonical(c) !== canonical(a)) return false; }
    else if (varies(a, own)) differs = true;
  }
  return differs;
}

/** Can the value be another one for another message? Not if it is written out, or the actor was given it. */
function varies(e: Expr, own: ReadonlySet<string>): boolean {
  let found = false;
  walk(e, (x) => { if (x.k === "self" || (x.k === "var" && !own.has(x.name))) found = true; });
  return found;
}

/** The places in tables that an expression looks at. A name that isn't in scope is one the look gives a value. */
function looked(e: Expr, tables: Tables, scope: ReadonlySet<string>): Look[] {
  const out: Look[] = [];
  const at = (rel: string, args: Expr[], loc: Loc) => {
    if (tables.get(rel)?.arity !== args.length) return;
    out.push({ rel, loc, cols: args.map((a) => (a.k === "wild" || [...patVars(a)].some((v) => !scope.has(v)) ? undefined : a)) });
  };
  walk(e, (x) => {
    if (x.k === "call" && x.fn.k === "var" && !scope.has(x.fn.name)) at(x.fn.name, x.args, x.loc);
    if (x.k === "qcall") at(`${x.cls}.${x.name}`, x.args, x.loc);
    if (x.k === "lookup") {
      const t = tables.get(x.rel);
      if (t?.keys?.length === x.keys.length) out.push({ rel: x.rel, loc: x.loc, cols: Array.from({ length: t.arity }, (_, i) => x.keys[t.keys!.indexOf(i)]) });
    }
  }, (rel, args, loc) => at(rel, args, loc));
  return out;
}

/** Every expression in one, and every atom of a query in it. */
function walk(x: unknown, expr: (e: Expr) => void, atom?: (rel: string, args: Expr[], loc: Loc) => void): void {
  if (!x || typeof x !== "object") return;
  if (Array.isArray(x)) { for (const v of x) walk(v, expr, atom); return; }
  const o = x as Record<string, unknown>;
  if (typeof o.k === "string") expr(o as unknown as Expr);
  else if (typeof o.rel === "string" && Array.isArray(o.args)) atom?.(o.rel, o.args as Expr[], o.loc as Loc);
  for (const [k, v] of Object.entries(o)) if (k !== "loc" && k !== "c") walk(v, expr, atom);
}

// EXPERIMENTAL. Not part of Floor: nothing in src/ uses it.
//
// docs/list-comprehensions.md, option A: a comprehension or a `for` block that goes through
// a list keeps the list's order and its repeats. A relation has neither, so its rows still
// come sorted, each once.
//
// This is a rewrite into today's Floor. A query's solutions are told apart, and sorted, by
// their variables in the order they are written. So it is enough to give each list element
// a variable for its place, in front of the pattern:
//
//   [c for c in letters]      becomes      [c for [i, c] in numbered(letters)]
//
// `x in xs` only goes through the list if it is what gives x its value. If something
// written before it does, or the code around it, it asks whether x is in the list.

import type { BodyItem, Expr, Program, Stmt } from "../src/lang/core/model.ts";

type Names = ReadonlySet<string>;
type Node = { k?: string } & Record<string, unknown>;

/** The program with every list source numbered, and how many there were. */
export function keepLists(ast: Program): { ast: Program; numbered: number; asked: number } {
  let numbered = 0, asked = 0;

  /** The names a pattern or query uses, leaving out what is local to a comprehension or lambda inside it. */
  const names = (x: unknown, out = new Set<string>()): Set<string> => {
    if (Array.isArray(x)) for (const y of x) names(y, out);
    else if (x && typeof x === "object") {
      const n = x as Node;
      if (n.k === "var") out.add(n.name as string);
      else if (n.k === "call") { if ((n.fn as Node).k !== "var") names(n.fn, out); names(n.args, out); }
      else if (n.k !== "comp" && n.k !== "lambda") for (const [key, v] of Object.entries(n)) if (key !== "loc" && key !== "c") names(v, out);
    }
    return out;
  };
  const plus = (a: Names, b: Iterable<string>): Names => new Set([...a, ...b]);
  const hasWild = (x: unknown): boolean => Array.isArray(x) ? x.some(hasWild) : !!x && typeof x === "object" && ((x as Node).k === "wild" || Object.entries(x).some(([key, v]) => key !== "loc" && hasWild(v)));

  const builtin = (name: string, args: Expr[], e: Expr): Expr => ({ k: "call", fn: { k: "var", name: `%${name}`, loc: e.loc }, args, loc: e.loc });

  /** The items of a query that lists its solutions. */
  const sources = (body: BodyItem[], outer: Names): BodyItem[] => {
    const inside = plus(outer, names(body));
    let known = outer;
    return body.map((it) => {
      const item = go(it, inside);
      if (it.k === "in" && item.k === "in") {
        const own = names(it.pat);
        const gives = [...own].some((n) => !known.has(n)) || hasWild(it.pat);
        known = plus(known, own);
        if (!gives) { asked++; return item; }
        const place: Expr = { k: "var", name: `%place${numbered++}`, loc: it.pat.loc };
        const zero: Expr = { k: "num", v: 0, loc: it.e.loc };
        return { ...item, pat: { k: "list", items: [place, item.pat], loc: it.pat.loc }, e: builtin("zip", [builtin("range", [zero, builtin("len", [item.e], it.e)], it.e), item.e], it.e) };
      }
      if (it.k === "atom" || it.k === "bind") known = plus(known, names(it.k === "atom" ? it.atom.args : [it.pat, it.e]));
      return item;
    });
  };

  const statements = (stmts: Stmt[], outer: Names): Stmt[] => {
    let scope = outer;
    return stmts.map((s): Stmt => {
      const out = s.k === "for" ? { ...s, body: sources(s.body, scope), block: statements(s.block, plus(scope, names(s.body))) } : go(s, scope);
      if (s.k === "let") scope = plus(scope, names(s.pat));
      if (s.k === "spawn") scope = plus(scope, [s.name]);
      return out;
    });
  };

  /** `scope`: the names that have a value where this code runs. */
  function go<T>(x: T, scope: Names): T {
    if (Array.isArray(x)) return (isStatements(x) ? statements(x, scope) : x.map((y) => go(y, scope))) as T;
    if (!x || typeof x !== "object") return x;
    const n = x as unknown as Node;
    if (n.k === "comp") return { ...n, head: go(n.head, plus(scope, names(n.body))), body: sources(n.body as BodyItem[], scope) } as T;
    let inner = scope;
    if (n.k === "lambda") inner = plus(scope, n.params as string[]);
    else if (n.k === "let" && n.body) return { ...n, value: go(n.value, scope), body: go(n.body, plus(scope, names(n.pat))) } as T;
    else if (n.pat && n.body && !n.k) inner = plus(scope, names(n.pat)); // an arm of a match
    else if (Array.isArray(n.params) && n.body) inner = plus(scope, [...(n.params as string[]), ...names(n.pats)]); // a function or handler
    else if (n.k === "actor") inner = plus(scope, [...(n.params as string[]), ...(n.state as { name: string }[]).map((s) => s.name)]);
    else if (DECLS_WITH_QUERIES.has(n.k ?? "")) inner = plus(scope, names(Object.entries(n).filter(([key]) => key !== "block" && key !== "loc").map(([, v]) => v)));
    return Object.fromEntries(Object.entries(n).map(([key, v]) => [key, key === "loc" || key === "c" ? v : go(v, inner)])) as T;
  }

  const out = { ...ast, decls: ast.decls.map((d) => go(d, new Set())) };
  return { ast: out, numbered, asked };
}

/** Declarations whose variables a comprehension inside them can share. */
const DECLS_WITH_QUERIES = new Set(["rule", "never", "warn", "when", "watch", "expect", "check"]);
const STATEMENTS = new Set(["assign", "let", "spawn", "insert", "retract", "send", "emit", "if", "for", "match"]);
const isStatements = (xs: unknown[]): xs is Stmt[] =>
  xs.length > 0 && xs.every((x) => !!x && typeof x === "object" && STATEMENTS.has((x as Node).k ?? "")) && !xs.some((x) => ["let", "if", "match"].includes((x as Node).k!) && !isStatement(x as Node));
/** `let`, `if` and `match` are also expressions, with other parts. */
const isStatement = (n: Node) => n.k === "let" ? "e" in n && !("body" in n) : n.k === "if" ? Array.isArray(n.then) : (n.arms as { body: unknown }[]).every((a) => Array.isArray(a.body));

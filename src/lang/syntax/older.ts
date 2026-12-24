// What older versions of the syntax could also write. Files that say `syntax: 1`, `2` or
// `3` may still use all of it. Each form is read as what replaced it, so nothing after the
// parser knows of them, and `--convert` rewrites them:
//
//   relation r(x) if q                 rule r(x) if q
//   relation r(x) => e                 fn r(x) is e
//   on add() => { n: n + 1 }           on add() { n := n + 1 }
//   scene "The storm" { … }            at "The storm" { … }
//   watch q                            show q
//   expect q by 6                      expect q at t, t <= 6
//   expect p leads to q within 2       expect forall p at t, not p at t - 1 { q at u, u >= t, u <= t + 2 }
//   expect q only after p              expect forall q at t { p at u, u <= t }
//   without at 3 { expect q }          expect q given { without at 3 }
//   historically p(x)                  always_p(x), with two rules over `prev`
//   q(x) since r(x, y)                 q_since_r(x, y), the same
//
// The parser reads each where it stood, if the syntax is `older` (options.ts). Otherwise it
// says what to write.

import type { Atom, BodyItem, Decl, Expr, Setup, Stmt, TestItem, TestQuery, Trivia } from "../core/model.ts";
import { FloorError, type Loc } from "../core/errors.ts";
import { canonical } from "../core/compare.ts";
import { isPattern, patNames } from "../core/rewrite.ts";

const v = (name: string, loc: Loc): Expr => ({ k: "var", name, loc });
const n = (v: number, loc: Loc): Expr => ({ k: "num", v, loc });

/** Names that are nowhere in the file, so they can't mean anything else. */
export type Fresh = (name: string) => string;

/** `expect q by 6`. `expect not q by 6`: at some tick up to 6, q has no answers. */
export function by(q: TestQuery[], neg: boolean, tick: number, loc: Loc, fresh: Fresh): TestQuery[] {
  const t = v(fresh("t"), loc);
  const items: TestQuery[] = neg ? [{ k: "forall", cond: q, then: [{ k: "guard", e: { k: "bool", v: false, loc }, loc }], loc }] : q;
  return [{ k: "at", items, tick: t, loc }, compare("<=", t, n(tick, loc), loc)];
}

/** The response pattern. An answer is owed something when it becomes true, not for every tick it stays so. */
export function leadsTo(p: TestQuery[], q: TestQuery[], within: number | undefined, loc: Loc, fresh: Fresh): TestQuery[] {
  const t = v(fresh("t"), loc), u = v(fresh("u"), loc);
  const only = p.length === 1 ? p[0] : null;
  const notBefore: TestQuery = only?.k === "atom" ? { ...only, k: "not" } : { k: "forall", cond: p, then: [{ k: "guard", e: { k: "bool", v: false, loc }, loc }], loc };
  const cond: TestQuery[] = [{ k: "at", items: p, tick: t, loc }, { k: "at", items: [notBefore], tick: { k: "binary", op: "-", l: t, r: n(1, loc), loc }, loc }];
  const then: TestQuery[] = [{ k: "at", items: q, tick: u, loc }, compare(">=", u, t, loc)];
  if (within !== undefined) then.push(compare("<=", u, { k: "binary", op: "+", l: t, r: n(within, loc), loc }, loc));
  return [{ k: "forall", cond, then, loc }];
}

/** The precedence pattern. */
export function onlyAfter(q: TestQuery[], p: TestQuery[], loc: Loc, fresh: Fresh): TestQuery[] {
  const t = v(fresh("t"), loc), u = v(fresh("u"), loc);
  return [{ k: "forall", cond: [{ k: "at", items: q, tick: t, loc }], then: [{ k: "at", items: p, tick: u, loc }, compare("<=", u, t, loc)], loc }];
}

/** `without … { }`: what is in it, about a world without something. */
export interface Nested { k: "nested"; setup: Setup; items: (TestItem | Nested)[]; loc: Loc; c?: Trivia }

/** Its expectations, each asked in that world. */
export function askedIn(it: Nested, outer: Setup[] = []): TestItem[] {
  const setup = [...outer, it.setup, ...it.items.flatMap((x): Setup[] => (x.k === "given" || x.k === "without" ? [x] : []))];
  return it.items.flatMap((x): TestItem[] => {
    if (x.k === "nested") return askedIn(x, setup);
    if (x.k !== "expect") return [];
    const { at, sceneName, body, ...rest } = x;
    const items: TestQuery[] = at === undefined && sceneName === undefined ? body : [{ k: "at", items: body, tick: n(at ?? 0, x.loc), ...(sceneName !== undefined ? { sceneName } : {}), loc: x.loc }];
    if (x.over && items.length > 1) throw new FloorError("Write this as one query, with 'and' between its parts", x.loc, "syntax");
    // a condition on what the others found is the same in any world
    return [{ ...rest, body: items.map((q) => (q.k === "guard" && !reads(q.e) ? q : { k: "given", items: [q], setup, loc: q.loc })) }];
  });
}
const reads = (x: unknown): boolean => !!x && typeof x === "object" && (["call", "qcall", "lookup", "comp"].includes((x as Expr).k) || Object.values(x).some(reads));

/** `<=` and `>=` as the model has them: the parser reads them as `not` with `>` and `<`. */
function compare(op: "<=" | ">=", l: Expr, r: Expr, loc: Loc): BodyItem {
  return { k: "guard", e: { k: "unary", op: "not", e: { k: "binary", op: op === "<=" ? ">" : "<", l, r, loc }, loc }, loc };
}

/**
 * `on step() => { a: b, b: a + b }` as assignments. The record was computed before any field
 * changed, so a value that reads a field set above it is computed first.
 */
export function nextState(fields: { name: string; value: Expr; loc: Loc }[], fresh: Fresh): Stmt[] {
  const first: Stmt[] = [], then: Stmt[] = [];
  const set = new Set<string>();
  for (const { name, value, loc } of fields) {
    if (set.has(name)) throw new FloorError(`Transition sets '${name}' twice`, value.loc, "syntax");
    let e = value;
    if (mentions(value, set)) {
      const next = fresh(`next_${name}`);
      first.push({ k: "let", pat: v(next, value.loc), e: value, loc: value.loc });
      e = v(next, value.loc);
    }
    set.add(name);
    then.push({ k: "assign", name, e, loc });
  }
  return [...first, ...then];
}

function mentions(x: unknown, names: ReadonlySet<string>): boolean {
  if (!x || typeof x !== "object") return false;
  if (Array.isArray(x)) return x.some((y) => mentions(y, names));
  const o = x as Record<string, unknown>;
  if ((o.k === "var" || o.k === "field") && names.has(o.name as string)) return true;
  return Object.entries(o).some(([k, y]) => k !== "loc" && mentions(y, names));
}

/** `historically` and `since`: each reads a rule of its own, which remembers the last tick. */
export class PastRules {
  private readonly made = new Map<string, string>();
  /** The rules made since they were last taken. */
  private rules: Decl[] = [];

  constructor(private readonly fresh: Fresh) {}

  take(): Decl[] { const out = this.rules; this.rules = []; return out; }

  /** At every tick so far. `params`: the relations the rule around it is given, one of which `a` may be. */
  always(a: Atom, params: ReadonlySet<string>): Atom {
    const loc = a.loc;
    const given = params.has(a.rel) ? [v(a.rel, loc)] : [];
    const id = `${given.length ? "?" : ""}${a.rel}/${a.args.length}`;
    let rel = this.made.get(id);
    if (!rel) {
      this.made.set(id, rel = this.fresh(`always_${short(a.rel)}`));
      const xs = a.args.map((_, i) => v(`x${i + 1}`, loc));
      const now = atom(a.rel, xs, loc);
      this.rule(rel, [...given, ...xs], [now, atom("now", [n(0, loc)], loc)], loc);
      this.rule(rel, [...given, ...xs], [now, { ...atom(rel, [...given, ...xs], loc), prev: true }], loc);
    }
    return { rel, args: [...given, ...a.args], loc };
  }

  /** `from` at some tick, and `hold` at every tick after it. */
  since(hold: Atom, from: Atom, word: string, params: ReadonlySet<string>): Atom {
    const loc = hold.loc;
    for (const a of [...hold.args, ...from.args]) {
      if (!isPattern(a)) throw new FloorError(`Both sides of '${word}' must use names, values and _ as arguments, not expressions: bind the expression elsewhere in the query`, a.loc, "syntax");
    }
    const vars = new Set<string>(), held = new Set<string>();
    from.args.forEach((a) => patNames(a, vars));
    hold.args.forEach((a) => patNames(a, held));
    const missing = [...held].find((x) => !vars.has(x));
    if (missing) throw new FloorError(`In 'q ${word} r', r must name every variable q does, because the answer starts when r holds. '${missing}' is in ${hold.rel} but not in ${from.rel}.`, hold.loc, "syntax");
    const args = [...new Set([hold.rel, from.rel])].filter((r) => params.has(r)).concat(...vars).map((x) => v(x, loc));
    // the parser may read an item twice
    const id = canonical([hold, from]), made = this.made.get(id);
    if (made) return { rel: made, args, loc };
    const rel = this.fresh(`${short(hold.rel)}_since_${short(from.rel)}`);
    this.made.set(id, rel);
    this.rule(rel, args, [atom(from.rel, from.args, from.loc)], loc);
    this.rule(rel, args, [atom(hold.rel, hold.args, loc), { ...atom(rel, args, loc), prev: true }], loc);
    return { rel, args, loc };
  }

  private rule(rel: string, args: Expr[], body: BodyItem[], loc: Loc) {
    this.rules.push({ k: "rule", head: { rel, args, loc }, body, loc });
  }
}

const atom = (rel: string, args: Expr[], loc: Loc): Extract<BodyItem, { k: "atom" }> => ({ k: "atom", atom: { rel, args, loc }, loc });
/** `Bakery.open` as part of a name: `open`. */
const short = (rel: string) => { const s = rel.split(".").pop()!; return s[0].toLowerCase() + s.slice(1); };

// EXPERIMENTAL. Not part of Floor: no syntax reaches this, and nothing in src/ imports it.
//
// Stage 3a of docs/relation-roadmap.md asks whether alternatives can be carried through
// ordinary expressions beyond the query that produced them. This is approach 3 of
// docs/parallel-values.md, written as a small model so its meaning can be tested against
// the other two approaches (today's queries, and a scoped notation lowered into queries:
// experiments/scoped.ts). It is a way to state the semantics, not a design for the runtime.
//
// The model: an expression with alternatives is a relation. Each row is one assignment of
// the choices the expression depends on, and the value it has under that assignment.
// Combining expressions joins their rows on the choices they share, so a choice used twice
// is the same choice, and two choices are two. A constraint filters assignments, not
// values, so it narrows every expression that shares one of its choices. Observing
// projects the rows onto values, at the last moment.

export type Val = number | boolean | string | null;
export type Env = ReadonlyMap<number, Val>;

/** One assignment of choices, and the value under it. `error`: this branch failed. */
export interface Row { env: Env; value: Val; error?: string }

/** Where a choice draws from: values listed, inclusive integer spans (narrowed before they are listed), or an endless sequence. */
export type Domain = { values: Val[] } | { spans: [number, number][] } | { endless: (i: number) => Val };

/**
 * What an observation found. No assignment at all, an error in some branch, a query no
 * strategy supports, a truth value that is neither true nor false, and a search cut off by
 * its budget are different answers. None of them is just an empty list of values.
 */
export interface Outcome {
  values: Val[];
  /** Branches whose computation failed, with the assignment that led there. */
  errors: string[];
  /** Values whose constraints are undefined (as in Floor's well-founded semantics). */
  undefined: Val[];
  status: "complete" | "incomplete" | "unsupported";
  reason?: string;
  /** Rows visited: the work done, to compare strategies. */
  visited: number;
}

/** A third truth value, for a constraint that is neither true nor false. */
export const UNDEFINED = "undefined";

/** What one observation may spend, and what it has spent. */
class Search {
  visited = 0;
  cut = false;
  constructor(readonly budget: number, readonly domains: ReadonlyMap<number, Domain>) {}
  visit(): boolean {
    if (++this.visited > this.budget) { this.cut = true; return false; }
    return true;
  }
}

/**
 * An expression with alternatives. Lazy: rows are made when observed, and each is asked
 * for given the choices already made (`env`), so a choice used again costs one row, not a
 * product.
 */
export class Alt {
  constructor(
    /** The choices it depends on. */
    readonly deps: ReadonlySet<number>,
    readonly rows: (s: Search, env: Env) => Iterable<Row>,
    /** A test of one choice against a constant, kept so a constraint can narrow that choice's spans. */
    readonly bound?: { choice: number; spans: (s: [number, number][]) => [number, number][] },
    /** Set when no evaluation strategy supports the expression. */
    readonly unsupported?: string,
  ) {}
}

/** A scope: the choices made in it and the constraints on them. */
export class World {
  private constructor(
    private readonly counter: { next: number },
    private readonly domains: Map<number, Domain>,
    readonly constraints: readonly Alt[],
  ) {}
  static empty(): World { return new World({ next: 0 }, new Map(), []); }

  /** An ordinary value: a relation with one row and no choices. */
  known(v: Val): Alt {
    return new Alt(new Set(), function* () { yield { env: new Map(), value: v }; });
  }

  /** A new choice from a domain. Each call makes a choice of its own; each use of the result is that one choice. */
  choose(d: Domain): Alt {
    const id = this.counter.next++;
    this.domains.set(id, d);
    return new Alt(new Set([id]), function* (s, env) {
      if (env.has(id)) { yield { env: new Map([[id, env.get(id)!]]), value: env.get(id)! }; return; }
      for (const v of listed(s.domains.get(id) ?? d)) {
        if (!s.visit()) return;
        yield { env: new Map([[id, v]]), value: v };
      }
    });
  }

  /**
   * `let x where rel(x, out)`: a choice whose values a relation finds from its output, if
   * it can run in that direction. `inverse` gives the values, or null when no strategy
   * supports the query. The output must be one known value.
   */
  solve(out: Alt, inverse: (y: Val) => Val[] | null): Alt {
    const o = this.observe([out]);
    const y = single(o);
    if (y === undefined) return new Alt(new Set(), function* () {}, undefined, `the output is not one known value (${whyNotSingle(o)}), and no strategy finds both`);
    const found = inverse(y);
    if (!found) return new Alt(new Set(), function* () {}, undefined, `no strategy runs this relation backwards from ${String(y)}`);
    return this.choose({ values: found });
  }

  /** A deterministic function, per assignment: rows of its arguments are joined on the choices they share. */
  lift(f: (...vs: Val[]) => Val, ...xs: Alt[]): Alt {
    const deps = new Set(xs.flatMap((x) => [...x.deps]));
    return new Alt(deps, function* (s, env) {
      for (const { env: e, rows } of join(xs, s, env)) {
        const failed = rows.find((r) => r.error);
        if (failed) { yield { env: e, value: null, error: failed.error }; continue; }
        try { yield { env: e, value: f(...rows.map((r) => r.value)) }; } catch (err) { yield { env: e, value: null, error: (err as Error).message }; }
      }
    }, undefined, xs.find((x) => x.unsupported)?.unsupported);
  }

  /** `x > c` and the like. As a value it has both truth values; as a constraint on a choice of spans it narrows them before they are listed. */
  compare(x: Alt, op: "<" | "<=" | ">" | ">=" | "==" | "!=", c: number): Alt {
    const test = (v: number) => (op === "<" ? v < c : op === "<=" ? v <= c : op === ">" ? v > c : op === ">=" ? v >= c : op === "==" ? v === c : v !== c);
    const out = this.lift((v) => test(v as number), x);
    if (x.deps.size !== 1) return out;
    const lo = op === ">" ? c + 1 : op === ">=" || op === "==" ? c : -Infinity;
    const hi = op === "<" ? c - 1 : op === "<=" || op === "==" ? c : Infinity;
    const spans = (s: [number, number][]) => s.flatMap(([a, b]): [number, number][] => {
      if (op === "!=") return c < a || c > b ? [[a, b]] : ([[a, c - 1], [c + 1, b]] as [number, number][]).filter(([l, h]) => l <= h);
      const l = Math.max(a, Math.ceil(lo)), h = Math.min(b, Math.floor(hi));
      return l <= h ? [[l, h]] : [];
    });
    return new Alt(out.deps, out.rows, { choice: [...x.deps][0], spans });
  }

  /** `if c then t else e`, per assignment: only the branch taken is joined, so the other can't fail it or multiply it. */
  cond(c: Alt, t: Alt, e: Alt): Alt {
    return new Alt(new Set([...c.deps, ...t.deps, ...e.deps]), function* (s, env) {
      for (const r of c.rows(s, env)) {
        if (r.error) { yield r; continue; }
        const at = merge(env, r.env)!;
        for (const b of (r.value === true ? t : e).rows(s, at)) {
          const both = merge(r.env, b.env);
          if (both) yield { env: both, value: b.value, ...(b.error ? { error: b.error } : {}) };
        }
      }
    }, undefined, c.unsupported);
  }

  /** The same scope with one more constraint. It filters assignments, so it narrows every expression. */
  constrain(cond: Alt): World { return new World(this.counter, this.domains, [...this.constraints, cond]); }
  /** The same scope without a constraint: what only it ruled out comes back. */
  without(cond: Alt): World { return new World(this.counter, this.domains, this.constraints.filter((c) => c !== cond)); }

  /** The values of one expression, or the tuples of several, projected at the last moment. */
  observe(xs: Alt[], budget = 10_000): Outcome { return this.run(xs, budget).outcome; }

  /** Every assignment's values for the given expressions, before projection. */
  assignments(xs: Alt[], budget = 10_000): Val[][] { return this.run(xs, budget).rows; }

  private run(xs: Alt[], budget: number): { rows: Val[][]; outcome: Outcome } {
    const why = [...xs, ...this.constraints].find((x) => x.unsupported)?.unsupported;
    if (why) return { rows: [], outcome: { values: [], errors: [], undefined: [], status: "unsupported", reason: why, visited: 0 } };
    // a constraint on one choice of spans narrows it before anything is listed
    const domains = new Map(this.domains);
    for (const c of this.constraints) {
      const d = c.bound && domains.get(c.bound.choice);
      if (c.bound && d && "spans" in d) domains.set(c.bound.choice, { spans: c.bound.spans(d.spans) });
    }
    const s = new Search(budget, domains);
    const rows: Val[][] = [];
    const seen = new Map<string, Val>(), undef = new Map<string, Val>(), errors = new Set<string>();
    for (const { env, rows: parts } of join([...xs, ...this.constraints], s, new Map())) {
      const checks = parts.slice(xs.length);
      if (checks.some((r) => !r.error && r.value === false)) continue;
      const failed = parts.find((r) => r.error);
      if (failed) { errors.add(`${failed.error} (when ${[...env].map(([k, v]) => `choice ${k} is ${String(v)}`).join(", ")})`); continue; }
      const vals = parts.slice(0, xs.length).map((r) => r.value);
      const key = JSON.stringify(vals);
      const shown = (xs.length === 1 ? vals[0] : key) as Val;
      if (checks.some((r) => r.value === UNDEFINED)) { undef.set(key, shown); continue; }
      rows.push(vals);
      seen.set(key, shown);
    }
    return {
      rows,
      outcome: {
        values: sortVals([...seen.values()]), errors: [...errors].sort(), undefined: sortVals([...undef.values()]),
        status: s.cut ? "incomplete" : "complete", visited: s.visited,
        ...(s.cut ? { reason: `stopped after ${budget} rows: these are some of the values, maybe not all` } : {}),
      },
    };
  }
}

/** The one value an effect may use: exactly one, from a complete search with no errors. Otherwise undefined. */
export function single(o: Outcome): Val | undefined {
  if (o.status !== "complete" || o.errors.length || o.undefined.length || o.values.length !== 1) return undefined;
  return o.values[0];
}

/** Why an effect can't use an outcome. An effect never picks one alternative, or repeats itself for each. */
export function whyNotSingle(o: Outcome): string | null {
  if (single(o) !== undefined) return null;
  if (o.status === "unsupported") return `unsupported: ${o.reason}`;
  if (o.status === "incomplete") return "the search was cut off, so there may be other values";
  if (o.errors.length) return `some alternatives failed: ${o.errors.join("; ")}`;
  if (o.undefined.length) return "some alternatives are neither true nor false";
  if (!o.values.length) return "no alternatives: nothing satisfies the constraints";
  return `${o.values.length} alternatives: collect, reduce or iterate over them explicitly`;
}

// ---------- rows ----------

function* listed(d: Domain): Iterable<Val> {
  if ("values" in d) { yield* d.values; return; }
  if ("spans" in d) { for (const [lo, hi] of d.spans) for (let v = lo; v <= hi; v++) yield v; return; }
  for (let i = 0; ; i++) yield d.endless(i);
}

function merge(a: Env, b: Env): Map<number, Val> | null {
  const out = new Map(a);
  for (const [k, v] of b) {
    if (out.has(k) && out.get(k) !== v) return null; // one choice, one value
    out.set(k, v);
  }
  return out;
}

/** The join of several expressions' rows on their shared choices, given the choices already made. */
function* join(xs: readonly Alt[], s: Search, env: Env): Iterable<{ env: Env; rows: Row[] }> {
  const go = function* (i: number, at: Env, acc: Row[]): Iterable<{ env: Env; rows: Row[] }> {
    if (i === xs.length) {
      // only the choices these expressions depend on, not the caller's
      const deps = new Set(xs.flatMap((x) => [...x.deps]));
      yield { env: new Map([...at].filter(([k]) => deps.has(k) || !env.has(k))), rows: acc };
      return;
    }
    for (const r of xs[i].rows(s, at)) {
      const e = merge(at, r.env);
      if (e) yield* go(i + 1, e, [...acc, r]);
      if (s.cut) return;
    }
  };
  yield* go(0, env, []);
}

function sortVals(vs: Val[]): Val[] {
  return [...vs].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b))));
}

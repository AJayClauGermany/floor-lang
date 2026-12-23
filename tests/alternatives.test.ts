import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Floor, show, type Runtime } from "../src/lang/index.ts";
import { UNDEFINED, World, single, whyNotSingle, type Alt, type Val } from "../experiments/alternatives.ts";
import { lowerScope } from "../experiments/scoped.ts";

// Stage 3a, parallel values: three ways to write the same alternatives (docs/parallel-values.md).
//   1. today's queries (experiment D of the relation roadmap);
//   2. a scoped notation lowered into one ordinary rule (experiments/scoped.ts), run by Floor;
//   3. expressions that carry their alternatives as rows over choices (experiments/alternatives.ts).
// Each behaviour the roadmap asks for is checked in every approach that can express it, and
// the approaches are checked against each other and against plain enumeration.

const SQUARE = "relation square(x) => x * x\n";
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" ")).sort();
const tuples = (vs: Val[][]) => vs.map((v) => v.join(" ")).sort();
/** Approach 2: lower a scope, run it, and read its observations. */
const scoped = (notation: string, extra = "") => {
  const low = lowerScope(notation);
  const rt = Floor.run(SQUARE + extra + "\n" + low.source);
  return { rt, low, observed: (i: number, tick?: number) => rt.select(low.observations[i], Array(low.observed[i].length).fill(null), tick).map((r) => r.map(show).join(" ")).sort() };
};
/** Approach 3: the roots of n, as a choice. */
const roots = (w: World, n: number): Alt => w.solve(w.known(n), (y) => {
  const r = Math.sqrt(y as number);
  return Number.isNaN(r) ? [] : r === 0 ? [0] : [-r, r];
});
const sub = (a: Val, b: Val) => (a as number) - (b as number);

describe("one choice, used again, is the same choice", () => {
  it("x - x is 0 in every approach", () => {
    const q = Floor.run(SQUARE + "relation root(x) if square(x, 16)\nrelation shared(d) if root(x), d = x - x");
    expect(rows(q, "shared(d)")).toEqual(["0"]);
    const s = scoped("let x where square(x, 16)\nlet y = x\nlet d = x - y\nobserve d");
    expect(s.observed(0)).toEqual(["0"]);
    const w = World.empty();
    const x = roots(w, 16);
    const y = x; // assigning a binding keeps its choice
    expect(w.observe([w.lift(sub, x, y)]).values).toEqual([0]);
  });

  it("separately introduced choices vary independently", () => {
    const q = Floor.run(SQUARE + "relation root(x) if square(x, 16)\nrelation independent(d) if root(x), root(y), d = x - y");
    expect(rows(q, "independent(d)")).toEqual(["-8", "0", "8"]);
    const s = scoped("let x where square(x, 16)\nlet y where square(y, 16)\nlet d = x - y\nobserve d");
    expect(s.observed(0)).toEqual(["-8", "0", "8"]);
    const w = World.empty();
    expect(w.observe([w.lift(sub, roots(w, 16), roots(w, 16))]).values).toEqual([-8, 0, 8]);
    // the same function called twice makes two choices (call-time choice, per call)
    const r = roots(w, 16);
    expect(w.observe([w.lift(sub, r, r)]).values).toEqual([0]);
  });

  it("a deterministic function keeps the choice its argument came from", () => {
    const w = World.empty();
    const x = roots(w, 16);
    const magnitude = (v: Alt) => w.lift((a) => Math.abs(a as number), v);
    // abs(x) - x is 8 when x = -4 and 0 when x = 4; it is never -8, which needs two different choices
    expect(w.observe([w.lift(sub, magnitude(x), x)]).values).toEqual([0, 8]);
    const s = scoped("let x where square(x, 16)\nlet m = abs(x)\nlet d = m - x\nobserve d");
    expect(s.observed(0)).toEqual(["0", "8"]);
  });
});

describe("projection waits until something is observed", () => {
  const notation = "let x where square(x, 16)\nlet y = abs(x)\nlet z = x + 1\nobserve y\nobserve x, y, z";
  it("keeps the compatible assignments of x, y and z, and observes y alone as one value", () => {
    const s = scoped(notation);
    expect(s.observed(0)).toEqual(["4"]);
    expect(s.observed(1)).toEqual(["-4 4 -3", "4 4 5"]);
    const w = World.empty();
    const x = roots(w, 16), y = w.lift((a) => Math.abs(a as number), x), z = w.lift((a) => (a as number) + 1, x);
    expect(w.observe([y]).values).toEqual([4]);
    expect(tuples(w.assignments([x, y, z]))).toEqual(["-4 4 -3", "4 4 5"]);
    // observing y did not lose x and z: a later question about them still has both
    expect(w.observe([x]).values).toEqual([-4, 4]);
    // the same as the rows of experiment D's paired(x, y)
    const q = Floor.run(SQUARE + "relation root(x) if square(x, 16)\nrelation paired(x, y) if root(x), y = abs(x)");
    expect(rows(q, "paired(x, y)")).toEqual(tuples(w.assignments([x, y])));
  });

  it("narrows every expression that shares a constrained choice, and restores it when the constraint goes", () => {
    const w = World.empty();
    const x = roots(w, 16), y = w.lift((a) => Math.abs(a as number), x), z = w.lift((a) => (a as number) + 1, x);
    const positive = w.compare(x, ">", 0);
    const narrowed = w.constrain(positive);
    expect(tuples(narrowed.assignments([x, y, z]))).toEqual(["4 4 5"]);
    expect(narrowed.observe([z]).values).toEqual([5]);
    expect(tuples(narrowed.without(positive).assignments([x, y, z]))).toEqual(["-4 4 -3", "4 4 5"]);
    // lowered: a constraint kept as data, taken back at a later tick; the earlier tick keeps its answer
    const s = scoped("let x where square(x, 16)\nlet y = abs(x)\nlet z = x + 1\nwhere not excluded(x)\nobserve x, y, z",
      "fact excluded(-4)\nat 1 { delete excluded(-4) }");
    expect(s.observed(0, 0)).toEqual(["4 4 5"]);
    expect(s.observed(0, 1)).toEqual(["-4 4 -3", "4 4 5"]);
  });

  it("tells a comparison used as a value from the same comparison used as a constraint", () => {
    const w = World.empty();
    const x = roots(w, 16);
    const positive = w.compare(x, ">", 0);
    expect(w.observe([positive]).values).toEqual([false, true]);
    expect(w.constrain(positive).observe([x]).values).toEqual([4]);
    const value = scoped("let x where square(x, 16)\nlet p = x > 0\nobserve p");
    expect(value.observed(0)).toEqual(["false", "true"]);
    const guard = scoped("let x where square(x, 16)\nwhere x > 0\nobserve x");
    expect(guard.observed(0)).toEqual(["4"]);
  });
});

describe("outcomes that are not values stay apart", () => {
  it("tells zero, one and two answers apart", () => {
    const w = World.empty();
    for (const [n, want] of [[-1, []], [0, [0]], [16, [-4, 4]]] as const) {
      const o = w.observe([roots(w, n)]);
      expect(o.values, `square(x, ${n})`).toEqual(want);
      expect(o.status).toBe("complete");
      expect(scoped(`let x where square(x, ${n})\nobserve x`).observed(0)).toEqual(want.map(String));
    }
    // no answers is not the value None
    const none = w.observe([w.known(null)]);
    expect(none.values).toEqual([null]);
    expect(whyNotSingle(w.observe([roots(w, -1)]))).toBe("no alternatives: nothing satisfies the constraints");
  });

  it("keeps an error in one alternative from hiding the others, unlike a rule today", () => {
    const w = World.empty();
    const x = roots(w, 16);
    const inv = w.lift((a) => { if (a === 4) throw new Error("Division by zero"); return 1 / ((a as number) - 4); }, x);
    const o = w.observe([inv]);
    expect(o.values).toEqual([-0.125]);
    expect(o.errors).toEqual(["Division by zero (when choice 0 is 4)"]);
    expect(single(o)).toBeUndefined();
    // Lowered into a rule, one failing binding rejects the tick, and here the program can't
    // start. That is Floor's decision (roadmap, decision 8): a missing row would make
    // `not q(x)` true because of an error.
    const s = scoped("let x where square(x, 16)\nlet q = 1 / (x - 4)\nobserve q");
    expect(s.observed(0)).toEqual([]);
    expect(s.rt.history[0].errors.map((e) => e.message)).toEqual(["Division by zero, where x = 4"]);
  });

  it("says when no strategy supports a query, rather than finding nothing", () => {
    const w = World.empty();
    const unknown = roots(w, 16);
    const both = w.solve(w.lift((a) => a, unknown), () => null);
    const o = w.observe([both]);
    expect(o.status).toBe("unsupported");
    expect(o.values).toEqual([]);
    // Floor refuses the same query when the program is compiled
    expect(() => Floor.compile(SQUARE + "rule q(x, y) if square(x, y)")).toThrow(/never bound/);
  });

  it("says when a search was cut off, and never reports that as no answers", () => {
    const w = World.empty();
    const n = w.choose({ endless: (i) => i });
    const sq = w.lift((a) => (a as number) * (a as number), n);
    const o = w.constrain(w.compare(sq, "==", 49)).observe([n], 100);
    expect(o.status).toBe("incomplete");
    expect(o.values).toEqual([7]); // a witness was found; that there is no other was not shown
    expect(whyNotSingle(o)).toBe("the search was cut off, so there may be other values");
  });

  it("keeps undefined truth apart from false", () => {
    const w = World.empty();
    const x = roots(w, 16);
    const unknown = w.lift((a) => (a === 4 ? UNDEFINED : true), x);
    const o = w.constrain(unknown).observe([x]);
    expect(o.values).toEqual([-4]);
    expect(o.undefined).toEqual([4]);
    // the well-founded semantics does the same for an even loop through not
    const rt = Floor.run("fact c(-4), c(4)\nrule odd(x) if c(x), x > 0, not even(x)\nrule even(x) if c(x), x > 0, not odd(x)\nrule kept(x) if c(x), not odd(x)");
    expect(rt.query("kept(x)").rows).toEqual([[-4]]);
    expect(rt.undefinedFacts("kept")).toEqual([[4]]);
  });
});

describe("effects need one value", () => {
  it("accept a unique value and refuse several, without picking one or repeating", () => {
    const w = World.empty();
    const x = roots(w, 16);
    expect(single(w.observe([w.lift((a) => Math.abs(a as number), x)]))).toBe(4);
    expect(single(w.observe([x]))).toBeUndefined();
    expect(whyNotSingle(w.observe([x]))).toBe("2 alternatives: collect, reduce or iterate over them explicitly");
    // today, a reaction is an explicit iteration: one effect per answer, by choice of the programmer
    const rt = Floor.run(SQUARE + "relation root(x) if square(x, 16)\nwhen root(x) { emit print(\"root {x}\") }");
    expect(rt.history[0].effects.map((e) => e.args[0])).toEqual(["root -4", "root 4"]);
  });
});

describe("ordinary values keep their meaning", () => {
  it("lifts a known value as one row, and leaves lists and functions alone", () => {
    const w = World.empty();
    expect(w.observe([w.lift((a, b) => (a as number) + (b as number), w.known(2), w.known(3))]).values).toEqual([5]);
    const fact = (n: number): number => (n <= 1 ? 1 : n * fact(n - 1));
    expect(w.observe([w.lift((a) => fact(a as number), w.choose({ values: [3, 4] }))]).values).toEqual([6, 24]);
    // an explicit collection is a list with one element per binding, as before
    const rt = Floor.run(SQUARE + "relation root(x) if square(x, 16)");
    expect(show(rt.evalExpr("[abs(x) for root(x)]"))).toBe("[4, 4]");
    expect(show(rt.evalExpr("sqrt(16)"))).toBe("4");
  });

  it("evaluates only the branch a condition takes", () => {
    const w = World.empty();
    const x = roots(w, 16);
    const nothing = roots(w, -1);
    // if x > 0 then x else (a root of -1): the else branch has no answers, but is never taken when x = 4
    const r = w.cond(w.compare(x, ">", 0), x, nothing);
    expect(w.observe([r]).values).toEqual([4]);
    // joined eagerly instead, the empty branch would empty everything
    expect(w.observe([w.lift((c, t, e) => (c ? t : e), w.compare(x, ">", 0), x, nothing)]).values).toEqual([]);
  });
});

describe("alternatives without listing them", () => {
  it("narrows a span by a constraint before listing it", () => {
    const w = World.empty();
    const x = w.choose({ spans: [[0, 1_000_000]] });
    const narrowed = w.constrain(w.compare(x, ">", 999_995)).observe([x], 100);
    expect(narrowed).toMatchObject({ values: [999_996, 999_997, 999_998, 999_999, 1_000_000], status: "complete" });
    expect(narrowed.visited).toBeLessThan(10);
    // the same test written as an ordinary function can only filter what was listed
    const opaque = w.constrain(w.lift((a) => (a as number) > 999_995, x)).observe([x], 100);
    expect(opaque.status).toBe("incomplete");
    expect(opaque.values).toEqual([]);
  });

  it("costs one row per assignment when a choice is used again, not a product", () => {
    const w = World.empty();
    const x = w.choose({ spans: [[1, 1000]] });
    const o = w.observe([w.lift(sub, x, x)]);
    expect(o.values).toEqual([0]);
    expect(o.visited).toBe(1000);
  });
});

describe("the scoped notation", () => {
  it("lowers into one ordinary rule, and refuses to rebind a name", () => {
    const low = lowerScope("let x where square(x, 16)\nlet y = abs(x)\nobserve y");
    expect(low.source).toBe("relation scope(x, y) if square(x, 16), y = (abs(x))\nrelation scope_observe_1(y) if scope(_, y)");
    expect(() => lowerScope("let x where square(x, 16)\nlet x where square(x, 9)")).toThrow(/already bound/);
  });

  it("agrees with the alternative-valued model on random scopes", () => {
    const ops: [string, (a: number, b: number) => number][] = [["+", (a, b) => a + b], ["-", (a, b) => a - b], ["*", (a, b) => a * b]];
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let k = 0; k < 25; k++) {
      const pick = (n: number) => Math.floor(rnd() * n);
      const w = World.empty();
      const names: string[] = [];
      const alts: Alt[] = [];
      const lines: string[] = [];
      for (let i = 0; i < 2 + pick(3); i++) {
        const name = `v${i}`;
        if (!alts.length || rnd() < 0.4) {
          const n = [0, 1, 4, 9, 16, -1][pick(6)];
          lines.push(`let ${name} where square(${name}, ${n})`);
          alts.push(roots(w, n));
        } else {
          const [sym, f] = ops[pick(ops.length)];
          const a = pick(alts.length), b = pick(alts.length);
          lines.push(`let ${name} = ${names[a]} ${sym} ${names[b]}`);
          alts.push(w.lift((p, q) => f(p as number, q as number), alts[a], alts[b]));
        }
        names.push(name);
      }
      lines.push(`observe ${names.join(", ")}`);
      const s = scoped(lines.join("\n"));
      expect(s.observed(0), lines.join("; ")).toEqual(tuples(w.assignments(alts)));
    }
  });
});

describe("the experiments", () => {
  it("are never imported by the language", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(dir, e.name)) : /\.ts$/.test(e.name) ? [join(dir, e.name)] : []);
    const src = files(new URL("../src", import.meta.url).pathname);
    expect(src.length).toBeGreaterThan(20);
    expect(src.filter((f) => /from\s+["'][^"']*experiments\//.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});

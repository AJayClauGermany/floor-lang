import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, show, type Runtime } from "../src/lang/index.ts";

// The experiments of docs/relation-roadmap.md, read from the document itself so that
// the text and these fixtures can't drift apart. Each result is compared with an
// independent calculation in JavaScript, not with Floor's own planner.

const md = readFileSync(new URL("../docs/relation-roadmap.md", import.meta.url), "utf8");
const experiment = (id: string): string[] => {
  const m = md.match(new RegExp(`### Experiment ${id}[^\\n]*\\n([\\s\\S]*?)(?=\\n### |\\n## )`));
  if (!m) throw new Error(`no experiment ${id} in the roadmap`);
  return [...m[1].matchAll(/```floor\n([\s\S]*?)```/g)].map((x) => x[1]);
};
const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(" "));
const errors = (rt: Runtime) => rt.history.flatMap((t) => t.errors.map((e) => e.message));

describe("experiment A: relations as data", () => {
  const rt = Floor.run(experiment("A")[0]);
  it("classifies each tagged relation", () => {
    expect(errors(rt)).toEqual([]);
    expect(rows(rt, "transitive(r)")).toEqual(['"empty"', '"identity"']);
    expect(rows(rt, "reflexive(r)")).toEqual(['"identity"']);
    expect(rows(rt, 'subset("empty", s)')).toEqual(['"empty"', '"identity"', '"trust"']);
    expect(rows(rt, 'gap(r, x, y, z)')).toEqual(['"trust" "Ana" "Ben" "Cara"']);
  });
  it("closes trust without inventing a reflexive pair for Dov", () => {
    expect(rows(rt, 'reach("trust", x, y)')).toEqual(['"Ana" "Ben"', '"Ana" "Cara"', '"Ben" "Cara"']);
    expect(rows(rt, 'reach("identity", "Dov", y)')).toEqual(['"Dov"']);
    expect(rows(rt, 'reach("trust", "Dov", y)')).toEqual([]);
  });
});

/** Counts of every relation over n labelled elements, by bit masks, checking each definition directly. */
export function census(n: number) {
  const out = { candidates: 0, transitive: 0, reflexive: 0, preorders: 0, partial: 0 };
  for (let m = 0; m < 2 ** (n * n); m++) {
    const e = (x: number, y: number) => ((m >> (n * x + y)) & 1) === 1;
    let trans = true, refl = true, anti = true;
    for (let x = 0; x < n; x++) {
      if (!e(x, x)) refl = false;
      for (let y = 0; y < n; y++) {
        if (x !== y && e(x, y) && e(y, x)) anti = false;
        for (let z = 0; z < n; z++) if (e(x, y) && e(y, z) && !e(x, z)) trans = false;
      }
    }
    out.candidates++;
    if (trans) out.transitive++;
    if (refl) out.reflexive++;
    if (trans && refl) out.preorders++;
    if (trans && refl && anti) out.partial++;
  }
  return out;
}

describe("experiment B: a finite model finder", () => {
  const src = experiment("B")[0];
  it.each([0, 1, 2, 3])("matches an independent enumeration over %i elements", (n) => {
    const rt = Floor.run(src.replace("fact size(3)", `fact size(${n})`));
    expect(rt.history[0].errors).toEqual([]);
    const c = census(n);
    const count = (r: string) => rt.relation(r).length;
    expect([count("candidate"), count("transitive"), count("reflexive"), count("preorder"), count("partial_order")])
      .toEqual([c.candidates, c.transitive, c.reflexive, c.preorders, c.partial]);
  });
  it("agrees with the table in the roadmap", () => {
    expect([0, 1, 2, 3].map((n) => Object.values(census(n)))).toEqual([
      [1, 1, 1, 1, 1], [2, 2, 1, 1, 1], [16, 13, 4, 4, 3], [512, 171, 64, 29, 19],
    ]);
  });
});

describe("experiment C: one snapshot, several answers", () => {
  const [wfs, reduct] = experiment("C");
  it("leaves the even loop undefined under the well-founded semantics", () => {
    const rt = Floor.run(wfs);
    for (const r of ["red", "blue", "colored"]) {
      expect(rt.relation(r)).toEqual([]);
      expect(rt.undefinedFacts(r)).toEqual([[]]);
    }
  });
  it("recovers both stable models, and only what they share is certain", () => {
    // Independent: guess every subset of {red, blue, colored}, take the reduct, compare.
    const stable: string[] = [];
    for (let g = 0; g < 8; g++) {
      const [r, b, c] = [g & 4, g & 2, g & 1].map(Boolean);
      const red = !b, blue = !r, colored = red || blue;
      if (red === r && blue === b && colored === c) stable.push(`[${+r}, ${+b}, ${+c}]`);
    }
    const rt = Floor.run(reduct);
    expect(rows(rt, "stable(w)")).toEqual(stable.sort());
    expect(rows(rt, "certain(a)")).toEqual(['"colored"']);
  });
});

describe("experiment D: one unknown, several possible values", () => {
  const rt = Floor.run(experiment("D")[0]);
  const roots = [-8, -4, -1, 0, 1, 4, 8, 16].filter((x) => x * x === 16);
  it("keeps compatible bindings together", () => {
    expect(rows(rt, "root(x)")).toEqual(roots.map(String));
    expect(rows(rt, "positive(x)")).toEqual(["4"]);
    expect(rows(rt, "paired(x, y)")).toEqual(roots.map((x) => `${x} ${Math.abs(x)}`));
    expect(rows(rt, "magnitude(y)")).toEqual(["4"]);
    expect(show(rt.evalExpr("[abs(x) for root(x)]"))).toBe("[4, 4]");
  });
  it("shares one choice per binding, and draws fresh choices separately", () => {
    expect(rows(rt, "shared(d)")).toEqual(["0"]);
    const diffs = [...new Set(roots.flatMap((x) => roots.map((y) => x - y)))].sort((a, b) => a - b);
    expect(rows(rt, "independent(d)")).toEqual(diffs.map(String));
    expect(rows(rt, "allowed(x)")).toEqual(["0", "1", "2", "4", "6", "7"]);
  });
});

describe("experiment E: two observers, one report", () => {
  const rt = Floor.run(experiment("E")[0]);
  const places = ["lighthouse", "harbour", "village"];
  const prior = [0.5, 0.3, 0.2];
  const rates: Record<string, [number, number]> = { ana: [0.8, 0.2], ben: [0.6, 0.4] };
  const like = (who: string, ev: string, i: number) =>
    ev === "report" ? (i === 0 ? rates[who][0] : rates[who][1]) : ev === "search" ? (i === 0 ? 0 : 1) : (i === 0 ? 1 : 0);
  // Independently: the set of events each observer holds after each scene, then Bayes.
  const seen: Record<string, string[]>[] = [
    { ana: [], ben: [] },
    { ana: ["report"], ben: ["report"] },
    { ana: ["report"], ben: ["report"] },
    { ana: ["report", "search"], ben: ["report", "search"] },
    { ana: ["report", "search"], ben: ["report", "search", "sighting"] },
    { ana: ["report", "search"], ben: ["report", "sighting"] },
  ];
  const posterior = (who: string, evs: string[]) => {
    const w = prior.map((p, i) => evs.reduce((acc, e) => acc * like(who, e, i), p));
    const z = w.reduce((a, b) => a + b, 0);
    return z > 0 ? w.map((x) => x / z) : null;
  };

  it("runs every scene without errors", () => {
    expect(errors(rt)).toEqual([]);
    expect(rt.history.map((t) => t.labels[0])).toEqual([
      "initial state", "Report", "Same report again", "Lighthouse ruled out", "Conflicting sighting", "Ben retracts the search",
    ]);
  });
  it.each([0, 1, 2, 3, 4, 5])("matches Bayes' rule for each observer at tick %i", (t) => {
    for (const who of ["ana", "ben"]) {
      const want = posterior(who, seen[t][who]);
      const got = new Map(rt.query(`belief(@${who}, place, p)`, t).rows.map((r) => [r[0] as string, r[1] as number]));
      expect(rows(rt, `conflict(@${who})`, t).length, `${who} conflict`).toBe(want ? 0 : 1);
      if (!want) { expect(got.size).toBe(0); continue; }
      places.forEach((pl, i) => {
        if (want[i] === 0) expect(got.has(pl), `${who} ${pl}`).toBe(false);
        else expect(got.get(pl), `${who} ${pl}`).toBeCloseTo(want[i], 12);
      });
    }
  });
});

// ---------- baselines for the later stages, in today's Floor ----------

describe("stage 2: projection keeps support", () => {
  it("removing one root removes its pair, but not the magnitude the other still supports", () => {
    const rt = Floor.run(`
      relation root(x)
      fact root(-4), root(4)
      relation paired(x, y) if root(x), y = abs(x)
      relation magnitude(y) if paired(_, y)
      at 1 { delete root(-4) }
      at 2 { delete root(4) }
    `);
    expect([0, 1, 2].map((t) => rows(rt, "paired(x, y)", t))).toEqual([["-4 4", "4 4"], ["4 4"], []]);
    expect([0, 1, 2].map((t) => rows(rt, "magnitude(y)", t))).toEqual([["4"], ["4"], []]);
  });
});

/** Possible and necessary over any set of worlds: one definition, given the worlds and what holds in each. */
const MODAL = `
relation possibly(valid, holds, a) if valid(w), holds(w, a)
relation necessarily(valid, holds, a) if possibly(valid, holds, a), forall valid(v) { holds(v, a) }
relation satisfiable(valid) if valid(_)
`;

describe("stage 4: several answers in one snapshot", () => {
  const coloring = (edges: [number, number][], n: number, fixed = "") => Floor.run(`${MODAL}
    fact ${Array.from({ length: n }, (_, i) => `node(${i})`).join(", ")}
    ${edges.length ? `fact ${edges.map(([a, b]) => `adj(${a}, ${b})`).join(", ")}` : ""}
    rule bits(0, []) if node(_)
    rule bits(i + 1, xs ++ [c]) if bits(i, xs), i < ${n}, c in [0, 1]
    rule world(w) if bits(${n}, w)
    rule clash(w) if world(w), adj(a, b), nth(w, a) = nth(w, b)
    ${fixed}
    rule valid(w) if world(w), not clash(w)
    rule color(w, [i, c]) if valid(w), node(i), Some(c) = nth(w, i)
    watch possibly(valid, color, a)
    watch necessarily(valid, color, a)
    watch satisfiable(valid)
  `);
  it("keeps each node's colors joined to its world", () => {
    const path = coloring([[0, 1], [1, 2]], 3);
    expect(rows(path, "valid(w)")).toEqual(["[0, 1, 0]", "[1, 0, 1]"]);
    // each node can have either color, but nothing is necessary
    expect(rows(path, "possibly(valid, color, a)").length).toBe(6);
    expect(rows(path, "necessarily(valid, color, a)")).toEqual([]);
    // joined on the world, adjacent nodes never share a color
    expect(rows(path, "valid(w), color(w, [0, c]), color(w, [1, c])")).toEqual([]);
  });
  it("tells a unique answer from none", () => {
    const one = coloring([[0, 1], [1, 2]], 3, "rule clash(w) if world(w), nth(w, 0) = Some(1)");
    expect(rows(one, "necessarily(valid, color, a)")).toEqual(["[0, 0]", "[1, 1]", "[2, 0]"]);
    const triangle = coloring([[0, 1], [1, 2], [0, 2]], 3);
    expect(rows(triangle, "satisfiable(valid)")).toEqual([]);
    // with no worlds, nothing is claimed necessary: possible guards the forall
    expect(rows(triangle, "necessarily(valid, color, a)")).toEqual([]);
  });
  it("gives a positive loop with no support one stable model, the empty one", () => {
    const rt = Floor.run(`${MODAL}
      rule candidate([p, q]) if p in [0, 1], q in [0, 1]
      rule assumed([1, q], "p") if candidate([1, q])
      rule assumed([p, 1], "q") if candidate([p, 1])
      rule proven(w, "p") if proven(w, "q")
      rule proven(w, "q") if proven(w, "p")
      relation mismatch(w) if assumed(w, a), not proven(w, a)
      relation stable(w) if candidate(w), not mismatch(w)
      rule nothing(w, "") if candidate(w)
      watch possibly(stable, proven, a)
    `);
    expect(rows(rt, "stable(w)")).toEqual(["[0, 0]"]);
    expect(rows(rt, "possibly(stable, proven, a)")).toEqual([]);
  });
  it("is the same definition as for experiment C's stable models", () => {
    const rt = Floor.run(experiment("C")[1] + MODAL + "watch necessarily(stable, proven, a)\n");
    expect(rows(rt, "necessarily(stable, proven, a)")).toEqual(rows(rt, "certain(a)"));
  });
});

/**
 * Bayes' rule over any finite weight relation: weight(h, w) for mutually exclusive
 * hypotheses h. The sum names h: a comprehension lists distinct bindings of its named
 * variables, so [w for weight(_, w)] would count two hypotheses of equal weight once.
 * The weight must be one row per hypothesis: sum its alternatives first. `ungrouped`
 * lists the hypotheses that break this, with the library's functional_gap.
 */
const BAYES = `
relation total(weight, z) if z = sum([w for weight(h, w)])
relation posterior(weight, h, p) if weight(h, w), total(weight, z), z > 0, w > 0, p = w / z
relation unsupported(weight) if total(weight, 0)
relation ungrouped(weight, h) if functional_gap(weight, h, _, _)
`;

describe("stage 5: evidence and aggregation", () => {
  it("combines independent causes by their sources, not by who retold them", () => {
    const rt = Floor.run(`
      fact told("ana", "storm", 0.5), told("ben", "storm", 0.5), told("cara", "fire", 0.5)
      relation cause(source, p) if told(_, source, p)
      rule chance(p) if p = 1 - product([1 - q for cause(s, q)])
      rule best(p) if p = max([q for cause(s, q)])
      rule merged(p) if p = 1 - product([1 - q for cause(_, q)])
      fn product(xs) = xs.fold(1, (acc, v) => acc * v)
      at 1 { delete told("cara", "fire", 0.5) }
    `);
    // two tellers of one storm are one cause: 1 - 0.5 * 0.5
    expect(rows(rt, "chance(p)", 0)).toEqual(["0.75"]);
    expect(rows(rt, "best(p)", 0)).toEqual(["0.5"]);
    // with the source left out, the two causes are one solution of the comprehension
    expect(rows(rt, "merged(p)", 0)).toEqual(["0.5"]);
    expect(rows(rt, "chance(p)", 1)).toEqual(["0.5"]);
  });

  it("keeps an assignment's identity until its weight is summed", () => {
    const rt = Floor.run(`${BAYES}
      fact root(-4, 1), root(4, 1)
      rule kept(y, sum([w for root(x, w), abs(x) == y])) if root(r, _), y = abs(r)
      relation early(y, w) if root(x, w), y = abs(x)
      rule collapsed(y, sum([w for early(y, w)])) if early(y, _)
    `);
    expect(rows(rt, "kept(y, w)")).toEqual(["4 2"]);
    expect(rows(rt, "collapsed(y, w)")).toEqual(["4 1"]); // projected too early: half the mass is gone
  });

  it.each([[1, 1], [1, 9]])("weights the roots %i:%i, against explicit enumeration", (a, b) => {
    const rt = Floor.run(`${BAYES}
      fact root(-4, ${a}), root(4, ${b})
      rule same(d, sum([w for root(x, w), x - x == d])) if root(r, _), d = r - r
      relation split(d, w) if root(x, w), d = x - x
      watch ungrouped(split, d)
      rule pair([x, y], w) if root(x, wx), root(y, wy), w = wx * wy
      rule diff(d, sum([w for pair([x, y], w), x - y == d])) if pair([a, b], _), d = a - b
      relation positive(b, w) if root(x, w), b = (x > 0)
      relation given_positive(x, w) if root(x, w), x > 0
      relation by_diff(d, w) if diff(d, w)
      watch posterior(same, d, p)
      watch posterior(by_diff, d, p)
      watch posterior(positive, b, p)
      watch posterior(given_positive, x, p)
    `);
    const z = a + b, close = (q: string) => new Map(rt.query(q).rows.map((r) => [show(r[0]), r[1] as number]));
    const diffs = close("posterior(by_diff, d, p)");
    expect(diffs.get("-8")).toBeCloseTo((a * b) / z ** 2, 12);
    expect(diffs.get("0")).toBeCloseTo((a * a + b * b) / z ** 2, 12);
    expect(diffs.get("8")).toBeCloseTo((a * b) / z ** 2, 12);
    expect(rows(rt, "posterior(same, d, p)")).toEqual(["0 1"]);
    expect(rows(rt, "ungrouped(split, d)")).toEqual(a === b ? [] : ["0"]);
    expect(close("posterior(positive, b, p)").get("true")).toBeCloseTo(b / z, 12);
    expect(rows(rt, "posterior(given_positive, x, p)")).toEqual(["4 1"]);
  });
});

describe("stage 5a: Bayesian refinement per observer", () => {
  const story = (extra: string) => Floor.run(`${BAYES}
    fact prior("lighthouse", 0.5), prior("harbour", 0.3), prior("village", 0.2)
    fact rates("report", 0.8, 0.2), rates("second report", 0.8, 0.2)
    relation likelihood(e, h, p) if rates(e, hit, miss), prior(h, _), p = if h == "lighthouse" then hit else miss
    fn product(xs) = xs.fold(1, (acc, v) => acc * v)
    rule weight(h, p * product([q for seen(e), likelihood(e, h, q)])) if prior(h, p)
    warn "no likelihood for {e} under {h}" if seen(e), prior(h, _), not likelihood(e, h, _)
    watch posterior(weight, h, p)
    ${extra}
  `);
  const lighthouse = (rt: Runtime, t?: number) => rt.query('posterior(weight, "lighthouse", p)', t).rows[0]?.[0] as number;

  it("raises belief with a second independent report, and restores it when retracted", () => {
    const rt = story(`relation seen(e)
      at 1 { insert seen("report") }
      at 2 { insert seen("report") }
      at 3 { insert seen("second report") }
      at 4 { delete seen("second report") }`);
    expect(lighthouse(rt, 0)).toBeCloseTo(0.5, 12);
    expect(lighthouse(rt, 1)).toBeCloseTo(4 / 5, 12);
    expect(lighthouse(rt, 2)).toBeCloseTo(4 / 5, 12); // the same observation twice is one fact
    expect(lighthouse(rt, 3)).toBeCloseTo(16 / 17, 12);
    expect(lighthouse(rt, 4)).toBeCloseTo(4 / 5, 12);
  });

  it("reports evidence the model has no likelihood for, instead of skipping it", () => {
    const rt = story(`fact seen("rumour")`);
    expect(rt.history[0].violations.map((v) => v.message)).toContain('no likelihood for rumour under lighthouse');
    // the product silently skipped it: this is why the check is needed
    expect(lighthouse(rt)).toBeCloseTo(0.5, 12);
  });
});

// ---------- the library's definitions for stages 4 to 5a, against the baselines ----------

describe("the library's worlds and evidence agree with the baselines", () => {
  it("possibly, necessarily and satisfiable, as written by hand", () => {
    const world = (edges: readonly (readonly [number, number])[], fixed = "") => `
      fact node(0), node(1), node(2)
      fact ${edges.map(([a, b]) => `adj(${a}, ${b})`).join(", ")}
      rule bits(0, []) if node(_)
      rule bits(i + 1, xs ++ [c]) if bits(i, xs), i < 3, c in [0, 1]
      rule world(w) if bits(3, w)
      rule clash(w) if world(w), adj(a, b), nth(w, a) = nth(w, b)
      ${fixed}
      rule valid(w) if world(w), not clash(w)
      rule color(w, [i, c]) if valid(w), node(i), Some(c) = nth(w, i)
      watch possibly(valid, color, a)
      watch necessarily(valid, color, a)
      watch satisfiable(valid)
    `;
    for (const [edges, fixed] of [[[[0, 1], [1, 2]], ""], [[[0, 1], [1, 2]], "rule clash(w) if world(w), nth(w, 0) = Some(1)"], [[[0, 1], [1, 2], [0, 2]], ""]] as const) {
      const lib = Floor.run(world(edges, fixed));
      const hand = Floor.run(MODAL + world(edges, fixed));
      for (const q of ["possibly(valid, color, a)", "necessarily(valid, color, a)", "satisfiable(valid)"]) expect(rows(lib, q), q).toEqual(rows(hand, q));
      expect(lib.prog.hints).toEqual([]);
      expect(hand.prog.hints.map((h) => h.message.split(" ")[0])).toEqual(["'possibly'", "'necessarily'", "'satisfiable'"]);
    }
    const c = Floor.run(experiment("C")[1] + "watch necessarily(stable, proven, a)\n");
    expect(rows(c, "necessarily(stable, proven, a)")).toEqual(rows(c, "certain(a)"));
  });

  it("noisy_or combines causes by source", () => {
    const rt = Floor.run(`
      fact told("ana", "storm", 0.5), told("ben", "storm", 0.5), told("cara", "fire", 0.5)
      relation cause(source, p) if told(_, source, p)
      watch noisy_or(cause, p)
      at 1 { delete told("cara", "fire", 0.5) }
      at 2 { delete told("ana", "storm", 0.5)  delete told("ben", "storm", 0.5) }
    `);
    expect([0, 1, 2].map((t) => rows(rt, "noisy_or(cause, p)", t))).toEqual([["0.75"], ["0.5"], ["0"]]);
  });

  it("normalize gives Bayes' rule over weighted roots, and keeps a zero weight as probability 0", () => {
    for (const [a, b] of [[1, 1], [1, 9], [0, 3]]) {
      const rt = Floor.run(`
        fact root(-4, ${a}), root(4, ${b})
        watch normalize(root, x, p)
        watch weight_gap(root, x, w)
        rule none() if no_support(root)
      `);
      const p = new Map(rt.query("normalize(root, x, p)").rows.map((r) => [r[0] as number, r[1] as number]));
      expect(p.get(-4)).toBeCloseTo(a / (a + b), 12);
      expect(p.get(4)).toBeCloseTo(b / (a + b), 12);
      expect(rows(rt, "weight_gap(root, x, w)")).toEqual([]);
      expect(rows(rt, "none()")).toEqual([]);
    }
    const bad = Floor.run(`fact w("a", 1), w("a", 2), w("b", -1), w("c", 0)\nwatch weight_gap(w, h, x)\nrule none() if no_support(z)\nfact z("a", 0)`);
    expect(rows(bad, "weight_gap(w, h, x)")).toEqual(['"a" 1', '"a" 2', '"b" -1']);
    expect(rows(bad, "none()")).toEqual([""]);
  });

  it("normalize counts an assignment derived twice once, and keeps equal weights apart", () => {
    const rt = Floor.run(`
      fact root(-4, 1), root(4, 3), even(-2, 1), even(2, 1)
      relation w(x, v) if root(x, v)
      relation w(x, v) if root(x, v), x > 0
      watch normalize(w, x, p)
      watch normalize(even, x, p)
    `);
    expect(rows(rt, "normalize(w, x, p)")).toEqual(["-4 0.25", "4 0.75"]);
    expect(rows(rt, "normalize(even, x, p)")).toEqual(["-2 0.5", "2 0.5"]);
  });

  it("normalize_by gives experiment E's beliefs per observer, and its conflicts", () => {
    const rt = Floor.run(experiment("E")[0] + "\nwatch normalize_by(weight, a, place, p)\nwatch no_support_by(weight, a)\n");
    for (let t = 0; t < rt.history.length; t++) {
      for (const who of ["@ana", "@ben"]) {
        const lib = new Map(rt.query(`normalize_by(weight, ${who}, place, p)`, t).rows.filter((r) => (r[1] as number) > 0).map((r) => [r[0] as string, r[1] as number]));
        const hand = new Map(rt.query(`belief(${who}, place, p)`, t).rows.map((r) => [r[0] as string, r[1] as number]));
        expect([...lib.keys()].sort(), `${who} at ${t}`).toEqual([...hand.keys()].sort());
        for (const [place, p] of hand) expect(lib.get(place), `${who} ${place} at ${t}`).toBeCloseTo(p, 12);
        expect(rows(rt, `no_support_by(weight, ${who})`, t), `${who} at ${t}`).toEqual(rows(rt, `conflict(${who})`, t));
      }
    }
  });
});

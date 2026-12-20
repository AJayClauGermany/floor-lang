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

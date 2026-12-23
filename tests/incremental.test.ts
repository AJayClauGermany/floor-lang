import { describe, expect, it } from "vitest";
import { Floor, show, type Runtime } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";

// The engine updates rules from what changed: re-deriving only affected keys and
// groups, and keeping running aggregates. Whatever it does, every tick must match
// evaluating the rules from scratch. These tests drive random changes through
// programs that use not, grouped and global aggregates, and recursion.

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const RULES = `
rule deg(a, n) if node(a), n = len([b for e(a, b)])
rule sink(a) if node(a), not e(a, _)
rule sink(a) if node(a), a > 4
rule tot(t) if t = sum([v for w(_, v)])
rule gsum(x, t) if node(x), t = sum([v for w(x, v)])
rule top(x) if w(x, v), v == max([u for w(_, u)])
rule lo(x, m) if e(x, _), m = min([b for e(x, b)])
rule avgw(x, a) if w(x, _), a = avg([v for w(x, v)])
rule cnt(n) if n = count([b for e(_, b)])
rule pair(a, c) if e(a, b), e(b, c), not e(a, c)
rule dbl(a, n * 2) if deg(a, n)
rule busiest(a) if deg(a, n), n == max([m for deg(_, m)])
rule path(a, b) if e(a, b)
rule path(a, c) if path(a, b), e(b, c)
rule unreach(a) if node(a), not path(0, a)
rule odd(a, b) if e(a, b)
rule odd(a, c) if even(a, b), e(b, c)
rule even(a, c) if odd(a, b), e(b, c)
rule hops(a, b, 1) if e(a, b)
rule hops(a, c, n + 1) if hops(a, b, n), e(b, c), n < 4
rule heavy(a, b) if e(a, b), gsum(b, t), t > 2
rule heavy(a, c) if heavy(a, b), heavy(b, c)
rule plain(a, b) if e(a, b), not tag(b, 0)
rule plain(a, c) if plain(a, b), e(b, c), not tag(c, 0)
rule fresh(a, b) if e(a, b), not prev e(a, b)
rule lag(a, b) if prev path(a, b), not path(a, b)
rule steps(0) if not prev steps(_)
rule steps(n + 1) if prev steps(n), n < 3
rule near(a, 0) if node(a), a < 2
rule near(b, d + x) if near(a, d), e(a, b), w(b, x)
rule far(b, min(d + 1, 6)) if far(a, d), e(a, b)
rule far(a, 0) if tag(a, _)
rule best(x, v) if w(x, v)
rule nearby(a) if near(a, d), d < 3
rule tagged(a) if node(a), len([t for tag(a, t)]) > 1
rule anytag(a) if node(a), tag(a, _), not w(a, _)
rule seen(a, b) if once e(a, b)
rule steady(a) if node(a), tag(a, 0), now(0)
rule steady(a) if prev steady(a), tag(a, 0)
rule untouched(a) if node(a), not once w(a, _)
rule held(a) if tag(a, 1)
rule held(a) if prev held(a), tag(a, 0)
rule linked(a, b) if e(a, b) or e(b, a)
rule linked(a, c) if linked(a, b), (e(b, c) or w(c, _)), a != c
rule allout(a) if node(a), forall e(a, b) { tag(b, _) }
rule lonely(a) if node(a), not (e(a, _) or e(_, a))
rule mixed(a) if node(a), not (tag(a, 0) and w(a, _)), (a > 3 or tag(a, _) or path(a, a))
rule seen_path(a) if path(0, a), once tag(a, _)
rule win(a) if e(a, b), not win(b)
rule lose(a) if node(a), not win(a)
rule sure(a) if win(a), forall e(a, b) { tag(b, _) }
rule wins(n) if n = len([a for win(a)])
warn "{a} has {n} edges" if deg(a, n), n > 2
never "never fires {a}" if node(a), a > 100
when sink(a), not tag(a, _) { emit quiet(a) }
show top(x), not tag(x, _)
show node(a), (tag(a, 1) or w(a, 1))
show win(a), not tag(a, _)
when node(a), forall tag(a, t) { t > 0 } { emit allpos(a) }
`;

function program(seed: number, ticks: number): string {
  const r = rng(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const val = () => (r() < 0.15 ? pick(10) + 0.5 : pick(6));
  const e = () => `e(${pick(6)}, ${pick(6)})`;
  const w = () => `w(${pick(6)}, ${val()})`;
  const tag = () => `tag(${pick(6)}, ${pick(3)})`;
  let src = `fact ${Array.from({ length: 6 }, (_, i) => `node(${i})`).join(", ")}\n`;
  src += `relation e(a, b)\nrelation w(x, v)\nrelation tag(a, t)\nrelation near(n, d: min)\nrelation far(n, d: max)\nrelation best(x, v: max)\n`;
  const init = [...Array.from({ length: 5 }, e), ...Array.from({ length: 4 }, w), ...Array.from({ length: 3 }, tag)];
  src += `fact ${init.join(", ")}\n` + RULES;
  for (let t = 1; t <= ticks; t++) {
    const ops: string[] = [];
    for (let k = 0, n = 1 + pick(3); k < n; k++) {
      const what = pick(3) === 0 ? w() : pick(2) ? e() : tag();
      if (r() < 0.45) ops.push(`insert ${what}`);
      else if (r() < 0.5) ops.push(`delete ${what.replace(/, [^,)]+\)$/, ", _)")}`);
      else ops.push(`delete ${what}`);
    }
    src += `at ${t} { ${ops.join("  ")} }\n`;
  }
  return src;
}

function mismatches(rt: Runtime): string[] {
  const out: string[] = [];
  for (const rec of rt.history) {
    const scratch = evaluate(rt.prog, rec.base, null, new Map());
    for (const [rel, set] of scratch.derived) {
      const want = set.sorted().map((t) => t.map(show).join(",")).join(" ");
      const got = rec.derived.get(rel)!.sorted().map((t) => t.map(show).join(",")).join(" ");
      if (want !== got) out.push(`tick ${rec.tick} ${rel}: got [${got}] want [${want}]`);
      const undefWant = scratch.undef.get(rel)?.sorted().map((t) => t.map(show).join(",")).join(" ") ?? "";
      const undefGot = rec.undef.get(rel)?.sorted().map((t) => t.map(show).join(",")).join(" ") ?? "";
      if (undefWant !== undefGot) out.push(`tick ${rec.tick} ${rel} undefined: got [${undefGot}] want [${undefWant}]`);
    }
  }
  return out;
}

describe("incremental evaluation", () => {
  it("matches evaluation from scratch after every random change", () => {
    // FLOOR_SEEDS=1000 npx vitest run tests/incremental.test.ts for a longer run
    for (let seed = 1; seed <= Number(process.env.FLOOR_SEEDS ?? 40); seed++) {
      const rt = Floor.run(program(seed, 14));
      expect(rt.history.flatMap((r) => r.errors.map((e) => e.message)), `seed ${seed}`).toEqual([]);
      expect(mismatches(rt), `seed ${seed}`).toEqual([]);
    }
  }, 30_000); // about 1.5s locally, but over 5s on a slow CI runner

  it("updates non-recursive rules without recomputing them", () => {
    const rt = Floor.run(program(7, 14));
    const modes = new Map<string, Set<string>>();
    for (const rec of rt.history.slice(1)) {
      for (const s of rec.stats) for (const r of s.rels) {
        if (!modes.has(r)) modes.set(r, new Set());
        modes.get(r)!.add(s.mode);
      }
    }
    for (const rel of ["deg", "sink", "tot", "gsum", "top", "lo", "avgw", "cnt", "pair", "dbl", "busiest", "unreach", "tagged", "anytag"]) {
      expect(modes.get(rel)?.has("recomputed"), rel).toBeFalsy();
    }
  });

  it("updates recursive rules by delete and re-derive when their inputs lose facts", () => {
    let dred = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const rt = Floor.run(program(seed, 14));
      for (const rec of rt.history.slice(1)) {
        for (const s of rec.stats) {
          // only a recursive group that reads a changed input under `not` is recomputed
          // (and a min/max group that lost an input fact, and groups whose facts may be
          // undefined, which are recomputed for now)
          const threeValued = rt.prog.strata[s.index].threeValued;
          if (s.mode === "recomputed" && !threeValued) expect(["plain", "near", "far", "best"], `seed ${seed} tick ${rec.tick}: ${s.reason}`).toContain(s.rels[0]);
          if (s.reason.includes("delete and re-derive")) dred++;
        }
      }
    }
    expect(dred).toBeGreaterThan(50);
  });

  it("re-derives what is still derivable another way, around cycles", () => {
    const rt = Floor.run(`
      relation e(a, b)
      fact e(1, 2), e(2, 3), e(3, 1), e(1, 3), e(3, 4)
      rule path(a, b) if e(a, b)
      rule path(a, c) if path(a, b), e(b, c)
      at 1 { delete e(2, 3) }
      at 2 { delete e(1, 3) }
      at 3 { insert e(2, 3) }
    `);
    const paths = (t: number) => rt.relation("path", t).map((x) => x.map(show).join("-"));
    expect(paths(1)).toEqual(["1-1", "1-2", "1-3", "1-4", "3-1", "3-2", "3-3", "3-4"]);
    expect(paths(2)).toEqual(["1-2", "3-1", "3-2", "3-4"]);
    expect(paths(3)).toEqual(["1-1", "1-2", "1-3", "1-4", "2-1", "2-2", "2-3", "2-4", "3-1", "3-2", "3-3", "3-4"]);
    expect(rt.history[1].stats.find((s) => s.rels.includes("path"))!.reason).toMatch(/^'e' lost facts: deleted \d+ that depended on them, re-derived \d+/);
    expect(mismatches(rt)).toEqual([]);
  });

  it("recomputes a large recursive group when most of it depended on what was lost", () => {
    // a cycle of 20 edges: all 400 paths depend on every edge
    const edges = Array.from({ length: 20 }, (_, i) => `e(${i}, ${(i + 1) % 20})`).join(", ");
    const rt = Floor.run(`
      relation e(a, b)
      fact ${edges}
      rule path(a, b) if e(a, b)
      rule path(a, c) if path(a, b), e(b, c)
      at 1 { delete e(0, 1) }
    `);
    const s = rt.history[1].stats.find((x) => x.rels.includes("path"))!;
    expect(s.mode).toBe("recomputed");
    expect(s.reason).toBe("'e' lost facts, and more than half of 'path' depended on them");
    expect(rt.relation("path", 0).length).toBe(400);
    expect(rt.relation("path").length).toBe(190); // now a chain of 20 nodes
    expect(mismatches(rt)).toEqual([]);
  });

  it("keeps an element while another solution still gives it", () => {
    const rt = Floor.start(`
      fact A.w(@a, 1, 100), A.w(@a, 2, 100), A.w(@a, 3, 50)
      rule top(x) if A.w(_, x, v), v == max([u for A.w(_, _, u)])
      rule n(c) if c = len([u for A.w(_, _, u)])
      actor A() { pub relation w(x, v)  pub on drop(x) { delete w(x, _) } }
      spawn @a = A()
    `);
    rt.send("@a", "drop", [1]);
    rt.step();
    expect(rt.query("top(x)").rows.map((r) => show(r[0]))).toEqual(["2"]);
    expect(rt.query("n(c)").rows.map((r) => show(r[0]))).toEqual(["2"]);
  });

  it("falls back to ordinary evaluation where a running total would not be exact", () => {
    const rt = Floor.start(`
      fact A.w(@a, 1, 0.1), A.w(@a, 2, 0.2), A.w(@a, 3, 0.3)
      rule tot(t) if t = sum([v for A.w(_, _, v)])
      actor A() { pub relation w(x, v)  pub on add(x, v) { insert w(x, v) } }
      spawn @a = A()
    `);
    rt.send("@a", "add", [4, 0.4]);
    rt.step();
    expect(mismatches(rt)).toEqual([]);
  });
});

describe("checks, reactions and watches as views", () => {
  const src = `
    fact Switch.light(@s, "hall", false), Switch.light(@s, "den", false)
    rule lit(r) if Switch.light(_, r, true)
    warn "{r} is lit" if lit(r)
    when lit(r) { emit turned_on(r) }
    show lit(r)
    actor Switch() { pub relation light(room, on)  pub on set(r, v) { delete light(r, _)  insert light(r, v) } }
    spawn @s = Switch()
  `;

  it("are hidden relations the engine maintains", () => {
    const rt = Floor.start(src);
    const views = [...rt.prog.rels.values()].filter((r) => r.view).map((r) => r.view!.of);
    expect(views).toEqual(["check", "when", "show"]);
  });

  it("fire a reaction once for each answer that becomes true, again if it comes back", () => {
    const rt = Floor.start(src);
    const fired: string[] = [];
    const set = (r: string, v: boolean) => {
      rt.send("@s", "set", [r, v]);
      const rec = rt.step();
      fired.push(`${rec.tick}:${rec.effects.map((e) => show(e.args[0])).join(",")}`);
    };
    set("hall", true);
    set("den", true);
    set("den", true); // no change: no reaction
    set("hall", false);
    set("hall", true); // true again: reacts again
    expect(fired).toEqual([`1:"hall"`, `2:"den"`, "3:", "4:", `5:"hall"`]);
    // the same answers as comparing each tick's query with the one before
    for (const rec of rt.history.slice(1)) {
      const now = new Set(rt.query("lit(r)", rec.tick).rows.map((r) => show(r[0])));
      const before = new Set(rt.query("lit(r)", rec.tick - 1).rows.map((r) => show(r[0])));
      expect(rec.reactions.map((x) => show(x.bindings[0][1]))).toEqual([...now].filter((r) => !before.has(r)).sort());
    }
  });

  it("report violations and watches from their views", () => {
    const rt = Floor.start(src);
    rt.send("@s", "set", ["den", true]);
    const rec = rt.step();
    expect(rec.violations.map((v) => v.message)).toEqual(["den is lit"]);
    expect(rt.watchRows(rt.prog.watches[0]).rows.map((r) => show(r[0]))).toEqual([`"den"`]);
  });

  it("still evaluate a reaction that uses the clock each tick", () => {
    const rt = Floor.run(`
      relation due(t)
      fact due(2), due(3)
      when due(t), t == now { emit ding(t) }
      at 4 { }
    `);
    expect(rt.prog.whens[0].view).toBeUndefined();
    expect(rt.history.flatMap((r) => r.effects.map((e) => `${r.tick}:${show(e.args[0])}`))).toEqual(["2:2", "3:3"]);
  });

  it("report a query that fails like a failed check, without rolling the tick back", () => {
    const rt = Floor.start(`
      warn "odd {x}" if A.v(_, x), x % 2 == 1
      actor A() { pub relation v(x)  pub on put(x) { insert v(x) } pub on drop(x) { delete v(x) } }
      spawn @a = A()
    `);
    rt.send("@a", "put", ["s"]); // "s" % 2 fails
    let rec = rt.step();
    expect(rec.rejected).toBe(false);
    expect(rec.errors.map((e) => e.from)).toEqual(["warn"]);
    expect(rt.relation("A.v").map((t) => show(t[1]))).toEqual([`"s"`]);
    rt.send("@a", "drop", ["s"]);
    rt.send("@a", "put", [3]);
    rec = rt.step();
    expect(rec.errors).toEqual([]);
    expect(rec.violations.map((v) => v.message)).toEqual(["odd 3"]);
  });

  it("tell host watchers what changed", () => {
    const rt = Floor.start(src);
    const seen: string[] = [];
    rt.watch("lit(r)", (rows, tick, { added, removed }) => {
      seen.push(`${tick}: ${rows.rows.length} rows, +${added.map((r) => show(r[0])).join(",")} -${removed.map((r) => show(r[0])).join(",")}`);
    });
    rt.send("@s", "set", ["hall", true]); rt.step();
    rt.send("@s", "set", ["den", true]); rt.step();
    rt.send("@s", "set", ["hall", false]); rt.step();
    expect(seen).toEqual([`0: 0 rows, + -`, `1: 1 rows, +"hall" -`, `2: 2 rows, +"den" -`, `3: 1 rows, + -"hall"`]);
  });
});

describe("aggregate state", () => {
  it("isn't used for a count that depends on the comprehension around it", () => {
    const rt = Floor.run(`
      fact n(1), n(2), n(3), e(1, 1), e(2, 1), e(2, 2)
      rule each(xs) if xs = [[x, len([y for e(x, y)])] for n(x)]
      rule some(xs) if xs = [x for n(x), len([y for e(x, y)]) > 1]
      rule same(xs) if xs = [[x, len([y for e(_, y)])] for n(x)]
      at 1 { insert e(3, 7)  insert e(1, 2)  delete e(2, 1) }
    `);
    const at = (rel: string) => [0, 1].map((t) => show(rt.relation(rel, t)[0][0]));
    expect(at("each")).toEqual(["[[1, 1], [2, 2], [3, 0]]", "[[1, 2], [2, 1], [3, 1]]"]);
    expect(at("some")).toEqual(["[2]", "[1]"]);
    expect(at("same")).toEqual(["[[1, 2], [2, 2], [3, 2]]", "[[1, 3], [2, 3], [3, 3]]"]);
  });
  it("doesn't fail because of a group no rule asks about", () => {
    const rt = Floor.run(`
      fact item(1, 2), item(1, 5), item(2, 0)
      fact sel(1)
      rule n(x, k) if sel(x), k = len([y for item(x, y), 10 / y > 1])
      at 1 { insert item(1, 4) }
      at 2 { delete item(2, 0) }
      at 3 { insert sel(2) }
    `);
    expect(rt.history.flatMap((r) => r.errors)).toEqual([]);
    expect([0, 1, 2, 3].map((t) => rt.relation("n", t).map((r) => r.map(show).join(",")))).toEqual([["1,2"], ["1,3"], ["1,3"], ["1,3", "2,0"]]);
    // where the rule does ask, it fails as before
    expect(Floor.start(`fact item(1, 0), sel(1)\nrule n(x, k) if sel(x), k = len([y for item(x, y), 10 / y > 1])`).history[0].errors[0].message).toMatch(/[Dd]ivision by zero/);
  });
});

import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, formatWhy, PRESETS, samePrograms, show, Syntax, type Runtime } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";

// Relation parameters (semantics/generics.ts): a definition written once against a
// relation it is given must behave exactly like the same rules written out by hand for
// each relation, at every tick: rows, undefined facts, watch deltas and explanations.

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

/** Definitions, with `R` standing for the relation and `$` for the definition's name suffix. */
const DEFS = `
relation reach$(R x, y) if R(x, y)
relation reach$(R x, z) if reach$(R x, y), R(y, z)
relation odd$(R x, y) if R(x, y)
relation odd$(R x, z) if even$(R x, y), R(y, z)
relation even$(R x, z) if odd$(R x, y), R(y, z)
relation win$(R x) if R(x, y), not win$(R y)
relation gap$(R x, y, z) if R(x, y), R(y, z), not R(x, z)
relation deg$(R x, n) if node(x), n = len([y for R(x, y)])
relation sink$(R x) if node(x), forall R(x, y) { R(y, x) }
relation fresh$(R x, y) if R(x, y), not prev R(x, y)
`;
const NAMES = ["reach", "odd", "even", "win", "gap", "deg", "sink", "fresh"];

/** The definitions given relation `r`, written out by hand. */
const byHand = (r: string) => DEFS.replace(/\$\(R /g, `_${r}(`).replace(/\bR\(/g, `${r}(`).replace(/\$/g, `_${r}`);
const generic = DEFS.replace(/\$/g, "").replace(/\(R /g, "(r, ").replace(/\bR\(/g, "r(");

const SHARED = `
relation e(a, b)
relation f(a, b)
rule g(x, y) if e(x, y), not f(y, x)
rule h(x, y) if f(x, y)
`;
/** The relations each definition is given: stored, derived, and one that reads its own instance. */
const USES = (call: (def: string, r: string, cols: string) => string) => `
${SHARED}
rule h(x, y) if ${call("reach", "h", "x, y")}, e(y, x)
${["e", "g", "h"].flatMap((r) => NAMES.map((n, i) => `rule use_${n}_${r}(${["x, y", "x, z", "x, z", "x", "x, y, z", "x, n", "x", "x, y"][i]}) if ${call(n, r, ["x, y", "x, z", "x, z", "x", "x, y, z", "x, n", "x", "x, y"][i])}`)).join("\n")}
watch ${call("reach", "g", "0, x")}
`;

function program(seed: number, ticks: number, form: "generic" | "hand"): string {
  const r = rng(seed);
  const pick = (n: number) => Math.floor(r() * n);
  const edge = () => `${pick(2) ? "e" : "f"}(${pick(5)}, ${pick(5)})`;
  let src = `fact ${Array.from({ length: 5 }, (_, i) => `node(${i})`).join(", ")}\n`;
  src += `fact ${Array.from({ length: 7 }, edge).join(", ")}\n`;
  src += form === "generic"
    ? generic + USES((d, rel, cols) => `${d}(${rel}, ${cols})`)
    : ["e", "g", "h"].map(byHand).join("\n") + USES((d, rel, cols) => `${d}_${rel}(${cols})`);
  for (let t = 1; t <= ticks; t++) {
    const ops = Array.from({ length: 1 + pick(3) }, () => `${r() < 0.5 ? "insert" : "delete"} ${edge()}`);
    src += `at ${t} { ${ops.join("  ")} }\n`;
  }
  return src;
}

const sorted = (ts: readonly (readonly unknown[])[] | undefined) => (ts ?? []).map((t) => t.map((v) => show(v as never)).join(",")).sort().join(" ");

describe("a definition given a relation", () => {
  it("matches the same rules written out by hand, at every tick", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const gen = Floor.run(program(seed, 10, "generic"));
      const hand = Floor.run(program(seed, 10, "hand"));
      expect(gen.history.flatMap((t) => t.errors.map((e) => e.message)), `seed ${seed}`).toEqual([]);
      expect(gen.history.length).toBe(hand.history.length);
      for (let t = 0; t < gen.history.length; t++) {
        for (const r of ["e", "g", "h"]) {
          for (const n of NAMES) {
            const [a, b] = [gen.history[t], hand.history[t]];
            const inst = `${n}[${r}]`, mine = `${n}_${r}`;
            expect(sorted(a.derived.get(inst)?.sorted()), `seed ${seed} tick ${t} ${inst}`).toBe(sorted(b.derived.get(mine)?.sorted()));
            expect(sorted(a.undef.get(inst)?.sorted()), `seed ${seed} tick ${t} ${inst} undefined`).toBe(sorted(b.undef.get(mine)?.sorted()));
          }
        }
        expect(sorted(gen.history[t].derived.get("h")?.sorted()), `seed ${seed} tick ${t} h`).toBe(sorted(hand.history[t].derived.get("h")?.sorted()));
      }
    }
  });

  it("is maintained incrementally exactly as evaluation from scratch", () => {
    for (let seed = 1; seed <= 15; seed++) {
      const rt = Floor.run(program(seed, 10, "generic"));
      for (const rec of rt.history) {
        const scratch = evaluate(rt.prog, rec.base, null, new Map());
        for (const [rel, set] of scratch.derived) {
          expect(sorted(rec.derived.get(rel)!.sorted()), `seed ${seed} tick ${rec.tick} ${rel}`).toBe(sorted(set.sorted()));
          expect(sorted(rec.undef.get(rel)?.sorted()), `seed ${seed} tick ${rec.tick} ${rel} undefined`).toBe(sorted(scratch.undef.get(rel)?.sorted()));
        }
      }
    }
  });

  it("gives the same watch deltas", () => {
    const deltas = (rt: Runtime, q: string) => {
      const out: string[] = [];
      rt.watch(q, (_, tick, d) => out.push(`${tick}: +${sorted(d.added)} -${sorted(d.removed)}`));
      rt.run();
      return out;
    };
    for (const seed of [3, 9, 14]) {
      const g = deltas(Floor.start(program(seed, 10, "generic")), "reach(g, 0, x)");
      const h = deltas(Floor.start(program(seed, 10, "hand")), "reach_g(0, x)");
      expect(g, `seed ${seed}`).toEqual(h);
    }
  });

  it("makes one instance per relation, with no cross-talk", () => {
    const rt = Floor.run(program(4, 0, "generic"));
    const reach = [...rt.prog.generics.instances.values()].filter((i) => i.of === "reach").map((i) => i.name).sort();
    expect(reach).toEqual(["reach[e]", "reach[g]", "reach[h]"]);
    expect(rt.prog.generics.generics.get("reach")!.params).toEqual([0]);
    const src = `
      fact a(1, 2), b(2, 3)
      relation reach(r, x, y) if r(x, y)
      relation reach(r, x, z) if reach(r, x, y), r(y, z)
      rule ra(x, y) if reach(a, x, y)
      rule rb(x, y) if reach(b, x, y)
      rule again(x, y) if reach(a, x, y), reach(b, y, _)
    `;
    const two = Floor.run(src);
    expect(sorted(two.relation("ra"))).toBe("1,2");
    expect(sorted(two.relation("rb"))).toBe("2,3");
    expect(sorted(two.relation("again"))).toBe("1,2");
    expect(two.prog.generics.instances.size).toBe(2);
  });

  it("explains an instance's facts by the relation it was given", () => {
    const rt = Floor.run(`
      fact trusts("Ana", "Ben"), trusts("Ben", "Cara")
      relation reach(edge, x, y) if edge(x, y)
      relation reach(edge, x, z) if reach(edge, x, y), edge(y, z)
      rule trusted(a, b) if reach(trusts, a, b)
    `);
    const text = formatWhy(rt.why('trusted("Ana", "Cara")')[0]);
    expect(text).toContain('reach(trusts, "Ana", "Cara")');
    expect(text).toContain('trusts("Ana", "Ben")  — a fact');
    expect(text).toContain('trusts("Ben", "Cara")  — a fact');
    expect(text).not.toContain("[");
    expect(rt.prog.rules.map((r) => r.src)).toContain("rule reach(trusts, x, z) if reach(trusts, x, y), trusts(y, z)");
  });
});

describe("what a relation argument can be", () => {
  it("reads actor fields at the tick asked for", () => {
    const rt = Floor.run(`
      actor Person() { state likes = 0  on like(x) { likes := x } }
      spawn @a = Person()
      spawn @b = Person()
      relation linked(r, x, y) if r(x, y)
      rule fond(x, y) if linked(Person.likes, x, y)
      relation count_of(k, n) if n = len([a for k(a)])
      rule people(n) if count_of(Person, n)
      at 1 { @a <- like(@b) }
      at 2 { @b <- like(@a)  let c = spawn Person() }
    `);
    expect(rt.select("fond", [null, null], 0).map((t) => t.map(show))).toEqual([["@a", "0"], ["@b", "0"]]);
    expect(rt.select("fond", [null, null], 1).map((t) => t.map(show))).toEqual([["@a", "@b"], ["@b", "0"]]);
    expect(rt.select("fond", [null, null]).map((t) => t.map(show))).toEqual([["@a", "@b"], ["@b", "@a"], ["@person1", "0"]]);
    expect(rt.select("people", [null], 1)).toEqual([[2]]);
    expect(rt.select("people", [null])).toEqual([[3]]);
  });

  it("takes a computed relation when it is given its inputs", () => {
    const rt = Floor.run(`
      relation sq(n) => n * n
      fact dom(1), dom(2), dom(3)
      relation image(f, x, y) if dom(x), f(x, y)
      relation preimage(f, y, x) if dom(y), f(x, y)
      rule squares(x, y) if image(sq, x, y)
      rule roots(y, x) if preimage(sq, y, x)
    `);
    expect(sorted(rt.relation("squares"))).toBe("1,1 2,4 3,9");
    expect(sorted(rt.relation("roots"))).toBe("1,-1 1,1");
  });

  it("takes plain aliases, reordering aliases, nested instances and other parameters", () => {
    const rt = Floor.run(`
      fact parent("Ann", "Bob"), parent("Bob", "Cy")
      relation mother = parent
      relation child_of(c, p) = parent(p, c)
      relation reach(r, x, y) if r(x, y)
      relation reach(r, x, z) if reach(r, x, y), r(y, z)
      relation inverse(r, x, y) if r(y, x)
      relation sym(r, x, y) if r(x, y) or inverse(r, x, y)
      relation linked(r, x, y) if reach(sym(r), x, y), x != y
      rule up(x, y) if reach(child_of, x, y)
      rule down(x, y) if reach(mother, x, y)
      rule kin(x, y) if linked(parent, x, y)
      rule also(x, y) if reach(inverse(parent), x, y)
    `);
    expect(sorted(rt.relation("up"))).toBe('"Bob","Ann" "Cy","Ann" "Cy","Bob"');
    expect(sorted(rt.relation("down"))).toBe('"Ann","Bob" "Ann","Cy" "Bob","Cy"');
    expect(sorted(rt.relation("also"))).toBe(sorted(rt.relation("up")));
    expect(rt.relation("kin").length).toBe(6);
    // an alias that only renames gives the same instance as the relation itself
    expect(rt.prog.generics.instances.has("reach[mother]")).toBe(false);
    expect(rt.prog.generics.instances.has("reach[parent]")).toBe(true);
    expect([...rt.prog.generics.instances.keys()]).toContain("reach[sym[parent]]");
  });

  it("is named by an alias, with or without its columns", () => {
    const rt = Floor.run(`
      fact road(1, 2), road(2, 3)
      relation reach(r, x, y) if r(x, y)
      relation reach(r, x, z) if reach(r, x, y), r(y, z)
      relation trip = reach(road)
      relation back(to, from) = reach(road, from, to)
      rule from1(y) if trip(1, y)
      rule to3(x) if back(3, x)
    `);
    expect(sorted(rt.relation("from1"))).toBe("2 3");
    expect(sorted(rt.relation("to3"))).toBe("1 2");
    expect(sorted(rt.query("trip(x, y)").rows)).toBe("1,2 1,3 2,3");
    expect(rt.prog.generics.instances.size).toBe(1);
  });
});

describe("relation arguments from a host", () => {
  const rt = Floor.run(`
    fact road(1, 2), road(2, 3)
    relation reach(r, x, y) if r(x, y)
    relation reach(r, x, z) if reach(r, x, y), r(y, z)
    relation inverse(r, x, y) if r(y, x)
    relation trip = reach(road)
    rule back(x, y) if reach(inverse(road), x, y)
    at 1 { insert road(3, 4) }
  `);
  it("queries, selects and explains the instances the program uses", () => {
    expect(sorted(rt.query("reach(road, 1, y)").rows)).toBe("2 3 4");
    expect(sorted(rt.query("reach(road, 1, y)", 0).rows)).toBe("2 3");
    // trip is reach(road), so reach(trip) is a relation of its own, which the program doesn't use
    expect(() => rt.query("reach(trip, 1, y)")).toThrow(/never uses reach\(trip\)/);
  });
  it("asks the program to name an instance it doesn't use", () => {
    expect(() => rt.query("reach(inverse(inverse(road)), x, y)")).toThrow(/never uses reach\(inverse\(inverse\(road\)\)\)/);
    expect(() => rt.query("reach(road, x)")).toThrow(/has 3 columns, 1 of them relations/);
  });
  it("selects by an instance's name", () => {
    expect(rt.select("reach[road]", [1, null]).map((t) => t[1])).toEqual([2, 3, 4]);
    expect(rt.select("reach[inverse[road]]", [4, null]).map((t) => t[1])).toEqual([1, 2, 3]);
    expect(formatWhy(rt.why("reach(inverse(road), 3, 1)")[0])).toContain("inverse(road, 2, 1)");
  });
  it("selects by the name people read, the same rows as the internal name", () => {
    expect(rt.select("reach(road)", [1, null])).toEqual(rt.select("reach[road]", [1, null]));
    expect(rt.select("reach(inverse(road))", [4, null])).toEqual(rt.select("reach[inverse[road]]", [4, null]));
    expect(rt.select("reach(road)", [1, null], 0).map((t) => t[1])).toEqual([2, 3]);
    expect(rt.relation("reach(road)")).toEqual(rt.relation("reach[road]"));
    expect(rt.undefinedFacts("reach(road)")).toEqual([]);
    // a plain alias of a use names the same relation
    expect(rt.select("trip", [1, null])).toEqual(rt.select("reach[road]", [1, null]));
    expect(() => rt.select("reach(road)", [1])).toThrow(/'reach\(road\)' needs 2 columns/);
  });
  it("never makes a use the program doesn't have, by any name", () => {
    const before = [...rt.prog.generics.instances.keys()];
    expect(() => rt.select("reach(inverse(inverse(road)))", [null, null])).toThrow(/never uses reach\(inverse\(inverse\(road\)\)\)/);
    expect(() => rt.select("inverse(road, x)", [null, null])).toThrow(/takes 1 relation \(r\), but here it has 2/);
    expect(() => rt.select("reach[friends]", [null, null])).toThrow();
    expect([...rt.prog.generics.instances.keys()]).toEqual(before);
    expect(rt.history.length).toBe(2);
  });
});

describe("what a relation parameter can't be", () => {
  const error = (src: string) => {
    try { compile(src); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n"); throw e; }
    throw new Error("expected an error");
  };
  const P = "relation p(r, x) if r(x)\nfact s(1)\n";
  it.each([
    ["an unknown relation", `${P}rule q(x) if p(nothing, x)`, /there is no relation 'nothing'/],
    ["a value chosen by a query", `${P}fact pick(1)\nrule q(x) if pick(r), p(r, x)`, /chosen when the program is written, not by a query/],
    ["a relation of another arity", `${P}fact t(1, 2)\nrule q(x) if p(t, x)`, /uses 'r' with 1 column \(line 1\), but 't' has 2/],
    ["a function that can't be listed", `relation sq(n) => n * n\nrelation reach(r, x, y) if r(x, y)\nrule q(y) if reach(sq, 2, y)`, /can't be listed.*\(in reach\(sq\), used on line 3\)/s],
    ["a fact", `${P}fact p(s, 3)`, /can't have facts/],
    ["written to", `${P}actor A() { on go() { insert p(s, 1) } }`, /can't be changed with an insert/],
    ["used with the wrong number of columns", `${P}rule q(x) if p(s, x, 1)`, /has 2 columns \(r: a relation, …\), but here it has 3/],
    ["a value in another rule", `${P}relation p(r, x) if r(x), r == 3\nrule q(x) if p(s, x)`, /'r' is used as a relation here, so p's first column would take relations, but the rule on line 3 uses that column as a value/],
    ["a constant in another rule", `${P}rule p("s", x) if s(x)\nrule q(x) if p(s, x)`, /must name it there/],
    ["a private field", `actor A() { private state secret = 1 }\nrelation p(r, a, v) if r(a, v)\nrule q(v) if p(A.secret, a, v)`, /no public field 'secret'/],
    ["an alias without its relations", `${P}relation named = p`, /an alias must give it: relation named = p\(r\)/],
    ["looked up by key", `${P}rule q(v) if v = p[1]`, /no key columns/],
    ["an expansion that never ends", `relation grow(r, x) if r(x)\nrelation grow(r, x) if grow(wrap(r), x)\nrelation wrap(r, x) if r(x)\nfact s(1)\nrule q(x) if grow(s, x)`, /never ends/],
    ["incompatible columns", `relation both(r, s, x) if r(x), s(x)\nfact names("a"), nums(1)\nrule q(x) if both(names, nums, x)`, /never match.*\(in both\(names, nums\), used on line 3\)/s],
  ])("is not %s", (_, src, msg) => {
    expect(error(src)).toMatch(msg);
  });

  it("leaves programs that already ran unchanged", () => {
    // a head column that is also bound as a value keeps meaning a value, even if a relation has its name
    const rt = Floor.run(`fact edge(1), edge(2), pick(2)\nrule p(edge, x) if pick(edge), edge(x)`);
    expect(sorted(rt.relation("p"))).toBe("2,1 2,2");
    expect(rt.prog.generics.generics.size).toBe(0);
    expect(rt.prog.ast).toBe(rt.prog.source);
  });
});

describe("notation", () => {
  const src = `
fact road(1, 2), road(2, 3)
relation reach(r, x, y) if r(x, y)
relation reach(r, x, z) if reach(r, x, y), r(y, z)
relation inverse(r, x, y) if r(y, x)
relation trip = reach(road)
relation back(to, from) = reach(road, from, to)
rule up(x, y) if reach(inverse(road), x, y)
watch trip(1, y)
`;
  it("leaves relations unmarked in the sigil profiles", () => {
    const model = compile(src).source;
    for (const sigils of ["minimal", "explicit"] as const) {
      const syntax = new Syntax({ ...PRESETS.find((p) => p.id === "recommended")!.options, sigils });
      const text = syntax.print(model);
      expect(text).toContain("relation reach(r, ?x, ?z) if reach(r, ?x, ?y), r(?y, ?z)");
      expect(text).toContain("rule up(?x, ?y) if reach(inverse(road), ?x, ?y)");
      expect(samePrograms(model, syntax.parse(text)), sigils).toBe(true);
      expect(() => syntax.parse(text.replace("reach(inverse(road)", "reach(inverse(?road)"))).toThrow(/only for a query variable/);
    }
  });

  it("round trips in every preset", () => {
    const model = compile(src).source;
    const want = Floor.run(src).history.map((t) => sorted(t.derived.get("up")?.sorted()));
    for (const p of PRESETS) {
      const syntax = new Syntax(p.options);
      const text = syntax.print(model);
      expect(samePrograms(model, syntax.parse(text)), p.id).toBe(true);
      expect(Floor.run(text, { syntax }).history.map((t) => sorted(t.derived.get("up")?.sorted())), p.id).toEqual(want);
    }
  });
});

describe("declared relation parameters", () => {
  const error = (src: string) => {
    try { compile(src); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n"); throw e; }
    throw new Error("expected an error");
  };
  const REACH = `
fact trusts("Ana", "Ben"), trusts("Ben", "Cara")
relation reach(edge: Relation, x, y) if edge(x, y)
relation reach(edge, x, z) if reach(edge, x, y), edge(y, z)
rule trusted(a, b) if reach(trusts, a, b)
`;

  it("mean what the inferred form means", () => {
    const marked = Floor.run(REACH);
    const inferred = Floor.run(REACH.replace("edge: Relation", "edge"));
    expect(sorted(marked.relation("trusted"))).toBe(sorted(inferred.relation("trusted")));
    expect(marked.prog.generics.generics.get("reach")!.params).toEqual([0]);
    expect(marked.prog.generics.generics.get("reach")!.declared).toEqual([[]]);
    expect(inferred.prog.generics.generics.get("reach")!.declared).toEqual([null]);
    expect(formatWhy(marked.why('trusted("Ana", "Cara")')[0])).toBe(formatWhy(inferred.why('trusted("Ana", "Cara")')[0]));
  });

  it("make a column take relations even when no rule uses it as one", () => {
    // without the mark, `tag` would have a value column and no instances
    const rt = Floor.run(`fact node(1), node(2), a(9)\nrelation tag(r: Relation, x) if node(x)\nrule q(x) if tag(a, x)`);
    expect(rt.prog.generics.instances.has("tag[a]")).toBe(true);
    expect(sorted(rt.relation("q"))).toBe("1 2");
  });

  it.each([
    ["used as a value", `fact s(1)\nrelation p(r: Relation, x) if r(x), r == 3\nrule q(x) if p(s, x)`, /'r' is used here as a value, but p's first column is a relation/],
    ["given a relation of another arity", `${REACH}fact triple(1, 2, 3)\nrelation hop(edge: Relation(Any, Any), x, y) if edge(x, y)\nrule t(x, y) if hop(triple, x, y)`, /hop\(…\) declares 'edge' as a relation with 2 columns, but 'triple' has 3/],
    ["given columns of other types", `${REACH}relation hop(edge: Relation(Number, Number), x, y) if edge(x, y)\nrule t(x, y) if hop(trusts, x, y)`, /declares 'edge' as Relation\(Number, Number\), but the first column of 'trusts' is String/],
    ["a value's type", `fn f(x: Relation) = x`, /Relation isn't the type of a value/],
    ["a column's type", `relation hop(edge: Relation(Relation), x) if edge(x)`, /Relation isn't the type of a value/],
    ["a value type in a rule", `relation p(r: Relation, x: Number) if r(x)`, /Declare column types, keys and min\/max on a separate relation signature/],
    ["unmarked in a signature", `relation p(r, x: Number)\nrelation p(r, x) if r(x)\nfact s(1)\nrule q(x) if p(s, x)`, /mark the relations: relation p\(r: Relation, x\)/],
    ["a signature with no rules", `relation p(r: Relation, x: Number)`, /needs rules that say what it holds/],
    ["a key", `relation p(r: Relation key, x)\nrelation p(r, x) if r(x)\nfact s(1)\nrule q(x) if p(s, x)`, /can't be a key or a min or max column/],
  ])("are refused when %s", (_, src, msg) => {
    expect(error(src)).toMatch(msg);
  });

  it("give each use the types, keys and min or max column of a signature", () => {
    const rt = Floor.run(`
      fact road("village", "harbour", 4), road("harbour", "lighthouse", 3), road("village", "lighthouse", 9)
      fact ferry(1, 2, 1), ferry(2, 3, 1), ferry(1, 3, 5)
      relation shortest(edge: Relation(Any, Any, Number), x, y, d: min)
      relation shortest(edge, x, y, d) if edge(x, y, d)
      relation shortest(edge, x, z, n) if shortest(edge, x, y, d), edge(y, z, e), n = d + e
      rule by_road(x, y, d) if shortest(road, x, y, d)
      rule by_ferry(x, y, d) if shortest(ferry, x, y, d)
      at 1 { delete road("harbour", "lighthouse", 3) }
    `);
    expect(sorted(rt.relation("by_road", 0))).toBe('"harbour","lighthouse",3 "village","harbour",4 "village","lighthouse",7');
    expect(sorted(rt.relation("by_road"))).toBe('"village","harbour",4 "village","lighthouse",9');
    expect(sorted(rt.relation("by_ferry"))).toBe("1,2,1 1,3,2 2,3,1");
    expect(rt.prog.rels.get("shortest[road]")!.lattice).toEqual({ col: 2, fn: "min" });
    // a declared column type is checked in each use, as in a relation written by hand
    expect(error(`relation tagged(r: Relation, x: String)\nrelation tagged(r, x) if r(x)\nfact n(1)\nrule q(x) if tagged(n, x)`)).toMatch(/String/);
  });

  it("round trip in every preset and sigil profile", () => {
    const src = `${REACH}relation shortest(edge: Relation(Any, Any, Number), x, y, d: min)\nrelation shortest(edge, x, y, d) if edge(x, y, d)\n`;
    const model = compile(src).source;
    for (const p of PRESETS) {
      for (const sigils of ["current", "minimal", "explicit"] as const) {
        const syntax = new Syntax({ ...p.options, sigils });
        const text = syntax.print(model);
        expect(samePrograms(model, syntax.parse(text)), `${p.id} ${sigils}`).toBe(true);
      }
    }
    expect(new Syntax(PRESETS.find((p) => p.id === "recommended")!.options).print(model)).toContain("relation reach(edge: Relation, x, y) if edge(x, y)");
  });
});

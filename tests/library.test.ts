import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, formatWhy, formatWhyNot, PRESETS, RELATIONS_LIBRARY, relationsLibrary, readSource, samePrograms, show, Syntax, type Runtime } from "../src/lang/index.ts";

// Floor's library of relations (src/lang/library.ts) is written in Floor, with relation
// parameters. Each definition is checked here against a direct calculation in JavaScript,
// on random relations and on every relation over small domains, and against the laws of
// relational algebra.

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

type Rel = Set<string>;
const pair = (x: number, y: number) => `${x},${y}`;
const pairs = (r: Rel) => [...r].map((p) => p.split(",").map(Number) as [number, number]);
const fmt = (r: Rel) => [...r].sort().join(" ");

/** The library's definitions, computed directly. `d` is the domain. */
const ref = {
  inverse: (r: Rel) => new Set(pairs(r).map(([x, y]) => pair(y, x))),
  compose: (r: Rel, s: Rel) => new Set(pairs(r).flatMap(([x, y]) => pairs(s).filter(([a]) => a === y).map(([, z]) => pair(x, z)))),
  union: (r: Rel, s: Rel) => new Set([...r, ...s]),
  intersection: (r: Rel, s: Rel) => new Set([...r].filter((p) => s.has(p))),
  difference: (r: Rel, s: Rel) => new Set([...r].filter((p) => !s.has(p))),
  symmetric_closure: (r: Rel) => new Set([...r, ...ref.inverse(r)]),
  closure: (r: Rel) => {
    const out = new Set(r);
    for (let grew = true; grew;) {
      grew = false;
      for (const p of ref.compose(out, r)) if (!out.has(p)) { out.add(p); grew = true; }
    }
    return out;
  },
  transitivity_gap: (r: Rel) => pairs(r).flatMap(([x, y]) => pairs(r).filter(([a, z]) => a === y && !r.has(pair(x, z))).map(([, z]) => `${x},${y},${z}`)),
  symmetry_gap: (r: Rel) => pairs(r).filter(([x, y]) => !r.has(pair(y, x))).map(([x, y]) => pair(x, y)),
  antisymmetry_gap: (r: Rel) => pairs(r).filter(([x, y]) => x !== y && r.has(pair(y, x))).map(([x, y]) => pair(x, y)),
  functional_gap: (r: Rel) => pairs(r).flatMap(([x, y]) => pairs(r).filter(([a, z]) => a === x && z !== y).map(([, z]) => `${x},${y},${z}`)),
  identity: (d: number[]) => new Set(d.map((x) => pair(x, x))),
  restrict: (r: Rel, d: number[]) => new Set(pairs(r).filter(([x, y]) => d.includes(x) && d.includes(y)).map(([x, y]) => pair(x, y))),
  domain_gap: (r: Rel, d: number[]) => pairs(r).filter(([x, y]) => !d.includes(x) || !d.includes(y)).map(([x, y]) => pair(x, y)),
  reflexivity_gap: (r: Rel, d: number[]) => d.filter((x) => !r.has(pair(x, x))).map(String),
  irreflexivity_gap: (r: Rel, d: number[]) => d.filter((x) => r.has(pair(x, x))).map(String),
  totality_gap: (r: Rel, d: number[]) => d.flatMap((x) => d.filter((y) => !r.has(pair(x, y)) && !r.has(pair(y, x))).map((y) => pair(x, y))),
  complement: (r: Rel, d: number[]) => new Set(d.flatMap((x) => d.filter((y) => !r.has(pair(x, y))).map((y) => pair(x, y)))),
  reflexive_closure: (r: Rel, d: number[]) => new Set([...r, ...ref.identity(d)]),
};

/** A program that uses every definition of the library on `r`, `s` and the domain `d`. */
function program(r: Rel, s: Rel, d: number[]): string {
  const facts = [...pairs(r).map(([x, y]) => `r(${x}, ${y})`), ...pairs(s).map(([x, y]) => `s(${x}, ${y})`), ...d.map((x) => `d(${x})`)];
  return `
relation r(x, y)
relation s(x, y)
relation d(x)
${facts.length ? `fact ${facts.join(", ")}` : ""}
watch inverse(r, x, y)
watch compose(r, s, x, y)
watch union(r, s, x, y)
watch intersection(r, s, x, y)
watch difference(r, s, x, y)
watch symmetric_closure(r, x, y)
watch closure(r, x, y)
watch transitivity_gap(r, x, y, z)
watch symmetry_gap(r, x, y)
watch antisymmetry_gap(r, x, y)
watch functional_gap(r, x, y, z)
watch identity(d, x, y)
watch restrict(r, d, x, y)
watch domain_gap(r, d, x, y)
watch reflexivity_gap(r, d, x)
watch irreflexivity_gap(r, d, x)
watch totality_gap(r, d, x, y)
watch complement(r, d, x, y)
watch reflexive_closure(r, d, x, y)
rule properties(t, sy, an, fu, sub, eq) if
  t = transitive(r), sy = symmetric(r), an = antisymmetric(r), fu = functional(r), sub = subset(r, s), eq = equal(r, s)
rule orders(re, ir, to, pre, po, ev) if
  re = reflexive(r, d), ir = irreflexive(r, d), to = total(r, d), pre = preorder(r, d), po = partial_order(r, d), ev = equivalence(r, d)
`;
}

const got = (rt: Runtime, q: string) => rt.query(q).rows.map((t) => t.map(show).join(",")).sort().join(" ");
const randRel = (pick: (n: number) => number, n: number, k: number): Rel => new Set(Array.from({ length: k }, () => pair(pick(n), pick(n))));

describe("the library of relations", () => {
  it("agrees with a direct calculation on random relations", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rnd = rng(seed);
      const pick = (n: number) => Math.floor(rnd() * n);
      const n = 1 + pick(4);
      const r = randRel(pick, n + 1, pick(7)), s = randRel(pick, n + 1, pick(7));
      const d = Array.from({ length: n }, (_, i) => i).filter(() => rnd() < 0.85);
      const rt = Floor.run(program(r, s, d));
      const at = `seed ${seed}`;
      expect(rt.history[0].errors, at).toEqual([]);
      for (const op of ["inverse", "symmetric_closure", "closure"] as const) expect(got(rt, `${op}(r, x, y)`), `${at} ${op}`).toBe(fmt(ref[op](r)));
      for (const op of ["compose", "union", "intersection", "difference"] as const) expect(got(rt, `${op}(r, s, x, y)`), `${at} ${op}`).toBe(fmt(ref[op](r, s)));
      for (const op of ["transitivity_gap", "functional_gap"] as const) expect(got(rt, `${op}(r, x, y, z)`), `${at} ${op}`).toBe(fmt(new Set(ref[op](r))));
      for (const op of ["symmetry_gap", "antisymmetry_gap"] as const) expect(got(rt, `${op}(r, x, y)`), `${at} ${op}`).toBe(fmt(new Set(ref[op](r))));
      expect(got(rt, "identity(d, x, y)"), at).toBe(fmt(ref.identity(d)));
      for (const op of ["restrict", "complement", "reflexive_closure"] as const) expect(got(rt, `${op}(r, d, x, y)`), `${at} ${op}`).toBe(fmt(ref[op](r, d)));
      for (const op of ["domain_gap", "totality_gap"] as const) expect(got(rt, `${op}(r, d, x, y)`), `${at} ${op}`).toBe(fmt(new Set(ref[op](r, d))));
      for (const op of ["reflexivity_gap", "irreflexivity_gap"] as const) expect(got(rt, `${op}(r, d, x)`), `${at} ${op}`).toBe(fmt(new Set(ref[op](r, d))));
      // each property holds exactly when it has no counterexamples
      const none = (xs: unknown[]) => xs.length === 0;
      const tr = none(ref.transitivity_gap(r)), sy = none(ref.symmetry_gap(r)), an = none(ref.antisymmetry_gap(r));
      const sub = none([...ref.difference(r, s)]), eq = sub && none([...ref.difference(s, r)]);
      expect(got(rt, "properties(t, sy, an, fu, sub, eq)"), at).toBe([tr, sy, an, none(ref.functional_gap(r)), sub, eq].join(","));
      const re = none(ref.reflexivity_gap(r, d));
      expect(got(rt, "orders(re, ir, to, pre, po, ev)"), at)
        .toBe([re, none(ref.irreflexivity_gap(r, d)), none(ref.totality_gap(r, d)), re && tr, re && tr && an, re && tr && sy].join(","));
    }
  });

  it("satisfies the laws of relational algebra", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const rnd = rng(seed * 7);
      const pick = (n: number) => Math.floor(rnd() * n);
      const facts = ["r", "s", "t"].flatMap((name) => [...randRel(pick, 4, pick(6))].map((p) => `${name}(${p})`));
      const rt = Floor.run(`
        relation r(x, y)
        relation s(x, y)
        relation t(x, y)
        fact d(0), d(1), d(2), d(3)
        ${facts.length ? `fact ${facts.join(", ")}` : ""}
        rule law("inverse twice") if equal(inverse(inverse(r)), r)
        rule law("compose associates") if equal(compose(compose(r, s), t), compose(r, compose(s, t)))
        rule law("closure contains") if subset(r, closure(r))
        rule law("closure idempotent") if equal(closure(closure(r)), closure(r))
        rule law("closure transitive") if transitive(closure(r))
        rule law("union commutes") if equal(union(r, s), union(s, r))
        rule law("intersection within") if subset(intersection(r, s), r)
        rule law("difference and intersection") if equal(union(difference(r, s), intersection(r, s)), r)
        rule law("inverse distributes") if equal(inverse(compose(r, s)), compose(inverse(s), inverse(r)))
        rule law("complement twice") if equal(complement(complement(r, d), d), r)
        rule law("reflexive closure") if reflexive(reflexive_closure(r, d), d)
        rule law("symmetric closure") if symmetric(symmetric_closure(r))
      `);
      expect(rt.query("law(x)").rows.length, `seed ${seed}: ${got(rt, "law(x)")}`).toBe(12);
    }
  });

  it("classifies every relation over up to two elements, and a sample over three", () => {
    const check = (n: number, mask: number) => {
      const r: Rel = new Set();
      for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) if ((mask >> (n * x + y)) & 1) r.add(pair(x, y));
      const d = Array.from({ length: n }, (_, i) => i);
      const rt = Floor.run(`relation r(x, y)\nrelation d(x)\n${r.size || n ? `fact ${[...pairs(r).map(([x, y]) => `r(${x}, ${y})`), ...d.map((x) => `d(${x})`)].join(", ")}` : ""}
        rule kinds(t, re, pre, po) if t = transitive(r), re = reflexive(r, d), pre = preorder(r, d), po = partial_order(r, d)`);
      const tr = ref.transitivity_gap(r).length === 0, re = ref.reflexivity_gap(r, d).length === 0, an = ref.antisymmetry_gap(r).length === 0;
      expect(got(rt, "kinds(t, re, pre, po)"), `${n} ${mask}`).toBe([tr, re, tr && re, tr && re && an].join(","));
      return [tr, re, tr && re, tr && re && an];
    };
    // the census of experiment B, now with each relation a relation of its own
    const counts = [0, 1, 2].map((n) => {
      const c = [0, 0, 0, 0];
      for (let m = 0; m < 2 ** (n * n); m++) check(n, m).forEach((b, i) => { if (b) c[i]++; });
      return c;
    });
    expect(counts).toEqual([[1, 1, 1, 1], [2, 1, 1, 1], [13, 4, 4, 3]]);
    const rnd = rng(99);
    for (let k = 0; k < 40; k++) check(3, Math.floor(rnd() * 512));
  });

  it("keeps a pair while another path still supports it", () => {
    const rt = Floor.start(`
      fact e(1, 2), e(2, 4), e(1, 3), e(3, 4)
      at 1 { delete e(2, 4) }
      at 2 { delete e(3, 4) }
      at 3 { insert e(2, 4) }
    `.replace("fact", "watch closure(e, 1, x)\nfact"));
    const deltas: string[] = [];
    rt.watch("closure(e, 1, x)", (_, tick, { added, removed }) => deltas.push(`${tick}: +${added.map((t) => show(t[0]))} -${removed.map((t) => show(t[0]))}`));
    rt.run();
    expect(rt.history.map((t) => [...t.derived.get("closure[e]")!.sorted()].filter((p) => p[0] === 1).map((p) => p[1]))).toEqual([[2, 3, 4], [2, 3, 4], [2, 3], [2, 3, 4]]);
    expect(deltas).toEqual(["0: +2,3,4 -", "2: + -4", "3: +4 -"]);
  });

  it("passes undefined facts through, as rules written by hand do", () => {
    const rt = Floor.run(`
      rule e(1, 2) if not e(2, 3)
      rule e(2, 3) if not e(1, 2)
      rule e(x, y) if f(x, y)
      fact f(3, 4)
      rule mine(x, y) if e(x, y)
      rule mine(x, z) if mine(x, y), e(y, z)
    `);
    const undef = (rel: string) => rt.undefinedFacts(rel).map((t) => t.join(",")).sort();
    expect(rt.prog.generics.instances.size).toBe(0);
    const rt2 = Floor.run(`
      rule e(1, 2) if not e(2, 3)
      rule e(2, 3) if not e(1, 2)
      rule e(x, y) if f(x, y)
      fact f(3, 4)
      watch closure(e, x, y)
    `);
    expect(rt2.undefinedFacts("closure[e]").map((t) => t.join(",")).sort()).toEqual(undef("mine"));
    expect(rt2.relation("closure[e]").map((t) => t.join(","))).toEqual(rt.relation("mine").map((t) => t.join(",")));
    expect(undef("mine")).toEqual(["1,2", "1,3", "1,4", "2,3", "2,4"]);
  });

  it("finds a missing edge between actors without changing them", () => {
    const rt = Floor.run(`
      actor Person(name) { state trusts = name  on trust(p) { trusts := p } }
      spawn @ana = Person("Ana")
      spawn @ben = Person("Ben")
      spawn @cara = Person("Cara")
      at 1 { @ana <- trust(@ben)  @ben <- trust(@cara) }
      watch transitivity_gap(Person.trusts, x, y, z)
    `);
    expect(rt.query("transitivity_gap(Person.trusts, x, y, z)").rows.map((t) => t.map(show).join(" "))).toEqual(["@ana @ben @cara", '@ben @cara "Cara"']);
    expect(rt.select("Person.trusts", [null, null]).map((t) => t.map(show).join(" "))).toEqual(["@ana @ben", "@ben @cara", '@cara "Cara"']);
  });

  it("gives way to a program's own definitions", () => {
    const own = Floor.run(`fact e(1, 2), e(2, 3)\nrule closure(x, y) if e(x, y)\nrule q(y) if closure(1, y)`);
    expect(own.relation("q")).toEqual([[2]]);
    const mine = Floor.run(`fact e(1, 2), e(2, 3)\nrelation closure(r, x, y) if r(x, y), x > 1\nrule q(x, y) if closure(e, x, y)`);
    expect(mine.relation("q")).toEqual([[2, 3]]);
    // only what a program uses is expanded
    expect([...Floor.compile(`fact e(1, 2)\nrule q() if transitive(e)`).generics.instances.keys()]).toEqual(["transitive[e]", "transitivity_gap[e]"]);
  });

  it("says, without stopping the program, when one of its names is the program's own", () => {
    const own = Floor.run(`fact e(1, 2), e(2, 3)\nrule closure(x, y) if e(x, y)\nrule q(y) if closure(1, y)`);
    expect(own.prog.hints.map((h) => [h.loc?.line, h.message])).toEqual([
      [2, "'closure' is also the name of a library definition, closure(r, x, y). Here 'closure' means this program's own; rename it to use the library's."],
    ]);
    expect(own.prog.warnings).toEqual([]);
    expect(own.relation("q")).toEqual([[2]]);
    const fn = compile(`fn total(xs) = xs.fold(0, (a, b) => a + b)\nshow total([1, 2])`);
    expect(fn.hints.map((h) => h.loc?.line)).toEqual([1]);
    expect(fn.hints[0].message).toMatch(/total\(r, d\)/);
    // a program that uses the library, or names nothing it has, gets no hint
    expect(compile(`fact e(1, 2)\nrule q(y) if closure(e, 1, y)`).hints).toEqual([]);
    expect(compile(`fact e(1, 2)`).hints).toEqual([]);
  });

  it("explains its rules as the library writes them, at the line that uses them", () => {
    const rt = Floor.run(`fact trusts("Ana", "Ben"), trusts("Ben", "Cara")\nrule everyone(a, b) if closure(trusts, a, b)`);
    const why = formatWhy(rt.why('everyone("Ana", "Cara")')[0]);
    expect(why).toContain("closure(trusts, \"Ana\", \"Cara\")  — by the library's rule `closure(r, x, z) if closure(r, x, y), r(y, z)`, used at line 2");
    expect(rt.why('closure(trusts, "Ana", "Cara")')[0].how).toMatchObject({ k: "rule", library: "closure(r, x, z) if closure(r, x, y), r(y, z)", loc: { line: 2 } });
    const not = formatWhyNot(rt.whyNot('closure(trusts, "Cara", x)'));
    expect(not).toContain("the library's rule `closure(r, x, y) if r(x, y)`, used at line 2: trusts(x, y)");
    // an error inside a library definition says so, and where it was used
    try { compile(`relation sq(n) => n * n\nrule q(y) if closure(sq, 2, y)`); throw new Error("expected an error"); } catch (e) {
      expect((e as CompileErrors).errors.map((x) => [x.loc?.line, x.message.replace(/.*\(in /, "(in ")])).toEqual([[2, "(in the library's closure(sq), used on line 2)"]]);
    }
  });

  it("is made only of definitions, and reads back the same in every preset", () => {
    const lib = relationsLibrary();
    const prog = compile(program(new Set([pair(1, 2)]), new Set(), [1]));
    const names = new Set(lib.decls.flatMap((d) => (d.k === "rule" ? [d.head.rel] : [])));
    for (const n of names) expect(prog.generics.generics.has(n), n).toBe(true);
    expect(lib.decls.every((d) => d.k === "rule")).toBe(true);
    expect(readSource(RELATIONS_LIBRARY).frontMatter?.syntax).toBe("2");
    for (const p of PRESETS) {
      const syntax = new Syntax(p.options);
      expect(samePrograms(lib, syntax.parse(syntax.print(lib))), p.id).toBe(true);
    }
  });
});

describe("domains", () => {
  const src = `
    actor Person(name) { on invite(n) { let c = spawn Person(n) } }
    spawn @ana = Person("Ana")
    spawn @ben = Person("Ben")
    fact knows(@ana, @ana), knows(@ben, @ben), knows(@ana, @ben)
    never "at most three people" if n = len([p for Person(p)]), n > 3
    watch reflexivity_gap(knows, Person, x)
    watch identity(Person, x, y)
    rule refl() if reflexive(knows, Person)
    at 1 { @ana <- invite("Cara") }
    at 3 { @ben <- invite("Dov") }
  `;
  const rt = Floor.run(src);
  const at = (q: string, t: number) => rt.query(q, t).rows.map((r) => r.map(show).join(" "));

  it("change with the individuals, even when no pair changes", () => {
    expect(at("refl()", 0)).toEqual([""]);
    expect(at("identity(Person, x, y)", 0)).toEqual(["@ana @ana", "@ben @ben"]);
    // Cara exists from tick 1
    expect(at("refl()", 1)).toEqual([]);
    expect(at("reflexivity_gap(knows, Person, x)", 1)).toEqual(["@person1"]);
    expect(at("identity(Person, x, y)", 1).length).toBe(3);
    expect(rt.history.every((t) => t.base.get("knows")!.size === 3)).toBe(true);
  });

  it("keep old snapshots, and a rolled-back spawn changes nothing", () => {
    expect(rt.history[3].violations.map((v) => v.message)).toEqual(["at most three people"]);
    expect(at("identity(Person, x, y)", 3)).toEqual(at("identity(Person, x, y)", 1));
    expect(at("refl()", 0)).toEqual([""]);
  });

  it("can test values they can't list", () => {
    const big = Floor.run(`
      fact r(2, 4), r(3, 3), r(7, 7), r(2000000, 1), r(-1, 0)
      relation allowed(x: Number): Bool => x >= 0 and x <= 1000000 and x != 3 and x != 5
      watch restrict(r, allowed, x, y)
      watch domain_gap(r, allowed, x, y)
    `);
    const q = (s: string) => big.query(s).rows.map((r) => r.map(show).join(" "));
    expect(q("restrict(r, allowed, x, y)")).toEqual(["2 4", "7 7"]);
    expect(q("domain_gap(r, allowed, x, y)")).toEqual(["-1 0", "3 3", "2000000 1"]);
    expect(() => compile(`fact r(2, 2)\nrelation allowed(x: Number): Bool => x >= 0\nrule q() if reflexive(r, allowed)`))
      .toThrow(/'allowed' is a function: it can test a value it is given, but not list the values it holds/);
    expect(() => compile(`fact r(2, 2)\nrule q() if reflexive(r, Number)`)).toThrow(/Number is a type/);
  });

  it("leave unknown membership unknown", () => {
    const u = Floor.run(`
      fact r(1, 1), base(1), base(2)
      rule d(x) if base(x), not out(x)
      rule out(x) if base(x), not d(x)
      watch complement(r, d, x, y)
      rule refl() if reflexive(r, d)
    `);
    expect(u.relation("complement[r, d]")).toEqual([]);
    expect(u.undefinedFacts("complement[r, d]")).toEqual([[1, 2], [2, 1], [2, 2]]);
    expect(u.relation("refl")).toEqual([]);
    expect(u.undefinedFacts("refl")).toEqual([[]]);
  });
});

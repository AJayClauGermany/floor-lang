import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLASSIC, CLASSIC_SYNTAX, DEFAULT_SYNTAX, commentsOf, convert, FEATURES, Floor, PRESETS, readSource, RECOMMENDED, samePrograms, show, Syntax, SYNTAX_VERSIONS, validate, VOCABULARY,
  TupleSet, type Runtime, type SyntaxOptions,
} from "../src/lang/index.ts";
import { lex } from "../src/lang/syntax/lexer.ts";

const root = new URL("..", import.meta.url).pathname;
describe("mathematical notation", () => {
  it("normalizes legacy definitions and equality without reserving is", () => {
    const s = DEFAULT_SYNTAX;
    const printed = s.print(s.parse("fn zero(is) = let n = is in n == 0"));
    expect(printed.trim()).toBe("fn zero(is) is let n is is in n = 0");
    expect(s.print(s.parse(printed))).toBe(printed);
    expect(() => s.parseExpr("x is 1")).toThrow();
  });

  it.each(["=", "=="])("uses %s for both comparisons and reversible equations", (eq) => {
    const rt = Floor.run(`fn square(x) is x * x\nshow square(3) ${eq} 9`);
    expect(rt.shows[0].text).toBe("true");
    expect(rt.query(`square(x) ${eq} 9`).rows).toEqual([[-3], [3]]);
    const s = DEFAULT_SYNTAX;
    expect(s.printQuery(s.parseQuery(`p ${eq} (x >= 0)`))).toBe("p = (x >= 0)");
  });
});

describe("if branches", () => {
  it("uses the first matching comparison without capturing outer names", () => {
    const rt = Floor.run(`
      fn band(x, matchedValue) is if x is: {
        1 => 1, < matchedValue => matchedValue, <= 10 => 2,
        >= 20 => 3, > 15 => 4, n => n,
      }
      show [band(x, 10) for x in [1, 5, 10, 12, 16, 20]]
    `);
    expect(rt.shows[0].text).toBe("[1, 10, 2, 12, 4, 3]");
  });

  it("distinguishes a record subject, a single record pattern and a condition list", () => {
    const rt = Floor.run(`
      show if {x: 2} is {x: 2} then 2 else 0
      show if Some(7) is Some(n) then n else 0
      show if None is Some(n) then n else 5
      show if { 1 > 2 => 0, true => 3, else => 4 }
    `);
    expect(rt.shows.map(s => s.text)).toEqual(["2", "7", "5", "3"]);
    expect(() => DEFAULT_SYNTAX.parseExpr("if x is { 1 => 2 }")).toThrow();
    expect(() => DEFAULT_SYNTAX.parseExpr("if { true => 1 }")).toThrow(/else/);
    expect(() => DEFAULT_SYNTAX.parseExpr("if x is: { else => 0, 1 => 2 }")).toThrow(/last/);
  });

  it("keeps rule if separate from branching in equations", () => {
    const rt = Floor.run(`
      fact input(1), input(11)
      rule output(x, y) if input(x), y = if x is: { > 10 => 1, else => 0 }
    `);
    expect(rt.query("output(x, y)").rows).toEqual([[1, 0], [11, 1]]);
  });

  it("runs only the selected effects and skips a failed single pattern", () => {
    const rt = Floor.run(`
      at 1 {
        if None is Some(n) { emit print(n) }
        if Some(4) is Some(n) {
          if n is: { < 5 => emit print(n), else => emit print(0) }
        }
        if { false => emit print(0), else => emit print(9) }
      }
    `);
    expect(rt.history.flatMap(t => t.effects.map(e => e.args))).toEqual([[4], [9]]);
  });

  it("round trips the selectable spelling with ternaries", () => {
    const syn = new Syntax({ ...DEFAULT_SYNTAX.options, match: "if", conditional: "ternary" });
    const { core, text, back } = roundTrip("fn f(x) is if x is: { < 5 => 1, else => if x = 5 then 2 else 3 }", syn);
    expect(text).toContain("if x is:");
    expect(text).toContain("< 5 =>");
    expect(text).toContain("?");
    expect(samePrograms(core, back)).toBe(true);
  });
});

const examples = readdirSync(root + "examples").filter((f) => f.endsWith(".floor")).sort()
  .map((f) => ({ name: f, src: readSource(readFileSync(root + "examples/" + f, "utf8")).body }));

/** What a run did, independent of how the program was written. */
function fingerprint(rt: Runtime): unknown {
  const rows = (m: Map<string, TupleSet>) =>
    [...m].map(([k, v]) => [k, v.sorted().map((r) => r.map(show).join(","))]).sort();
  return {
    shows: rt.shows.map((s) => s.text),
    ticks: rt.history.map((t) => ({
      tick: t.tick,
      messages: t.messages.map((m) => `${m.to}.${m.name}(${m.args.map(show).join(",")}) ${m.status}`),
      effects: t.effects.map((e) => `${e.name}(${e.args.map(show).join(",")})`),
      violations: t.violations.map((v) => `${v.level}: ${v.message}`),
      rejected: t.rejected,
      errors: t.errors.length,
      base: rows(t.base),
      derived: rows(t.derived),
      actors: [...t.actors.values()].map((a) => `${a.id}:${a.cls}:${[...a.fields].map(([k, v]) => `${k}=${show(v)}`).join(",")}`),
      reactions: t.reactions.map((r) => r.bindings.map(([k, v]) => `${k}=${show(v)}`).join(",")),
    })),
  };
}

function roundTrip(src: string, syn: Syntax) {
  const core = DEFAULT_SYNTAX.parse(src);
  const text = syn.print(core);
  const back = syn.parse(text);
  return { core, text, back };
}

describe("ordered function clauses", () => {
  const src = `
    fn pick(Some([n, ...xs]), limit: Number): Number ! reads if n = limit or n > 0 is n
    fn pick(None, _) is 0
    fn pick(_, limit) is limit
    fn same(x, x) is true
    fn same(_, _) is false
    fn sign(x) if x < 0 is -1
    fn score(0) is 0
    fn score(x) if x > 0 is x
    fn score(Some(n)) if n = 0 is 1
    fn score(_) is -1
    rule positive(x) if x > 0
    rule mapped(y) if y = [1].map(x => x + 1)
    rule equal(x) if x = 1
  `;

  for (const p of PRESETS) {
    it(`${p.id}: preserves ordered patterns, guards and the distinction from rules`, () => {
      const syn = new Syntax(p.options);
      const { core, text, back } = roundTrip(src, syn);
      expect(samePrograms(core, back)).toBe(true);
      expect(syn.print(back)).toBe(text);
      expect(back.decls[0]).toMatchObject({
        k: "fn", params: ["_", "limit"], pats: [{ k: "ctor", args: [{ k: "list", rest: { name: "xs" } }] }, { k: "var" }],
        types: [null, { name: "Number" }], ret: { name: "Number" }, effects: ["reads"], guard: { op: "or" },
      });
      expect(back.decls[3]).toMatchObject({ params: ["x", "x"] });
      expect(back.decls[3]).not.toHaveProperty("pats");
      expect(back.decls[5]).toMatchObject({ k: "fn", guard: { op: "<" } });
      for (const d of back.decls.slice(6, 10)) expect(d).toMatchObject({ k: "fn", name: "score" });
      expect(back.decls.slice(10).map(d => d.k)).toEqual(["rule", "rule", "rule"]);
    });
  }

  it("keeps pattern bindings local to guards and bodies with explicit sigils", () => {
    const syn = new Syntax({ ...DEFAULT_SYNTAX.options, sigils: "explicit" });
    const { core, text, back } = roundTrip("fn f(Some(abs)) if [abs].any(testIt) is abs\nfn testIt(x) is true", syn);
    expect(text).toContain("fn f(Some(abs)) if [abs].any(&testIt) is abs");
    expect(samePrograms(core, back)).toBe(true);
  });

  it("allows legacy '=' definitions without eating the body as a comparison", () => {
    const s = DEFAULT_SYNTAX;
    expect(s.print(s.parse("fn f(x) if x > 0 = x"))).toBe("fn f(x) if x > 0 is x\n");
  });

  it("keeps rule boundaries and schema modifiers separate from computed clauses", () => {
    const syn = new Syntax(PRESETS.find(p => p.id === "subject-first")!.options);
    const { core, back } = roundTrip("rule p(x) if q(x)\nfn is(x) is x", syn);
    expect(samePrograms(core, back)).toBe(true);
    expect(() => DEFAULT_SYNTAX.parse("fn f(x key) is x")).toThrow();
    const v3 = new Syntax(SYNTAX_VERSIONS.find(v => v.version === 3)!.options);
    expect(() => v3.parse("relation f(x key) => x")).toThrow(/keyed by all/);
    expect(() => v3.parse("relation f(x: min) => x")).toThrow(/keyed by all/);
  });
});

describe("architecture", () => {
  const files = (dir: string) => readdirSync(root + dir).map((f) => [dir + "/" + f, readFileSync(root + dir + "/" + f, "utf8")] as const);
  it("the semantic layers never import the syntax layer", () => {
    for (const [f, text] of [...files("src/lang/core"), ...files("src/lang/semantics")]) {
      const imports = [...text.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
      for (const i of imports) expect(i, `${f} imports ${i}`).not.toMatch(/syntax|parser|lexer|printer/);
    }
  });
  it("core imports nothing outside core", () => {
    for (const [f, text] of files("src/lang/core")) {
      for (const m of text.matchAll(/from\s+"([^"]+)"/g)) expect(m[1], f).toMatch(/^\.\/[a-z]+\.ts$/);
    }
  });
});

describe("presets", () => {
  it("are all valid and distinct", () => {
    for (const p of PRESETS) expect(validate(p.options), p.id).toEqual([]);
    expect(new Set(PRESETS.map((p) => JSON.stringify(p.options))).size).toBe(PRESETS.length);
  });
  it("every feature choice and vocabulary entry names an inspiration", () => {
    for (const f of FEATURES) for (const c of f.choices) expect(c.like, f.key).toBeTruthy();
    for (const v of VOCABULARY) expect(v.choices.length, v.word).toBeGreaterThan(1);
  });

  for (const p of PRESETS) {
    describe(p.id, () => {
      const syn = new Syntax(p.options);
      for (const ex of examples) {
        it(`${ex.name}: same program, same comments, stable printing, same run`, () => {
          const { core, text, back } = roundTrip(ex.src, syn);
          expect(samePrograms(core, back)).toBe(true);
          expect(commentsOf(back)).toEqual(commentsOf(core));
          expect(syn.print(back)).toBe(text);
          const a = Floor.run(ex.src);
          const b = Floor.run(text, { syntax: syn });
          expect(fingerprint(b)).toEqual(fingerprint(a));
        });
      }
    });
  }
});

describe("Subject-first", () => {
  const header = "---\nsyntax: subject-first\n---\n";

  it("opts in via front matter without changing Recommended", () => {
    const src = "square(x) is x * x\npoint(3)\nresult(y) if point(x), y = square(x)";
    expect(DEFAULT_SYNTAX.name).toBe("recommended");
    expect(() => DEFAULT_SYNTAX.parse(src)).toThrow();
    expect(Floor.run(header + src).query("result(y)").rows).toEqual([[9]]);
  });

  it("distinguishes facts from schemas and functions from writable aliases", () => {
    const rt = Floor.run(header + `
      ready()
      relation pending()
      relation parent(p, c)
      relation child(c, p) is parent(p, c)
      child("Ben", "Ada")
      swapped(x, y) is subtract(y, x)
      subtract(x, y) is x - y
      show swapped(1, 3)
    `);
    expect(rt.query("ready()").rows).toEqual([[]]);
    expect(rt.query("pending()").rows).toEqual([]);
    expect(rt.query("parent(p, c)").rows).toEqual([["Ada", "Ben"]]);
    expect(rt.shows[0].text).toBe("2");
  });
});

describe("binding sigils", () => {
  const src = `
    fn square(x) is x * x
    show [2, 3].map(square)
    fact point(2)
    actor Counter(label) {
      pub state n = 0
      pub on add(offset) {
        for point(x) {
          n := n + x + offset
          emit result("{label}: {n}, {x}")
        }
      }
      pub on reset(n) { n := n }
    }
    spawn @a = Counter("A")
    rule current(v) if Counter.n(@a, v)
    at "Test" { @a <- add(5) }
  `;
  const profile = (sigils: SyntaxOptions["sigils"]) => new Syntax({ ...DEFAULT_SYNTAX.options, sigils });

  it("leaves the default grammar unchanged", () => {
    expect(DEFAULT_SYNTAX.options.sigils).toBe("current");
    for (const text of ["show point(?x)", "show &abs", "actor A() { state $n = 1 }"]) {
      expect(() => DEFAULT_SYNTAX.parse(text)).toThrow();
    }
  });

  for (const mode of ["minimal", "explicit"] as const) {
    const syn = profile(mode);
    it(`${mode}: converts scoped bindings and accepts them in console input`, () => {
      const printed = convert(src, DEFAULT_SYNTAX, syn, { frontMatter: true });
      expect(printed).toContain(`sigils: ${mode}`);
      expect(printed).toContain(".map(&square)");
      expect(printed).toContain("rule current(?v) if Counter.n(@a, ?v)");
      const field = mode === "minimal" ? "n" : "$n";
      expect(printed).toContain(`state ${field} is 0`);
      expect(printed).toContain(`${field} := ${field} + ?x + offset`);
      expect(printed).toContain(mode === "minimal" ? "on reset(n) { n := n }" : "on reset(n) { $n := n }");
      expect(printed).toContain(`"{label}: {${field}}, {?x}"`);
      const rt = Floor.run(printed);
      expect(rt.query("current(?x)")).toEqual({ cols: ["x"], rows: [[7]] });
      expect(rt.evalExpr("[3].map(&square)")).toEqual([9]);
      expect(rt.perform("for current(?v) { emit saw(?v) }").effects[0].args).toEqual([7]);
      expect(convert(printed, syn, DEFAULT_SYNTAX, { frontMatter: false })).toBe(DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse(src)));
    });

    it(`${mode}: preserves all example programs and their results`, () => {
      for (const ex of examples) {
        const { core, text, back } = roundTrip(ex.src, syn);
        expect(samePrograms(core, back), ex.name).toBe(true);
        expect(syn.print(back), ex.name).toBe(text);
        expect(fingerprint(Floor.run(text, { syntax: syn })), ex.name).toEqual(fingerprint(Floor.run(ex.src)));
      }
    });
  }

  it("preserves operators, patterns and shadowed variables across presets", () => {
    const source = src + `
      fn apply(square, xs) = xs.map(square)
      rule flag(x, if x > 0 and x < 10 then x else 0) if point(x)
      when point(x) { let value = [1].map(x => x + 1)  emit result(x, value) }
    `;
    for (const p of PRESETS) {
      const syn = new Syntax({ ...p.options, sigils: "explicit" });
      const { core, back, text } = roundTrip(source, syn);
      expect(samePrograms(core, back), p.id).toBe(true);
      expect(syn.print(back), p.id).toBe(text);
    }
    const text = convert(source, DEFAULT_SYNTAX, profile("explicit"));
    expect(text).toContain("xs.map(square)");
    expect(text).toContain("[1].map(x => x + 1)");
    expect(text).toContain("emit result(?x, value)");
  });

  it("rejects misleading markers without treating them as new bindings", () => {
    const syn = profile("explicit");
    expect(() => syn.parse("fn f(x) = ?x")).toThrow(/query variable/);
    expect(() => syn.parse("fact p(1)\nshow &p")).toThrow(/function passed as a value/);
    expect(() => syn.parse("actor A() { state $n = 1 pub on f(n) { emit seen($n) } }")).toThrow(/actor state field/);
    expect(() => profile("minimal").parse("actor A() { state $n = 1 }")).toThrow();
  });
});

describe("random combinations of options", () => {
  // A small deterministic PRNG so failures are reproducible.
  const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];
  const random = (seed: number): SyntaxOptions => {
    const r = rng(seed);
    const o: Record<string, unknown> = { ...CLASSIC, words: { ...CLASSIC.words } };
    for (const f of FEATURES) o[f.key] = pick(r, f.choices).value;
    const words = o.words as Record<string, string>;
    for (const v of VOCABULARY) if (r() < 0.4) words[v.word] = pick(r, v.choices).value;
    return o as unknown as SyntaxOptions;
  };
  let tried = 0;
  for (let seed = 1; tried < 40 && seed < 400; seed++) {
    const o = random(seed);
    if (validate(o).length) continue;
    tried++;
    it(`seed ${seed}`, () => {
      const syn = new Syntax(o);
      for (const ex of examples) {
        const core = DEFAULT_SYNTAX.parse(ex.src);
        if (syn.clashes(core).length) continue;
        const text = syn.print(core);
        let back;
        try {
          back = syn.parse(text);
        } catch (e) {
          throw new Error(`${ex.name} with ${JSON.stringify(o)}: ${(e as Error).message}\n${text}`);
        }
        expect(samePrograms(core, back), ex.name).toBe(true);
        expect(commentsOf(back), ex.name).toEqual(commentsOf(core));
        expect(syn.print(back), ex.name).toBe(text);
      }
    });
  }
});

describe("the two-letter syntax", () => {
  const minimal = new Syntax(PRESETS.find((p) => p.id === "minimal")!.options);
  // words that came after it, which it writes as the default does. None so far.
  const unspelled = new Set<string>([]);
  it("uses only two-letter keywords and one-character operators", () => {
    for (const ex of examples) {
      const text = minimal.print(DEFAULT_SYNTAX.parse(ex.src));
      const { toks } = lex(text, minimal.options, { reserved: minimal.reserved });
      for (const t of toks) {
        if (t.kind === "kw" && !unspelled.has(t.value)) expect(t.value, `${ex.name}: keyword ${t.value}`).toMatch(/^[a-z]{2}$/);
        if (t.kind === "punct") expect(t.value, `${ex.name}: operator ${t.value}`).toHaveLength(1);
      }
    }
  });
  it("every active word is two letters", () => {
    for (const k of minimal.reserved) if (!unspelled.has(k)) expect(k).toMatch(/^[a-z]{2}$/);
  });
  it("writes <= as a negated comparison and reads it back", () => {
    const core = CLASSIC_SYNTAX.parse("rel p(x)\nfact p(1)\nrel q(x)\nrule q(x) :- p(x), x <= 2, x != 3");
    const text = minimal.print(core);
    expect(text).toContain("!(x > 2)");
    expect(text).toContain("!(x = 3)");
    expect(samePrograms(minimal.parse(text), core)).toBe(true);
  });
  it("keeps a handler's guard apart from its block", () => {
    const core = DEFAULT_SYNTAX.parse(`actor Dial() {
      state n is 0
      on turn(x) if x < 10 { n := x }
      on turn(x) if x = 10 { n := 0 }
      on turn(_) { n := 9 }
    }`);
    const text = minimal.print(core);
    expect(text).toContain("if x < 10 {");
    expect(samePrograms(minimal.parse(text), core)).toBe(true);
  });
});

describe("conversion", () => {
  it("refuses a program whose names are keywords in the target", () => {
    const js = new Syntax(PRESETS.find((p) => p.id === "javascript")!.options);
    expect(() => convert("fn function(x) = x", CLASSIC_SYNTAX, js)).toThrow(/'function'/);
  });
  it("converts there and back to the same text", () => {
    const py = new Syntax(PRESETS.find((p) => p.id === "python")!.options);
    for (const ex of examples) {
      const there = convert(ex.src, DEFAULT_SYNTAX, py);
      const back = convert(there, py, DEFAULT_SYNTAX);
      expect(samePrograms(DEFAULT_SYNTAX.parse(back), DEFAULT_SYNTAX.parse(ex.src)), ex.name).toBe(true);
    }
  });
  it("runtime queries and errors follow the program's syntax", () => {
    const py = new Syntax(PRESETS.find((p) => p.id === "python")!.options);
    const rt = Floor.start("rel p(x)\nfact p(1), p(2), p(3)", { syntax: py });
    expect(rt.query("p(x), x > 1").rows.length).toBe(2);
    expect(() => compileWith("rel p(x)\nrule p(x) if not q(x)", py)).toThrow();
  });
});

function compileWith(src: string, syn: Syntax) { return Floor.compile(src, { syntax: syn }); }

describe("the playground guide", async () => {
  const { SNIPPETS } = await import("../src/playground/guide.ts");
  for (const p of PRESETS) {
    it(`its code reads the same in ${p.id}`, () => {
      const syn = new Syntax(p.options);
      for (const [name, src] of Object.entries(SNIPPETS)) {
        const core = DEFAULT_SYNTAX.parse(src);
        expect(samePrograms(syn.parse(syn.print(core)), core), name).toBe(true);
      }
    });
  }
});

describe("the default syntax", () => {
  it("is the preset called recommended, and the examples are written in it", () => {
    expect(DEFAULT_SYNTAX.name).toBe("recommended");
    for (const ex of examples) {
      const core = DEFAULT_SYNTAX.parse(ex.src);
      // An example may happen to be valid Classic too (12-dilemma uses nothing that
      // differs); then it must mean the same program there.
      let classic: ReturnType<typeof CLASSIC_SYNTAX.parse> | null = null;
      try { classic = CLASSIC_SYNTAX.parse(ex.src); } catch { /* written in Recommended only */ }
      if (classic) expect(samePrograms(classic, core), ex.name).toBe(true);
      expect(samePrograms(CLASSIC_SYNTAX.parse(CLASSIC_SYNTAX.print(core)), core), ex.name).toBe(true);
    }
  });
});

describe("printing edge cases", () => {
  it("compares if conditions, and keeps the condition of a commented if", () => {
    const a = DEFAULT_SYNTAX.parse("fn f(x) = if x > 1 then 1 else 2");
    const b = DEFAULT_SYNTAX.parse("fn f(x) = if x < 100 then 1 else 2");
    expect(samePrograms(a, b)).toBe(false);
    const src = `actor A {\n  pub state n = 0\n  pub on go(x) {\n    // only big ones\n    if x > 3 { n := x }\n  }\n}\n`;
    const core = DEFAULT_SYNTAX.parse(src);
    expect(DEFAULT_SYNTAX.print(core)).toContain("if x > 3");
    expect(commentsOf(core)).toEqual(["only big ones"]);
  });

  it("round-trips constructors as method receivers, tiny and huge numbers, and double minus in every preset", () => {
    for (const src of ["fn f(x) = getOr(None, 1)", "fn f(x) = x + 0.0000001 + 0.00000000015", "fn f(x) = x + 1000000000000000000000", "fn f(x) = - -x", "fn f(x) = -(-1)"]) {
      const core = DEFAULT_SYNTAX.parse(src);
      for (const p of PRESETS) {
        const syn = new Syntax(p.options);
        expect(samePrograms(core, syn.parse(syn.print(core))), `${p.id}: ${src}`).toBe(true);
      }
    }
    expect(DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse("fn f(x) = getOr(None, 1)"))).toContain("(None).getOr(1)");
    expect(DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse("fn f(x) = x + 0.0000001"))).toContain("x + 0.0000001");
  });
});

describe("options that can't be read back", () => {
  it("refuses bare functions and bare rules with ==, which look the same", () => {
    const bare = { ...RECOMMENDED, clauseKeywords: false, words: { ...RECOMMENDED.words, fn: "" } };
    expect(validate(bare)).toEqual([]);
    expect(validate({ ...bare, equality: "double" }).join()).toContain("could be either");
  });
});

import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLASSIC, CLASSIC_SYNTAX, DEFAULT_SYNTAX, commentsOf, convert, FEATURES, Floor, PRESETS, samePrograms, show, Syntax, validate, VOCABULARY,
  TupleSet, type Runtime, type SyntaxOptions,
} from "../src/lang/index.ts";
import { lex } from "../src/lang/syntax/lexer.ts";

const root = new URL("..", import.meta.url).pathname;
const examples = readdirSync(root + "examples").filter((f) => f.endsWith(".floor")).sort()
  .map((f) => ({ name: f, src: readFileSync(root + "examples/" + f, "utf8") }));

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
  it("uses only two-letter keywords and one-character operators", () => {
    for (const ex of examples) {
      const text = minimal.print(DEFAULT_SYNTAX.parse(ex.src));
      const { toks } = lex(text, minimal.options, { reserved: minimal.reserved });
      for (const t of toks) {
        if (t.kind === "kw") expect(t.value, `${ex.name}: keyword ${t.value}`).toMatch(/^[a-z]{2}$/);
        if (t.kind === "punct") expect(t.value, `${ex.name}: operator ${t.value}`).toHaveLength(1);
      }
    }
  });
  it("every active word is two letters", () => {
    for (const k of minimal.reserved) expect(k).toMatch(/^[a-z]{2}$/);
  });
  it("writes <= as a negated comparison and reads it back", () => {
    const core = CLASSIC_SYNTAX.parse("rel p(x)\nfact p(1)\nrel q(x)\nrule q(x) :- p(x), x <= 2, x != 3");
    const text = minimal.print(core);
    expect(text).toContain("!(x > 2)");
    expect(text).toContain("!(x = 3)");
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
  it("is the Recommended preset, and the examples are written in it", () => {
    expect(DEFAULT_SYNTAX.name).toBe("recommended");
    for (const ex of examples) {
      const core = DEFAULT_SYNTAX.parse(ex.src);
      expect(() => CLASSIC_SYNTAX.parse(ex.src), ex.name).toThrow();
      expect(samePrograms(CLASSIC_SYNTAX.parse(CLASSIC_SYNTAX.print(core)), core), ex.name).toBe(true);
    }
  });
});

describe("printing edge cases", () => {
  it("compares if conditions, and keeps the condition of a commented if", () => {
    const a = DEFAULT_SYNTAX.parse("fn f(x) = if x > 1 then 1 else 2");
    const b = DEFAULT_SYNTAX.parse("fn f(x) = if x < 100 then 1 else 2");
    expect(samePrograms(a, b)).toBe(false);
    const src = `actor A {\n  state n = 0\n  on go(x) {\n    // only big ones\n    if x > 3 { n := x }\n  }\n}\n`;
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

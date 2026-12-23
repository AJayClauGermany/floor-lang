import { describe, expect, it } from "vitest";
import { compile, convert, DEFAULT_SYNTAX, frontMatterFor, PRESETS, samePrograms, Syntax } from "../src/lang/index.ts";
import { markPublic } from "../src/playground/saved.ts";
import story from "../examples/05-story.floor?raw";

// Before `pub`, an actor's parameters, state and messages were public unless marked `private`. There were no tables in actors.
const unmarked = (src: string) => src.replace(/\bpub (?!relation)/g, "");

describe("programs the playground saved before pub", () => {
  it("makes The Lighthouse compile again, as it is now", () => {
    const old = unmarked(story);
    expect(() => compile(old)).toThrow(/private to Character/);
    const now = markPublic(old, DEFAULT_SYNTAX);
    expect(compile(now).warnings).toEqual([]);
    expect(samePrograms(DEFAULT_SYNTAX.parse(now), DEFAULT_SYNTAX.parse(story))).toBe(true);
    expect(now).toContain("// Dov threatens anyone who knows the secret");
  });

  const src = `actor Safe(pub owner, pub code) {
  pub state open is false
  state tries is 0
  state hint is "none"
  pub on try(c) { tries := tries + 1  open := c = code }
}`;
  // how each syntax wrote a private field: the word went before the field, or in Lisp replaced `state`
  for (const p of PRESETS) {
    it(`keeps private fields private in ${p.id}`, () => {
      const syntax = new Syntax(p.options), word = p.id === "minimal" ? "pv" : "private";
      const now = convert(src, DEFAULT_SYNTAX, syntax);
      const pub = p.options.words.pub;
      const old = p.options.lisp
        ? now.replace(/\(state (tries|hint)/g, "(private $1").replace(/\(pub (\(state [^)]*\))\)/, "$1").replace(/\(pub (\(on[\s\S]*)\)(\)\s*)$/, "$1$2").replace(/\(pub (\w+)\)/g, "$1")
        : now.replace(new RegExp(`^(\\s*)(?!${pub} )((?:\\S+ )?(?:tries|hint) (?:=|is) (?:0|"none").*)$`, "gm"), `$1${word} $2`).replace(new RegExp(`\\b${pub} `, "g"), "");
      expect(old).not.toMatch(new RegExp(`\\b${pub}\\b`));
      expect(old.match(new RegExp(`\\b${word}\\b`, "g"))).toHaveLength(2);
      expect(samePrograms(syntax.parse(markPublic(old, syntax, word)), syntax.parse(now))).toBe(true);
    });
  }

  it("keeps front matter, and leaves alone what it can't read", () => {
    const python = new Syntax(PRESETS.find((p) => p.id === "python")!.options);
    const head = frontMatterFor(python);
    const now = markPublic(`${head}class A(n):\n    x = 1\n`, DEFAULT_SYNTAX);
    expect(now.startsWith(head)).toBe(true);
    expect(now).toContain("class A(public n)");
    expect(now).toContain("public x = 1");
    expect(markPublic("actor A( {", DEFAULT_SYNTAX)).toBe("actor A( {");
  });
});

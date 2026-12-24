import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLASSIC, CompileErrors, DEFAULT_SYNTAX, Floor, PRESETS, RECOMMENDED, SYNTAX_VERSION, SYNTAX_VERSIONS, Syntax,
  compile, convert, frontMatterFor, parseFrontMatter, preset, readSource, samePrograms, show,
} from "../src/lang/index.ts";

// Front matter (syntax/frontmatter.ts): a file says which syntax it is written in.

const story = readFileSync(new URL("../examples/05-story.floor", import.meta.url), "utf8");
const errors = (src: string) => {
  try { compile(src); return []; } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.describe()); throw e; }
};
const shows = (src: string) => Floor.run(src).shows.map((s) => s.text);

describe("front matter", () => {
  it("is optional: without it a file is in the latest default syntax", () => {
    expect(parseFrontMatter(story)).toBeNull();
    expect(readSource(story).syntax).toBe(DEFAULT_SYNTAX);
    expect(shows("show [1, 2].map(x => x + 1)")).toEqual(["[2, 3]"]);
  });

  it("names a preset", () => {
    expect(shows("---\nsyntax: python\n---\nshow [1, 2].map(lambda x: x + 1)")).toEqual(["[2, 3]"]);
    expect(shows("---\nsyntax: haskell\n---\n-- a comment\nshow map([1, 2], \\x -> x + 1)")).toEqual(["[2, 3]"]);
  });

  it("names a version of the default syntax, so a file keeps reading the same when the default moves on", () => {
    expect(SYNTAX_VERSIONS.at(-1)!.options).toEqual(RECOMMENDED);
    expect(SYNTAX_VERSION).toBe(SYNTAX_VERSIONS.at(-1)!.version);
    expect(readSource("---\nsyntax: 1\n---\n").syntax.options).toEqual({ ...CLASSIC, older: true });
    expect(readSource(`---\nsyntax: ${SYNTAX_VERSION}\n---\n`).syntax.options).toEqual(RECOMMENDED);
    // version 1 is classic Floor: Prolog-style rules
    expect(Floor.run("---\nsyntax: 1\n---\nfact p(1)\nrule q(x) :- p(x)").query("q(x)").rows.length).toBe(1);
    expect(errors("---\nsyntax: 1\n---\nfact p(1)\nrule q(x) if p(x)")).not.toEqual([]);
    const v2 = readSource("---\nsyntax: 2\n---\n").syntax;
    expect(v2.print(v2.parse("fn zero(x) = x == 0")).trim()).toBe("fn zero(x) = x == 0");
    expect(() => v2.parse("fn zero(x) is x = 0")).toThrow();
    // version 3 is the last with the older forms (tests/older.test.ts)
    expect(readSource("---\nsyntax: 3\n---\n").syntax.options).toEqual({ ...RECOMMENDED, older: true });
    expect(errors("---\nsyntax: 99\n---\n")[0]).toMatch(/^2:9: '99' is not a syntax Floor knows.*versions? of the default syntax \(1, 2, 3, 4\)/);
  });

  it("changes single options and spellings on top of a preset", () => {
    const src = `---
# comments are allowed, in any syntax
syntax: python   # start from Python-like
blocks: braces
lambda: arrow
clauseKeywords: false
words:
  fn: fun
  actor: "object"
---
fun twice(x) = x * 2
object Box():
  value = 1
show [1, 2].map(x => twice(x))
p(1)
q(x) if p(x)
`;
    const s = readSource(src).syntax;
    expect(s.options).toMatchObject({ blocks: "braces", lambda: "arrow", clauseKeywords: false, comments: "hash" });
    expect(s.options.words).toMatchObject({ fn: "fun", actor: "object", state: "" });
    expect(errors(src)[0]).toMatch(/^12:/); // braces, so the indented actor body is wrong: and the line is the file's
    const fixed = src.replace("object Box():\n  value = 1", "object Box() { value = 1 }");
    expect(shows(fixed)).toEqual(["[2, 4]"]);
    expect(Floor.run(fixed).query("q(x)").rows.map((r) => r.map(show).join())).toEqual(["1"]);
  });

  it("keeps line numbers, so errors point at the file's own lines", () => {
    expect(errors("---\nsyntax: python\n---\n\nshow 1 +")[0]).toMatch(/^5:/);
    expect(Floor.run("---\nsyntax: classic\n---\nshow 1").shows[0].loc.line).toBe(4);
  });

  it("decides how the runtime reads queries and messages", () => {
    const rt = Floor.start("---\nsyntax: minimal\n---\np(1)\nac A() { st n = 0  on hit() { n = n + 1 } }\nmk @a = A()");
    expect(rt.query("p(x)").rows.length).toBe(1);
    expect(rt.prog.frontend?.word("show")).toBe("sh");
  });

  it("wins over the syntax a caller assumes", () => {
    const py = "---\nsyntax: python\n---\nshow [x for x in [1, 2] if x > 1]";
    expect(Floor.run(py, { syntax: new Syntax(preset("classic")) }).shows[0].text).toBe("[2]");
  });

  it("reports mistakes where they are", () => {
    expect(errors("---\nsyntax: python\nshow 1")[0]).toMatch(/^1:1: The front matter starting here has no closing '---' line/);
    expect(errors("---\nlambda: arow\n---\n")[0]).toMatch(/^2:9: 'arow' is not a choice for lambda: use arrow \(x => x \+ 1\)/);
    expect(errors("---\ncolour: blue\n---\n")[0]).toMatch(/^2:1: 'colour' is not something front matter can set/);
    expect(errors("---\nsyntax: python\nsyntax: ruby\n---\n")[0]).toMatch(/^3:1: 'syntax' is given twice/);
    expect(errors("---\nwords:\n  frobnicate: x\n---\n")[0]).toMatch(/^3:3: 'frobnicate' is not a keyword Floor lets you respell/);
    expect(errors("---\n  fn: fun\n---\n")[0]).toMatch(/Only the spellings under 'words:' are indented/);
    expect(errors("---\njust words\n---\n")[0]).toMatch(/^2:1: Expected 'key: value'/);
    expect(errors("---\nwords:\n  fn: rule\n---\n")[0]).toMatch(/^1:1: The front matter asks for a syntax that can't be used: 'rule' spells both/);
  });

  it("only counts at the very start of a file", () => {
    expect(parseFrontMatter("\n---\nsyntax: python\n---\n")).toBeNull();
    expect(parseFrontMatter("﻿---\nsyntax: python\n---\n")?.syntax).toBe("python");
    expect(parseFrontMatter("---\r\nsyntax: python\r\n---\r\nshow 1")?.syntax).toBe("python");
  });
});

describe("writing front matter", () => {
  it("names the nearest preset, then what differs from it", () => {
    expect(frontMatterFor(new Syntax(preset("python")))).toBe("---\nsyntax: python\n---\n");
    const custom = new Syntax({ ...preset("python"), blocks: "braces", words: { ...preset("python").words, fn: "fun", state: "" } });
    expect(frontMatterFor(custom)).toBe("---\nsyntax: python\nblocks: braces\nwords:\n  fn: fun\n---\n");
    const empty = new Syntax({ ...RECOMMENDED, words: { ...RECOMMENDED.words, on: "" } });
    expect(frontMatterFor(empty)).toBe('---\nsyntax: recommended\nwords:\n  on: ""\n---\n');
  });

  it("pins the default syntax by its version when asked", () => {
    expect(frontMatterFor(DEFAULT_SYNTAX)).toBe("---\nsyntax: recommended\n---\n");
    expect(frontMatterFor(DEFAULT_SYNTAX, { pin: true })).toBe(`---\nsyntax: ${SYNTAX_VERSION}\n---\n`);
  });

  it("reads back as the same syntax, for every preset and for mixes", () => {
    const mixes = [
      ...PRESETS.map((p) => p.options),
      { ...preset("javascript"), comments: "dash", words: { ...preset("javascript").words, when: "upon", on: "receive" } },
      { ...preset("haskell"), blocks: "end", match: "rust", words: { ...preset("haskell").words, fn: "fun", state: "" } },
    ] as const;
    for (const o of mixes) {
      expect(readSource(frontMatterFor(new Syntax(o))).syntax.options).toEqual(o);
      expect(readSource(frontMatterFor(new Syntax(o), { pin: true })).syntax.options).toEqual(o);
    }
  });

  it("goes on converted files, which then need no other hint to run as the same program", () => {
    const base = Floor.run(story).history.map((t) => t.effects.map((e) => e.name + e.args.map(show).join()).join(";"));
    for (const p of PRESETS) {
      const to = new Syntax(p.options);
      const text = convert(story, DEFAULT_SYNTAX, to, { frontMatter: true });
      expect(text.startsWith(`---\nsyntax: ${p.id}\n---\n`), p.id).toBe(true);
      expect(samePrograms(DEFAULT_SYNTAX.parse(story), to.parse(convert(story, DEFAULT_SYNTAX, to))), p.id).toBe(true);
      expect(Floor.run(text).history.map((t) => t.effects.map((e) => e.name + e.args.map(show).join()).join(";")), p.id).toEqual(base);
      // and back again: the front matter says what it is in, and stays
      const back = convert(text, DEFAULT_SYNTAX, DEFAULT_SYNTAX);
      expect(back.startsWith("---\nsyntax: recommended\n---\n"), p.id).toBe(true);
      expect(convert(text, DEFAULT_SYNTAX, DEFAULT_SYNTAX, { frontMatter: false }), p.id).toBe(DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse(story)));
    }
  });
});

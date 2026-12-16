import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_SYNTAX, Floor, PRESETS, readSource, samePrograms, show } from "../src/lang/index.ts";
import { LEARN_SOURCE, learnFiles, staleLearnFiles } from "../scripts/learn.ts";

// The Learn page (docs/learn.md): the whole language in one program, written into the
// page and, with front matter, into every other syntax (docs/learn/<preset>.floor).

const root = new URL("..", import.meta.url);
const src = readFileSync(new URL(LEARN_SOURCE, root), "utf8");
const history = (text: string) => Floor.run(text).history.map((t) => ({
  effects: t.effects.map((e) => `${e.name}(${e.args.map(show).join(",")})`),
  violations: t.violations.map((v) => v.message),
  rejected: t.rejected,
}));

describe("the Learn page", () => {
  it("runs, with no warnings, and its tests pass", () => {
    expect(Floor.compile(src).warnings.map((w) => w.message)).toEqual([]);
    expect(Floor.test(src).every((r) => r.passed)).toBe(true);
    expect(Floor.run(src).history.some((t) => t.rejected)).toBe(true); // it shows a `never` at work
  });

  it("is up to date: run `npm run learn` after changing the example or a syntax", () => {
    expect(staleLearnFiles()).toEqual([]);
  });

  it("has the program in every other syntax, which front matter alone tells Floor how to read", () => {
    const files = [...learnFiles()].filter(([path]) => path.endsWith(".floor"));
    expect(files.map(([path]) => path).sort()).toEqual(PRESETS.filter((p) => p.id !== "recommended").map((p) => `docs/learn/${p.id}.floor`).sort());
    const want = history(src);
    for (const [path, text] of files) {
      const read = readSource(text);
      expect(read.frontMatter, path).not.toBeNull();
      expect(read.syntax.name, path).toBe(path.replace(/^.*\/|\.floor$/g, ""));
      expect(samePrograms(DEFAULT_SYNTAX.parse(src), read.syntax.parse(read.body)), path).toBe(true);
      expect(history(text), path).toEqual(want);
      expect(Floor.test(text).every((r) => r.passed), path).toBe(true);
    }
  });

  it("puts the program itself in docs/learn.md", () => {
    expect(readFileSync(new URL("docs/learn.md", root), "utf8")).toContain("```floor\n" + src.trimEnd() + "\n```");
  });
});

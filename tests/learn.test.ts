import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { convert, DEFAULT_SYNTAX, Floor, PRESETS, readSource, samePrograms, show, Syntax } from "../src/lang/index.ts";
import { LEARN_SOURCE, learnPageIsStale } from "../scripts/learn.ts";

// The Learn page (docs/learn.md): the whole language in one program. A new form
// belongs in it, and is then tried in the other notations here, with no test of its own for them.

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

  it("is up to date: run `npm run learn` after changing the example", () => {
    expect(learnPageIsStale()).toBe(false);
  });

  it.each(PRESETS.filter((p) => p.id !== DEFAULT_SYNTAX.name))("is the same program in $label, which front matter alone tells Floor how to read", ({ id, options }) => {
    const text = convert(src, DEFAULT_SYNTAX, new Syntax(options, id), { frontMatter: true });
    const read = readSource(text);
    expect(read.frontMatter).not.toBeNull();
    expect(read.syntax.name).toBe(id);
    expect(samePrograms(DEFAULT_SYNTAX.parse(src), read.syntax.parse(read.body))).toBe(true);
    expect(history(text)).toEqual(history(src));
    expect(Floor.test(text).every((r) => r.passed)).toBe(true);
  });

  it("puts the program itself in docs/learn.md", () => {
    expect(readFileSync(new URL("docs/learn.md", root), "utf8")).toContain("```floor\n" + src.trimEnd() + "\n```");
  });
});

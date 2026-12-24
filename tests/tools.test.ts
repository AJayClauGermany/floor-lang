import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { convert, DEFAULT_SYNTAX, PRESETS, Syntax, readSource } from "../src/lang/index.ts";
import { FloorDocument } from "../src/lsp/document.ts";
import { checkFile, type Problem } from "../src/tools/check.ts";
import { sourcesIn } from "../src/tools/literate.ts";
import { parseAll } from "../src/tools/parse.ts";
import { indexProgram } from "../src/tools/symbols.ts";

// The tools behind `npm run check` and the language server (src/tools/, src/lsp/document.ts).

const root = new URL("..", import.meta.url);
const text = (path: string) => readFileSync(new URL(path, root), "utf8");
const floorFiles = (dir: string): string[] => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? floorFiles(`${dir}${e.name}/`) : e.name.endsWith(".floor") ? [dir + e.name] : []));
const read = (path: string) => { try { return text(path); } catch { return null; } };
const errors = (ps: Problem[]) => ps.filter((p) => p.severity === "error").map((p) => `${p.loc.line}:${p.loc.col}: ${p.message}`);
const page = (...blocks: [info: string, code: string][]) => blocks.map(([info, code]) => `\`\`\`${info}\n${code}\n\`\`\`\n`).join("\ntext\n\n");
/** The offset of the `n`th `what`, `into` characters in. */
const at = (src: string, what: string, n = 1, into = 0) => { let i = -1; while (n--) i = src.indexOf(what, i + 1); expect(i).toBeGreaterThanOrEqual(0); return i + into; };

describe("this repository", () => {
  // The same as `npm run check`. If it fails, that says more. A block that shows notation
  // rather than a program is fenced as `floor sketch`: see docs/tooling.md.
  const pages = ["README.md", ...readdirSync(new URL("docs/", root)).filter((f) => f.endsWith(".md")).map((f) => `docs/${f}`)];
  it.each([...pages, ...floorFiles("examples/")])("%s has no errors, and its tests pass", (path) => {
    expect(errors(checkFile(text(path), path, { read }).problems)).toEqual([]);
  });
});

describe("Floor in Markdown", () => {
  const check = (md: string) => errors(checkFile(md, "page.md").problems);

  it("checks each block as a program of its own, at its place in the page", () => {
    expect(check(page(["floor", "fact a(1)"], ["floor", "rule b(x) if a(x)"], ["ts", "nonsense("]))).toEqual([expect.stringMatching(/^8:14: Unknown relation 'a'/)]);
  });
  it("adds `more` to the program above, past blocks that are no part of it", () => {
    expect(check(page(["floor", "fact a(1)"], ["floor sketch", "a(1) …"], ["floor error", "a("], ["floor more", 'rule b(x) if a(x)\ntest "t" { expect b(2) }']))).toEqual([expect.stringMatching(/^21:12: Test failed: expect b\(2\)/)]);
  });
  it("wants an error where one is promised", () => {
    expect(check(page(["floor", "fact a(1)"], ["floor more error", "rule b(x) if a(x, 1)"], ["floor more", "show b(x)\nrule b(x) if a(x)"]))).toEqual([]);
    expect(check(page(["floor error", "fact a(1)"]))).toEqual(["1:1: This block is marked 'error', but nothing is wrong with it"]);
    // a failed test isn't what `error` promises
    expect(check(page(["floor error", 'fact a(1)\ntest "t" { expect a(2) }']))).toHaveLength(1);
  });
  it("reports fences it can't make sense of", () => {
    expect(check(page(["floor skecth", "fact a(1)"], ["python floor", "x"]))).toEqual([expect.stringContaining("'skecth' doesn't say anything")]);
    expect(check(page(["floor more", "fact a(1)"]))).toEqual([expect.stringContaining("no program above")]);
  });
  it("reads hidden blocks, longer fences, Windows line ends and blocks in lists", () => {
    expect(check("<!--\n```floor\nfact a(1)\n```\n-->\n\n- item\n\n  ```floor more\n  rule b(x) if a(x)\n  ```\n")).toEqual([]);
    expect(check("````md\n```floor\nnot floor at all (\n```\n````\n")).toEqual([]);
    expect(check("# T\r\n\r\n```floor\r\nfact a(1)\r\nrule b(x) if c(x)\r\n```\r\n")).toEqual([expect.stringMatching(/^5:14: /)]);
  });
  it("reads a block that is indented, in a list, as if it weren't", () => {
    const indented = (md: string, by: string) => md.split("\n").map((l) => l && by + l).join("\n");
    const src = "```floor\n---\nsyntax: python\n---\nfn f(x):\n  let y = x + 1\n  y * 2\nfact a(\nrule b(x) if c(x)\nfact d(f(1))\n```\n\n```floor more\nrule e(x) if g(x)\n```\n";
    for (const eol of ["\n", "\r\n"]) for (const by of ["  ", "    ", "\t"]) {
      const plain = `# T\n\n1. One\n\n${src}`.replaceAll("\n", eol), md = `# T\n\n1. One\n\n${indented(src, by)}`.replaceAll("\n", eol);
      const [want, got] = [plain, md].map((t) => checkFile(t, "page.md").problems.map((p) => ({ line: p.loc.line, col: p.loc.col, at: t.slice(p.loc.offset, p.loc.end), message: p.message })));
      expect(want.length).toBeGreaterThan(0);
      expect(got).toEqual(want.map((p) => ({ ...p, col: p.col + by.length })));
    }
    // the parser goes on past a syntax error, names keep their places, and blocks may be indented differently
    const md = "- a\n\n  ```floor\n  fact a(\n  rule b(x) if\n  fact c(1)\n  ```\n\n```floor more\nrule d(x) if c(x)\n```\n";
    expect(check(md).map((e) => e.slice(0, 4))).toEqual(["4:9:", "5:3:"]);
    const doc = new FloorDocument(md, undefined, true);
    expect(doc.references(at(md, "c(x)")).map((l) => md.slice(l.offset, l.offset + 4))).toEqual(["c(1)", "c(x)"]);
  });
  it("takes the syntax from a block's front matter, and places errors after it, and in it", () => {
    const src = "Intro.\n\n```floor\n---\nsyntax: python\n---\nfact a(1)\nrule b(x) if c(x)\n```\n";
    const [p] = checkFile(src, "page.md").problems;
    expect([p.loc.line, p.loc.col, src.slice(p.loc.offset, p.loc.end)]).toEqual([8, 14, "c(x)"]);
    expect(check(src.replace("python", "pyhton"))).toEqual([expect.stringMatching(/^5:9: 'pyhton' is not a syntax/)]);
  });
});

describe("checking a file", () => {
  it("finds every declaration with a syntax error, not only the first", () => {
    const { ast, errors } = parseAll('fact a(1)\nrule b(x) if\nfact c(2)\nshow "abc\nactor P() {\n  pub on go() { }\n\nrule d(x) if c(x)\n', DEFAULT_SYNTAX);
    expect(errors.map((e) => [e.loc!.line, e.message])).toEqual([
      [4, "Unterminated string"], [2, "Expected an expression but found end of input"], [6, "Unclosed block: expected '}'"],
    ]);
    expect(ast.decls.map((d) => d.loc.line)).toEqual([1, 3, 8]);
  });
  it("says nothing of a test about a scene that has the error", () => {
    const { errors } = parseAll('at "one" { @x <- }\ntest "t" { expect a(1) at "one" }\nfact a(1)\n', DEFAULT_SYNTAX);
    expect(errors.map((e) => e.loc!.line)).toEqual([1]);
  });
  it("never calls a file fine that the compiler rejects", () => {
    for (const path of ["tests/fixtures/broken.floor", "tests/fixtures/broken-import.floor"]) {
      expect(errors(checkFile(text(path), path, { read }).problems).length, path).toBeGreaterThan(0);
    }
    for (const src of ["}", "fact a(1) }", "/* never closed", "---\nsyntax: python\n", "  )", '"']) expect(errors(checkFile(src, "x.floor").problems).length, src).toBeGreaterThan(0);
  });
  it("puts an error in an imported file on the import", () => {
    const files: Record<string, string> = { "lib/a.floor": "pub fn f(x) is x +\n" };
    const [p] = checkFile('fact n(1)\nfrom "a.floor" use f\nshow f(1)\n', "lib/main.floor", { read: (f) => files[f] }).problems;
    expect(p.message).toMatch(/^lib\/a\.floor:\d+:\d+: Expected an expression/);
    expect([p.loc.line, p.elsewhere?.path]).toEqual([2, "lib/a.floor"]);
  });
  it("keeps offsets after front matter", () => {
    const src = "---\nsyntax: 3\n---\nfact a(1)\nrule b(x) if c(x)\n";
    const [p] = checkFile(src, "x.floor").problems;
    expect(src.slice(p.loc.offset, p.loc.end)).toBe("c(x)");
  });
});

describe("the index of names", () => {
  const files = floorFiles("examples/");
  /** What it says about a program, without where. Local names are numbered in the order they come up. */
  const gist = (src: string, syntax: Syntax) =>
    [...indexProgram(syntax.parse(src), src, syntax).symbols.values()].map((s) => `${s.id.replace(/#.*/, "#")} ${s.kind} ${s.uses.length} ${s.defs.length}`).sort();

  /** The program with `a < b < c` written as `a < b and b < c`, which uses b twice. */
  const longhand = (src: string) => {
    const model = DEFAULT_SYNTAX.parse(src);
    const go = (x: unknown): void => {
      if (!x || typeof x !== "object") return;
      delete (x as { chain?: true }).chain;
      Object.values(x).forEach(go);
    };
    go(model);
    return DEFAULT_SYNTAX.print(model);
  };

  it.each(files)("is the same for %s in every syntax", (path) => {
    const src = readSource(text(path)).body, want = gist(src, DEFAULT_SYNTAX), long = gist(longhand(src), DEFAULT_SYNTAX);
    for (const p of PRESETS) {
      const syntax = new Syntax(p.options, p.id);
      // two notations have no chains
      expect(gist(convert(src, DEFAULT_SYNTAX, syntax), syntax), p.id).toEqual(p.id === "minimal" || p.id === "lisp" ? long : want);
    }
  });
  it.each(files)("knows every name in %s, and exactly where it is", (path) => {
    const src = readSource(text(path)).body;
    for (const s of indexProgram(DEFAULT_SYNTAX.parse(src), src, DEFAULT_SYNTAX).symbols.values()) {
      expect(s.id).not.toMatch(/^\?/);
      if (s.from) continue; // written as the file, the name there, and the name here
      for (const l of s.uses) expect([s.name, `@${s.name}`, JSON.stringify(s.name)]).toContain(src.slice(l.offset, l.end));
    }
  });
});

describe("questions about a file", () => {
  const src = `// How many there are.
fn total(xs) is xs.fold(0, (a, x) => a + x)
rule reach(edge, x, y) if edge(x, y)
fact road("a", "b")
rule far(x, n) if reach(road, x, _), n = total([1 for road(x, _)])
actor P(name) {
  pub state n is 0
  // Move.
  pub on go(x) { n := n + x  sender <- go(x) }
}
spawn @p is P("x")
rule moved(v) if P.n(@p, v), not once P.n(@p, 9)
at 1 { @p <- go(1) }
`;
  const doc = new FloorDocument(src, undefined, false);
  const lines = (offset: number) => doc.references(offset).map((l) => l.line);
  const none = () => null;

  it("goes to a definition", () => {
    const to = (offset: number) => doc.definition(offset, none).map((t) => `${t.place.loc.line}:${t.place.loc.col}`);
    expect(to(at(src, "total([1"))).toEqual(["2:4"]);
    expect(to(at(src, "road, x"))).toEqual(["4:6"]); // a relation passed to another
    expect(to(at(src, "edge(x, y)"))).toEqual(["3:12"]); // one that is a parameter
    expect(to(at(src, "P.n(@p, v)", 1, 2))).toEqual(["7:13"]);
    expect(to(at(src, "@p <- go", 1, 6))).toEqual(["9:10"]);
    expect(to(at(src, "@p <- go"))).toEqual(["11:7"]);
    expect(to(at(src, "fold"))).toEqual([]);
  });
  it("tells names apart that are spelled the same", () => {
    expect(lines(at(src, "x) => a"))).toEqual([2, 2]);
    expect(lines(at(src, "far(x", 1, 4))).toEqual([5, 5, 5]);
    expect(lines(at(src, "go(x)", 1, 3))).toEqual([9, 9, 9]);
    expect(lines(at(src, "n = total"))).toEqual([5, 5]);
    expect(lines(at(src, "n := "))).toEqual([7, 9, 9, 12, 12]);
  });
  it("describes a name, with its comment and what the checker worked out", () => {
    const facts = checkFile(src, undefined).sources.map((s) => s.facts);
    const hover = (offset: number) => doc.hover(offset, none, facts);
    expect(hover(at(src, "total([1"))).toMatchObject({ code: "fn total(xs) is xs.fold(0, (a, x) => a + x)", text: ["How many there are.", expect.stringContaining("Gives `")] });
    expect(hover(at(src, "far"))?.text).toEqual(["`far(x: String, n: Any)`"]);
    expect(hover(at(src, "@p <- go", 1, 6))?.text).toEqual(["Move."]);
    expect(hover(at(src, "fold"))?.text).toEqual(["`fold` is in the prelude, which every program has"]);
  });
  it("copes with names every JavaScript object has", () => {
    const odd = "fact constructor(1)\nrule toString(x) if constructor(x)\n";
    const d = new FloorDocument(odd, undefined, false);
    expect(d.hover(at(odd, "constructor", 2), none, [{}])).toMatchObject({ code: "fact constructor(1)", text: [] });
    expect(d.colours().length).toBeGreaterThan(0);
  });
  it("suggests names while the line being typed doesn't parse", () => {
    const names = (typed: string) => { const s = src + typed; return new FloorDocument(s, undefined, false).complete(s.length).map((x) => x.name); };
    expect(names("rule z(who) if ro")).toEqual(expect.arrayContaining(["road", "far", "who", "total", "len", "closure"]));
    expect(names("at 2 { @")).toEqual(["p"]);
    expect(names("rule z(v) if P.")).toEqual(["name", "n"]);
  });
  it("outlines a file", () => {
    expect(doc.outline().map((o) => [o.kind, o.name, o.children.map((c) => c.name)])).toEqual([
      ["function", "total", []], ["relation", "reach", []], ["relation", "road", []], ["relation", "far", []], ["class", "P", ["n", "go"]],
      ["actor", "@p", []], ["relation", "moved", []], ["scene", "1", []],
    ]);
  });
  it("reads a file that ends inside a string's braces", () => {
    for (const s of ['show "a {', 'show "a {n', 'let a is 1\nshow "a {b} {', '"{'])
      expect(new FloorDocument(s, undefined, false).colours(), s).toBeInstanceOf(Array);
  });
  it("never fails, however little of a program there is", () => {
    const whole = text("examples/05-story.floor");
    for (const p of [DEFAULT_SYNTAX, new Syntax(PRESETS.find((x) => x.id === "python")!.options), new Syntax(PRESETS.find((x) => x.id === "lisp")!.options)]) {
      const s = convert(whole, DEFAULT_SYNTAX, p, { frontMatter: true });
      for (let n = 0; n < s.length; n += 397) {
        const d = new FloorDocument(s.slice(0, n), undefined, false);
        d.colours(); d.outline(); d.complete(n); d.hover(n, none);
        expect(sourcesIn(s.slice(0, n), false).sources).toHaveLength(1);
      }
    }
  });
});

describe("what is written as a message or an effect", () => {
  it("is found from received and emitted", () => {
    const src = `actor P() { pub on go(x) { emit print(x) } }
spawn @p is P()
rule went(who, x) if received(who, go(x))
at 1 { @p <- go(1) }
test "t" { expect received(@p, go(_)) at 1  expect emitted(print(1)) at t, t <= 1 }`;
    const { symbols } = indexProgram(DEFAULT_SYNTAX.parse(src), src, DEFAULT_SYNTAX);
    const at = (id: string) => symbols.get(id)!.uses.map((l) => src.slice(l.offset, l.end));
    expect(at("<-go")).toEqual(["go", "go", "go", "go"]); // handled, asked about, sent, expected
    expect(at("!print").length).toBeGreaterThanOrEqual(2);
    expect([...symbols.keys()].filter((k) => k.startsWith("?") || k === "go" || k === "print" || k === "received")).toEqual([]);
  });
});

describe("a definition that a file passes on", () => {
  it("is found where it was written", () => {
    const files: Record<string, string> = { "dice.floor": "pub fn roll(n) is n\n", "games.floor": 'pub from "dice.floor" use roll\n' };
    const src = 'from "games.floor" use roll\nshow roll(6)\n';
    const [t] = new FloorDocument(src, "main.floor", false).definition(src.lastIndexOf("roll"), (p) => files[p] ?? null);
    expect([t.path, t.place.loc.line, t.place.loc.col]).toEqual(["dice.floor", 1, 8]);
  });
});

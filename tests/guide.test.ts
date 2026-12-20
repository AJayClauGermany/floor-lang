import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, columnTypes, Floor, formatWhy, show } from "../src/lang/index.ts";

// docs/relations-guide.md, read from the document itself: every program in it must pass
// its tests, and the output and errors it quotes must be what Floor prints.

const md = readFileSync(new URL("../docs/relations-guide.md", import.meta.url), "utf8");
const programs = [...md.matchAll(/```floor\n([\s\S]*?)```/g)].map((m) => m[1]);
const step = (heading: string) => {
  const at = md.indexOf(`\n## ${heading}`);
  if (at < 0) throw new Error(`no step "${heading}" in the guide`);
  return md.slice(at).match(/```floor\n([\s\S]*?)```/)![1];
};
const compileError = (src: string): string => {
  try { compile(src); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n"); throw e; }
  return "";
};
const REACH = "relation reach(edge, x, y) if edge(x, y)\nrelation reach(edge, x, z) if reach(edge, x, y), edge(y, z)\n";

describe("the relations guide", () => {
  it("has its programs", () => expect(programs.length).toBe(6));

  it.each(programs.map((p, i) => [i + 1, p]))("program %i passes its tests", (_, src) => {
    const results = Floor.test(src as string);
    expect(results.length).toBeGreaterThan(0);
    expect(results.filter((r) => !r.passed).map((r) => r.name)).toEqual([]);
  });

  it("quotes the explanation step 1 prints", () => {
    const rt = Floor.run(step("1."));
    const printed = [`why trusted("Ana", "Cara"), at tick 0:`, ...rt.why('trusted("Ana", "Cara")').map((w) => formatWhy(w, "  "))].join("\n");
    expect(md).toContain("```text\n" + printed + "\n```");
  });

  it("lists step 1's instances by their written form, with their own types", () => {
    const prog = compile(step("1."));
    const shown = [...prog.rels].filter(([, i]) => i.instance).map(([n, i]) => `${i.instance!.of}(${[...i.instance!.shown, ...i.cols.map((c, k) => `${c}: ${columnTypes(prog, n)[k]}`)].join(", ")})`);
    expect(shown.sort()).toEqual(["reach(road, x: String, y: String)", "reach(trusts, x: String, y: String)"]);
    for (const s of shown) expect(md).toContain(`\`${s}\``);
  });

  it("does what the host section says", () => {
    const rt = Floor.run(step("1."));
    expect(rt.query('reach(trusts, "Ana", y)').rows.map((r) => show(r[0]))).toEqual(['"Ben"', '"Cara"']);
    expect(rt.select("reach[trusts]", ["Ana", null])).toEqual([["Ana", "Ben"], ["Ana", "Cara"]]);
    expect(() => rt.query("reach(friends, x, y)")).toThrow(/never uses reach\(friends\)/);
    expect(() => rt.query("reach(inverse(road), x, y)")).toThrow(/never uses reach\(inverse\(road\)\)/);
  });

  // The table of mistakes, each with the start of what Floor says (the guide quotes it with … for brevity).
  it.each([
    [REACH + 'fact pick("trusts")\nrule bad(a, b) if pick(r), reach(r, a, b)', "reach(…) takes a relation as 'edge', but there is no relation 'r'. A relation is chosen when the program is written, not by a query."],
    [REACH + "rule bad(a, b) if reach(roads, a, b)", "but there is no relation 'roads'."],
    ["fact triple(1, 2, 3)\n" + REACH + "rule bad(a, b) if reach(triple, a, b)", "reach(…) uses 'edge' with 2 columns (line 2), but 'triple' has 3"],
    ['fact score("Ana", 3)\n' + REACH + "fn square(x) = x * x\nrule bad(a, b) if reach(square, a, b)", "(in reach(square), used on line 5)"],
    [REACH + "relation route = reach", "'reach' takes a relation, so an alias must give it: relation route = reach(edge)"],
    ['relation reach(edge, x, y) if edge(x, y)\nfact reach("road", 1, 2)', "'reach' is computed by its rules for each relation it is given, so it can't have facts"],
    ["fact n(1)\nrelation n2(x, y) if n(x), n(y)\nrule t() if reflexive(n2, Number)", "Number is a type: it says which values are allowed, not which ones there are. Pass a relation of the values you mean, or a function that tests them."],
  ])("explains a mistake: %#", (src, says) => {
    const msg = compileError(src);
    expect(msg).toContain(says);
    expect(md).toContain(says);
  });

  it("says a function's rows can't be listed once", () => {
    const msg = compileError('fact score("Ana", 3)\n' + REACH + "fn square(x) = x * x\nrule bad(a, b) if reach(square, a, b)");
    expect(msg.match(/'square' is a function/g)).toHaveLength(1);
  });
});

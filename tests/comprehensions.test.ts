import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Runtime, compileModel, runTests, show } from "../src/lang/index.ts";
import { readSource } from "../src/lang/syntax/index.ts";
import { checkFile } from "../src/tools/check.ts";
import { keepLists } from "../experiments/comprehensions.ts";

// docs/list-comprehensions.md: what a comprehension gives today, and what it would give if
// it kept a list's order and repeats (option A). Nothing in src/ does this.

const program = (src: string, proposed: boolean) => {
  const { syntax, body } = readSource(src);
  const ast = syntax.parse(body);
  return compileModel(proposed ? keepLists(ast).ast : ast, { syntax });
};
const run = (src: string, proposed: boolean) => {
  const rt = new Runtime(program(src, proposed));
  rt.run();
  return rt;
};
/** The value of an expression today, and under the proposal. */
const shows = (e: string, extra = "") => [false, true].map((proposed) => show(run(`${extra}\nrule out(v) if v = ${e}`, proposed).query("out(v)").rows[0][0]));

describe("a comprehension over a list, today and proposed", () => {
  it.each([
    ["[x for x in [3, 1, 3]]", "[1, 3]", "[3, 1, 3]"],
    ['[c for c in "hello".split("")].join()', '"ehlo"', '"hello"'],
    ["[x * 2 for x in [3, 1, 3], x > 1]", "[6]", "[6, 6]"],
    ["[1 for _ in [5, 5, 5]]", "[1]", "[1, 1, 1]"],
    ["[[a, b] for a in [2, 1], b in [9, 8]]", "[[1, 8], [1, 9], [2, 8], [2, 9]]", "[[2, 9], [2, 8], [1, 9], [1, 8]]"],
    ["[x for [x, _] in [[2, 0], [1, 0], [2, 1]]]", "[1, 2]", "[2, 1, 2]"],
    ["[y for x in [2, 1], y = x * x]", "[1, 4]", "[4, 1]"],
    ["[[x for x in xs] for xs in [[2, 1], [1, 1]]]", "[[1], [1, 2]]", "[[2, 1], [1, 1]]"],
    ["sum([x for x in [2, 2, 2]])", "2", "6"],
  ])("%s", (e, today, proposed) => {
    expect(shows(e)).toEqual([today, proposed]);
  });

  const owns = 'fact owns("bo", "car"), owns("al", "car"), owns("al", "bike")';
  it("changes nothing where the source is a relation", () => {
    expect(shows("[who for owns(who, _)]", owns)).toEqual(['["al", "bo"]', '["al", "bo"]']);
    expect(shows("len([1 for owns(who, _)])", owns)).toEqual(["2", "2"]);
  });
  it("takes a relation's rows sorted and a list's elements in order when it has both", () => {
    expect(shows('[[who, x] for owns(who, "car"), x in [2, 1, 2]]', owns)).toEqual([
      '[["al", 1], ["al", 2], ["bo", 1], ["bo", 2]]', '[["al", 2], ["al", 1], ["al", 2], ["bo", 2], ["bo", 1], ["bo", 2]]']);
  });
  it("asks whether a value that is already known is in the list, once", () => {
    expect(shows("[x for x in [2, 1, 2], x in [2, 2, 3]]")).toEqual(["[2]", "[2, 2]"]);
    expect(shows("f(2)", "fn f(n) is [1 for n in [2, 2]]")).toEqual(["[1]", "[1]"]);
  });
  it("gives repeats or not by which source comes first: the cost of the proposal", () => {
    const facts = "fact good(1), good(2)";
    expect(shows("[x for x in [2, 1, 2], good(x)]", facts)).toEqual(["[1, 2]", "[2, 1, 2]"]);
    expect(shows("[x for good(x), x in [2, 1, 2]]", facts)).toEqual(["[1, 2]", "[1, 2]"]);
  });
  it("runs a for block once for each element, in order", () => {
    const src = 'actor Robot() { pub on go(moves) { for m in moves { emit step(m) } } }\nspawn @r is Robot()\nscene "go" { @r <- go(["R", "A", "A", "L"]) }';
    const steps = (proposed: boolean) => run(src, proposed).history.flatMap((t) => t.effects.map((e) => e.args[0]));
    expect(steps(false)).toEqual(["A", "L", "R"]);
    expect(steps(true)).toEqual(["R", "A", "A", "L"]);
  });
  it("is the same as map and filter", () => {
    const law = (proposed: boolean) => runTests(program('fn xs() is [3, 1, 3, 2]\ntest "laws" {\n  expect [x for x in xs()] = xs()\n  expect [x + 1 for x in xs()] = xs().map(x => x + 1)\n  expect [x for x in xs(), x > 1] = xs().filter(x => x > 1)\n}', proposed))[0].expects.map((x) => x.passed);
    expect(law(false)).toEqual([false, false, false]);
    expect(law(true)).toEqual([true, true, true]);
  });
});

describe("the Exercism solutions, rewritten for the proposal", () => {
  const dir = new URL("../experiments/comprehensions/", import.meta.url);
  const failures = (src: string, proposed: boolean) => runTests(program(src, proposed)).flatMap((t) => t.expects).filter((x) => !x.passed).length;
  // today's versions of these lean on repeats being dropped, so the proposal would break them
  const breaks = ["perfect-numbers.floor", "word-count.floor"];
  it.each(readdirSync(dir))("%s", (name) => {
    const after = readFileSync(new URL(name, dir), "utf8");
    const before = readFileSync(new URL(`../examples/exercism/${name}`, import.meta.url), "utf8");
    expect(failures(after, true)).toBe(0);
    expect(failures(before, false)).toBe(0);
    expect(failures(before, true) > 0).toBe(breaks.includes(name));
    // `unique` in perfect-numbers does no harm today; the others need the proposal
    expect(failures(after, false) > 0).toBe(name !== "perfect-numbers.floor");
  });
});

it("the text and list library passes its own tests", () => {
  const path = "experiments/library/text-and-lists.floor";
  expect(checkFile(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), path).problems.filter((p) => p.severity === "error")).toEqual([]);
});

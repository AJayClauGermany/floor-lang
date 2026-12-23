import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, compile, show } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";
import { checkFile } from "../src/tools/check.ts";

// Going through a list gives every element, in order. Going through facts gives each row
// once, sorted. Why: docs/list-comprehensions.md.

const value = (e: string, extra = "") => show(Floor.run(`${extra}\nrule out(v) if v = ${e}`).query("out(v)").rows[0][0]);
const owns = 'fact owns("bo", "car"), owns("al", "car"), owns("al", "bike")';

describe("a comprehension", () => {
  it.each([
    ["[x for x in [3, 1, 3]]", "[3, 1, 3]"],
    ['[c for c in "hello".split("")].join()', '"hello"'],
    ["[x * 2 for x in [3, 1, 3], x > 1]", "[6, 6]"],
    ["[1 for _ in [5, 5, 5]]", "[1, 1, 1]"],
    ["[[a, b] for a in [2, 1], b in [9, 8]]", "[[2, 9], [2, 8], [1, 9], [1, 8]]"],
    ["[x for [x, _] in [[2, 0], [1, 0], [2, 1]]]", "[2, 1, 2]"],
    ["[y for x in [2, 1], y = x * x]", "[4, 1]"],
    ["[[x for x in xs] for xs in [[2, 1], [1, 1]]]", "[[2, 1], [1, 1]]"],
    ["[x + r for x in [10, 0], r * r = 4]", "[8, 12, -2, 2]"],
    ["sum([x for x in [2, 2, 2]])", "6"],
  ])("goes through a list in order, keeping repeats: %s", (e, want) => expect(value(e)).toBe(want));

  it("goes through facts sorted, each row once", () => {
    expect(value("[who for owns(who, _)]", owns)).toBe('["al", "bo"]');
    expect(value("len([1 for owns(who, _)])", owns)).toBe("2");
  });
  it("does each source its own way when it has both, the first written changing slowest", () => {
    expect(value('[[who, x] for owns(who, "car"), x in [2, 1, 2]]', owns)).toBe('[["al", 2], ["al", 1], ["al", 2], ["bo", 2], ["bo", 1], ["bo", 2]]');
    expect(value('[[x, who] for x in [2, 1], owns(who, "car")]', owns)).toBe('[[2, "al"], [2, "bo"], [1, "al"], [1, "bo"]]');
  });
  it("asks whether a value that is already known is in the list, once", () => {
    const facts = "fact good(1), good(2)";
    expect(value("[x for x in [2, 1, 2], good(x)]", facts)).toBe("[2, 1, 2]");
    expect(value("[x for good(x), x in [2, 1, 2]]", facts)).toBe("[1, 2]");
    expect(value("[x for x in [2, 1, 2], x in [2, 2, 3]]")).toBe("[2, 2]");
    expect(value("f(2)", "fn f(n) is [1 for n in [2, 2]]")).toBe("[1]");
  });
  it("counts an answer of both sides of an `or` once", () => {
    const facts = "fact a(1), a(2), b(2), b(3)";
    expect(value("[x for (a(x) or b(x))]", facts)).toBe("[1, 2, 3]");
    expect(value("len([x for (a(x) or b(x))])", facts)).toBe("3");
  });
  it("keeps the laws of map and filter", () => {
    const [t] = Floor.test('fn xs() is [3, 1, 3, 2]\ntest "laws" {\n  expect [x for x in xs()] = xs()\n  expect [x + 1 for x in xs()] = xs().map(x => x + 1)\n  expect [x for x in xs(), x > 1] = xs().filter(x => x > 1)\n}');
    expect(t.expects.map((x) => x.passed)).toEqual([true, true, true]);
  });
});

it("a for block runs once for each element, in order", () => {
  const rt = Floor.run('actor Robot() { pub on go(moves) { for m in moves { emit step(m) } } }\nspawn @r is Robot()\nscene "go" { @r <- go(["R", "A", "A", "L"]) }');
  expect(rt.history.flatMap((t) => t.effects.map((e) => e.args[0]))).toEqual(["R", "A", "A", "L"]);
});

it("aggregates over facts and a list stay right as the facts change", () => {
  const rt = Floor.run(`
    relation box(s, name, items)
    actor S() { pub on put(n, xs) { insert box(self, n, xs) }  pub on drop(n) { delete box(self, n, _) } }
    spawn @s is S()
    fact box(@s, "a", [2, 1, 2])
    rule total(sum([x for box(_, n, xs), x in xs])) if S(_)
    rule size(n, len([1 for x in xs])) if box(_, n, xs)
    rule each(n, k) if box(_, n, _), k = len([1 for box(_, n, xs), _ in xs])
    rule biggest(max([x for box(_, n, xs), x in xs])) if S(_)
    scene "more" { @s <- put("b", [2, 2]) }
    scene "less" { @s <- drop("a") }
    scene "three" { @s <- put("c", [5, 5, 5]) }`);
  expect([0, 1, 2, 3].map((t) => ["total", "each", "biggest"].map((r) => rt.relation(r, t).map((x) => x.map(show).join(" ")).join(", ")))).toEqual([
    ["5", '"a" 3', "2"], ["9", '"a" 3, "b" 2', "2"], ["4", '"b" 2', "2"], ["19", '"b" 2, "c" 3', "5"]]);
  for (const rec of rt.history) {
    const scratch = evaluate(rt.prog, rec.base, null, new Map());
    for (const [r, set] of scratch.derived) expect(rec.derived.get(r)!.sorted(), r).toEqual(set.sorted());
    expect(rec.stats.filter((s) => s.rels.includes("total")).every((s) => rec.tick === 0 || s.mode === "incremental")).toBe(true);
  }
});

it("a hint marks sums and counts that may have changed", () => {
  const hints = (src: string) => compile(src).hints.map((h) => h.message);
  expect(hints("fn f(xs) is sum([x for x in xs])")).toEqual([
    "In [x for x in xs], equal elements of xs each count, where they used to count once. If once is meant, go through xs.unique()."]);
  expect(hints("fn f(xs) is len([1 for [a, b] in xs, a < b])")).toHaveLength(1);
  expect(hints(`${owns}\nfn f(xs) is [[x for x in xs], sum([x for x in xs.unique()]), sum([x for x in range(0, 3)]), sum([x for x in [1, 2]])]\nrule n(len([1 for owns(w, _), w in ["al", "al"]])) if owns(_, _)`)).toEqual([]);
});

it("the text and list library passes its own tests", () => {
  const path = "experiments/library/text-and-lists.floor";
  expect(checkFile(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), path).problems.filter((p) => p.severity === "error")).toEqual([]);
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, show } from "../src/lang/index.ts";
import { tryMany, type Asked } from "../experiments/given.ts";

// The answers in docs/try-many.md, found by running each world by itself (experiments/given.ts).
// Its programs are read from the page. Its proposed tests don't run yet.

const root = new URL("..", import.meta.url);
const text = (path: string) => readFileSync(new URL(path, root), "utf8");
const page = text("docs/try-many.md"), flat = page.replace(/\s+/g, " ");
/** The program under a heading of the page. */
const program = (heading: string) => /```floor\n([\s\S]*?)```/.exec(page.slice(page.indexOf(`### ${heading}`)))![1];
/** The cases that have an answer, of a setup and query that the page has too. */
const ask = (src: string, asked: Asked) => {
  expect(flat).toContain(`${asked.query} given { ${asked.setup.replace(/\s+/g, " ")} }`);
  return tryMany(src, asked);
};
const works = (tried: ReturnType<typeof ask>) => tried.filter((t) => t.answers.length).map((t) => t.values.map(show).join(" "));

describe("trying many, one world at a time", () => {
  it("finds the clue that isn't needed", () => {
    const tried = ask(program("Puzzle"), { cases: "clue(r, c, v)", setup: "without clue(r, c, v)", query: "answers(n)" });
    expect(tried).toHaveLength(6);
    expect(tried.filter(({ answers: [[n]] }) => !((n as number) > 1)).map((t) => t.setup)).toEqual(["without clue(0, 1, 2)"]);
  });

  it("finds the scenes that get the secret to Dov", () => {
    const tried = ask(text("examples/05-story.floor"), {
      cases: 'Character(who), to in ["village", "harbour", "lighthouse"]',
      setup: 'at "Ben comes to help" { who <- go(to) }', query: "knows(@dov, _)",
    });
    expect(tried).toHaveLength(12);
    expect(works(tried).sort()).toEqual(['@ana "harbour"', '@ben "lighthouse"', '@cara "harbour"', '@cara "village"', '@dov "lighthouse"']);
  });

  it("plays the tournament with the match there is, and gets the totals that the rules get", () => {
    const src = program("Dilemma"), setup = "spawn @a is Player(s)  spawn @b is Player(t)";
    const totals = new Map<string, number>();
    for (const { values: [s], answers: [[n]] } of ask(src, { cases: "strategy(s), strategy(t)", setup, query: "Player.score(@a, n)" })) {
      totals.set(s as string, (totals.get(s as string) ?? 0) + (n as number));
    }
    expect(Object.fromEntries(totals)).toEqual({ copy: 95, grudge: 86, sly: 66, mean: 52 });
    const rules = /```floor\n([\s\S]*?)```/.exec(text("docs/experiments.md").split("### A tournament")[1])![1];
    expect(new Map(Floor.run(rules).query("total(s, n)").rows as [string, number][])).toEqual(totals);
    const nice = ask(src, { cases: "strategy(t)", setup: 'spawn @a is Player("copy")  spawn @b is Player(t)', query: "unprovoked(@a, _)" });
    expect(works(nice)).toEqual([]);
    expect(nice).toHaveLength(4);
  });

  it("finds the voters who would do better with another ballot", () => {
    const src = program("Elections");
    const tried = ask(src, {
      cases: 'ballot(voter, honest), other in orders(["Ash", "Bea", "Cy"])',
      setup: "without ballot(voter, _)  fact ballot(voter, other)", query: "elected(would_win)",
    });
    expect(tried).toHaveLength(42);
    const better = tried.filter(({ values: [, honest], answers: [[w]] }) => (honest as string[]).indexOf(w as string) < (honest as string[]).indexOf("Bea"));
    expect([...new Set(better.map((t) => t.values[0]))]).toEqual([6, 7]);
  });

  it.each([[20, 8], [25, 31], [30, 61]])("counts the games that a tank with %i armour wins", (armour, wins) => {
    const tried = ask(program("Game"), { cases: `s in range(0, 100), armour = ${armour}`, setup: 'spawn @tank is Unit("red", 10, armour)  fact seed(s)', query: 'won("red")' });
    expect([tried.length, works(tried).length]).toEqual([100, wins]);
  });

  it("can't see what a check rejected, with or without another world", () => {
    const [seen] = Floor.test(`rule big(n) if A.n(_, n), n > 3
actor A() { pub state n is 0  pub on add(x) { n := n + x } }
spawn @a is A()
at 1 { @a <- add(5) }
never "too much" if big(_)
test "seen" { expect not big(_) at t  expect not received(@a, add(5)) at t }`);
    expect(seen.passed).toBe(true);
  });
});

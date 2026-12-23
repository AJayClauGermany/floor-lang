import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Floor, compile, Runtime, show } from "../src/lang/index.ts";

// Stopping when a query has an answer (docs/relation-roadmap.md, stage 6a). The query
// watches; it doesn't choose the next step, or promise that there is an end.

const newton = `
actor Root(of) {
  pub state x is 1
  pub on step() { x := (x + of / x) / 2  self <- step() }
}
spawn @r is Root(2)
at 1 { @r <- step() }`;
const near = "Root.x(_, x), abs(x * x - 2) < 0.000001";
/** Everything a history says that a host can see. */
const seen = (rt: Runtime) => rt.history.map((r) => [r.tick, r.rejected, r.effects.map((e) => `${e.name} ${e.args.map(show)}`), [...r.base].map(([n, s]) => `${n} ${s.sorted().map(show)}`)]);

describe("run until a query has an answer", () => {
  it("stops at the first tick that has one", () => {
    const rt = Floor.start(newton);
    const end = rt.runUntil(near);
    expect([end.ended, end.tick, end.ticks.length]).toEqual(["match", 4, 4]);
    expect(end.answer.rows[0][0]).toBeCloseTo(Math.SQRT2, 6);
    expect(rt.query(near, 3).rows).toEqual([]);
  });
  it("asks the current state first, tick 0 included, before running anything", () => {
    const rt = new Runtime(compile(newton));
    expect(rt.runUntil("Root.x(_, 1)")).toMatchObject({ ended: "match", tick: 0, ticks: [{ tick: 0 }] });
    expect(rt.runUntil("Root.x(_, 1)")).toMatchObject({ ended: "match", tick: 0, ticks: [] });
  });
  it("counts the limit in ticks still to run, and takes an answer after the last", () => {
    expect(Floor.start(newton).runUntil(near, { maxTicks: 4 })).toMatchObject({ ended: "match", tick: 4 });
    const rt = Floor.start(newton);
    expect(rt.runUntil(near, { maxTicks: 3 })).toMatchObject({ ended: "limit", tick: 3, answer: { rows: [] } });
    // and goes on from there
    expect(rt.runUntil(near, { maxTicks: 1 })).toMatchObject({ ended: "match", tick: 4 });
  });
  it("gives the history that stepping by hand gives, also after going on", () => {
    const [a, b] = [Floor.start(newton), Floor.start(newton)];
    a.runUntil(near); a.runUntil("now(9)");
    for (let i = 0; i < 9; i++) b.step();
    expect(seen(a)).toEqual(seen(b));
    expect(a.pending).toEqual(b.pending);
  });
  it("tells running out of things to do from finding an answer: a stalled estimate isn't a root", () => {
    const stalled = newton.replace("x := (x + of / x) / 2  self <- step()", "x := x");
    expect(Floor.start(stalled).runUntil(near)).toMatchObject({ ended: "idle", tick: 1, answer: { rows: [] } });
    // time can still pass, if the host wants it to
    expect(Floor.start(stalled).runUntil("now(5)", { idleTicks: true })).toMatchObject({ ended: "match", tick: 5 });
    expect(Floor.start(stalled).runUntil(near, { idleTicks: true, maxTicks: 7 })).toMatchObject({ ended: "limit", tick: 7 });
  });
  it("says when the program can't go on", () => {
    const rt = Floor.start("rule r(x) if now(t), x = 1 / (t - 2)\nat 5 { emit late() }");
    expect(rt.runUntil("now(4)")).toMatchObject({ ended: "stopped", tick: 2 });
  });
  it("never sees a rejected tick's changes", () => {
    const rt = Floor.start('relation a(x)\nnever "no" if a(1)\nat 1 { insert a(1) }\nat 2 { insert a(2) }');
    expect(rt.runUntil("a(x)")).toMatchObject({ ended: "match", tick: 2, answer: { rows: [[2]] } });
  });
});

describe("the iterated dilemma", () => {
  const src = readFileSync(new URL("../examples/12-dilemma.floor", import.meta.url), "utf8");
  const moves = (rt: Runtime, t: number) => show(rt.query("Player.move(who, m)", t).rows);

  it("repeats its moves every two ticks, though the world never repeats", () => {
    const rt = Floor.run(src);
    const at = [1, 2, 3, 4, 5].map((t) => moves(rt, t));
    expect(at[0]).not.toBe(at[1]);
    expect([at[2], at[3], at[4]]).toEqual([at[0], at[1], at[0]]);
    expect(new Set([1, 2, 3, 4, 5].map((t) => show(rt.query("Player.score(who, n)", t).rows))).size).toBe(5);
  });
  it("can wait for moves that stay the same: a rule with `prev` says so", () => {
    const rule = "\nrule settled() if now(t), t > 1, forall Player.move(p, m) { prev Player.move(p, m) }";
    // these two never settle before the rounds run out: only then do the moves stay
    const rt = Floor.start(src + rule);
    expect(rt.runUntil("settled()").tick).toBeGreaterThan(5);
    // two that start by cooperating have settled at once
    expect(Floor.start(src.replace('Player("D")', 'Player("C")') + rule).runUntil("settled()")).toMatchObject({ ended: "match", tick: 2 });
  });
  it("explains a query about a past that the program doesn't keep", () => {
    expect(() => Floor.start(src).runUntil("prev Player.move(p, m)")).toThrow("Nothing in the program reads prev Player.move(...), so it isn't kept. Read it in a rule, and query that");
  });
  it("a shared deadline includes what every player did in that tick, whenever it started", () => {
    const late = src.replace("  @bob <- play(@alice, rounds)\n", "").replace("watch ", "at 4 { @bob <- play(@alice, 6) }\nwatch ");
    const rt = Floor.start(late);
    expect(rt.runUntil("now(7)")).toMatchObject({ ended: "match", tick: 7 });
    expect(rt.pending.length).toBeGreaterThan(0);
    const whole = Floor.run(late);
    expect(rt.query("Player.score(who, n)").rows).toEqual(whole.query("Player.score(who, n)", 7).rows);
    rt.run();
    expect(seen(rt)).toEqual(seen(whole));
  });
});

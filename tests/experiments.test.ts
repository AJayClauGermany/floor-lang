import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, Floor, Ref, show } from "../src/lang/index.ts";
import { group, oneAtATime, play, vary, type Input } from "../experiments/vary.ts";
import { tallies, WAYS } from "../experiments/tally.ts";

// Host experiments from docs/purpose.md, written up in docs/experiments.md.

const text = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("varying one input of a repeated game", () => {
  const prog = compile(text("experiments/match.floor"));
  type Match = { alice: string; bob: string; opening: string; other: string; rounds: number };
  const alice = new Ref("alice"), bob = new Ref("bob");
  const inputs = (m: Match): Input[] => [
    { to: "@alice", message: "begin", args: [m.alice, m.opening] }, { to: "@bob", message: "begin", args: [m.bob, m.other] },
    { after: 1, to: "@alice", message: "play", args: [bob, m.rounds] }, { after: 1, to: "@bob", message: "play", args: [alice, m.rounds] },
  ];
  const base: Match = { alice: "copy", bob: "copy", opening: "C", other: "C", rounds: 6 };
  const ask = { until: "unprovoked(who, round)", maxTicks: 30, read: { scores: "Player.score(who, points)" } };
  const runs = vary(prog, oneAtATime(base, { bob: ["sly", "defect", "grudge"], opening: ["D"], other: ["D"] }), inputs, ask);
  const of = (change: Partial<Match>) => runs.find((r) => Object.entries({ ...base, ...change }).every(([k, v]) => r.key[k as keyof Match] === v))!;

  it("finds who defects first, and says of the others only that nothing was left to happen", () => {
    expect(runs).toHaveLength(6);
    const first = (r: (typeof runs)[number]) => [r.ended, ...r.answer.map((a) => a.map(show).join(" "))];
    expect(first(of({}))).toEqual(["idle"]);
    expect(first(of({ bob: "grudge" }))).toEqual(["idle"]);
    expect(first(of({ bob: "sly" }))).toEqual(["match", "@bob 3"]); // not before round 3
    expect(first(of({ bob: "defect" }))).toEqual(["match", "@bob 2"]); // it opened with C
    expect(first(of({ other: "D" }))).toEqual(["match", "@bob 1"]);
    expect(first(of({ opening: "D" }))).toEqual(["match", "@alice 1"]);
  });
  it("tells a budget from an ending", () => {
    const [short] = vary(prog, [{ ...base, bob: "sly" }], inputs, { ...ask, maxTicks: 3 });
    expect([short.ended, short.answer]).toEqual(["limit", []]);
    expect(short.tick).toBe(3);
  });
  it("replays a run from its inputs", () => {
    const failing = of({ bob: "sly" });
    const [a, b] = [play(prog, failing.inputs, ask), play(prog, failing.inputs, ask)];
    expect(a.end).toEqual({ ended: failing.ended, tick: failing.tick, answer: failing.answer, read: failing.read });
    expect(b.rt.history.map((h) => [h.tick, h.messages.length, [...h.changes.keys()]])).toEqual(a.rt.history.map((h) => [h.tick, h.messages.length, [...h.changes.keys()]]));
  });
  it("groups runs without losing what the group hides: the same scores, another first defector", () => {
    const whole = vary(prog, [{ ...base, opening: "D" }, { ...base, other: "D" }], inputs, { until: "Player.score(_, 99)", maxTicks: 30, read: { scores: "Player.score(who, points)", first: "unprovoked(who, round)" } });
    const by = (k: string) => group(whole, (o) => o.read[k].map((r) => r.map(show).join(" ")).sort().join(", "));
    expect([...by("scores")].map(([k, g]) => [k, g.runs])).toEqual([["@alice 15, @bob 15", 2]]);
    expect([...by("first").keys()]).toEqual(["@alice 1", "@bob 1"]);
  });
  it("keeps equal actions apart, by round", () => {
    const { rt } = play(prog, inputs(base), { until: "false", maxTicks: 30 });
    expect(rt.query('Player.turn(@alice, @bob, r, "C", "C")').rows).toHaveLength(6);
  });
});

describe("three ways to count ballots", () => {
  it.each([0, 1, 7, 60, 301])("agree with a direct tally of %i, ties and equal ballots included, and after one more", (n) => {
    for (const seed of [1, 2, 3]) {
      const got = tallies(n, seed);
      for (const w of WAYS) expect([w, got[w]]).toEqual([w, got.direct]);
    }
  });
});

/** The program in docs/experiments.md that has this in it. */
const block = (has: string) => {
  const found = [...text("docs/experiments.md").matchAll(/```floor(?: more)?\n([^]*?)```/g)].map((m) => m[1]).filter((b) => b.includes(has));
  expect(found).toHaveLength(1);
  return found[0];
};

describe("a world as a row", () => {
  it("agrees with the story, replayed with each input left out", () => {
    const story = text("examples/05-story.floor");
    const input: Record<string, string> = {
      "nothing": "", "Dov to the harbour": '  @dov <- go("harbour")\n', "Ana to the lighthouse": '  @ana <- go("lighthouse")\n', "Cara to the lighthouse": '  @cara <- go("lighthouse")\n',
      "Cara sees": '  @cara <- witness("the lamp was put out on purpose")\n', "Ben comes to help": '  @ben <- go("lighthouse")\n', "Ben to the harbour": '  @ben <- go("harbour")\n', "Cara dies": "  @cara <- die()\n",
    };
    const model = Floor.run(block("learns(w, c)"));
    expect(model.query("world(w)").rows).toHaveLength(Object.keys(input).length);
    for (const [left, line] of Object.entries(input)) {
      expect(story.split(line).length).toBe(line ? 2 : story.length);
      const rt = Floor.run(story.replace(line, "") + "\nrule ever(name) if once knows(c, _), Character.name(c, name)\n");
      const learns = model.query(`learns(${JSON.stringify(left)}, c)`).rows.flat().sort();
      expect([left, learns]).toEqual([left, rt.query("ever(name)").rows.flat().sort()]);
    }
  });
});

describe("a scene to be found", () => {
  it("is the same by replaying the story with each candidate", () => {
    const story = text("examples/05-story.floor"), scene = '  @ben <- go("lighthouse")\n';
    const model = Floor.run(block("learns(w, c)") + block("rule choice("));
    const works: string[][] = [];
    for (const who of ["Ana", "Ben", "Cara", "Dov"]) for (const to of ["village", "harbour", "lighthouse"]) {
      const rt = Floor.run(story.replace(scene, `  @${who.toLowerCase()} <- go("${to}")\n`) + "\nrule ever(name) if once knows(c, _), Character.name(c, name)\n");
      if (rt.query('ever("Dov")').rows.length) works.push([who, to]);
    }
    expect(model.query('choice(w), learns(w, "Dov")').rows.flat()).toEqual(works.sort((a, b) => (a.join() < b.join() ? -1 : 1)));
    expect(works).toHaveLength(5);
  });
});

describe("a report that arrives late", () => {
  const src = block("sighting(about");
  const near = (x: number, y: number) => (x === y ? 2 : Math.abs(x - y) === 1 ? 1 : 0);
  const at = [0, 1, 2, 3, 4];
  const drift = (x: number, y: number) => near(x, y) / at.reduce((s, o) => s + near(x, o), 0);
  /** Every path, weighed. */
  const beliefs = (seen: [number, number][]) => {
    const w = [0, 1, 2].map(() => at.map(() => 0));
    for (const a of at) for (const b of at) for (const c of at) {
      const path = [a, b, c];
      const p = 0.2 * drift(a, b) * drift(b, c) * seen.reduce((s, [t, x]) => s * (path[t] === x ? 0.8 : 0.05), 1);
      path.forEach((x, t) => { w[t][x] += p; });
    }
    return w.map((r) => { const z = r.reduce((x, y) => x + y, 0); return r.map((x) => x / z); });
  };
  const start = src.slice(0, src.indexOf("at 1 {"));
  const near2 = (rt: ReturnType<typeof Floor.run>, seen: [number, number][]) => {
    const want = beliefs(seen);
    for (const t of [0, 1, 2]) for (const x of at) expect(Number(rt.query(`boat(${t}, ${x}, p)`).rows[0]?.[0] ?? 0)).toBeCloseTo(want[t][x], 12);
  };

  it("gives the same beliefs in any order, and as a sum over every path", () => {
    const seen: [number, number][] = [[2, 3], [0, 1], [1, 2]];
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      const rt = Floor.start(`${start}\n${order.map((k, i) => `at ${i + 1} { insert sighting(${seen[k].join(", ")}) }`).join("\n")}`);
      near2(rt, []);
      const so: [number, number][] = [];
      for (const k of order) { rt.step(); so.push(seen[k]); near2(rt, so); }
    }
  });
  it("goes back when it is taken back", () => {
    const rt = Floor.start(src);
    for (const seen of [[[2, 3]], [[2, 3], [0, 1]], [[2, 3]]] as [number, number][][]) { rt.step(); near2(rt, seen); }
  });
});

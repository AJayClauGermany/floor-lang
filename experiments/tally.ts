// EXPERIMENTAL. Not part of Floor: nothing in src/ imports it.
//
// Counting ballots kept as one list, as a row for each ballot and candidate, and as a count
// for each order of preference (docs/experiments.md). The answers are compared with a direct
// tally in tests/experiments.test.ts, and measured by experiments/measure.ts.

import { compile, Runtime, type Value } from "../src/lang/index.ts";

export const CANDIDATES = ["A", "B", "C", "D"];
export type Way = "list" | "rows" | "grouped";
export const WAYS: readonly Way[] = ["list", "rows", "grouped"];

const COMMON = `
relation candidate(c: String)
fact candidate("A"), candidate("B"), candidate("C"), candidate("D")
rule winner(c) if firsts(c, n), n = max([m for firsts(_, m)])
`;
export const PROGRAMS: Record<Way, string> = {
  list: `${COMMON}
actor Box() {
  pub state ballots is []
  pub on fill(all) { ballots := all }
  pub on add(order) { ballots := ballots ++ [order] }
}
spawn @box is Box()
rule firsts(c, len([1 for b in all, nth(b, 0) = Some(c)])) if candidate(c), Box.ballots(@box, all)
rule prefer(a, b, len([1 for v in all, i in range(0, 4), nth(v, i) = Some(a), contains(drop(v, i + 1), b)])) if candidate(a), candidate(b), a != b, Box.ballots(@box, all)
`,
  rows: `${COMMON}
actor Box() {
  pub relation rank(ballot, c, place)
  state n is 0
  pub on fill(all) {
    n := len(all)
    for v in range(0, len(all)), Some(order) = nth(all, v), i in range(0, 4), Some(c) = nth(order, i) { insert rank(v, c, i) }
  }
  pub on add(order) {
    n := n + 1
    for i in range(0, 4), Some(c) = nth(order, i) { insert rank(n, c, i) }
  }
}
spawn @box is Box()
rule firsts(c, len([1 for Box.rank(_, v, c, 0)])) if candidate(c)
rule prefer(a, b, len([1 for Box.rank(_, v, a, i), Box.rank(_, v, b, j), i < j])) if candidate(a), candidate(b), a != b
`,
  grouped: `${COMMON}
actor Box() {
  pub relation votes(order key, n)
  pub on fill(all) { for [order, n] in all { insert votes(order, n) } }
  pub on add(order) { insert votes(order, 1 + sum([n for votes(order, n)])) }
}
spawn @box is Box()
rule before(order, a, b) if Box.votes(_, order, _), i in range(0, 4), nth(order, i) = Some(a), b in drop(order, i + 1)
rule firsts(c, sum([n for Box.votes(_, order, n), nth(order, 0) = Some(c)])) if candidate(c)
rule prefer(a, b, sum([n for Box.votes(_, order, n), before(order, a, b)])) if candidate(a), candidate(b), a != b
`,
};

/** Repeatable ballots; three in four voters choose among a few orders, so many are alike. */
export function ballots(n: number, seed: number): string[][] {
  let s = seed;
  const next = (k: number) => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return (s >> 12) % k; };
  const shuffled = () => { const xs = [...CANDIDATES]; for (let i = 3; i > 0; i--) { const j = next(i + 1); [xs[i], xs[j]] = [xs[j], xs[i]]; } return xs; };
  const common = [shuffled(), shuffled(), shuffled()];
  return Array.from({ length: n }, () => (next(4) ? common[next(3)] : shuffled()));
}

/** The host's message with these ballots, in the form each program keeps them. */
export function filling(way: Way, all: string[][]): Value {
  if (way !== "grouped") return all;
  const counts = new Map<string, number>();
  for (const b of all) counts.set(b.join(""), (counts.get(b.join("")) ?? 0) + 1);
  return [...counts].map(([k, n]): Value => [[...k], n]);
}

export const answers = (rt: Runtime) => ["firsts(c, n)", "prefer(a, b, n)", "winner(c)"].map((q) => rt.query(q).rows.map((r) => r.join(" ")).sort());

export function direct(all: string[][]): string[][] {
  const firsts = CANDIDATES.map((c) => ({ c, n: all.filter((b) => b[0] === c).length }));
  const most = Math.max(...firsts.map((f) => f.n));
  const prefer = CANDIDATES.flatMap((a) => CANDIDATES.filter((b) => b !== a).map((b) => `${a} ${b} ${all.filter((v) => v.indexOf(a) < v.indexOf(b)).length}`));
  return [firsts.map((f) => `${f.c} ${f.n}`).sort(), prefer.sort(), firsts.filter((f) => f.n === most).map((f) => f.c).sort()];
}

/** Every way's answers for `n` ballots, and after one more. */
export function tallies(n: number, seed: number): Record<Way | "direct", string[][]> {
  const all = ballots(n, seed), more = ballots(1, seed + 100)[0];
  const run = (way: Way) => {
    const rt = new Runtime(compile(PROGRAMS[way]));
    rt.init();
    rt.send("@box", "fill", [filling(way, all)]);
    rt.step();
    const first = answers(rt);
    rt.send("@box", "add", [more]);
    rt.step();
    const bad = rt.history.flatMap((h) => h.errors);
    if (bad.length) throw new Error(bad[0].message);
    return [...first, ...answers(rt)];
  };
  return { list: run("list"), rows: run("rows"), grouped: run("grouped"), direct: [...direct(all), ...direct([...all, more])] };
}

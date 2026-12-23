import { describe, expect, it } from "vitest";
import { Floor, show } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";
import { Ref } from "../src/lang/semantics/values.ts";

// What happens when a calculation fails while the rules are worked out (roadmap, decision 8):
// the tick is rejected as a whole, so no conclusion is ever drawn from a missing row.

const rows = (rt: ReturnType<typeof Floor.run>, rel: string, tick?: number) => rt.relation(rel, tick).map((t) => t.map(show).join(","));
const messages = (rt: ReturnType<typeof Floor.run>) => rt.history.map((r) => r.errors.map((e) => e.message));

const world = `
relation r(who, x)
actor A() { pub on add(x) { insert r(self, x) }  pub on drop(x) { delete r(self, x) } }
spawn @a is A()
spawn @b is A()
rule q(x, y) if r(_, x), y = 1 / (x - 4)
rule copy(x) if r(_, x)
`;

describe("an error in a rule", () => {
  it("rejects the whole tick, says which row failed, and lets the next tick go on", () => {
    const rt = Floor.run(`${world}
      scene "good" { @a <- add(1) }
      scene "bad" { @a <- add(4), @b <- add(5) }
      scene "good again" { @a <- add(2) }`);
    expect(rt.history.map((r) => r.rejected)).toEqual([false, false, true, false]);
    expect(messages(rt)[2]).toEqual(["Division by zero, where x = 4 (tick rolled back)"]);
    expect(rows(rt, "copy")).toEqual(["1", "2"]);
    expect(rt.stopped).toBeUndefined();
  });

  it("on the initial state stops the program, rather than leaving relations empty", () => {
    const rt = Floor.run(`${world}
      fact r(@a, 4)
      rule safe() if not q(_, _)
      when safe() { emit print("safe") }
      scene "later" { @a <- add(2) }`);
    expect(rt.history).toHaveLength(1);
    expect(rt.history[0]).toMatchObject({ rejected: true, effects: [], reactions: [] });
    expect(rt.stopped).toBe("The program can't start: Division by zero, where x = 4");
    expect(rt.idle).toBe(true);
    expect(() => rt.step()).toThrow("can't start");
    expect(() => rt.send("@a", "add", [1])).toThrow("can't start");
  });

  it("fails every test of a program that can't start", () => {
    const [t] = Floor.test(`fact r(4)\nrule q(1 / (x - 4)) if r(x)\ntest "none" { expect not q(_) }`);
    expect(t.passed).toBe(false);
    expect(t.expects[0].detail).toMatch(/can't start: Division by zero, where x = 4/);
  });

  it("caused by time alone stops the program at that tick, keeping its last state", () => {
    const rt = Floor.run(`rule left(1 / (3 - t)) if now(t)\nat 5 { }`);
    expect(rt.tick).toBe(3);
    expect(rt.stopped).toBe("The program stopped at tick 3: Division by zero, where t = 3");
    expect(rt.history[3].rejected).toBe(true);
    expect(rows(rt, "left", 2)).toEqual(["1"]);
  });

  it("counts only if the query's other conditions hold, in any order", () => {
    const facts = "fact r(-4), r(4), ok(-4)\n";
    for (const body of [
      "r(x), x != 4, 1 / (x - 4) < 0", "r(x), 1 / (x - 4) < 0, x != 4", "r(x), y = 1 / (x - 4), y < 0, x < 4",
      "1 / (x - 4) < 0, r(x), ok(x)", "r(x), 1 / (x - 4) < 0, x in [-4, 0]", "r(x), y = 1 / (x - 4), z = y + 1, not r(z), ok(x)",
    ]) {
      const rt = Floor.run(`${facts}rule q(x) if ${body}`);
      expect(messages(rt), body).toEqual([[]]);
      expect(rows(rt, "q"), body).toEqual(["-4"]);
    }
    // what depends on the failed value can't be checked, so it doesn't excuse the failure
    expect(Floor.run(`${facts}rule q(x) if r(x), y = 1 / (x - 4), y > 100`).stopped).toMatch(/x = 4/);
  });
});

describe("an error in a check, reaction or watch", () => {
  const src = (level: string) => `
    relation r(who, x)
    actor A() { pub on add(x) { insert r(self, x) } }
    spawn @a is A()
    ${level} "too negative" if r(_, x), 1 / (x - 4) < -0.9
    scene "both" { @a <- add(3), @a <- add(4) }
    scene "fine" { @a <- add(9) }`;
  it("rejects the tick if the check is `never`: it can't say that nothing is wrong", () => {
    const rt = Floor.run(src("never"));
    expect(rt.history.map((r) => r.rejected)).toEqual([false, true, false]);
    expect(messages(rt)[1]).toEqual(["Division by zero, where x = 4 (tick rolled back)"]);
    expect(rows(rt, "r")).toEqual(["@a,9"]);
  });
  it("is only reported if the check is `warn`", () => {
    const rt = Floor.run(src("warn"));
    expect(rt.history.map((r) => r.rejected)).toEqual([false, false, false]);
    expect(rows(rt, "r")).toHaveLength(3);
  });
});

it("incremental evaluation fails on exactly the ticks where evaluation from scratch does", () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const conds = ["a(x)", "b(x)", "c(x, y)", "x != 2", "y < 3", "1 / (x - 2) < 1", "z = 1 / (x - y)", "not a(y)", "x % y = 0"];
  let failed = 0, fine = 0;
  for (let i = 0; i < 60; i++) {
    const body = ["c(x, y)", ...Array.from({ length: 3 }, () => conds[rnd(conds.length)])].filter((c, j, all) => all.indexOf(c) === j);
    for (let j = body.length - 1; j > 0; j--) { const k = rnd(j + 1); [body[j], body[k]] = [body[k], body[j]]; }
    const steps = Array.from({ length: 5 }, () => {
      const rel = ["a", "b", "c"][rnd(3)];
      return `at_ { @s <- ${rnd(3) ? "add" : "drop"}_${rel}(${rnd(4)}${rel === "c" ? `, ${rnd(4)}` : ""}) }`;
    }).map((s, t) => s.replace("at_", `at ${t + 1}`));
    const rt = Floor.run(`
      relation ra(s, x)
      relation rb(s, x)
      relation rc(s, x, y)
      actor S() {
        pub on add_a(x) { insert ra(self, x) }  pub on drop_a(x) { delete ra(self, x) }
        pub on add_b(x) { insert rb(self, x) }  pub on drop_b(x) { delete rb(self, x) }
        pub on add_c(x, y) { insert rc(self, x, y) }  pub on drop_c(x, y) { delete rc(self, x, y) }
      }
      spawn @s is S()
      fact ra(@s, 1), rb(@s, 3), rc(@s, 1, 3), rc(@s, 3, 1)
      rule a(x) if ra(_, x)
      rule b(x) if rb(_, x)
      rule c(x, y) if rc(_, x, y)
      rule out(x, y) if ${body.join(", ")}
      ${steps.join("\n")}`);
    for (const [t, rec] of rt.history.entries()) {
      if (rec.rejected) {
        failed++;
        // the facts this tick would have had
        const base = new Map(rt.history[t - 1].base);
        const [{ name, args }] = rec.messages;
        const [op, rel] = name.split("_");
        const set = base.get(`r${rel}`)!.clone();
        set[op === "add" ? "add" : "delete"]([new Ref("s"), ...args]);
        base.set(`r${rel}`, set);
        expect(() => evaluate(rt.prog, base, null, new Map()), body.join(", ")).toThrow("Division by zero");
        continue;
      }
      fine++;
      const scratch = evaluate(rt.prog, rec.base, null, new Map()); // must not throw
      expect(rec.derived.get("out")!.sorted(), body.join(", ")).toEqual(scratch.derived.get("out")!.sorted());
    }
  }
  expect(failed).toBeGreaterThan(5);
  expect(fine).toBeGreaterThan(100);
});

it("a watch that fails says so, and keeps its last answer", () => {
  const rt = Floor.run(`fact n(2), n(4)\nwatch n(x), 8 / x > 1\nat 1 { insert n(0) }\nat 2 { delete n(0) insert n(1) }`);
  expect(rt.history.map((r) => r.errors.map((e) => `${e.from}: ${e.message}`))).toEqual([[], ["watch #1: Division by zero, where x = 0"], []]);
  expect(rt.history.map((r) => r.rejected)).toEqual([false, false, false]);
  expect([0, 1, 2].map((t) => rt.watchRows(rt.prog.watches[0], t).rows.flat())).toEqual([[2, 4], [2, 4], [1, 2, 4]]);
});

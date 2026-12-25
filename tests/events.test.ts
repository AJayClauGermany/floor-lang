// What a runtime offers, and what went on in a tick: `effects`, `received` and `emitted`.
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, formatWhy, PRESETS, preset, show, Syntax } from "../src/lang/index.ts";
import { compileProgram } from "../src/lang/semantics/checker.ts";

const problems = (f: () => unknown): string => {
  try { f(); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => `${x.loc?.line ?? 0}: ${x.message}`).join("\n"); throw e; }
  return "";
};

const STORY = `
actor Character(name) {
  pub relation knows(secret)
  pub relation dead()
  pub on learn(secret, teller) { insert knows(secret)  emit print("{name} learns {secret}") }
  pub on die() { insert dead() }
  pub on wait() { }
  on think(x) { }
}
spawn @ann is Character("Ann")
spawn @ben is Character("Ben")
`;
const TOLD = `${STORY}
at "Ann tells" { @ben <- learn("map", @ann), @ben <- wait(), @ben <- wait() }
at "Ben dies" { @ben <- die() }
`;

describe("the effects a runtime offers", () => {
  const SRC = `actor Room(limit: Number) {
  pub on reading(c: Number) if c > limit { emit heater("off", 0) }
  pub on reading(c: Number) { emit heater("on", limit - c)  emit print("{c}") }
}
spawn @hall is Room(20)`;

  it("are its handlers, by name", () => {
    const seen: string[] = [];
    const rt = Floor.start(SRC, { effects: { heater: (a) => seen.push(a.map(show).join()), print: (a) => seen.push(a.map(show).join()) } });
    rt.send("@hall", "reading", [18]);
    rt.step();
    expect(seen).toEqual(['"on",2', '"18"']);
    expect(problems(() => Floor.start(SRC, { effects: { print: () => {} } }))).toBe("2: This runtime has no effect 'heater'. It has print\n3: This runtime has no effect 'heater'. It has print");
    expect(problems(() => Floor.start(SRC.replace('heater("on"', 'heatr("on"'), { effects: { print: () => {}, heater: () => {} } }))).toBe("3: This runtime has no effect 'heatr'. Did you mean heater?");
    // the program was compiled without knowing for what
    expect(() => new (rt.constructor as typeof import("../src/lang/index.ts").Runtime)(compile(SRC), { effects: { print: () => {} } })).toThrow(/no effect 'heater'/);
    // one that takes whatever comes says nothing
    expect(Floor.start(SRC, { onEffect: () => {}, effects: { print: () => {} } }).tick).toBe(0);
  });

  it("say what they are given", () => {
    expect(problems(() => compile(SRC, { effects: ["print(text)", "heater(power: String, by: Number)"] }))).toBe("");
    expect(problems(() => compile(SRC, { effects: ["print(text)", "heater(power)"] }))).toMatch(/^2: heater\(power\) takes 1 argument but got 2/);
    expect(problems(() => compile(SRC, { effects: ["print", "heater(power: Number, by: Number)"] }))).toMatch(/^2: Argument 'power' of heater is declared Number, but "off" is String/);
    expect(problems(() => compile(SRC, { effects: ["print", "heater(1)"] }))).toMatch(/doesn't name an effect/);
  });

  it("are print for a tool, and what a comment names", () => {
    expect(problems(() => compile(`emit_ = 1`.replace("emit_ = 1", 'when now(1) { emit prnt("x") }'), { effects: "listed" }))).toBe("1: This runtime has no effect 'prnt'. Did you mean print?");
    expect(problems(() => compile(SRC, { effects: "listed" }))).toMatch(/It has print. If the program is for a runtime that does, name it in a comment at the top, runtime: effects heater/);
    const fm = `// A greenhouse.\n// runtime: effects heater(power, by)\n\n// runtime: effects notify(text)\n`;
    expect(problems(() => compile(fm + SRC, { effects: "listed" }))).toBe("");
    expect(problems(() => compile(fm + SRC.replace("heater", "haeter"), { effects: "listed" }))).toMatch(/no effect 'haeter'. Did you mean heater/);
    // a runtime's word goes first: what a file would like doesn't make it so
    expect(problems(() => compile(fm + SRC, { effects: ["print"] }))).toMatch(/no effect 'heater'. It has print/);
    expect(problems(() => compile("// runtime: effects notify(text)\n" + SRC))).toMatch(/no effect 'heater'. It has print and notify/);
    // one that can't be read is a warning, and comes with the errors it leads to
    expect(problems(() => compile("// runtime: effects heater(1)\n" + SRC, { effects: "listed" }))).toMatch(/^1: 'heater\(1\)' doesn't name an effect.*\n3: This runtime has no effect 'heater'/);
  });

  it("are all there is for input too", () => {
    const rt = Floor.start(SRC, { effects: { print: () => {}, heater: () => {} } });
    expect(() => rt.perform('emit pront("x")')).toThrow(/no effect 'pront'. Did you mean print/);
  });
});

describe("received and emitted", () => {
  it("hold for one tick, for tests", () => {
    const tests = `test "told" {
  expect received(@ben, learn("map", _)) at "Ann tells"
  expect received(@ben, learn("map", @ann)) at t, t <= 2
  expect received(@ben, wait()) at "Ann tells"
  expect not received(@ben, learn(_, _))
  expect not received(@ann, _) at "Ann tells"
  expect eventually emitted(print(_))
  expect emitted(print("Ben learns map")) at "Ann tells"
  expect always not emitted(print("Ann learns map"))
  expect forall received(who, learn(s, _)) at t { Character.knows(who, s) at u, u >= t }
  expect forall Character.dead(who) at t { received(who, die()) at u, u <= t }
}`;
    const [r] = Floor.test(TOLD + tests);
    expect(r.expects.filter((e) => !e.passed)).toEqual([]);
    expect(r.expects.length).toBe(10);
    expect(r.expects[2].src).toBe('expect received(@ben, wait()) at "Ann tells"');
  });

  it("are rows to a rule, a check and a reaction", () => {
    const rt = Floor.run(`${TOLD}
rule heard(who, secret) if received(who, learn(secret, _))
relation log(who, what)
never "{a} acted while dead" if received(a, m), prev Character.dead(a)
when received(a, learn(s, teller)) { emit print("{teller} told {a} of {s}") }
at "Too late" { @ben <- learn("key", @ann), @ann <- learn("key", @ben) }`);
    expect(rt.history.map((h) => [...(h.derived.get("heard")?.rows.values() ?? [])].map((r) => r.map(show).join()))).toEqual([[], ['@ben,"map"'], [], [], [], [], []].slice(0, rt.history.length));
    const told = rt.history.findIndex((h) => h.effects.some((e) => e.args[0] === "@ann told @ben of map"));
    expect(told).toBeGreaterThan(0);
    // the tick with a message to a dead actor is rolled back, and nothing was received in it
    const bad = rt.history.findIndex((h) => h.rejected);
    expect(rt.history[bad].violations[0].message).toBe("@ben acted while dead");
    expect(rt.query("received(a, m)", bad).rows).toEqual([]);
  });

  it("answer questions from outside", () => {
    const rt = Floor.run(TOLD);
    const t = rt.history.findIndex((h) => h.messages.length > 1);
    expect(rt.query("received(who, what)", t).rows.map((r) => r.map(show).join(" ")).sort()).toEqual(['@ben learn("map", @ann)', "@ben wait()"]);
    expect(rt.query('received(@ben, learn(what, _))', t).rows.map((r) => r.map(show))).toEqual([['"map"']]);
    expect(rt.query("emitted(e)", t).rows.map((r) => show(r[0]))).toEqual(['print("Ben learns map")']);
    const die = rt.history.findIndex((h) => h.messages.some((m) => m.name === "die"));
    expect(rt.why("received(@ben, die())", die).map((w) => formatWhy(w))).toEqual(["received(@ben, die())  — a message handled this tick"]);
  });

  it("know the messages and the effects there are", () => {
    const bad = (q: string, more = "") => problems(() => compile(`${TOLD}${more}\ntest "t" { expect ${q} }`));
    expect(bad(`received(@ben, lern(_, _))`)).toMatch(/No actor handles a message 'lern'. Did you mean learn\?/);
    expect(bad(`received(@ben, learn(_))`)).toMatch(/learn has 2 arguments, but here it has 1/);
    expect(bad(`emitted(prnt(_))`)).toMatch(/Nothing in this program emits 'prnt'. Did you mean print\?/);
    expect(bad(`received(@ben, "learn")`)).toMatch(/received is asked about a message, written as it is sent/);
    expect(bad(`Character.dead(_)`, `\nrule said(x) if emitted(print(x))`)).toMatch(/only tests and questions from outside can read emitted/);
    expect(bad(`Character.dead(_)`, `\nfact received("tea", 1)`)).toBe(""); // a relation of the program's own
  });

  it("are the program's own, if it has something by that name", () => {
    const rt = Floor.run(`relation received(order, day)\nfact received("tea", 3)\nrule late(o) if received(o, d), d > 2`);
    expect(rt.query("received(o, d)").rows).toEqual([["tea", 3]]);
    expect(rt.query("late(o)").rows).toEqual([["tea"]]);
  });

  it("keep no rows for a program that doesn't ask", () => {
    const rt = Floor.run(TOLD);
    expect(rt.history.every((h) => !h.changes.has("received"))).toBe(true);
  });

  it("read the same in every notation", () => {
    const src = `${TOLD}\nrule heard(who, s) if received(who, learn(s, _))\ntest "t" { expect received(@ben, learn("map", _)) at "Ann tells"  expect eventually emitted(print("Ben learns map")) }`;
    const prog = new Syntax().parse(src);
    for (const p of PRESETS) {
      const syntax = new Syntax(preset(p.id)), text = syntax.print(prog);
      expect(problems(() => compileProgram(syntax.parse(text), syntax)), p.id).toBe("");
      expect(Floor.test(text, { syntax }).map((t) => t.passed), `${p.id}\n${text}`).toEqual([true]);
    }
  });
});

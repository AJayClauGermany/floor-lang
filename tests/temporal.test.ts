import { describe, expect, it } from "vitest";
import { CompileErrors, DEFAULT_SYNTAX, Floor, PRESETS, Syntax, compile, convert, formatWhy, preset, samePrograms, show, type Runtime } from "../src/lang/index.ts";

// The past-time operator `once q` (semantics/temporal.ts), compiled to a hidden relation over
// `prev`, and what older versions called `historically` and `since`: two rules over `prev`
// (syntax/older.ts makes them for a file that has the old words).

const rows = (rt: Runtime, q: string, tick?: number) => rt.query(q, tick).rows.map((r) => r.map(show).join(",")).sort();
const timeline = (rt: Runtime, q: string) => rt.history.map((r) => rows(rt, q, r.tick).join(" "));
const errors = (src: string) => {
  try { compile(src); return []; } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => x.message); throw e; }
};

// p is set and cleared by `at` blocks, so the timeline is easy to read off.
const world = (ats: string, rules: string) => `
  relation p(x)
  relation r(x)
  ${rules}
  ${ats}
`;

const v3 = (src: string) => `---\nsyntax: 3\n---\n${src}`;

describe("once", () => {
  const src = world(`
    at 1 { insert p(1) }
    at 2 { delete p(1)  insert p(2) }
    at 3 { delete p(2) }
    at 4 { }
  `, `rule seen(x) if once p(x)\nrule fresh(x) if p(x), not once r(x)\nfact r(2)`);
  it("holds from the tick something first holds, for good", () => {
    expect(timeline(Floor.run(src), "seen(x)")).toEqual(["", "1", "1 2", "1 2", "1 2"]);
  });
  it("can be negated", () => {
    expect(timeline(Floor.run(src), "fresh(x)")).toEqual(["", "1", "", "", ""]);
  });
  it("includes the current tick, unlike prev", () => {
    const rt = Floor.run(world(`at 1 { insert p(1) }`, `rule seen(x) if once p(x)\nrule before(x) if prev p(x)`));
    expect(rows(rt, "seen(x)", 1)).toEqual(["1"]);
    expect(rows(rt, "before(x)", 1)).toEqual([]);
  });
  it("works on actor state and kinds", () => {
    const rt = Floor.run(`
      actor A() { pub state n = 0  pub on inc() { n := n + 1 } }
      spawn @a = A()
      rule had(v) if once A.n(@a, v)
      rule was_actor(x) if once A(x)
      at 1 { @a <- inc() }
      at 2 { @a <- inc() }
    `);
    expect(rows(rt, "had(v)")).toEqual(["0", "1", "2"]);
    expect(rows(rt, "was_actor(x)")).toEqual(["@a"]);
  });
});

describe("historically", () => {
  it("holds while something has held at every tick so far", () => {
    const ats = `
      at 1 { insert p(2) }
      at 2 { delete p(1) }
      at 3 { insert p(1) }`;
    for (const src of [
      v3(world(ats, `fact p(1)\nrule steady(x) if historically p(x)`)),
      world(ats, `fact p(1)\nrule steady(x) if p(x), now(0)\nrule steady(x) if p(x), prev steady(x)`),
    ]) {
      // p(2) didn't hold at tick 0, and p(1) stopped at tick 2: neither comes back
      expect(timeline(Floor.run(src), "steady(x)")).toEqual(["1", "1", "", ""]);
    }
  });
});

describe("since", () => {
  const src = (rules: string) => world(`
    at 1 { insert r(1)  insert p(1) }
    at 2 { delete r(1) }
    at 3 { }
    at 4 { delete p(1) }
    at 5 { insert p(1) }
    at 6 { insert r(1) }
  `, rules);
  it("starts when the right side holds, and lasts while the left side does", () => {
    // r(1) at 1; p(1) at 2 and 3 keeps it; p(1) missing at 4 ends it; p(1) back at 5
    // doesn't restart it; r(1) at 6 does
    for (const s of [v3(src(`rule kept(x) if p(x) since r(x)`)), src(`rule kept(x) if r(x)\nrule kept(x) if p(x), prev kept(x)`)]) {
      expect(timeline(Floor.run(s), "kept(x)")).toEqual(["", "1", "1", "1", "", "", "1"]);
    }
  });
  it("holds when the right side holds now, whatever the left side does", () => {
    const rt = Floor.run(v3(world(`at 1 { insert r(1) }`, `rule kept(x) if p(x) since r(x)`)));
    expect(rows(rt, "kept(x)", 1)).toEqual(["1"]);
  });
  it("keeps the right side's variables", () => {
    const rt = Floor.run(`${v3("")}
      actor A() {
        pub relation arrived(c, t)
        pub relation home(c)
        pub on arrive(c) { insert arrived(c, now)  insert home(c) }
        pub on settle(c) { delete arrived(c, _) }
        pub on leave(c) { delete home(c) }
      }
      spawn @a = A()
      rule home_since(c, t) if A.home(_, c) since A.arrived(_, c, t)
      at 1 { @a <- arrive("ana") }
      at 2 { @a <- settle("ana") }
      at 4 { @a <- leave("ana") }
    `);
    expect(timeline(rt, "home_since(c, t)")).toEqual(["", "\"ana\",1", "\"ana\",1", "\"ana\",1", ""]);
  });
});

describe("compiling", () => {
  it("adds hidden relations computed by ordinary rules, incrementally", () => {
    const rt = Floor.run(world(`at 1 { insert p(1) }  at 2 { insert p(2) }`, `rule seen(x) if once p(x)`));
    const stat = rt.history[2].stats.find((s) => s.rels.includes("%once.p"))!;
    expect(stat.mode).toBe("incremental");
  });
  it("shares one hidden relation between uses", () => {
    const prog = compile(world("", `rule a(x) if once p(x)\nrule b(x) if once p(x), x > 1\nshow once p(x)`));
    expect([...prog.rels.keys()].filter((r) => r.startsWith("%once."))).toEqual(["%once.p"]);
  });
  it("keeps the program as written", () => {
    const src = world("", `rule a(x) if once p(x), not once r(x)\nrule b(x) if p(x), prev r(x)`);
    const prog = compile(src);
    expect(samePrograms(prog.source, DEFAULT_SYNTAX.parse(src))).toBe(true);
    expect(prog.effects.rows.map((r) => r.label)).toEqual(["rule a", "rule b"]);
  });
  it("reports what can't be compiled", () => {
    expect(errors(`fn f(x) = x\nrule r(x) if once f(x)`)).toEqual(["'once' reads a relation, but 'f' is a function"]);
    expect(errors(v3(`fact p(1)\nrule r(x, y) if p(y) since p(x)`))[0]).toMatch(/r must name every variable q does.*'y'/);
    expect(errors(v3(`fact p(1)\nrule r(x) if p(x) since p(x + 1)`))[0]).toMatch(/not expressions/);
    expect(errors(`fact p(1)\nrule r(x) if once prev p(x)`)[0]).toMatch(/'once' must be followed by a relation/);
    expect(errors(`rule r(x) if once nothing(x)`)[0]).toMatch(/nothing/);
  });
  it("leaves the words free as names elsewhere", () => {
    const src = `fn once(x) = x + 1\nfact since(1)\nrule historically(y) if since(x), y = once(x)`;
    for (const s of [src, v3(src)]) expect(rows(Floor.run(s), "historically(y)")).toEqual(["2"]);
  });
});

describe("explaining and querying", () => {
  const src = world(`
    at 1 { insert p(1) }
    at 2 { delete p(1) }
    at 3 { }
  `, `rule seen(x) if once p(x)\nfact r(1)`);
  it("why walks back to the tick it started", () => {
    const rt = Floor.run(src);
    const text = formatWhy(rt.why("seen(1)")[0]);
    expect(text).toMatch(/once p\(1\)/);
    expect(text).toMatch(/inserted at tick 1/);
    expect(text).not.toMatch(/%once/);
  });
  it("why not names the operator as written", () => {
    const rt = Floor.run(src);
    expect(JSON.stringify(rt.whyNot("seen(5)"))).toMatch(/once p\(x\)/);
  });
  it("the console reads what the program keeps", () => {
    const rt = Floor.run(src);
    expect(rows(rt, "once p(x)")).toEqual(["1"]);
    expect(() => rt.query("once r(x)")).toThrow(/doesn't keep 'once r'/);
    const old = Floor.run(v3(src));
    expect(() => old.query("p(x) since r(x)")).toThrow(/only be used in the program/);
  });
});

describe("notation", () => {
  const src = world(`at 1 { insert p(1) }`, `rule a(x) if once p(x), not once r(x)\nrule b(x) if p(x), not prev p(x)\nshow not once p(2)`);
  for (const p of PRESETS) {
    it(`reads and prints in ${p.label}`, () => {
      const syntax = new Syntax(preset(p.id));
      const text = convert(src, DEFAULT_SYNTAX, syntax);
      expect(text).toContain(p.options.lisp ? "(once (p x))" : ` ${syntax.options.words.once} `);
      expect(samePrograms(syntax.parse(text), DEFAULT_SYNTAX.parse(src))).toBe(true);
      expect(timeline(Floor.run(text, { syntax }), syntax.printQuery(DEFAULT_SYNTAX.parseQuery("a(x)")))).toEqual(timeline(Floor.run(src), "a(x)"));
    });
  }
});

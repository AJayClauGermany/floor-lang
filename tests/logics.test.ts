import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, runTests, show, type Runtime } from "../src/lang/index.ts";

// Other logics, written in Floor: which ones it can express, and exactly where it breaks
// down. docs/logics.md walks through each. A test in the second group that starts
// failing means Floor has learned something new: move it to the first, and update the doc.

const rows = (rt: Runtime, q: string) => rt.query(q).rows.map((r) => r.map(show).join(" "));
const undef = (rt: Runtime, rel: string) => rt.undefinedFacts(rel).map((t) => t.map(show).join(" "));
const errors = (rt: Runtime) => rt.history.flatMap((r) => r.errors.map((e) => e.message));
const compileError = (src: string): string => {
  try {
    compile(src);
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message).join("\n");
    throw e;
  }
  throw new Error("expected a compile error");
};

describe("logics Floor expresses", () => {
  it("HiLog: rules over relations, with first-order meaning", () => {
    const rt = Floor.run(`
      fact parent("ann", "bob"), parent("bob", "cy"), road(1, 2), road(2, 3)
      rule closure_of(r, a, b) if r(a, b)
      rule closure_of(r, a, c) if r(a, b), closure_of(r, b, c)
      relation ancestor = closure_of(parent)
      relation reachable = closure_of(road)`);
    expect(rows(rt, "ancestor(a, b)")).toEqual(['"ann" "bob"', '"ann" "cy"', '"bob" "cy"']);
    expect(rows(rt, "reachable(1, b)")).toEqual(["2", "3"]);
    // each use is an ordinary relation, so nothing else in the language had to change
    expect([...rt.prog.generics.instances.keys()]).toEqual(["closure_of[parent]", "closure_of[road]"]);
  });

  it("modal logic: frame properties from the library of relations", () => {
    const rt = Floor.run(`
      fact world("w1"), world("w2"), world("w3")
      fact access("w1", "w2"), access("w1", "w3"), access("w2", "w2")
      rule frame("T: reflexive") if reflexive(access, world)
      rule frame("4: transitive") if transitive(access)
      rule frame("D: serial") if world(_), forall world(w) { access(w, _) }
      show reflexivity_gap(access, world, w)`);
    expect(rows(rt, "frame(k)")).toEqual(['"4: transitive"']);
    expect(rows(rt, "reflexivity_gap(access, world, w)")).toEqual(['"w1"', '"w3"']);
  });

  it("modal logic: necessity and possibility over a Kripke frame", () => {
    const rt = Floor.run(`
      fact world("w1"), world("w2"), world("w3")
      fact access("w1", "w2"), access("w1", "w3"), access("w2", "w2")
      fact holds("w2", "p"), holds("w3", "p"), holds("w3", "q"), prop("p"), prop("q")
      rule box(w, p) if world(w), prop(p), forall access(w, v) { holds(v, p) }
      rule diamond(w, p) if access(w, v), holds(v, p)
      rule box_box(w, p) if world(w), prop(p), forall access(w, v) { box(v, p) }`);
    expect(rows(rt, `box("w1", p)`)).toEqual(['"p"']);
    expect(rows(rt, `diamond("w1", p)`)).toEqual(['"p"', '"q"']);
    // w3 sees no world, so everything is necessary there: the frame is not serial
    expect(rows(rt, `box("w3", p)`)).toEqual(['"p"', '"q"']);
    expect(rows(rt, `box_box("w1", p)`)).toEqual(['"p"']);
  });

  it("deontic logic: obligations, permissions and contrary-to-duty obligations", () => {
    const rt = Floor.run(`
      fact person("ana"), person("ben"), drove("ana"), drove("ben"), drunk("ben")
      rule forbidden(x, "drive") if drunk(x)
      rule permitted(x, a) if person(x), a = "drive", not forbidden(x, a)
      rule violated(x, a) if drove(x), a = "drive", forbidden(x, a)
      rule obliged(x, "pay a fine") if violated(x, _)
      warn "{x} broke the rule to {a}" if violated(x, a)`);
    expect(rows(rt, `permitted(x, _)`)).toEqual(['"ana"']);
    expect(rows(rt, `obliged(x, o)`)).toEqual(['"ben" "pay a fine"']);
    expect(rt.history[0].violations.map((v) => v.message)).toEqual(["ben broke the rule to drive"]);
  });

  it("default (defeasible) reasoning, when the exceptions are stratified", () => {
    const rt = Floor.run(`
      fact sparrow("tweety"), penguin("pingu")
      rule bird(x) if sparrow(x) or penguin(x)
      rule abnormal(x) if penguin(x)
      rule flies(x) if bird(x), not abnormal(x)`);
    expect(rows(rt, `flies(x)`)).toEqual(['"tweety"']);
  });

  it("fuzzy logic: min for 'and', and max over chains with a lattice column", () => {
    const rt = Floor.run(`
      fact tall("ana", 0.8), strong("ana", 0.6)
      rule athletic(x, min(t, s)) if tall(x, t), strong(x, s)
      fact link("a", "b", 0.9), link("b", "c", 0.5), link("a", "c", 0.4)
      relation trust(x, y, d: max)
      rule trust(x, y, d) if link(x, y, d)
      rule trust(x, z, min(d, e)) if trust(x, y, d), link(y, z, e)`);
    expect(rows(rt, `athletic(x, d)`)).toEqual(['"ana" 0.6']);
    expect(rows(rt, `trust("a", y, d)`)).toEqual(['"b" 0.9', '"c" 0.5']);
  });

  it("probability: the most probable path (max-product), and noisy-or without recursion", () => {
    const rt = Floor.run(`
      fact edge("a", "b", 0.5), edge("b", "c", 0.5), edge("a", "c", 0.2), start("a")
      relation best(x, p: max)
      rule best(x, 1) if start(x)
      rule best(y, p * q) if best(x, p), edge(x, y, q)
      fact cause("burglary", "alarm", 0.9), cause("quake", "alarm", 0.3)
      fact happened("burglary", 0.1), happened("quake", 0.2)
      fn noisy_or(ps) = 1 - ps.fold(1, (acc, p) => acc * (1 - p))
      rule chance(e, noisy_or([ph * pc for happened(c, ph), cause(c, e, pc)])) if cause(_, e, _)`);
    expect(rows(rt, `best("c", p)`)).toEqual(["0.25"]);
    expect(rows(rt, `chance(e, p)`)).toEqual(['"alarm" 0.1446']);
  });

  it("Belnap's four-valued logic: told true, told false, both, neither", () => {
    const rt = Floor.run(`
      type V = T | F | Both | Neither
      fact said_true("p"), said_false("p"), said_true("q"), said_false("r"), atom("s")
      rule value(x, Both) if said_true(x), said_false(x)
      rule value(x, T) if said_true(x), not said_false(x)
      rule value(x, F) if said_false(x), not said_true(x)
      rule value(x, Neither) if atom(x), not said_true(x), not said_false(x)`);
    expect(rows(rt, `value(x, v)`)).toEqual(['"p" Both', '"q" T', '"r" F', '"s" Neither']);
  });

  it("epistemic logic: nested knowledge as values, to a bounded depth", () => {
    const rt = Floor.run(`
      type Prop = Fact(name) | Knows(who, what)
      fn depth(p) = match p { Fact(_) => 0, Knows(_, q) => 1 + depth(q) }
      fact agent("a"), agent("b"), sees("a", "b"), sees("b", "a"), told("a", Fact("gold"))
      rule knows(a, p) if told(a, p)
      rule knows(b, Knows(a, p)) if knows(a, p), sees(b, a), depth(p) < 2
      rule everyone_knows(p) if knows(_, p), forall agent(x) { knows(x, p) }`);
    expect(rows(rt, `knows("b", p)`)).toEqual(['Knows("a", Fact("gold"))']);
    expect(rows(rt, `knows("a", p)`)).toEqual(['Fact("gold")', 'Knows("b", Knows("a", Fact("gold")))']);
    expect(rows(rt, `everyone_knows(p)`)).toEqual([]);
  });

  it("the event calculus: fluents that start, hold and stop over ticks", () => {
    const rt = Floor.run(`
      actor Lamp() { pub state lit = false  pub on switch() { lit := not lit } }
      spawn @lamp = Lamp()
      rule started(t) if Lamp.lit(@lamp, true), not prev Lamp.lit(@lamp, true), now(t)
      rule lit_since(t) if started(t)
      rule lit_since(t) if prev lit_since(t), Lamp.lit(@lamp, true)
      at 2 { @lamp <- switch() }
      at 5 { @lamp <- switch() }`);
    expect(rows(rt, `lit_since(t)`)).toEqual([]);
    expect(rt.query(`lit_since(t)`, 4).rows.map((r) => r.map(show).join(" "))).toEqual(["2"]);
  });

  it("future-time temporal logic, over a run, in tests: always, eventually, response and precedence", () => {
    const res = Floor.test(`
      actor Door() {
        pub state open = false
        pub on knock() { open := true  self <- close() }
        pub on close() { open := false }
      }
      spawn @door = Door()
      relation knocked(t)
      at 2 { insert knocked(2)  @door <- knock() }
      at 5 { insert knocked(5)  @door <- knock() }
      test "door" {
        expect always Door(@door)
        expect eventually Door.open(@door, true)
        expect forall knocked(t) at t { Door.open(@door, true) at t }
        expect forall knocked(t) at t { Door.open(@door, false) at t + 1 }
        expect forall Door.open(@door, true) at t { knocked(_) at u, u <= t }
        expect always not Door.open(@door, true)
      }`);
    expect(res[0].expects.map((e) => e.passed)).toEqual([true, true, true, true, true, false]);
    expect(res[0].expects[5].detail).toMatch(/holds at tick 2/);
  });

  it("equality reasoning: equivalence classes and their representatives", () => {
    const rt = Floor.run(`
      fact same("a", "b"), same("b", "c"), same("d", "e")
      rule eq(x, y) if same(x, y) or same(y, x)
      rule eq(x, z) if eq(x, y), eq(y, z)
      rule rep(x, r) if eq(x, _), r = min([y for eq(x, y)])`);
    expect(rows(rt, `rep(x, r)`)).toEqual(['"a" "a"', '"b" "a"', '"c" "a"', '"d" "d"', '"e" "d"']);
  });

  it("counting quantifiers, and abduction over a fixed set of hypotheses", () => {
    const rt = Floor.run(`
      fact friend("a", "b"), friend("a", "c"), friend("a", "d"), knows("b", "s"), knows("c", "s"), secret("s")
      rule most_know(a, s) if friend(a, _), secret(s), 2 * len([f for friend(a, f), knows(f, s)]) > len([f for friend(a, f)])
      fact explains("rain", "wet grass"), explains("sprinkler", "wet grass"), explains("rain", "wet road")
      fact observed("wet grass"), observed("wet road")
      rule explanation(h) if explains(h, _), forall observed(o) { explains(h, o) }`);
    expect(rows(rt, `most_know(a, s)`)).toEqual(['"a" "s"']);
    expect(rows(rt, `explanation(h)`)).toEqual(['"rain"']);
  });

  it("constraint problems over finite domains, by generate and test", () => {
    const rt = Floor.run(`
      rule col(c) if c in range(0, 5)
      fn ok(a, b, gap) = a != b and abs(a - b) != gap
      rule queens(a, b, c, d, e) if col(a), col(b), col(c), col(d), col(e),
        ok(a, b, 1), ok(a, c, 2), ok(a, d, 3), ok(a, e, 4), ok(b, c, 1), ok(b, d, 2), ok(b, e, 3),
        ok(c, d, 1), ok(c, e, 2), ok(d, e, 1)
      rule solutions(n) if n = len([[a, b, c, d, e] for queens(a, b, c, d, e)])`);
    expect(rows(rt, `solutions(n)`)).toEqual(["10"]);
  });

  describe("three-valued logic: negation through recursion, under the well-founded semantics", () => {
    it("game positions: won, lost, or drawn (undefined)", () => {
      const rt = Floor.run(`
        fact move("a", "b"), move("b", "a"), move("b", "c"), move("d", "e"), move("e", "d")
        rule win(x) if move(x, y), not win(y)`);
      expect(rows(rt, `win(x)`)).toEqual(['"b"']);
      expect(undef(rt, "win")).toEqual(['"d"', '"e"']);
      expect(rt.whyNot(`win("d")`).undef).toHaveLength(1);
    });

    it("the Nixon diamond: two defaults that defeat each other", () => {
      const rt = Floor.run(`
        fact quaker("nixon"), republican("nixon")
        rule pacifist(x) if quaker(x), not hawk(x)
        rule hawk(x) if republican(x), not pacifist(x)
        rule decided(x) if pacifist(x) or hawk(x)
        rule undecided(x) if quaker(x), not pacifist(x), not hawk(x)`);
      expect(rows(rt, `pacifist(x)`)).toEqual([]);
      expect(undef(rt, "pacifist")).toEqual(['"nixon"']);
      expect(undef(rt, "hawk")).toEqual(['"nixon"']);
      // what reads an undefined fact is undefined too, in both directions
      expect(undef(rt, "decided")).toEqual(['"nixon"']);
      expect(undef(rt, "undecided")).toEqual(['"nixon"']);
    });

    it("abstract argumentation: the grounded extension", () => {
      const rt = Floor.run(`
        fact arg("a"), arg("b"), arg("c"), arg("d"), arg("e"), arg("f")
        fact attacks("a", "b"), attacks("b", "c"), attacks("d", "d"), attacks("e", "f"), attacks("f", "e")
        rule defeated(x) if attacks(y, x), accepted(y)
        rule contested(x) if attacks(y, x), not defeated(y)
        rule accepted(x) if arg(x), not contested(x)`);
      expect(rows(rt, `accepted(x)`)).toEqual(['"a"', '"c"']);
      expect(rows(rt, `defeated(x)`)).toEqual(['"b"']);
      expect(undef(rt, "accepted")).toEqual(['"d"', '"e"', '"f"']);
    });

    it("checks and reactions read undefined as not holding", () => {
      const rt = Floor.run(`
        fact quaker("nixon"), republican("nixon")
        rule pacifist(x) if quaker(x), not hawk(x)
        rule hawk(x) if republican(x), not pacifist(x)
        warn "{x} is a pacifist" if pacifist(x)
        warn "{x} is not a pacifist" if quaker(x), not pacifist(x)
        show pacifist(x)`);
      expect(rt.history[0].violations).toEqual([]);
      expect(rt.watchRows(rt.prog.watches[0]).undef?.map((r) => r.map(show).join(" "))).toEqual(['"nixon"']);
    });

    it("queries read `not` of undefined as rules do, and say what is undefined", () => {
      const src = `
        rule p() if not p()
        rule either() if p() or not p()
        fact q(1)
        test "rule" { expect either() }
        test "in full" { expect p() or not p() }
        test "after another" { expect q(x), not p() }`;
      const rt = Floor.run(src);
      expect(rows(rt, "q(x), not p()")).toEqual([]);
      expect(rows(rt, "p() or not p()")).toEqual([]);
      const results = runTests(compile(src));
      expect(results.map((t) => t.passed)).toEqual([false, false, false]);
      expect(results[2].expects[0].detail).toBe("it doesn't hold at tick 0: not p() — p() is undefined");
    });

    it("updates as facts change, and stays as it was where it is stratified", () => {
      const rt = Floor.run(`
        relation move(a, b)
        fact move("a", "b"), move("b", "a")
        rule win(x) if move(x, y), not win(y)
        at 1 { insert move("b", "c") }
        at 2 { delete move("b", "c") }`);
      expect(rt.query(`win(x)`, 0).rows).toEqual([]);
      expect(rt.undefinedFacts("win", 0).map((t) => show(t[0]))).toEqual(['"a"', '"b"']);
      expect(rt.query(`win(x)`, 1).rows.map((r) => show(r[0]))).toEqual(['"b"']);
      expect(rt.undefinedFacts("win", 1)).toEqual([]);
      expect(rt.undefinedFacts("win", 2).map((t) => show(t[0]))).toEqual(['"a"', '"b"']);
    });
  });

  it("Prolog-style relations through functions: append in every direction", () => {
    const rt = Floor.run(`fn append(xs, ys) = xs ++ ys`);
    expect(rows(rt, `append(xs, ys, [1, 2])`)).toEqual(["[] [1, 2]", "[1] [2]", "[1, 2] []"]);
    expect(rows(rt, `append([1], ys, [1, 2, 3])`)).toEqual(["[2, 3]"]);
    expect(rows(rt, `append(xs, [3], [1, 2, 3])`)).toEqual(["[1, 2]"]);
  });
});

describe("where Floor breaks down", () => {
  it("stable models and choice: a colouring has no well-founded answer, only undefined ones", () => {
    // Answer set programming would give the six colourings as separate models.
    const rt = Floor.run(`
      fact node(1), node(2), node(3), edge(1, 2), edge(2, 3), edge(1, 3)
      fact colour("r"), colour("g"), colour("b")
      rule colour_of(n, c) if node(n), colour(c), not other(n, c)
      rule other(n, c) if colour_of(n, d), colour(c), c != d`);
    expect(rows(rt, `colour_of(n, c)`)).toEqual([]);
    expect(undef(rt, "colour_of")).toHaveLength(9);
  });

  it("forall through a cycle needs a relation of its own", () => {
    expect(compileError(`
      fact arg("a"), attacks("a", "a")
      rule defeated(x) if attacks(y, x), accepted(y)
      rule accepted(x) if arg(x), forall attacks(y, x) { defeated(y) }`)).toMatch(/inside 'forall' or 'not \(...\)'.*relation of its own/);
  });

  it("probability through recursion: aggregates other than min and max can't recurse", () => {
    expect(compileError(`
      fact edge("a", "b", 0.5), edge("b", "a", 0.5), start("a")
      rule reach(x, 1) if start(x)
      rule reach(y, p) if edge(_, y, _), p = 1 - [1 - q * r for reach(x, q), edge(x, y, r)].fold(1, (a, b) => a * b)`)).toMatch(/inside an aggregate.*no stable answer/);
  });

  it("function symbols: an infinite Herbrand universe is cut off with an error", () => {
    const rt = Floor.run(`
      type Nat = Z | S(n)
      fact zero(Z)
      rule nat(n) if zero(n)
      rule nat(S(n)) if nat(n)`);
    expect(errors(rt).join("\n")).toMatch(/nested more than 500 deep.*S\(n\) from n/);
  });

  it("infinite domains: a variable must be bound by a finite relation or list", () => {
    expect(compileError(`rule between(x) if x > 3, x < 6`)).toMatch(/Unknown name 'x'|never bound/);
  });

  it("Prolog-style relations: a rule's head doesn't run backwards (a function's body does)", () => {
    const rt = Floor.run(`
      fact list([1]), list([2])
      rule append(xs, ys, xs ++ ys) if list(xs), list(ys)`);
    // a rule lists rows: append(xs, ys, [1, 2]) can't invent xs and ys
    expect(rows(rt, `append(xs, ys, [1, 2])`)).toEqual(["[1] [2]"]);
    expect(rows(rt, `append(xs, ys, [1, 2, 3])`)).toEqual([]);
  });

  it("not in the syntax: disjunctive and existential heads, generic rules, hypotheticals", () => {
    expect(compileError(`fact person("ana")\nrule man(x) or woman(x) if person(x)`)).toMatch(/Expected 'if'/);
    expect(compileError(`fact person("ana")\nrule mother(m, x), person(m) if person(x)`)).toMatch(/Expected 'if'/);
    expect(compileError(`rule closure(r)(a, b) if r(a, b)`)).toMatch(/Expected 'if'/);
    expect(compileError(`fact e("a", "b")\nrule could(x) if (e("b", x) => e("a", "b"))`)).toMatch(/There is no '=>' here/);
  });

  it("facts and rules can't share a relation", () => {
    expect(compileError(`fact bird("tweety")\nrule bird(x) if penguin(x)\nfact penguin("pingu")`)).toMatch(/computed by rules/);
  });
});

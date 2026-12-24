import { describe, expect, it } from "vitest";
import { compile, CompileErrors, Floor, show } from "../src/lang/index.ts";

// Names and constructors that nothing defines are found before the program runs, wherever
// they are (semantics/names.ts), and nothing that is defined is mistaken for one.

const errors = (src: string): string[] => {
  try { compile(src); return []; } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => `${x.loc?.line}: ${x.message.split(".")[0]}`);
    throw e;
  }
};

describe("a name that nothing defines", () => {
  it("is found in every part of a function", () => {
    expect(errors(`
fn plain(x) is y
fn called(x) is nosuch(x)
fn passed(xs) is xs.map(nofn)
fn in_lambda(xs) is xs.map(x => x + a)
fn in_text(x) is "{x} {b}"
fn in_arm(x) is match x { Some(n) if n > c => n  _ => d }
fn in_let(x) is let z is e in z + f
fn in_record(x) is {a: x, b: g}.a
fn after(x) is (match x { Some(n) => n  None => 0 }) + n
fn clause(0) is 1
fn clause(n) if n > h is n * i`)).toEqual([
      "2: Unknown name 'y'", "3: Unknown function or relation 'nosuch'", "4: Unknown name 'nofn'", "5: Unknown name 'a'", "6: Unknown name 'b'",
      "7: Unknown name 'c'", "7: Unknown name 'd'", "8: Unknown name 'e'", "8: Unknown name 'f'", "9: Unknown name 'g'", "10: Unknown name 'n'",
      "12: Unknown name 'h'", "12: Unknown name 'i'",
    ]);
  });

  it("is found in queries inside other code, a rule's too", () => {
    expect(errors(`
relation p(x)
fn f(xs) is [x + a for x in xs]
fn g(xs) is [x for x in xs, x > b]
fn h() ! reads is len([x for p(x), [y for y in [1], y > c] != []])
rule r(n) if n = len([x for p(x), x > d])
rule s(len([x + e for p(x)])) if p(_)`)).toEqual([
      "3: Unknown name 'a'", "4: Unknown name 'b'", "5: Unknown name 'c'", "6: Unknown name 'd'", "7: Unknown name 'e'",
    ]);
  });

  it("is found in what actors, reactions and scenes do", () => {
    expect(errors(`
actor A(size) {
  state n = size + a
  pub relation p(x)
  pub on go(k) {
    n := n + k + b
    insert p(c)
    let v = 1
    if v > d { self <- go(v) } else { emit print("{e}") }
    for i in range(0, k) { emit print(i + f) }
    match k { 1 => { emit print(g) }  other => { emit print(other) } }
  }
}
spawn @a is A(1)
when A.p(_, x) { emit print(x, h) }
at 1 { @a <- go(i) }`)).toEqual([
      "3: Unknown name 'a'", "6: Unknown name 'b'", "7: Unknown name 'c'", "9: Unknown name 'd'", "9: Unknown name 'e'",
      "10: Unknown name 'f'", "11: Unknown name 'g'", "15: Unknown name 'h'", "16: Unknown name 'i'",
    ]);
  });

  it("says when it is a relation, or something to import", () => {
    expect(errors(`relation p(x)\nfn f() ! reads is p`)).toEqual(["2: 'p' is a relation; query it like p(", ]);
    expect(errors(`fn f(x) is roll(6, x)`)).toEqual(["1: Unknown function or relation 'roll'"]);
  });
});

describe("a constructor that nothing defines, or with other fields", () => {
  it("is found where a value is made", () => {
    expect(errors(`
type Shape is Circle(r) | Dot
fn f() is Sqare(1)
fn g() is Circle(1, 2)
rule q(Dott) if A.p(_, _)
rule r(Circle) if A.p(_, _)
actor A() { pub relation p(x)  pub on go() { insert p(Dot(1)) } }`)).toEqual([
      "3: Unknown constructor 'Sqare'", "4: Circle takes 1 argument but got 2", "5: Unknown constructor 'Dott'", "6: Circle takes 1 argument but got 0", "7: Dot takes 0 arguments but got 1",
    ]);
  });
});

describe("a name that something does define", () => {
  it("isn't mistaken for one that nothing does", () => {
    const rt = Floor.run(`
fact A.p(@a, 3), A.p(@a, 4)
fn square(x) is x * x
fn roots(n) is [x for square(x) = n]
fn pairs(xs) is [[a, b] for [a, b] in zip(xs, xs), a = b]
fn both(xs) ! reads is [x for x in xs, A.p(_, x), not A.p(_, _)] ++ [x for A.p(_, x), square(x, y), y > 9]
fn later(xs) is [n for n = m + 1, m in xs]
actor A(size) {
  pub state n = 0
  pub relation p(x)
  pub on go(k) {
    let b = spawn A(size)
    let [x, ...rest] = [k, 2]
    b <- set(x)
    sender <- set(len(rest))
    for square(r) = 9 { insert p(r) }
  }
  pub on set(v) if v > 0 { n := v }
  pub on set(_) { }
}
spawn @a is A(1)
at 1 { let who = @a  who <- go(5) }
rule t(n) if n = sum([a * k for A.p(_, a), k in [1, 2]])
when A.p(_, x), y = x + 1 { emit seen([z for z in [x, y], z > x]) }
show roots(16)
show pairs([1, 2])
show later([1])`);
    expect(rt.history.flatMap((r) => r.errors)).toEqual([]);
    expect(rt.shows.map((s) => s.text)).toEqual(["[-4, 4]", "[[1, 1], [2, 2]]", "[2]"]);
    expect(rt.relation("A.p").map((r) => show(r[1]))).toEqual(["-3", "3", "4"]);
  });
});

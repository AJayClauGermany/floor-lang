import { describe, expect, it } from "vitest";
import { columnTypes, compile, CompileErrors, Floor, formatWhyNot, PRESETS, samePrograms, show, Syntax, DEFAULT_SYNTAX } from "../src/lang/index.ts";
import { evaluate } from "../src/lang/semantics/engine.ts";

// Optional annotations, key columns, upsert and keyed lookup.

const errors = (src: string): string[] => {
  try {
    compile(src);
    return [];
  } catch (e) {
    if (e instanceof CompileErrors) return e.errors.map((x) => x.message);
    throw e;
  }
};
const rows = (rt: ReturnType<typeof Floor.run>, rel: string, tick?: number) => rt.relation(rel, tick).map((t) => t.map(show).join(", "));

const annotated = `
type Shape = Circle(r: Number) | Rect(w: Number, h: Number) | Dot
fn area(s: Shape): Number = match s { Circle(r) => 3 * r * r, Rect(w, h) => w * h, Dot => 0 }
fn label(n: Number, unit: String | Number): String = "{n} {unit}"
fn total(xs: [Number], p: {x: Number, y: Number}): Number = sum(xs) + p.x
relation price(item: String key, cost: Number)
relation tags(item key, tag: [String])
fact price("apple", 2), price("pear", 3)
rule line(item, cost) if Cart.in_cart(_, item, q), price(item, p), cost = q * p
rule priced(item, c) if Cart.in_cart(_, item, _), c = price[item].getOr(0)
interface Shop { add(item: String, qty: Number) }
actor Cart(owner: String) : Shop {
  state count: Number = 0
  pub state last: Option(String) = None
  pub relation in_cart(item: String key, qty: Number)
  pub on add(item, qty) {
    insert in_cart(item, in_cart[item].getOr(0) + qty)
    count := count + 1
    last := Some(item)
  }
}
spawn @c = Cart("ann")
at 1 { @c <- add("apple", 2) }
at 2 { @c <- add("apple", 1) }
at 3 { @c <- add("pear", 1) }
`;

describe("annotations in every syntax", () => {
  const core = DEFAULT_SYNTAX.parse(annotated);
  for (const p of PRESETS) {
    it(`${p.id}: prints and parses back to the same program`, () => {
      const syn = new Syntax(p.options);
      const text = syn.print(core);
      expect(samePrograms(core, syn.parse(text))).toBe(true);
      expect(text).toContain(p.options.lisp ? "[item: String cost: Number] (key item)" : `(item: String ${p.options.words.key}, cost: Number)`);
      expect(text).toContain(p.options.lisp ? "unit: (| String Number)] : String" : "unit: String | Number): String");
      expect(text).toContain(p.options.lisp ? "xs: [Number] p: {x: Number y: Number}" : "xs: [Number], p: {x: Number, y: Number}");
      expect(text).toContain(p.options.lisp ? "(lookup in_cart item)" : "in_cart[item]");
    });
  }

  it("treats 'key' as a word only after a column", () => {
    const rt = Floor.run(`relation r(key key, val)\nfact r("a", 1)\nrule s(key) if r(key, _)`);
    expect(rows(rt, "s")).toEqual([`"a"`]);
  });

  it("shows declared types as column types", () => {
    const prog = compile(annotated);
    expect(columnTypes(prog, "Cart.in_cart")).toEqual(["Cart", "String", "Number"]);
    expect(columnTypes(prog, "tags")[1]).toBe("[String]");
    expect(columnTypes(prog, "Cart.last")[1]).toBe("Option(String)");
  });
});

describe("annotations are checked strictly", () => {
  it("checks results, arguments, columns, fields and state", () => {
    expect(errors(`fn f(x: Number): String = x + 1`)).toEqual(["The result of f is declared String, but this is Number"]);
    expect(errors(`fn f(x: Number) = x * 2\nfn g() = f("a")`)).toEqual([`Argument 'x' of f is declared Number, but "a" is String`]);
    expect(errors(`relation r(a: String, b: Number)\nfact r("x", "y")`)).toEqual([`Column 'b' of r is declared Number, but "y" is String`]);
    expect(errors(`record P(x: Number)\nfn f() = P("a")`)).toEqual([`Field 'x' of P is declared Number, but "a" is String`]);
    expect(errors(`actor A { state c: Number = 0\n pub on go() { c := "x" } }`)).toEqual([`A.c is declared Number, but "x" is String`]);
    expect(errors(`actor A(n: Number) { }\nspawn @a = A("x")`)).toEqual([`A.n is declared Number, but "x" is String`]);
    expect(errors(`actor A { pub on go(n: Number) { } }\nspawn @a = A()\nat 1 { @a <- go("x") }`)).toEqual([
      `Argument 'n' of A.go is declared Number, but "x" is String`,
    ]);
    expect(errors(`fn f(x: Number | String): String = "{x}"\nfn g() = f(true)`)).toEqual([
      "Argument 'x' of f is declared Number | String, but true is Bool",
    ]);
    expect(errors(`fn f(p: {x: Number}): Number = p.x\nfn g() = f({x: "a"})`)).toEqual([
      `Argument 'p' of f is declared {x: Number}, but {x: "a"} could be {x: String}`,
    ]);
  });

  it("doesn't let 'could be anything' in, and blames the parameter it came from", () => {
    expect(errors(`actor A { pub relation r(a: String, b: Number)  pub on go(n) { insert r("x", n) } }`)).toEqual([
      "Column 'b' of A.r is declared Number, but the message argument 'n' could be anything: annotate it, like n: Number",
    ]);
    expect(errors(`actor A { pub relation r(a: String, b: Number)  pub on go(n: Number) { insert r("x", n) } }`)).toEqual([]);
    expect(errors(`fn f(x): Number = x`)).toEqual([
      "The result of f is declared Number, but the argument 'x' could be anything: annotate it, like x: Number",
    ]);
  });

  it("uses an interface's parameter types for handlers that leave them out", () => {
    expect(errors(`interface I { go(n: Number) }
actor A : I { pub relation r(b: Number)  pub on go(n) { insert r(n) } }`)).toEqual([]);
    expect(errors(`interface I { go(n: Number) }\nactor A : I { pub on go(n: String) { } }`)).toEqual(["A.go says n is String, but I says Number"]);
  });

  it("knows which types exist", () => {
    expect(errors(`fn f(x: Nmber) = x`)[0]).toMatch(/^Unknown type 'Nmber'\. Types are Number, String/);
    expect(errors(`fn f(x: Option) = x`)).toEqual(["Option needs 1 type argument, like Option(Number)"]);
    expect(errors(`fn f(x: Number(String)) = x`)).toEqual(["'Number' takes no type arguments"]);
    expect(errors(`type Number = N | M`)).toEqual(["'Number' is a built-in type; give your type another name"]);
  });

  it("leaves unannotated code gradual", () => {
    expect(errors(`actor A { pub relation r(a, b)  pub on go(n) { insert r("x", n) } }
fn f(x) = x`)).toEqual([]);
    expect(compile(annotated).warnings).toEqual([]);
  });
});

describe("keys", () => {
  it("rejects keys that can't work", () => {
    expect(errors(`relation r(a key, b key)`)).toEqual([
      "Every column of 'r' is a key, so a key says nothing. Leave at least one column out of the key.",
    ]);
    expect(errors(`relation r(a, a)`)).toEqual(["Relation 'r' has two columns called 'a'"]);
    expect(errors(`relation r(a key, b)\nfact r(1, 2), r(1, 3)`)).toEqual([
      "'r' has one row per a, but this fact repeats the key of the fact on line 2",
    ]);
    // the same row twice is one row
    expect(errors(`relation r(a key, b)\nfact r(1, 2)\nfact r(1, 2)`)).toEqual([]);
  });

  it("replaces the row with the same key on insert", () => {
    const rt = Floor.run(annotated);
    expect(rows(rt, "Cart.in_cart")).toEqual([`@c, "apple", 3`, `@c, "pear", 1`]);
    expect(rows(rt, "line")).toEqual([`"apple", 6`, `"pear", 3`]);
    expect(rt.history[2].changes.get("Cart.in_cart")).toMatchObject({ added: [[{ id: "c" }, "apple", 3]], removed: [[{ id: "c" }, "apple", 2]] });
    const w = rt.whyNot(`Cart.in_cart(@c, "apple", 2)`);
    expect(w.removed).toMatchObject({ kind: "replaced", tick: 2, with: [{ id: "c" }, "apple", 3], by: { from: "@c" } });
    expect(formatWhyNot(w)).toBe(`Cart.in_cart(@c, "apple", 2) is not there: Cart.in_cart(@c, "apple", 3) replaced it at tick 2, inserted by @c`);
  });

  it("the last insert of a key in a tick wins; a delete still deletes", () => {
    const rt = Floor.run(`
      actor A { pub relation r(k key, v)  pub on go() { insert r(1, "a")  insert r(1, "b")  insert r(2, "c") } pub on drop() { delete r(1, _) } }
      spawn @a = A()
      at 1 { @a <- go() }
      at 2 { @a <- drop() }
    `);
    expect(rows(rt, "A.r", 1)).toEqual([`@a, 1, "b"`, `@a, 2, "c"`]);
    expect(rows(rt, "A.r")).toEqual([`@a, 2, "c"`]);
  });

  it("looks rows up by key", () => {
    const rt = Floor.run(`
      relation stock(shop key, item key, qty, price)
      fact stock("a", "pen", 3, 1.5), stock("b", "pen", 0, 2)
      relation want(shop, item)
      fact want("a", "pen"), want("a", "ink"), want("b", "pen")
      rule have(s, i, n) if want(s, i), n = match stock[s, i] { Some(r) => r.qty, None => -1 }
    `);
    expect(rows(rt, "have")).toEqual([`"a", "ink", -1`, `"a", "pen", 3`, `"b", "pen", 0`]);
    const one = Floor.run(`relation p(k key, v)\nfact p(1, "x")\nrule s(a, b) if a = p[1], b = p[2]`);
    expect(rows(one, "s")).toEqual([`Some("x"), None`]);
  });

  it("explains what's wrong with a lookup", () => {
    expect(errors(`relation r(a, b)\nrule s(x) if r(x, _), r[x] = Some(_)`)).toEqual([
      "'r' has no key columns, so it can't be looked up with r[…]. Mark its key columns with 'key', like r(a key, …)",
    ]);
    expect(errors(`relation r(a key, b key, c)\nrule s(x) if r(x, _, _), y = r[x]`)).toEqual(["'r' is keyed by a and b, so r[…] needs 2 values"]);
    expect(errors(`fn xs() = 1\nrule s(x) if x = xs[0]`)).toEqual([
      "'xs' computes a result from 0 inputs, but this lookup supplies 1",
    ]);
    expect(errors(`relation r(a: String key, b)\nrule s(y) if r("a", _), y = r[1]`)).toEqual(["Column 'a' of r holds strings, never numbers"]);
  });

  it("rejects a tick that gives a keyed derived relation two rows for one key", () => {
    const rt = Floor.run(`
      relation best(name key, pts)
      fact A.score(@a, "a", 1), A.score(@a, "b", 2)
      rule best(n, p) if A.score(_, n, p)
      actor A { pub relation score(name: String, pts: Number)  pub on go() { insert score("a", 5) } }
      spawn @a = A()
      at 1 { @a <- go() }
    `);
    const t1 = rt.history[1];
    expect(t1.rejected).toBe(true);
    expect(t1.violations.map((v) => v.message)).toEqual([`'best' has one row per name, but name = "a" has 2: best("a", 5), best("a", 1)`]);
    expect(rows(rt, "best")).toEqual([`"a", 1`, `"b", 2`]);
  });

  it("rejects every tick that leaves a key with two rows as it was at the start", () => {
    const rt = Floor.run(`
      relation other(x)
      relation boss(who key, name)
      rule boss(w, n) if says(w, n)
      fact says("a", "x"), says("a", "y")
      at 1 { insert other(1) }
      at 2 { delete says("a", "y") }
      at 3 { insert other(3) }
      at 4 { insert says("a", "z") }
      at 5 { insert other(5) }
    `);
    expect(rt.history.map((r) => r.rejected)).toEqual([false, true, false, false, true, false]);
    expect(rt.history.map((r) => r.violations.length)).toEqual([1, 1, 0, 0, 1, 0]);
    expect(rows(rt, "other")).toEqual(["3", "5"]);
  });

  it("keeps incremental evaluation exact with lookups in rules", () => {
    const rt = Floor.run(annotated);
    for (const rec of rt.history) {
      const scratch = evaluate(rt.prog, rec.base, null, new Map());
      for (const [rel, set] of scratch.derived) {
        expect(rec.derived.get(rel)!.sorted().map((t) => t.map(show).join(",")), `tick ${rec.tick} ${rel}`).toEqual(set.sorted().map((t) => t.map(show).join(",")));
      }
    }
  });

  it("plans a fully keyed atom before other atoms", () => {
    const prog = compile(`
      relation big(a, b)
      relation p(k key, v)
      relation want(k)
      rule s(k, v, b) if want(k), big(b, _), p(k, v)
    `);
    const rule = prog.rules.find((r) => r.head.rel === "s")!;
    expect(rule.plan.steps.map((s) => (s.k === "atom" ? s.rel : s.k))).toEqual(["want", "p", "big"]);
  });
});

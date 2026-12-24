// Second names for types: `type Load(T) is Result(T, LoadFault)` (semantics/type-names.ts).
import { describe, expect, it } from "vitest";
import { compile, CompileErrors, convert, DEFAULT_SYNTAX, Floor, PRESETS, samePrograms, show, Syntax } from "../src/lang/index.ts";
import { FloorDocument } from "../src/lsp/document.ts";
import { Project } from "../src/lsp/project.ts";

type Files = Record<string, string>;
const from = (files: Files) => ({ file: "main.floor", read: (p: string) => files[p] ?? null });
const problems = (src: string, files: Files = {}): string[] => {
  try { compile(src, from(files)); } catch (e) { if (e instanceof CompileErrors) return e.errors.map((x) => `${x.loc?.line}: ${x.message}`); throw e; }
  return [];
};
const shows = (src: string, files: Files = {}) => Floor.run(src, from(files)).shows.map((s) => s.text);

const LOAD = `type LoadFault is Missing(name: String) | Broken(line: Number)
type Load(T) is Result(T, LoadFault)
`;

describe("a second name for a type", () => {
  it("means the type, with what it is given", () => {
    const src = `${LOAD}fn size(name: String): Load(Number) is if name = "" then Error(Missing(name)) else Ok(len(name))
fn twice(r: Result(Number, LoadFault)): Load(Number) is r.map(n => n * 2)
show twice(size("abc"))
show twice(size(""))`;
    expect(shows(src)).toEqual(["Ok(6)", 'Error(Missing(""))']);
    expect(problems(`${LOAD}fn f(): Load(Number) is Ok("a")`)).toEqual(['3: The result of f is declared Result(Number, LoadFault), but this is Result(String, Nothing)']);
  });

  it.each([
    ["a list", "type X is [String]", '["a"]', "[1]"],
    ["a list of two", "type X is [String, Number]", '["a", 1]', '["a", "b"]'],
    ["a record's shape", "type X is {x: Number}", "{x: 1}", '{x: "a"}'],
    ["one of several", "type X is (Number | [Number])", "[1]", '"a"'],
    ["a built-in type", "type X is Number", "1", '"a"'],
    ["another second name", "type Row is [Number]\ntype X is [Row]", "[[1]]", "[1]"],
    ["one that is declared further down", "type X is Row\ntype Row is [Number]", "[1]", '"a"'],
    ["one given types", "type Grid(T) is [[T]]\ntype Both(A, B) is {a: Grid(A), b: B}\ntype X is Both(Number, String)", '{a: [[1]], b: "s"}', '{a: [["s"]], b: "s"}'],
    ["a type that contains it", "type Tree is Leaf | Node(all: Trees)\ntype Trees is [Tree]\ntype X is Trees", "[Node([Leaf])]", "[Node([1])]"],
  ])("can stand for %s", (_, decl, good, bad) => {
    const at = decl.split("\n").length + 2;
    const src = (v: string) => `${decl}\nfn f(x: X) is x\nshow f(${v})`;
    expect(shows(src(good))).toEqual([good]);
    expect(problems(src(bad))).toEqual([expect.stringMatching(new RegExp(`^${at}: `))]);
  });

  it("keeps a parameter apart from a type of the same name", () => {
    const src = (v: string) => `type T is Big | Small\ntype Inner is T\ntype Outer(T) is {a: Inner, b: T}\nfn f(x: Outer(Number)) is x\nshow f(${v})`;
    expect(shows(src("{a: Big, b: 1}"))).toEqual(["{a: Big, b: 1}"]);
    expect(problems(src("{a: 1, b: 1}"))).toHaveLength(1);
  });

  it("works wherever a type is written, and is checked for messages from outside", () => {
    const src = `type Score is Number
type Scores is [Score]
record Best(score: Score)
relation top(who: String key, score: Score)
fact top("Ana", 3)
interface Judge { mark(s: Score) }
actor Desk(limit: Score) : Judge {
  pub state all: Scores is []
  relation seen(s: Score)
  pub on mark(s: Score) { all := [s, ...all], insert seen(s) }
}
spawn @d is Desk(9)
let most: Score is 10`;
    const rt = Floor.start(src);
    rt.step();
    rt.send("@d", "mark", [4]); rt.send("@d", "mark", ["x"]);
    const { messages } = rt.step();
    expect(messages.map((m) => m.status)).toEqual(["handled", "refused"]);
    expect(messages[1].error).toContain("Number");
    expect(show(rt.evalExpr("Desk.all[@d]"))).toBe("Some([4])");
    for (const [a, b] of [["all: Scores is []", 'all: Scores is "x"'], ['fact top("Ana", 3)', 'fact top("Ana", "x")'], ["Desk(9)", 'Desk("x")'], ["is 10", 'is "x"'], ["insert seen(s)", 'insert seen("x")']]) {
      expect(src).toContain(a);
      expect(problems(src.replace(a, b)), b).toHaveLength(1);
    }
  });

  it("matches with every constructor of the type", () => {
    const src = (arms: string) => `${LOAD}fn say(r: Load(Number)) is match r { ${arms} }\nshow say(Ok(1))`;
    expect(compile(src("Ok(n) => n, Error(_) => 0")).warnings).toEqual([]);
    expect(compile(src("Ok(n) => n")).warnings[0].message).toMatch(/doesn't handle Error/);
  });
});

describe("what goes wrong", () => {
  it.each([
    ["itself", "type A is [A]", /^1: 'A' stands for itself\. A type that contains itself needs constructors/],
    ["a circle", "type A is B\ntype B is Option(A)", /^1: 'A' stands for itself/],
    ["an unknown type", "type Event is Storm", /^1: Unknown type 'Storm'\. With one thing after it, 'Event' is another name .* record Storm\(\)/],
    ["an unknown type inside", "type A is [Nmber]", /^1: Unknown type 'Nmber'/],
    ["too few types", `${LOAD}fn f(x: Load) is x`, /^3: Load needs 1 type argument: Load\(T\)$/],
    ["too many types", "type A is [Number]\nfn f(x: A(Number)) is x", /^2: 'A' takes no type arguments$/],
    ["a parameter given types", "type A(T) is [T(Number)]", /^1: T stands for a type here/],
    ["two parameters of one name", "type A(T, T) is [T]", /^1: A has two parameters called T/],
    ["a parameter called Number", "type A(Number) is [Number]", /^1: 'Number' is a built-in type/],
    ["a relation", "type Edge is Relation", /^1: 'Relation' marks a column that takes a relation/],
    ["a built-in name", "type Option is [Number]", /^1: 'Option' is a built-in type/],
    ["a name twice", "type A is [Number]\ntype A is B | C", /^1: 'A' is also the name of another type/],
    ["a name a class has", "actor A() { }\ntype A is [Number]", /^2: 'A' is also the name of an actor class/],
    ["constructors of a type twice", "type A is B | C\ntype A is D | E", /^2: Type 'A' is defined twice/],
    ["types where constructors go", "type A is Number | String", /^1: 'Number' is a type already.* brackets: \(Number \| String\)/],
    ["a class where a constructor goes", "actor Dog() { }\ntype Pet is Cat | Dog", /^2: 'Dog' is a type already/],
    ["a value made with it", `${LOAD}fn f(x) is Load(x)`, /^3: 'Load' is only another name for a type, Result\(Any, LoadFault\), .* constructors$/],
    ["an actor made with it", "actor Shop() { }\ntype Store is Shop\nspawn @s is Store()", /^3: 'Store' is only another name for a type, Shop, so it can't be used as an actor class/],
  ])("says so: %s", (_, src, message) => {
    expect(problems(src)).toEqual([expect.stringMatching(message)]);
  });

  it("says once that a type is unknown, not at each use", () => {
    expect(problems("type A is Nmber\ntype B is [A]\nfn f(x: A, y: B) is x")).toHaveLength(1);
  });

  it.each([
    ["several types, a list first", "type A is [Number] | String", /One of several types is written in brackets/],
    ["several types, a list last", "type A is String | [Number]", /One of several types is written in brackets/],
    ["constructors that take types", "type Box(T) is Full(x: T) | Empty", /Only a second name for a type can have parameters, like type Box\(T\) is Option\(T\)/],
    ["one constructor", "type Pair is Pair(a, b: Number)", /it is a record, 'record Pair\(a, b\)'/],
  ])("says how to write %s", (_, src, message) => {
    expect(() => DEFAULT_SYNTAX.parse(src)).toThrow(message);
  });
});

describe("one constructor", () => {
  it("can still be written, with a bar", () => {
    expect(shows("type Event is | Storm\ntype Fault is\n  | Lost(of: String)\nfn f(e: Event) is e\nshow [f(Storm)]\nshow Lost(\"x\").of")).toEqual(["[Storm]", '"x"']);
    expect(DEFAULT_SYNTAX.print(DEFAULT_SYNTAX.parse("type Event is | Storm"))).toBe("type Event is | Storm\n");
  });
});

describe("notation", () => {
  const SRC = `${LOAD}pub type Names is [String]
type Cell(A, B) is (A | {x: B, y: [B, Number]})
type Event is | Storm
fn f(x: Load(Names), y: Cell(Number, String)): Names is []
show f(Ok(["a"]), 1)
`;
  it.each(PRESETS.map((p) => [p.id, p] as const))("reads what it prints in %s", (_, p) => {
    const syntax = new Syntax(p.options), ast = DEFAULT_SYNTAX.parse(SRC);
    const text = convert(SRC, DEFAULT_SYNTAX, syntax);
    expect(samePrograms(syntax.parse(text), ast), text).toBe(true);
    expect(convert(text, syntax, DEFAULT_SYNTAX)).toBe(SRC);
    expect(Floor.run(text, { syntax }).shows.map((s) => s.text)).toEqual(["[]"]);
  });
});

describe("other files", () => {
  const files = {
    "load.floor": `pub type Fault is Missing(name: String) | Broken
type Hidden is [Number]
pub type Load(T) is Result(T, Fault)
pub type Rows is [Hidden]
pub fn read(n: Number): Load(Number) is if n > 0 then Ok(n) else Error(Missing("n"))`,
  };
  it("can import one, under another name too, and give it types of their own", () => {
    const src = (v: string) => `from "load.floor" use Load as Loaded, Rows, read
type T is A | B
fn f(x: Loaded(T), r: Rows) is x
show f(Ok(${v}), [[1]])
show read(0)`;
    expect(shows(src("A"), files)).toEqual(["Ok(A)", 'Error(Missing("n"))']);
    expect(problems(src("1"), files)).toEqual([expect.stringMatching(/^4: Argument 'x' of f is declared Result\(T, load\/Fault\)/)]);
  });
  it("can't import a private one", () => {
    expect(problems('from "load.floor" use Hidden', files)[0]).toMatch(/Hidden/);
  });
  it("is found and renamed with the rest", () => {
    const text: Files = { "/w/a.floor": "pub type Load(T) is Result(T, String)\nfn f(x: Load(Number)) is x\n", "/w/b.floor": 'from "a.floor" use Load\nfn g(x: Load([Number])) is x\n' };
    const project = new Project(() => Object.keys(text), (p) => text[p] ?? null);
    const doc = new FloorDocument(text["/w/a.floor"], "/w/a.floor", false);
    const uses = (what: string) => project.references(doc, text["/w/a.floor"].indexOf(what)).map(({ path = "/w/a.floor", loc }) => `${path.slice(3)}:${loc.line}:${loc.col}`).sort();
    expect(uses("Load")).toEqual(["a.floor:1:10", "a.floor:2:9", "b.floor:1:20", "b.floor:2:9"]);
    expect(uses("T)")).toEqual(["a.floor:1:15", "a.floor:1:28"]);
  });
});

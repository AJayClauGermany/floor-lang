import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkFile } from "../src/tools/check.ts";
import { FloorDocument } from "../src/lsp/document.ts";
import { CannotRename, Project } from "../src/lsp/project.ts";

// Finding a name in every file, and renaming it (src/lsp/project.ts).

const root = new URL("..", import.meta.url).pathname;
const text = (path: string) => readFileSync(`${root}${path}`, "utf8");

/** A project of files held here, and the edits it gives applied to them. */
function files(given: Record<string, string>) {
  const now = new Map(Object.entries(given).map(([p, t]) => [`/w/${p}`, t]));
  const read = (p: string) => now.get(p) ?? null;
  const project = new Project(() => now.keys(), read);
  const open = (p: string) => new FloorDocument(now.get(`/w/${p}`)!, `/w/${p}`, p.endsWith(".md"));
  const at = (p: string, what: string, into = 0) => {
    const i = now.get(`/w/${p}`)!.indexOf(what);
    if (i < 0) throw new Error(`No ${what} in ${p}`);
    return i + into;
  };
  const rename = (p: string, offset: number, to: string) => {
    const doc = open(p);
    for (const { path = doc.path!, places } of project.rename(doc, offset, to)) {
      let t = now.get(path)!;
      for (const l of [...places].reverse()) t = t.slice(0, l.offset) + to.replace("@", "") + t.slice(l.end);
      now.set(path, t);
    }
  };
  return {
    now: (p: string) => now.get(`/w/${p}`)!,
    uses: (p: string, what: string, into = 0) => project.references(open(p), at(p, what, into)).map(({ path = `/w/${p}`, loc }) => `${path.slice(3)}:${loc.line}`).sort(),
    rename: (p: string, what: string, to: string, into = 0) => rename(p, at(p, what, into), to),
    renameAt: rename,
    errors: (p: string) => checkFile(now.get(`/w/${p}`)!, `/w/${p}`, { read }).problems.filter((x) => x.severity === "error").map((x) => x.message),
    open,
  };
}
const GAME = Object.fromEntries(readdirSync(`${root}examples/14-imports`).map((f) => [f, text(`examples/14-imports/${f}`)]));

describe("uses in other files", () => {
  it("finds a name from the file that defines it, and from one that imports it", () => {
    const g = files(GAME);
    const lines = (p: string, w: RegExp) => g.now(p).split("\n").flatMap((l, i) => (l.replace(/\/\/.*/, "").match(w) ?? []).map(() => `${p}:${i + 1}`));
    const want = [...lines("dice.floor", /\bpoints\b/g), ...lines("players.floor", /\bpoints\b/g), ...lines("main.floor", /\b(points|worth)\b/g)].sort();
    expect(g.uses("dice.floor", "points")).toEqual(want);
    expect(g.uses("players.floor", "points")).toEqual(want);
    expect(g.uses("main.floor", "worth(")).toEqual(want);
  });
  it("follows messages, state and constructors, which imports bring along", () => {
    const g = files({
      "a.floor": "pub type Mood is Calm | Cross\npub actor P(pub n: Number) {\n  pub on go() { sender <- done() }\n}\n",
      "b.floor": 'from "a.floor" use P, Mood\nspawn @p is P(1)\nat 1 { @p <- go() }\nrule big(x) if P.n(x, v), v > 1\nfn calm(m: Mood) is m = Calm\n',
      "c.floor": "actor Q() { on go() { } }\n", // nothing to do with them
    });
    expect(g.uses("b.floor", "go()")).toEqual(["a.floor:3", "b.floor:3"]);
    expect(g.uses("a.floor", "n: ")).toEqual(["a.floor:2", "b.floor:4"]);
    expect(g.uses("a.floor", "Calm")).toEqual(["a.floor:1", "b.floor:5"]);
  });
  it("finds a name in pages that import it, and keeps the programs of a page apart", () => {
    const g = files({
      "a.floor": "pub relation likes(who, what)\n",
      "p.md": '```floor\nfrom "a.floor" use likes\nfact likes("Ana", "tea")\n```\n```floor more error\nrule r(x) if likes(x)\n```\n```floor\nrelation likes(a, b)\n```\n',
    });
    expect(g.uses("a.floor", "likes")).toEqual(["a.floor:1", "p.md:2", "p.md:3", "p.md:6"]);
    expect(g.uses("p.md", "relation likes", 10)).toEqual(["p.md:9"]);
  });
});

describe("renaming", () => {
  it("changes a name everywhere, and nothing else", () => {
    const g = files(GAME);
    g.rename("players.floor", "points", "value_of");
    expect(g.now("dice.floor")).toContain("pub fn value_of(t: Throw)");
    expect(g.now("players.floor")).toContain("use throw, value_of");
    expect(g.now("main.floor")).toContain("value_of as worth"); // its own name for it stays
    g.rename("main.floor", "worth(", "score");
    expect(g.now("main.floor")).toContain("value_of as score");
    expect(g.now("dice.floor")).not.toContain("score");
    g.rename("dice.floor", "Double", "Twin");
    g.rename("players.floor", "turn(", "play");
    g.rename("main.floor", "@ana", "@anna", 2);
    for (const p of Object.keys(GAME)) expect(g.errors(p)).toEqual([]);
    expect(g.now("main.floor")).toContain("@anna <- play()");
  });
  it("tells apart names that are spelled the same", () => {
    const g = files({ "a.floor": "fn x(x) is x + 1\nrule r(x) if x = x(1)\nshow (x => x)(2)\n" });
    g.rename("a.floor", "(x)", "n", 1);
    expect(g.now("a.floor")).toBe("fn x(n) is n + 1\nrule r(x) if x = x(1)\nshow (x => x)(2)\n");
  });

  const refused = (src: string | Record<string, string>, what: string, to: string, into = 0) => {
    const g = files(typeof src === "string" ? { "a.floor": src } : src);
    try { g.rename("a.floor", what, to, into); } catch (e) { if (e instanceof CannotRename) return e.message; throw e; }
    return `renamed to ${g.now("a.floor")}`;
  };
  it("refuses a name that would mean something else", () => {
    expect(refused("fn f(a, b) is a + b\n", "a,", "b")).toMatch(/'b' already means something in a\.floor/);
    expect(refused("fn f(a) is len(a)\n", "f(", "len")).toMatch(/already means something/);
    expect(refused("fact p(1)\nfact q(2)\n", "p(", "q")).toMatch(/already means something/);
    expect(refused("fact p(1)\n", "p(", "if")).toMatch(/can't be a name/);
    expect(refused("fact p(1)\n", "p(", "P")).toMatch(/starts with a small letter/);
    expect(refused("fact p(1)\n", "p(", "two words")).toMatch(/one word/);
    expect(refused({ "a.floor": "pub fn f(x) is x\n", "b.floor": 'from "a.floor" use f\nfn g(x) is f(x)\n' }, "f(", "g")).toMatch(/already means something in b\.floor/);
    expect(refused({ "a.floor": "pub type T is A | B\n", "b.floor": 'from "a.floor" use T\ntype U is C | D\nfn g(x: T) is x\n' }, "A ", "C")).toMatch(/'C' is already a name/);
  });
  it("refuses what isn't the program's to name, or can't be followed", () => {
    expect(refused("show len([1])\n", "len", "size")).toMatch(/isn't defined in this project/);
    expect(refused("from unstable_random use roll\nshow roll(6, 1)\n", "roll(", "throw")).toMatch(/comes from a library/);
    expect(refused("at 1 { emit print(1) }\n", "print", "say")).toMatch(/The host handles 'print'/);
    expect(refused("type P is { name: String }\nfn n(p: P) is p.name\n", "name:", "called")).toMatch(/Fields of records can't be/);
  });

  it("refuses a field that something reads with a dot", () => {
    expect(refused("type S is R(w, h)\nfn wide(s: S) is s.w\n", "w,", "width")).toMatch(/'s\.w' may read this field, on line 2/);
    expect(refused("type S is R(w, h)\nshow R(1, 2).h\n", "h)", "height")).toMatch(/may read this field/);
  });

  it.each(readdirSync(`${root}examples`).filter((f) => f.endsWith(".floor")))("every name in %s can have another, and the program is as right as it was", (f) => {
    const g = files({ [f]: text(`examples/${f}`) });
    const before = g.errors(f);
    let renamed = 0;
    // from the last to the first, so that places before the one being renamed stay put
    const ix = g.open(f).index(0);
    const firsts = [...ix.symbols.values()].filter((s) => s.uses.length).map((s) => s.uses[0]).sort((a, b) => b.offset - a.offset);
    for (const [n, l] of firsts.entries()) {
      if (firsts.length > 150 && n % 4) continue; // long, and little in it that the others don't have
      const doc = g.open(f), hit = doc.find(l.offset)!;
      const word = doc.text.slice(hit.loc.offset, hit.loc.end).replace("@", "");
      try { g.renameAt(f, l.offset, `${word}_too`); renamed++; } catch (e) { if (!(e instanceof CannotRename)) throw e; }
    }
    expect(renamed).toBeGreaterThan(5);
    // messages may quote names that have changed; there must be no more of them
    expect(g.errors(f)).toHaveLength(before.length);
  });
});

import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Grammar } from "../src/conformance/grammar.ts";
import { answer } from "../src/conformance/javascript.ts";
import type { Run } from "../src/conformance/protocol.ts";
import { judge, loadSuite, readCase, requestsOf, rulesIn } from "../src/conformance/suite.ts";
import { DEFAULT_SYNTAX, readSource } from "../src/lang/index.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const suite = loadSuite(join(root, "spec"));

/** As long as scripts/conform.ts gives a runtime: one case goes all the way to the limit on calls. */
const PATIENCE = 20_000;

describe("the JavaScript runtime conforms", () => {
  it.each(suite.cases.map((c) => [c.name, c] as const))("%s", (_, c) => {
    expect(judge(c, requestsOf(c).map(answer))).toEqual({ result: "passed" });
  }, PATIENCE);

  it("gives the same history again [law.determinism]", () => {
    for (const c of suite.cases.filter((c) => !c.expected.error && !c.expected.rules.includes("limits.error"))) expect(answer(requestsOf(c)[0]), c.name).toEqual(answer(requestsOf(c)[0]));
  });
});

describe("the suite", () => {
  /** What a case can't show: options of the host, other notations, and an error that only JavaScript's types find. */
  const UNTESTED = new Set(["file.limits", "file.looks", "effect.offered", "refuse.annotations"]);
  it("has a case for every rule that isn't open, and one for a candidate that is about nothing less settled", () => {
    const covers = (r: { id: string; status: string }) => suite.cases.some((c) => c.expected.rules.includes(r.id) && (c.level === r.status || c.level === "stable"));
    const missing = [...suite.rules.values()].filter((r) => r.status !== "open" && !r.id.startsWith("law.") && !UNTESTED.has(r.id) && !covers(r));
    expect(missing.map((r) => r.id)).toEqual([]);
  });

  it("takes a rule for stable only if it says so", () => {
    const status = (mark: string) => rulesIn(`- **[a.b]**${mark} Something.`, "x")[0]?.status;
    expect(["", " *(candidate)*", " *(stable)*", " *(open)*"].map(status)).toEqual(["experimental", "candidate", "stable", "open"]);
  });

  it("reads every rule: none is written in a way that it would pass over", () => {
    for (const f of readdirSync(join(root, "spec")).filter((f) => f.endsWith(".md"))) {
      const text = readFileSync(join(root, "spec", f), "utf8");
      expect(rulesIn(text, f).length, f).toBe(text.split("\n").filter((l) => /^\s*[-*] \*\*\[/.test(l) && !/\]\(/.test(l.split("**")[1])).length);
    }
  });

  it("says what is wrong with a case", () => {
    const read = (json: string, program = "show 1\n") => () => readCase(`${program}/* expect ${json} */\n`, "x", suite.rules);
    expect(read('{"about": "a", "rules": ["fn.call"], "at": {"0": {"shown": [{"value": 1}]}}}')).not.toThrow();
    expect(read('{"about": "a", "rules": ["fn.nothing"], "last": 0}')).toThrow("there is no rule 'fn.nothing'");
    expect(read('{"about": "a", "rules": ["order.others"], "last": 0}')).toThrow("'order.others' is open");
    expect(read('{"about": "a", "rules": ["fn.call"], "at": {"0": {"fact": {}}}}')).toThrow("a tick has no 'fact'");
    expect(read('{"about": "a", "rules": ["fn.call"], "error": {"line": 1, "replace": "2", "with": "3"}}')).toThrow("has to have '2' once");
    expect(read('{"about": "a", "rules": ["fn.call"]}')).toThrow("it expects an error, or something of a run");
    expect(() => readCase("show 1", "x", suite.rules)).toThrow("a case ends with a comment");
  });

  it("notices what is different", () => {
    const text = 'relation p(x)\nat 1 { insert p(1)  insert p(2)  emit a()  emit b(1) }\nshow p(x)\n/* expect {"about": "a", "rules": ["fact.set"], "last": 1, "at": {"1": {"rejected": false, "facts": {"p": [[2], [1]]}, "effects": [["a"], ["b", 1]], "shown": [{"rows": [[1], [2]]}]}}} */';
    const c = readCase(text, "x", suite.rules), good = answer(requestsOf(c)[0]) as Run;
    const failed = (change: (run: Run) => void) => { const run = structuredClone(good); change(run); return judge(c, [run]).result === "failed"; };
    expect(failed(() => {})).toBe(false);
    expect(failed((r) => r.ticks[1].facts.p.reverse())).toBe(false); // rows have no order
    expect(failed((r) => r.ticks[1].facts.p.pop())).toBe(true);
    expect(failed((r) => r.ticks[1].facts.p.push([1]))).toBe(true); // or twice
    expect(failed((r) => { delete r.ticks[1].facts.p; })).toBe(true);
    expect(failed((r) => r.ticks[1].effects.reverse())).toBe(true); // effects have one
    expect(failed((r) => { r.ticks[1].rejected = true; })).toBe(true);
    expect(failed((r) => { r.ticks[1].shown = []; })).toBe(true);
    expect(failed((r) => r.ticks.push(r.ticks[1]))).toBe(true);
    expect(judge(c, [{ errors: [{ line: 1 }] }]).result).toBe("failed");
    expect(judge(c, [{ unsupported: "relations" }]).result).toBe("unsupported");
    // refusing everything is no way to pass a case about an error
    const refused = suite.cases.find((c) => c.name === "relations/unbound")!;
    expect(judge(refused, [{ errors: [{ line: 2 }] }, { errors: [{ line: 2 }] }]).result).toBe("failed");
  });
});

describe("the runner", () => {
  const run = (args: string[], runtime?: string) => new Promise<{ code: number; out: string }>((done) => {
    const command = runtime ? ["--", process.execPath, "--input-type=module", "-e", `import { createInterface } from "node:readline"; for await (const line of createInterface({ input: process.stdin })) { const request = JSON.parse(line); ${runtime} }`] : [];
    execFile(process.execPath, ["--experimental-transform-types", "--no-warnings", join(root, "scripts/conform.ts"), ...args, ...command], (e, out) => done({ code: e ? Number(e.code) : 0, out }));
  });

  it("tests a runtime through its input and output, whatever it is written in", async () => {
    const [javascript, unsupported, wrong, broken] = await Promise.all([
      run(["relations/keys", "relations/shortest"]),
      run(["relations/keys", "relations/shortest"], 'console.log(JSON.stringify({ unsupported: "keys" }));'),
      run(["relations/keys"], 'console.log(JSON.stringify({ ticks: [], ended: "idle", tests: {} }));'),
      run(["relations/keys", "relations/lookups"], 'process.exit(3);'),
    ]);
    expect(javascript).toEqual({ code: 0, out: "2 of 2 cases passed\n" });
    expect(unsupported.code).toBe(1);
    expect(unsupported.out).toContain("0 of 2 cases passed, 2 not supported (1 of them experimental)");
    expect(wrong.code).toBe(1);
    expect(wrong.out).toContain("tick 0: the run ended at tick -1");
    expect(broken.code).toBe(1);
    expect(broken.out).toContain("the runtime broke off without an answer");
    expect(broken.out).toContain("0 of 2 cases passed, 2 failed");
  });

  it("lets a runtime leave out what is experimental", async () => {
    const { code, out } = await run(["relations/shortest"], 'console.log(JSON.stringify({ unsupported: "min columns" }));');
    expect(out).toContain("1 not supported (1 of them experimental)");
    expect(code).toBe(0);
  });
});

describe("the grammar", () => {
  const chapter = readFileSync(join(root, "spec/1-notation.md"), "utf8");
  const grammar = new Grammar(chapter), plain = new Grammar(chapter, false);
  /** What the parser says that isn't about the grammar: a name that isn't there, or a value that doesn't fit. */
  const LATER = /^There (is no|are two) 'at' blocks? called|^'at' needs a whole tick number|^An 'at' block needs a name|^Use either names or numbers for 'at' blocks/;
  /** [grammar.open]: the parser reads a calculation where a pattern belongs, and it fails when it runs. */
  const isPattern = (p: any): boolean => ["var", "wild", "num", "bool", "ref", "str"].includes(p.k) || (p.k === "unary" && p.op === "-" && p.e.k === "num")
    || (p.k === "ctor" ? p.args : p.k === "list" ? [...p.items, ...(p.rest ? [p.rest] : [])] : p.k === "alt" ? p.alts : [{ k: "" }]).every((x: any) => x.k !== "" && isPattern(x));
  const calculates = (x: any): boolean => !!x && typeof x === "object"
    && ((x.pats && !x.pats.every(isPattern)) || (x.pat && x.k !== "bind" && x.k !== "in" && !isPattern(x.pat)) || Object.values(x).some(calculates));
  const parserSays = (src: string) => {
    try { const { syntax, body } = readSource(src); return calculates(syntax.parse(body)) ? "open" : true; } catch (e) { return LATER.test((e as Error).message) ? "later" : (e as Error).message; }
  };

  it("reads what the parser reads: the examples, the docs and the cases", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(floor|md)$/.test(e.name) ? [join(dir, e.name)] : []));
    const programs = ["README.md", "docs", "examples"].flatMap((p) => (p.endsWith(".md") ? [join(root, p)] : files(join(root, p)))).flatMap((f) => {
      const text = readFileSync(f, "utf8");
      return f.endsWith(".md") ? [...text.matchAll(/^```floor[^\n]*\n([^]*?)^```/gm)].map((m) => [f, m[1]]) : [[f, text]];
    }).filter(([, src]) => !/^---[^]*?\bsyntax:/.test(src));
    expect(programs.length).toBeGreaterThan(200);
    for (const [f, src] of [...programs, ...suite.cases.map((c) => [c.name, c.program])]) {
      expect(grammar.accepts(src), `${f}, near: ${src.slice(grammar.reached, grammar.reached + 60)}\n${src}`).toBe([true, "later"].includes(parserSays(src)));
    }
  });

  it("has all that the cases of candidates use without its extra lines", () => {
    for (const c of suite.cases.filter((c) => c.level !== "experimental")) {
      const src = c.expected.error ? c.program.replace(c.expected.error.replace, () => c.expected.error!.with) : c.program;
      expect(plain.accepts(src), c.name).toBe(true);
    }
    expect(plain.accepts("relation trip(to, km: min)")).toBe(false);
    expect(plain.accepts('from "a.floor" use b')).toBe(false);
  });

  it("refuses what the parser refuses: programs with a word too many, too few or in another place", () => {
    const declarations = suite.cases.flatMap((c) => c.program.replace(/\/\/[^\n]*|\/\*[^]*?\*\//g, "").split(/\n(?=[a-z])/)).filter((d) => d.trim() && !d.startsWith("---"));
    const wordsOf = (src: string) => src.match(/"(?:\\.|[^"\\\n])*"|@?\w+|\.\.\.|:=|<-|=>|\+\+|==|!=|<=|>=|[^\s\w]/g) ?? [];
    const every = declarations.flatMap(wordsOf);
    let seed = 7, refused = 0;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return Math.floor((seed / 2 ** 31) * n); };
    for (let n = 0; n < 15_000; n++) {
      const words = [...wordsOf(declarations[random(declarations.length)])], i = random(words.length), how = random(4);
      if (how === 0) words.splice(i, 1);
      else if (how === 1) words.splice(i, 0, every[random(every.length)]);
      else if (how === 2) words[i] = every[random(every.length)];
      else { const j = random(words.length); [words[i], words[j]] = [words[j], words[i]]; }
      const src = words.join(" ");
      if (/! (?!reads|time|state|writes|spawns|sends|emits)/.test(src)) continue; // the parser leaves the names of effects to the checker
      const says = parserSays(src);
      if (says === "later" || says === "open") continue;
      if (says !== true) refused++;
      if (grammar.accepts(src) !== (says === true)) expect.fail(`the grammar ${says === true ? "refuses" : "reads"} this, and the parser ${says === true ? "doesn't" : `says ${says}`}:\n${src}`);
    }
    expect(refused).toBeGreaterThan(5000);
  });

  it("lists the reserved words", () => {
    const listed = /\*\*\[word\.reserved\]\*\*.*?`([^`]+)`/.exec(chapter)![1].split(" ");
    expect(listed.sort()).toEqual([...DEFAULT_SYNTAX.reserved].sort());
  });
});

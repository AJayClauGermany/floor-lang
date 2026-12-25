// Checking a file without running it: everything the compiler says about the programs in
// it, and whether their `test` blocks pass. The command line (src/check.ts) and the
// language server (src/lsp/) both report what this finds.
//
// The checker works out a program's facts and the tests run its timeline, so this does run
// Floor code, though none of the program's effects reach a host. A program that computes
// for ever makes this wait for ever. The language server therefore does it in a worker.

import { settingsOf } from "../lang/semantics/settings.ts";
import { columnTypes, compileModel, CompileErrors, FloorError, printType, resolvePath, runTests, type CompiledProgram, type Loc, type Program, type ReadFile, type Syntax } from "../lang/index.ts";
import { columnIn, isMarkdown, sourcesIn, type FloorSource } from "./literate.ts";
import { parseAll } from "./parse.ts";

export interface Problem {
  /** `note`: nothing is wrong, such as what is said about a block that is meant not to compile. */
  severity: "error" | "warning" | "hint" | "note";
  message: string;
  /** Where in this file. */
  loc: Loc;
  /** Where the cause is, if that is in a file this one imports. */
  elsewhere?: { path: string; loc: Loc };
}

export interface TestReport { name: string; passed: boolean; expects: number; failed: number; loc: Loc }

/** What the checker worked out about a definition, for an editor to show. */
export interface Fact {
  /** `knows(who: Character, secret: String)`, or a function's result type */
  type?: string;
  /** What it does besides compute a value: `reads`, `sends`, … */
  effects?: string[];
}

export interface SourceReport {
  problems: Problem[];
  tests: TestReport[];
  /** By symbol id (symbols.ts). Empty for a program that doesn't compile. */
  facts: Record<string, Fact>;
}

export interface FileReport {
  problems: Problem[];
  tests: TestReport[];
  /** For each source of the file, in order. */
  sources: SourceReport[];
}

export interface CheckFileOptions {
  /** Whether to look for programs in it, as in a Markdown page (default: by its name). */
  markdown?: boolean;
  read?: ReadFile;
  /** For files without front matter. */
  syntax?: Syntax;
  /** Libraries in scope without an import (default: what the JavaScript runtime has). */
  env?: readonly string[];
  /** What the runtime it is for offers (default: `print`, and what its comments name). */
  effects?: readonly string[];
  /** The tick limit of each test run (default 200). */
  maxTicks?: number;
}

const START: Loc = { line: 1, col: 1, offset: 0, end: 0 };

export function checkFile(text: string, path: string | undefined, opts: CheckFileOptions = {}): FileReport {
  const file = sourcesIn(text, opts.markdown ?? (!!path && isMarkdown(path)), opts.syntax);
  const sources = file.sources.map((s) => checkSource(s, path, opts));
  const problems = [...file.problems.map((e): Problem => ({ severity: "error", message: e.message, loc: e.loc ?? START })), ...sources.flatMap((s) => s.problems)];
  return { problems: problems.sort((a, b) => a.loc.offset - b.loc.offset), tests: sources.flatMap((s) => s.tests), sources };
}

export function checkSource(source: FloorSource, path: string | undefined, opts: CheckFileOptions = {}): SourceReport {
  const none: SourceReport = { problems: [], tests: [], facts: {} };
  if (source.kind === "sketch") return none;
  const report = compileAndTest(source, path, opts);
  for (const x of [...report.problems, ...report.tests]) x.loc = columnIn(source, x.loc);
  if (source.kind === "program") return report;
  const opens = source.parts[source.parts.length - 1].opens;
  const errors = report.problems.filter((p) => p.severity === "error" && !p.message.startsWith(TEST));
  if (!errors.length) return { ...none, problems: [{ severity: "error", message: "This block is marked 'error', but nothing is wrong with it", loc: opens }] };
  return { ...none, problems: errors.map((p) => ({ ...p, severity: "note", message: `As marked, this is an error: ${p.message}` })) };
}

const TEST = "Test failed: ";

function compileAndTest(source: FloorSource, path: string | undefined, opts: CheckFileOptions): SourceReport {
  const problems: Problem[] = [];
  const done = (tests: TestReport[] = [], facts: SourceReport["facts"] = {}): SourceReport => ({ problems, tests, facts });
  const opens = source.parts[0].opens;
  const add = (severity: Problem["severity"], e: FloorError) => { const p = place(severity, e, ast, path, opens); if (p) problems.push(p); };
  let ast: Program = { decls: [] };
  if (source.error) { add("error", source.error); return done(); }
  const parsed = parseAll(source.text, source.syntax);
  ast = parsed.ast;
  // What is left of a program with syntax errors would only fail for want of the rest.
  if (parsed.errors.length) { for (const e of parsed.errors) add("error", e); return done(); }
  let prog: CompiledProgram;
  try {
    prog = compileModel(ast, { syntax: source.syntax, file: path, read: opts.read, env: opts.env, effects: opts.effects ?? "listed", needs: settingsOf(source.text, source.syntax) });
  } catch (e) {
    if (e instanceof CompileErrors) { for (const x of e.errors) add("error", x); return done(); }
    if (e instanceof FloorError) { add("error", e); return done(); }
    throw e;
  }
  for (const w of prog.warnings) add("warning", w);
  for (const h of prog.hints) add("hint", h);
  const tests = runTests(prog, { maxTicks: opts.maxTicks }).map((t): TestReport => {
    for (const x of t.expects) {
      if (x.passed) continue;
      const without = x.without.length ? ` (without ${x.without.join(", ")})` : "";
      problems.push({ severity: "error", message: `${TEST}${x.src}${without}: ${x.detail}`, loc: x.loc });
    }
    return { name: t.name, passed: t.passed, expects: t.expects.length, failed: t.expects.filter((x) => !x.passed).length, loc: t.loc };
  });
  return done(tests, factsOf(prog));
}

/** Puts an error in this file. One in a file this imports from goes on the import that brings it in. */
function place(severity: Problem["severity"], e: FloorError, ast: Program, path: string | undefined, opens: Loc): Problem | null {
  const file = e.loc?.file;
  if (!file) return { severity, message: e.message, loc: e.loc && e.loc.line > 0 ? e.loc : opens };
  if (severity !== "error") return null; // it is that file's to report
  const imports = ast.decls.filter((d) => d.k === "import");
  const by = imports.find((d) => (d.lib ? d.from : resolvePath(d.from, path && resolvePath(path))) === file) ?? imports.find((d) => !d.lib);
  return { severity, message: `${file}:${e.loc!.line}:${e.loc!.col}: ${e.message}`, loc: by?.loc ?? opens, elsewhere: { path: file, loc: e.loc! } };
}

function factsOf(prog: CompiledProgram): SourceReport["facts"] {
  const facts = new Map<string, Fact>();
  const of = (id: string) => { let f = facts.get(id); if (!f) facts.set(id, (f = {})); return f; };
  const type = (t: Parameters<typeof printType>[0]) => printType(t, prog.typing.ctorOwner);
  for (const [name, info] of prog.rels) {
    if (info.view || info.past || info.instance || name.includes("/") || name.includes("%")) continue;
    if (info.kind === "state") of(name).type = columnTypes(prog, name)[1];
    else if (info.kind === "base" || info.kind === "derived") {
      const types = columnTypes(prog, name);
      const mark = (i: number) => (info.lattice?.col === i ? ` ${info.lattice.fn}` : !info.lattice && info.keys?.includes(i) ? " key" : "");
      of(name).type = `${name}(${info.cols.map((c, i) => `${c}: ${types[i]}${mark(i)}`).join(", ")})`;
    }
  }
  for (const [name, t] of prog.typing.fields) of(name).type = type(t);
  for (const [name, t] of prog.typing.fns) if (!name.includes("/")) of(name).type = type(t);
  for (const [name, effects] of prog.effects.fnEffects) if (effects.length && !name.includes("/")) of(name).effects = [...effects];
  return Object.fromEntries(facts);
}

// Checks files without running them:
//   npm run check -- [--hints] [--syntax <preset>] [--env none|<library,...>] [file or folder ...]
//
// A .floor file has to compile and its tests have to pass. So does each block of a Markdown
// file that is fenced as `floor`, unless the fence says otherwise (src/tools/literate.ts).
// Folders are searched for both. With no paths it checks README.md, docs and examples.
// Exits with 1 if anything is wrong. Warnings are only printed, and hints only with --hints.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PRESETS, Syntax } from "./lang/index.ts";
import { checkFile } from "./tools/check.ts";

const args = process.argv.slice(2);
const usage = (message: string): never => { console.error(message); process.exit(2); };
const paths: string[] = [];
let syntax: Syntax | undefined, env: string[] | undefined, showHints = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--syntax") {
    const id = args[++i];
    const preset = PRESETS.find((p) => p.id === id) ?? usage(`unknown syntax '${id}'; choose one of ${PRESETS.map((p) => p.id).join(", ")}`);
    syntax = new Syntax(preset.options);
  } else if (args[i] === "--env") env = (args[++i] ?? "").split(",").filter((x) => x && x !== "none");
  else if (args[i] === "--hints") showHints = true;
  else if (args[i].startsWith("--")) usage(`unknown option ${args[i]}\nusage: npm run check -- [--hints] [--syntax <preset>] [--env none|<library,...>] [file or folder ...]`);
  else paths.push(args[i]);
}

const filesIn = (path: string): string[] => {
  const info = statSync(path, { throwIfNoEntry: false }) ?? usage(`there is no file or folder ${path}`);
  if (!info.isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .filter((e) => !e.name.startsWith(".") && e.name !== "node_modules")
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? filesIn(join(path, e.name)) : /\.(floor|md)$/.test(e.name) ? [join(path, e.name)] : []));
};
const files = [...new Set((paths.length ? paths : ["README.md", "docs", "examples"]).flatMap(filesIn))];
const read = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return null; } };

let errors = 0, hints = 0, programs = 0, tests = 0, passed = 0;
for (const file of files) {
  const report = checkFile(readFileSync(file, "utf8"), file, { read, syntax, env });
  programs += report.sources.length;
  tests += report.tests.length;
  passed += report.tests.filter((t) => t.passed).length;
  for (const p of report.problems) {
    if (p.severity === "note") continue;
    if (p.severity === "error") errors++;
    if (p.severity === "hint" && (hints++, !showHints)) continue;
    console.log(`${file}:${p.loc.line}:${p.loc.col}: ${p.message}${p.severity === "error" ? "" : ` (${p.severity})`}`);
  }
}
const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
console.log(`${n(files.length, "file")}, ${n(programs, "program")}, ${passed} of ${n(tests, "test")} passed, ${n(errors, "error")}${hints && !showHints ? ` (--hints shows ${n(hints, "hint")})` : ""}`);
process.exit(errors ? 1 : 0);

// Command-line runner: node --experimental-transform-types --no-warnings src/cli.ts file.floor [--ticks]
import { readFileSync } from "node:fs";
import { compile, CompileErrors, Runtime, show, display } from "./lang/index.ts";

const file = process.argv[2];
const verbose = process.argv.includes("--ticks");
if (!file) {
  console.error("usage: npm run floor -- <file.floor> [--ticks]");
  process.exit(2);
}
const src = readFileSync(file, "utf8");
let prog;
try {
  prog = compile(src);
} catch (e) {
  if (e instanceof CompileErrors) {
    for (const err of e.errors) console.error(`${file}:${err.describe()}`);
    process.exit(1);
  }
  throw e;
}
const rt = new Runtime(prog, {
  onEffect: (e) => console.log(`  [t${e.tick}] ${e.name}: ${e.args.map(display).join(" ")}`),
});
for (const s of prog.shows) void s;
rt.init();
for (const s of rt.shows) console.log(`show ${s.loc.line}: ${s.text}`);
rt.run();
for (const rec of rt.history) {
  const flags = [rec.rejected ? "REJECTED" : "", ...rec.labels].filter(Boolean).join(" | ");
  if (verbose || rec.violations.length || rec.errors.length) {
    console.log(`tick ${rec.tick}${flags ? " — " + flags : ""}`);
    if (verbose) for (const m of rec.messages) console.log(`  ${m.from} -> @${m.to.id} <- ${m.name}(${m.args.map(show).join(", ")}) [${m.status}]`);
    if (verbose) for (const s of rec.stats) console.log(`  stratum ${s.index} {${s.rels.join(", ")}}: ${s.mode} (${s.reason})`);
  }
  for (const v of rec.violations) console.log(`  ${v.level}: ${v.message}`);
  for (const e of rec.errors) console.log(`  error (${e.from}${e.loc ? " " + e.loc.line + ":" + e.loc.col : ""}): ${e.message}`);
}
for (const w of prog.watches) {
  const r = rt.queryItems(w.body);
  console.log(`watch ${w.src}`);
  for (const row of r.rows) console.log("  " + r.cols.map((c, i) => `${c}=${show(row[i])}`).join(" "));
  if (!r.rows.length) console.log("  (no results)");
}

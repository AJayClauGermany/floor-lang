// Command-line runner:
//   node --experimental-transform-types --no-warnings src/cli.ts file.floor [--ticks] [--types] [--effects] [--why <fact or query>] [--syntax <preset>] [--convert <preset> [--pin] [--bare]] [--test]
// --syntax names the notation the file is written in, if it has no front matter (default: recommended).
// --sigils chooses binding markers for --convert output, or for unpinned input when running.
// --types prints the type of every relation column (declared or inferred), and marks key and min/max columns.
// --effects prints what each declaration can do besides compute a value, from pure to changes.
// --env none runs with only the prelude in scope, so all else has to be imported; --env a,b names
// the libraries to have in scope instead (default: what the JavaScript runtime has).
// --why explains, at the last tick, why a fact holds or why nothing matches it.
// --ask answers a query at the last tick, or an expression. It can say when, and in which world: 'q given { without at 3 }'.
// --until stops at the first tick where a query has an answer, and says so.
// --search-limit <n> is how many candidates each tick may try before it is rejected (default 10 million).
// --convert prints the program in another notation instead of running it, starting with front
// matter that names that notation (--pin names the default syntax by its version; --bare leaves
// the front matter out). A file's own front matter says what it is written in, over --syntax.
// --test runs the program's test blocks instead, and exits with 1 if any fails.
// --world-limit <n> is how many worlds each test may ask about, with `given` (default 1,000).
// --host prints what the program needs from its host and offers it; --wit prints that as a WIT world.
// --wasm compiles the functions it can to WebAssembly, says which and what they import, and runs with them;
// --wasm-out <file> also writes the module.
import { TIERS, tierOf } from "./lang/semantics/effects.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { compile, CompileErrors, Runtime, show, display, Syntax, PRESETS, convert, FloorError, columnTypes, relLabel, formatWhy, formatWhyNot, runTests, formatTests, hostContract, formatContract, toWit, useWasm, whereAsked } from "./lang/index.ts";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const file = args.find((a, i) => !a.startsWith("--") && !["--syntax", "--convert", "--sigils", "--env", "--why", "--ask", "--wasm-out", "--search-limit", "--step-limit", "--world-limit", "--until"].includes(args[i - 1]));
const verbose = args.includes("--ticks");
const presetSyntax = (id: string | undefined) => {
  if (id === undefined) return new Syntax();
  const p = PRESETS.find((x) => x.id === id);
  if (!p) {
    console.error(`unknown syntax '${id}'; choose one of ${PRESETS.map((x) => x.id).join(", ")}`);
    process.exit(2);
  }
  return new Syntax(p.options);
};
if (!file) {
  console.error("usage: npm run floor -- <file.floor> [--env none|<library,...>] [--ticks] [--types] [--effects] [--host] [--wit] [--wasm] [--wasm-out <file>] [--ask <query>] [--why <fact or query>] [--until <query>] [--search-limit <n>] [--step-limit <n>] [--world-limit <n>] [--syntax <preset>] [--sigils current|minimal|explicit] [--convert <preset> [--pin] [--bare]] [--test]");
  process.exit(2);
}
const searchLimit = opt("--search-limit") === undefined ? undefined : Number(opt("--search-limit"));
if (searchLimit !== undefined && !(searchLimit > 0)) { console.error("--search-limit needs a number of candidates"); process.exit(2); }
const stepLimit = opt("--step-limit") === undefined ? undefined : Number(opt("--step-limit"));
if (stepLimit !== undefined && !(stepLimit > 0)) { console.error("--step-limit needs a number of calls"); process.exit(2); }
const worldLimit = opt("--world-limit") === undefined ? undefined : Number(opt("--world-limit"));
if (worldLimit !== undefined && !(worldLimit > 0)) { console.error("--world-limit needs a number of worlds"); process.exit(2); }
const src = readFileSync(file, "utf8");
/** An imported file, or null if there is none. */
const read = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
/** An error's place, naming its file: this one, or one it imports from. */
const place = (e: FloorError) => (e.loc?.file ? e.describe() : `${file}:${e.describe()}`);
const withSigils = (base: Syntax) => {
  if (!args.includes("--sigils")) return base;
  const sigils = opt("--sigils");
  if (sigils !== "current" && sigils !== "minimal" && sigils !== "explicit") {
    console.error("--sigils expects current, minimal or explicit");
    process.exit(2);
  }
  return new Syntax({ ...base.options, sigils });
};
const base = presetSyntax(opt("--syntax"));
const syntax = opt("--convert") ? base : withSigils(base);
if (opt("--convert")) {
  try {
    // the file's front matter, if it has one, says what it is written in
    process.stdout.write(convert(src, syntax, withSigils(presetSyntax(opt("--convert"))), { frontMatter: !args.includes("--bare"), pin: args.includes("--pin") }));
  } catch (e) {
    if (e instanceof FloorError) { console.error(`${file}:${e.describe()}`); process.exit(1); }
    throw e;
  }
  process.exit(0);
}
let prog;
try {
  prog = compile(src, { syntax, effects: "listed", file, read, ...(args.includes("--env") ? { env: (opt("--env") ?? "").split(",").filter((x) => x && x !== "none") } : {}) });
} catch (e) {
  if (e instanceof CompileErrors) {
    for (const err of e.errors) console.error(place(err));
    process.exit(1);
  }
  throw e;
}
for (const w of prog.warnings) console.error(`${place(w)} (warning)`);
for (const h of prog.hints) console.error(`${place(h)} (hint)`);
if (args.includes("--test")) {
  const results = runTests(prog, { searchLimit, stepLimit, worldLimit });
  console.log(formatTests(results));
  process.exit(results.every((r) => r.passed) ? 0 : 1);
}
if (args.includes("--types")) {
  for (const [name, info] of prog.rels) {
    if (info.view || info.past) continue;
    if (info.kind === "prev") continue;
    const types = columnTypes(prog, name);
    const cols = info.cols.map((c, i) => `${c}: ${types[i]}${info.lattice ? (info.lattice.col === i ? ` ${info.lattice.fn}` : "") : info.keys?.includes(i) ? " key" : ""}`);
    // An instance is shown as its definition called with its relations: reach(trusts, x: String, y: String).
    console.log(info.instance ? `${info.instance.of}(${[...info.instance.shown, ...cols].join(", ")})` : `${name}(${cols.join(", ")})`);
  }
}
if (args.includes("--effects")) {
  const rows = prog.effects.rows.filter((r) => r.label !== "fact" && r.context !== "init" && !r.label.startsWith("spawn"));
  const width = Math.min(32, Math.max(...rows.map((r) => r.label.length + String(r.loc.line).length + (r.loc.file ? r.loc.file.length + 1 : 0) + 3)));
  for (const t of TIERS) {
    const mine = rows.filter((r) => tierOf(r.effects) === t.name);
    if (!mine.length) continue;
    console.log(`${t.name}: ${t.means}`);
    for (const r of mine) {
      const where = `${r.label} (${r.loc.file ? `${r.loc.file}:` : ""}${r.loc.line})`.padEnd(width);
      console.log(`  ${where}  ${r.effects.join(", ") || "-"}${r.declared ? `   declared ! ${r.declared.join(", ")}` : ""}`);
    }
  }
}
if (args.includes("--host")) console.log(formatContract(hostContract(prog)));
if (args.includes("--wit")) {
  process.stdout.write(toWit(hostContract(prog), basename(file).replace(/\.floor$/, "").replace(/^[0-9]+-/, "")));
  process.exit(0);
}
let wasm: ReturnType<typeof useWasm> | null = null;
if (args.includes("--wasm") || opt("--wasm-out")) {
  wasm = useWasm(prog);
  const b = wasm.build;
  console.log(`WebAssembly: ${b.bytes.length} bytes, ${b.fns.length} function${b.fns.length === 1 ? "" : "s"} compiled`);
  for (const f of b.fns) console.log(`  fn ${f.name}(${f.params.join(", ")}) -> ${f.result}${f.effects.length ? `   imports ${f.effects.map((e) => `floor:${e}`).join(", ")}` : "   imports nothing: pure"}`);
  for (const [n, why] of b.skipped) console.log(`  fn ${n} stays interpreted: it ${why}`);
  if (b.imports.length) console.log(`  the host provides: ${b.imports.map((i) => `${i.module} ${i.field}`).join("; ")}`);
  const out = opt("--wasm-out");
  if (out) { writeFileSync(out, b.bytes); console.log(`  wrote ${out}`); }
}
const rt = new Runtime(prog, {
  searchLimit,
  stepLimit,
  onEffect: (e) => console.log(`  [t${e.tick}] ${e.name}: ${e.args.map(display).join(" ")}`),
});
rt.init();
for (const s of rt.shows) console.log(`show ${s.loc.line}: ${s.text}`);
const until = opt("--until");
let ended: ReturnType<typeof rt.runUntil> | undefined;
try {
  if (until) ended = rt.runUntil(until); else rt.run();
} catch (e) {
  if (e instanceof FloorError) { console.error(`--until ${until}: ${e.message}`); process.exit(1); }
  throw e;
}
for (const rec of rt.history) {
  const flags = [rec.rejected ? "REJECTED" : "", ...rec.labels].filter(Boolean).join(" | ");
  if (verbose || rec.violations.length || rec.errors.length) {
    console.log(`tick ${rec.tick}${flags ? " — " + flags : ""}`);
    if (verbose) for (const m of rec.messages) console.log(`  ${m.from} -> @${m.to.id} <- ${m.name}(${m.args.map(show).join(", ")}) [${m.status}]`);
    if (verbose) for (const s of rec.stats) console.log(`  stratum ${s.index} {${s.rels.map((r) => relLabel(prog, r)).join(", ")}}: ${s.mode} (${s.reason})`);
  }
  for (const v of rec.violations) console.log(`  ${v.level}: ${v.message}`);
  for (const e of rec.errors) console.log(`  error (${e.from}${e.loc ? " " + (e.loc.file ? e.loc.file + ":" : "") + e.loc.line + ":" + e.loc.col : ""}): ${e.message}`);
}
if (rt.stopped !== undefined) console.log(rt.stopped);
if (ended) {
  const { cols } = ended.answer;
  const rows = ended.answer.rows.map((r) => cols.map((c, i) => `${c}=${show(r[i])}`).join(" ")).join("; ");
  console.log(ended.ended === "match" ? `until ${until}: tick ${ended.tick}${rows ? `, ${rows}` : ""}`
    : `until ${until}: no answer by tick ${ended.tick}, ${ended.ended === "idle" ? "and nothing is left to happen" : ended.ended === "limit" ? "the last that may run" : "where the program stopped"}`);
}
if (wasm) console.log(`WebAssembly ran ${wasm.stats.calls} call${wasm.stats.calls === 1 ? "" : "s"}; ${wasm.stats.fallbacks} went back to the interpreter`);
for (const w of prog.watches) {
  const r = rt.watchRows(w);
  console.log(`${prog.frontend?.word("show") ?? syntax.word("show")} ${w.src}`);
  // an answer without columns is a yes
  const text = (row: (typeof r.rows)[number]) => "  " + (r.cols.map((c, i) => `${c}=${show(row[i])}`).join(" ") || "true");
  for (const row of r.rows) console.log(text(row));
  for (const row of r.undef ?? []) console.log(r.cols.length ? text(row) + "  (undefined)" : "  (undefined)");
  if (!r.rows.length && !r.undef?.length) console.log("  (no results)");
}
/** Answer a question from the command line, or say what is wrong with it. */
const answer = (f: () => void) => {
  try { f(); } catch (e) {
    if (e instanceof FloorError) { console.error(e.message); process.exit(1); }
    throw e;
  }
};
const ask = opt("--ask");
if (ask) answer(() => {
  const a = rt.ask(ask, { worldLimit });
  console.log(`ask ${ask}, ${whereAsked(a)}:`);
  if (a.value !== undefined) console.log(`  ${show(a.value)}`);
  else if (!a.cols.length) console.log(`  ${a.rows.length > 0}`);
  else for (const line of a.rows.length ? a.rows.map((r) => a.cols.map((c, i) => `${c}=${show(r[i])}`).join(" ")) : ["(no results)"]) console.log(`  ${line}`);
});
const why = opt("--why");
if (why) answer(() => {
  const there = rt.elsewhere(why), at = there ?? { rt, tick: rt.tick, src: why };
  const w = at.rt.whyNot(at.src, at.tick);
  console.log(`why ${why}, at tick ${at.tick}${at.rt === rt ? "" : " of that world"}:`);
  console.log(w.present.length && w.rel ? at.rt.why(at.src, at.tick).map((x) => formatWhy(x, "  ")).join("\n") : formatWhyNot(w));
});

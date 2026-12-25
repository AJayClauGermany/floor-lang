// Build Floor programs as WebAssembly components, and check them.
//
//   npm run component                         the whole runtime, for any program:
//                                             dist-component/floor-runtime.wasm
//   npm run component -- <file.floor>         one program, with a typed interface:
//                                             dist-component/<name>/<name>.wasm
//   ... --check                               also load the component as another host
//                                             would, run it, and compare it with the
//                                             runtime run directly
//
// The runtime component exports component/wit/runtime.wit's `program` interface (load
// any source, send messages as JSON) and imports its `host` interface. A program's
// component exports the world `--wit` prints for it: one typed function per message,
// watch and pure function, a clock, and one imported function per effect. Any component
// host (wasmtime, jco, wasmer, a Rust, Go or Python program) can use either.
//
// Both are made with componentize-js, which compiles the bundled code together with a
// JavaScript engine (SpiderMonkey) into one module: about 16 MB, most of it the engine.
// It and jco are fetched with npx, so they aren't dependencies.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { build } from "rolldown";
import { Floor, compile, camel, hostContract, toJS, toWit, typedExports, witPlan } from "../src/lang/index.ts";

const root = new URL("..", import.meta.url).pathname;
const JCO = ["-y", "@bytecodealliance/jco@1"];
const check = process.argv.includes("--check");
const file = process.argv.slice(2).find((a) => !a.startsWith("--"));

async function componentize(entry: string, external: string, wit: string, world: string, out: string, name: string) {
  mkdirSync(out, { recursive: true });
  await build({ input: entry, external: [external], platform: "neutral", output: { file: join(out, `${name}.js`), format: "esm" }, logLevel: "warn" });
  writeFileSync(join(out, "package.json"), '{ "type": "module" }\n');
  execFileSync("npx", [...JCO, "componentize", join(out, `${name}.js`), "--wit", wit, "--world-name", world, "--disable", "all", "-o", join(out, `${name}.wasm`)], { stdio: "inherit" });
}

/** Load a component as another host would, through its imports and exports, with `host` as the module that implements its import. */
async function load(out: string, name: string, iface: string, host: string) {
  // the transpiled component runs on jco's WASI shims, installed next to it
  execFileSync("npm", ["install", "--prefix", out, "--no-save", "--silent", "--no-audit", "--no-fund", "@bytecodealliance/preview2-shim"], { stdio: "inherit" });
  writeFileSync(join(out, "host.js"), host);
  execFileSync("npx", [...JCO, "transpile", join(out, `${name}.wasm`), "-o", join(out, "js"), "--map", `${iface}=../host.js`, "--quiet"], { stdio: "inherit" });
  return { host: await import(join(out, "host.js")), component: await import(join(out, `js/${name}.js`)) };
}

if (!file) {
  // ---------------- the whole runtime ----------------
  const out = join(root, "dist-component");
  await componentize(join(root, "component/runtime.ts"), "floor:runtime/host@0.1.0", join(root, "component/wit"), "runtime", out, "floor-runtime");
  if (check) {
    const { host, component } = await load(out, "floor-runtime", "floor:runtime/host@0.1.0",
      "export const seen = [];\nexport function effect(name, args, tick) { seen.push(`${tick} ${name} ${args}`); }\n");
    const { program } = component;
    let failed = 0;
    for (const f of readdirSync(join(root, "examples")).filter((x) => x.endsWith(".floor"))) {
      const src = readFileSync(join(root, "examples", f), "utf8");
      host.seen.length = 0;
      program.load(src);
      for (let n = 0; !program.idle() && n < 200; n++) program.step();
      const direct: string[] = [];
      Floor.run(src, { onEffect: (e) => direct.push(`${e.tick} ${e.name} ${JSON.stringify(e.args.map(toJS))}`) });
      const same = JSON.stringify(host.seen) === JSON.stringify(direct);
      if (!same) failed++;
      console.log(`${same ? "same" : "DIFFERENT"}  ${f}: ${host.seen.length} effects, at tick ${program.now()}`);
    }
    if (failed) process.exit(1);
  }
} else {
  // ---------------- one program, typed ----------------
  const path = resolve(file);
  const src = readFileSync(path, "utf8");
  const name = basename(path).replace(/\.floor$/, "").replace(/^[0-9]+-/, "");
  // the files it imports from, by their paths from its folder, go into the component with it
  const files: Record<string, string> = {};
  const from = { file: basename(path), read: (p: string) => { try { return (files[p] = readFileSync(join(dirname(path), p), "utf8")); } catch { return null; } } };
  const prog = compile(src, from);
  const contract = hostContract(prog);
  const plan = witPlan(contract, name);
  const out = join(root, "dist-component", name);
  mkdirSync(join(out, "wit"), { recursive: true });
  writeFileSync(join(out, "wit", "world.wit"), toWit(contract, name));
  const iface = `floor:${plan.pkg}/effects`;
  const exported = ["inputs", "clock", ...(plan.signals.length ? ["signals"] : []), ...(plan.functions.length ? ["functions"] : [])];
  writeFileSync(join(out, "entry.ts"), [
    `// Generated by scripts/component.ts from ${basename(path)}: its world is wit/world.wit.`,
    `import ${JSON.stringify(join(root, "component/intl.ts"))}; // first: the engine has no Intl`,
    ...(plan.effects.length ? ["// @ts-expect-error: provided by the component host", `import * as effects from "${iface}";`] : ["const effects = {}; // the program emits nothing"]),
    `import { compile } from ${JSON.stringify(join(root, "src/lang/index.ts"))};`,
    `import { typedExports } from ${JSON.stringify(join(root, "src/lang/host/typed.ts"))};`,
    "// compiled while the component is made, so a host never waits for it",
    `const files: Record<string, string> = ${JSON.stringify(files)};`,
    `const c = typedExports(compile(${JSON.stringify(src)}, { file: ${JSON.stringify(from.file)}, read: (p) => files[p] ?? null }), effects);`,
    ...exported.map((e) => `export const ${e} = c.${e};`),
    "",
  ].join("\n"));
  await componentize(join(out, "entry.ts"), iface, join(out, "wit"), "program", out, name);

  if (check) {
    // Run the program's own script (its at blocks) through the component, then read every
    // watch, and compare effects and answers with the same world implemented in this process.
    const record = plan.effects.map((e) => `export function ${camel(e.name)}(...args) { seen.push(${JSON.stringify(e.effect)} + " " + JSON.stringify(args)); }`);
    const { host, component } = await load(out, name, iface, ["export const seen = [];", ...record, ""].join("\n"));
    const direct: string[] = [];
    const here = typedExports(compile(src, from), Object.fromEntries(plan.effects.map((e) => [camel(e.name), (...args: unknown[]) => direct.push(`${e.effect} ${JSON.stringify(args)}`)])));
    const run = (c: { clock: { step(): unknown; idle(): boolean } }) => { c.clock.step(); for (let n = 0; !c.clock.idle() && n < 200; n++) c.clock.step(); };
    run(component);
    run(here);
    let failed = JSON.stringify(host.seen) !== JSON.stringify(direct);
    console.log(`${failed ? "DIFFERENT" : "same"}  effects: ${host.seen.length}, at tick ${component.clock.now()}`);
    for (const s of plan.signals) {
      // jco gives a list of numbers as a Float64Array: compare the numbers
      const plain = (x: unknown) => JSON.stringify(x, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float64Array) : v));
      const a = plain(component.signals[camel(s.name)]()), b = plain(here.signals[camel(s.name)]());
      if (a !== b) failed = true;
      console.log(`${a === b ? "same" : "DIFFERENT"}  watch ${s.query}: ${a}`);
    }
    if (failed) process.exit(1);
  }
}

// Build Floor's whole runtime as a WebAssembly component, and check it.
//
//   npm run component            build dist-component/floor-runtime.wasm
//   npm run component -- --check also run every example through the component and
//                                compare its effects with the runtime run directly
//
// The component exports component/wit/runtime.wit's `program` interface and imports
// its `host` interface, so any component host (wasmtime, jco, wasmer, a Rust, Go or
// Python program) can load a Floor program into it, send messages, decide when ticks
// happen, and handle effects. It is made with componentize-js, which compiles the
// bundled runtime together with a JavaScript engine (SpiderMonkey) into one module:
// about 16 MB, most of it the engine. Fetched with npx, so it isn't a dependency.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "rolldown";
import { Floor, toJS } from "../src/lang/index.ts";

const root = new URL("..", import.meta.url).pathname;
const out = join(root, "dist-component");
const JCO = ["-y", "@bytecodealliance/jco@1"];
mkdirSync(out, { recursive: true });

await build({
  input: join(root, "component/runtime.ts"),
  external: ["floor:runtime/host@0.1.0"],
  platform: "neutral",
  output: { file: join(out, "runtime.js"), format: "esm" },
  logLevel: "warn",
});
writeFileSync(join(out, "package.json"), '{ "type": "module" }\n');
execFileSync("npx", [...JCO, "componentize", join(out, "runtime.js"), "--wit", join(root, "component/wit"), "--world-name", "runtime", "-o", join(out, "floor-runtime.wasm")], { stdio: "inherit" });

if (process.argv.includes("--check")) {
  // Load the component the way another host would: as a component, through its imports and exports.
  // the transpiled component runs on jco's WASI shims, installed next to it
  execFileSync("npm", ["install", "--prefix", out, "--no-save", "--silent", "--no-audit", "--no-fund", "@bytecodealliance/preview2-shim"], { stdio: "inherit" });
  execFileSync("npx", [...JCO, "transpile", join(out, "floor-runtime.wasm"), "-o", join(out, "js"), "--map", "floor:runtime/host@0.1.0=../host.js", "--quiet"], { stdio: "inherit" });
  writeFileSync(join(out, "host.js"), "export const seen = [];\nexport function effect(name, args, tick) { seen.push(`${tick} ${name} ${args}`); }\n");
  const host = await import(join(out, "host.js"));
  const { program } = await import(join(out, "js/floor-runtime.js"));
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

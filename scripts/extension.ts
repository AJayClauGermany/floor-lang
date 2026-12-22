// Builds the VSCodium extension: npm run extension
//
// dist-vscodium/ gets the extension with the language server bundled in, and from that
// `vsce`, the editor's own packager, makes dist-vscodium/floor.vsix. npx downloads vsce the
// first time; `npm run extension -- --no-package` leaves that step out.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = new URL("..", import.meta.url);
const path = (p: string) => fileURLToPath(new URL(p, root));
const out = path("dist-vscodium");

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const [entry, file, format] of [["src/lsp/server.ts", "server.mjs", "es"], ["editors/vscodium/extension.ts", "extension.cjs", "cjs"]] as const) {
  await build({
    configFile: false, root: path("."), logLevel: "warn", publicDir: false,
    ssr: { noExternal: true },
    build: { ssr: path(entry), outDir: out, emptyOutDir: false, target: "node20", minify: false, rolldownOptions: { external: ["vscode"], output: { format, entryFileNames: file, codeSplitting: false } } },
  });
}
for (const f of ["package.json", "language-configuration.json", "README.md"]) copyFileSync(path(`editors/vscodium/${f}`), `${out}/${f}`);
copyFileSync(path("LICENSE"), `${out}/LICENSE`);

if (!process.argv.includes("--no-package")) {
  const { status } = spawnSync("npx", ["--yes", "@vscode/vsce@4", "package", "--no-dependencies", "--allow-missing-repository", "--out", "floor.vsix"], { cwd: out, stdio: "inherit", shell: process.platform === "win32" });
  if (status) process.exit(status);
}

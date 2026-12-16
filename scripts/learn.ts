// The Learn page in every syntax: npm run learn
//
// examples/00-learn.floor is the whole language in one program, in the default syntax.
// This writes it into docs/learn.md, and into docs/learn/<preset>.floor for every other
// preset, each starting with front matter that names its syntax. Edit the example, then
// run this. When a syntax changes, the change shows up as a diff in those files; the
// tests fail until they are written again (`npm run learn -- --check` only checks).

import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEFAULT_SYNTAX, PRESETS, Syntax, convert } from "../src/lang/index.ts";

const root = new URL("..", import.meta.url);
export const LEARN_SOURCE = "examples/00-learn.floor";
const BEGIN = "<!-- learn:begin (written by npm run learn from examples/00-learn.floor; edit that) -->";
const END = "<!-- learn:end -->";

/** Every file the Learn page is made of, by path from the repository root, with its contents. */
export function learnFiles(): Map<string, string> {
  const src = readFileSync(new URL(LEARN_SOURCE, root), "utf8");
  const out = new Map<string, string>();
  for (const p of PRESETS) {
    if (p.id === DEFAULT_SYNTAX.name) continue;
    // a note at the top, in the default syntax: the conversion writes it in the preset's comments
    const note = `// Generated from ${LEARN_SOURCE} by \`npm run learn\`: edit that file, not this one.\n` +
      `// ${p.label}: ${p.blurb}\n` +
      `// The comments were written for the default syntax; the code is in this one.\n\n`;
    out.set(`docs/learn/${p.id}.floor`, convert(note + src, DEFAULT_SYNTAX, new Syntax(p.options, p.id), { frontMatter: true }));
  }
  const md = readFileSync(new URL("docs/learn.md", root), "utf8");
  const a = md.indexOf(BEGIN), b = md.indexOf(END);
  if (a < 0 || b < a) throw new Error(`docs/learn.md needs the lines\n${BEGIN}\n${END}`);
  out.set("docs/learn.md", md.slice(0, a) + BEGIN + "\n```floor\n" + src.trimEnd() + "\n```\n" + md.slice(b));
  return out;
}

/** Files that are out of date (or missing, or no longer made), by path. */
export function staleLearnFiles(): string[] {
  const want = learnFiles();
  const stale: string[] = [];
  for (const [path, text] of want) {
    let have: string | null = null;
    try { have = readFileSync(new URL(path, root), "utf8"); } catch { /* missing */ }
    if (have !== text) stale.push(path);
  }
  for (const f of readdirSync(new URL("docs/learn/", root))) if (!want.has(`docs/learn/${f}`)) stale.push(`docs/learn/${f}`);
  return stale;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--check")) {
    const stale = staleLearnFiles();
    if (stale.length) {
      console.error(`Out of date: ${stale.join(", ")}. Run npm run learn.`);
      process.exit(1);
    }
    console.log("The Learn page is up to date.");
  } else {
    mkdirSync(new URL("docs/learn/", root), { recursive: true });
    const want = learnFiles();
    for (const f of readdirSync(new URL("docs/learn/", root))) if (!want.has(`docs/learn/${f}`)) rmSync(new URL(`docs/learn/${f}`, root));
    for (const [path, text] of want) writeFileSync(new URL(path, root), text);
    console.log(`Wrote ${[...want.keys()].join(", ")}`);
  }
}

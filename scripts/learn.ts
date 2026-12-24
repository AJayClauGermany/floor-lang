// The Learn page: npm run learn
//
// examples/00-learn.floor is the whole language in one program. This writes it into
// docs/learn.md. Edit the example, then run this: the tests fail until the page is written
// again (`npm run learn -- --check` only checks).

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("..", import.meta.url);
export const LEARN_SOURCE = "examples/00-learn.floor";
export const LEARN_PAGE = "docs/learn.md";
const BEGIN = "<!-- learn:begin (written by npm run learn from examples/00-learn.floor; edit that) -->";
const END = "<!-- learn:end -->";

const page = () => readFileSync(new URL(LEARN_PAGE, root), "utf8");

/** The page with the program as it is now. */
export function learnPage(): string {
  const src = readFileSync(new URL(LEARN_SOURCE, root), "utf8"), md = page();
  const a = md.indexOf(BEGIN), b = md.indexOf(END);
  if (a < 0 || b < a) throw new Error(`${LEARN_PAGE} needs the lines\n${BEGIN}\n${END}`);
  return md.slice(0, a) + BEGIN + "\n```floor\n" + src.trimEnd() + "\n```\n" + md.slice(b);
}

export const learnPageIsStale = () => page() !== learnPage();

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes("--check")) {
    writeFileSync(new URL(LEARN_PAGE, root), learnPage());
    console.log(`Wrote ${LEARN_PAGE}`);
  } else if (learnPageIsStale()) {
    console.error(`${LEARN_PAGE} is out of date. Run npm run learn.`);
    process.exit(1);
  } else console.log("The Learn page is up to date.");
}

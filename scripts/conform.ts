// Tests a runtime against the specification (spec/README.md):
//
//   npm run conform                                 the JavaScript runtime
//   npm run conform -- --candidate time/ values/   candidates and what is stable, and only these cases
//   npm run conform -- --candidate -- ./floor-rs conform  any other runtime, by its command
//   npm run conform -- --rules                      the rules, and the cases there are for each
//
// The runtime is started once. It gets a request on each line and writes its answer to it on
// one line (spec/conformance/README.md). Exits with 1 if a case fails, and also if a runtime
// doesn't have something that isn't experimental.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Answer, Request } from "../src/conformance/protocol.ts";
import { LEVELS, judge, loadSuite, requestsOf, type Verdict } from "../src/conformance/suite.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const JAVASCRIPT = [process.execPath, "--experimental-transform-types", "--no-warnings", `${root}src/conformance/javascript.ts`];
/** How long a runtime may take for one request, the first time with starting up. */
const PATIENCE = 20_000;

/** A runtime that is running, and started again if it breaks off. */
class Subject {
  private child?: ReturnType<typeof spawn>;
  private waiting?: (line: string | null) => void;
  constructor(private command: string[]) {}

  private start() {
    const child = this.child = spawn(this.command[0], this.command.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
    const gone = () => { if (this.child === child) { this.child = undefined; this.waiting?.(null); } };
    child.on("error", (e) => { console.error(`${this.command[0]}: ${e.message}`); gone(); });
    child.on("close", gone);
    child.stdin!.on("error", () => {}); // it closed its input: `close` follows
    createInterface({ input: child.stdout! }).on("line", (line) => { if (this.child === child) this.waiting?.(line); });
  }

  /** Its answer, or what went wrong. */
  async ask(request: Request): Promise<Answer | string> {
    if (!this.child) this.start();
    let timer: NodeJS.Timeout | undefined;
    const line = await new Promise<string | null | undefined>((done) => {
      this.waiting = done;
      timer = setTimeout(() => done(undefined), PATIENCE);
      this.child!.stdin!.write(`${JSON.stringify(request)}\n`);
    });
    clearTimeout(timer);
    this.waiting = undefined;
    if (typeof line !== "string") { this.stop(); return line === null ? "the runtime broke off without an answer" : `no answer in ${PATIENCE / 1000} seconds`; }
    try { return JSON.parse(line) as Answer; } catch { return `its answer isn't JSON: ${line.slice(0, 200)}`; }
  }

  stop() { const { child } = this; this.child = undefined; child?.kill(); }
}

const args = process.argv.slice(2), split = args.indexOf("--");
const command = split < 0 ? JAVASCRIPT : args.slice(split + 1), own = split < 0 ? args : args.slice(0, split);
const unknown = own.find((a) => a.startsWith("--") && !["--stable", "--candidate", "--rules"].includes(a));
if (unknown || !command.length) {
  console.error(`${unknown ? `unknown option ${unknown}\n` : ""}usage: npm run conform -- [--candidate | --stable] [--rules] [start of a case's name ...] [-- <command of a runtime>]`);
  process.exit(2);
}
const suite = loadSuite(`${root}spec`);
if (own.includes("--rules")) {
  for (const r of suite.rules.values()) {
    const cases = suite.cases.filter((c) => c.expected.rules.includes(r.id)).map((c) => c.name);
    console.log(`${r.id} (${r.status})  spec/${r.file}:${r.line}${cases.length ? `\n    ${cases.join(", ")}` : ""}`);
  }
  process.exit(0);
}
const names = own.filter((a) => !a.startsWith("--"));
const least = LEVELS.indexOf(own.includes("--stable") ? "stable" : own.includes("--candidate") ? "candidate" : "experimental");
const cases = suite.cases.filter((c) => LEVELS.indexOf(c.level) <= least && (!names.length || names.some((n) => c.name.startsWith(n))));
if (!cases.length) { console.error("There are no such cases"); process.exit(2); }

const subject = new Subject(command);
const count = { passed: 0, failed: 0, unsupported: 0 };
let missing = 0;
for (const c of cases) {
  const answers: Answer[] = [];
  let verdict: Verdict | undefined;
  for (const request of requestsOf(c)) {
    const a = await subject.ask(request);
    if (typeof a === "string") { verdict = { result: "failed", why: [a] }; break; }
    answers.push(a);
  }
  verdict ??= judge(c, answers);
  count[verdict.result]++;
  if (verdict.result === "unsupported" && c.level !== "experimental") missing++;
  if (verdict.result === "passed") continue;
  console.log(`${verdict.result === "failed" ? "✗" : "–"} ${c.name}: ${c.expected.about} [${c.expected.rules.join(", ")}]`);
  for (const w of verdict.result === "failed" ? verdict.why : [`not supported: ${verdict.why}`]) console.log(`    ${w}`);
}
subject.stop();
console.log(`${count.passed} of ${cases.length} cases passed${count.failed ? `, ${count.failed} failed` : ""}${count.unsupported ? `, ${count.unsupported} not supported (${count.unsupported - missing} of them experimental)` : ""}`);
process.exit(count.failed || missing ? 1 : 0);

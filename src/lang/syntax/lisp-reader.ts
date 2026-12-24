import { FloorError, type Loc } from "../core/errors.ts";

/** Atoms keep their source spelling. A group is identified by its opening bracket. */
export interface Form {
  text: string;
  items: Form[];
  loc: Loc;
}

/** Whether a test's query is being read: then `at` and `given` are goals in a comprehension too. */
export let asking = false;
export function whileAsking<T>(read: () => T, on = true): T {
  const saved = asking;
  asking = on;
  try { return read(); } finally { asking = saved; }
}

export function fail(f: Form, message: string): never {
  throw new FloorError(message, f.loc, "syntax");
}

export function name(f: Form): string {
  if (!/^\??[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(f.text)) fail(f, "Expected a Floor name");
  return f.text.replace(/^\?/, "");
}

export function str(f: Form): string {
  if (!f.text.startsWith('"')) fail(f, "Expected a string");
  try { return JSON.parse(f.text); }
  catch { return fail(f, "Invalid string escape"); }
}

export function list(f: Form, delimiter = "("): Form[] {
  if (f.text !== delimiter) fail(f, `Expected a group starting with '${delimiter}'`);
  return f.items;
}

export function head(f: Form): string { return f.items[0]?.text ?? ""; }

export function check(f: Form, min: number, max = min): void {
  if (f.items.length < min || f.items.length > max) {
    const count = max === min ? min : max === Infinity ? `at least ${min}` : `${min} to ${max}`;
    fail(f, `Expected ${count} items in ${f.text}${head(f)}..., got ${f.items.length}`);
  }
}

export function block(start: string, lines: string[]): string {
  return start + lines.map(line => "\n  " + line.replaceAll("\n", "\n  ")).join("") + ")";
}

export function readForms(src: string, comment?: (offset: number, text: string) => void): Form[] {
  const forms: Form[] = [], stack: Form[] = [];
  let line = 1, lineStart = 0;
  const tokens = /\n|[^\S\n]+|;[^\n]*|"(?:[^"\\\n]|\\.)*"?|[()[\]{}:]|[^\s;"()[\]{}:]+/g;
  for (const match of src.matchAll(tokens)) {
    const text = match[0], offset = match.index;
    if (text === "\n") { line++; lineStart = offset + 1; continue; }
    if (/^\s/.test(text)) continue;
    if (text.startsWith(";")) { comment?.(offset, text.slice(1).trimEnd()); continue; }
    const loc = { line, col: offset - lineStart + 1, offset, end: offset + text.length };
    const f: Form = { text, loc, items: [] };
    if (")]}".includes(text)) {
      const open = stack.pop();
      if (!open || "([{".indexOf(open.text) !== ")]}".indexOf(text)) fail(f, `Unexpected '${text}'`);
      open.loc.end = loc.end;
      continue;
    }
    if (text.startsWith('"')) str(f);
    (stack.at(-1)?.items ?? forms).push(f);
    if ("([{".includes(text)) {
      if (stack.length >= 256) fail(f, "Forms nested too deeply");
      stack.push(f);
    }
  }
  const open = stack.at(-1);
  if (open) fail(open, `Unclosed '${open.text}'`);
  return forms;
}

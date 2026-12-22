// Programs the browser saved before `pub` existed.

import { FloorError } from "../lang/core/errors.ts";
import { readSource, type Syntax } from "../lang/syntax/index.ts";

/**
 * Bring a program written before `pub` up to date. Everything in an actor was public then
 * unless it said `private` (spelled `word`), and now it is private unless it says `pub`.
 * Text that can't be read is returned as it is.
 */
export function markPublic(text: string, from: Syntax, word = "private"): string {
  try {
    const { syntax, frontMatter } = readSource(text, from);
    const lines = text.split("\n"), top = frontMatter?.lines ?? 0;
    const head = lines.slice(0, top).map((l) => l + "\n").join("");
    let body = lines.slice(top).join("\n");
    const hidden = new Set<number>(); // where the private members start
    const old = new RegExp(syntax.options.lisp ? `(?<=\\()${word}(?=\\s)` : `${word}\\s+`, "y");
    let prog;
    while (!prog) {
      try { prog = syntax.parse(body); } catch (e) {
        // `private` is no longer a word, so the parser stops at each one in turn
        if (!(e instanceof FloorError) || !e.loc) throw e;
        const at = e.loc.offset;
        old.lastIndex = syntax.options.lisp ? at + 1 : at;
        if (!old.test(body)) throw e;
        body = body.slice(0, at) + body.slice(at).replace(word, syntax.options.lisp ? "state" : "").replace(/^\s+/, "");
        hidden.add(at);
      }
    }
    for (const d of prog.decls) {
      if (d.k !== "actor") continue;
      if (d.params.length) d.pubs = d.params.map((_, i) => i);
      for (const m of [...d.state, ...d.handlers]) if (!hidden.has(m.loc.offset)) m.pub = true;
    }
    return head + syntax.print(prog);
  } catch { return text; }
}

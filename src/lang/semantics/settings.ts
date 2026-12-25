// What a program says of the runtime it is for, in the comments at its top:
//
//   // runtime: effects heater(room, power), notify(text)
//   // runtime: steps 50000000
//
// They are comments, so a program is the same program without them, and another runtime can
// pass over them. A tool that only shows effects knows those named here too, and `steps` is how
// many calls one call may make unless the host says. A mistake in one is a warning.

import { FloorError, type Loc } from "../core/errors.ts";
import { near } from "./events.ts";

export interface Settings {
  /** The effects of the runtime, as written, one text for each comment (see offers.ts). */
  effects: { text: string; loc: Loc }[];
  /** How many calls one call may make (RuntimeOptions.stepLimit). */
  steps?: number;
  problems: FloorError[];
}

const KEYS = ["effects", "steps"];

/** A notation, as far as its comments go. */
interface Notation { options: { comments: "slash" | "hash" | "dash"; lisp?: unknown } }

/** The settings in the comments above a program's first word. `body` is without front matter, which is blank (readSource). */
export function settingsOf(body: string, { options: o }: Notation): Settings {
  const out: Settings = { effects: [], problems: [] };
  const mark = o.lisp ? ";+" : { slash: "\\/\\/", hash: "#", dash: "--" }[o.comments];
  const comment = new RegExp(`\\s*(?:${mark}(.*)${!o.lisp && o.comments === "slash" ? "|\\/\\*([^]*?)\\*\\/" : ""})`, "y");
  const setting = /^[ \t]*runtime:[ \t]*([a-z_]+)(?![A-Za-z0-9_])[ \t]*(.*?)[ \t\r]*$/;
  let end = 0;
  for (let m; (m = comment.exec(body)); end = comment.lastIndex) {
    const text = m[1] ?? m[2], found = setting.exec(text);
    if (!found) continue;
    const [, key, value] = found, at = end + m[0].indexOf(text) + text.indexOf("runtime:");
    const loc = locAt(body, at, at + text.slice(text.indexOf("runtime:")).trimEnd().length);
    const wrong = (message: string) => out.problems.push(new FloorError(message, loc, "check"));
    if (key === "effects") {
      if (value) out.effects.push({ text: value, loc });
      else wrong("Name the effects of the runtime this program is for, as in runtime: effects heater(room, power), notify(text)");
    } else if (key === "steps") {
      const n = Number(value.replaceAll("_", ""));
      if (!(Number.isInteger(n) && n > 0)) wrong("'steps' is how many calls one call may make: a whole number above 0, as in runtime: steps 50000000");
      else if (out.steps !== undefined) wrong("'steps' is given twice, and the first one counts");
      else out.steps = n;
    } else {
      const close = near(key, KEYS);
      if (close) wrong(`A comment can't set '${key}'${close}`); // and anything else is only a comment
    }
  }
  // one that is further down looks as if it did something
  for (const m of body.slice(end).matchAll(new RegExp(`^[ \\t]*${mark}[ \\t]*(runtime:[ \\t]*(?:${KEYS.join("|")})[ \\t].*)$`, "gm"))) {
    const at = end + m.index + m[0].indexOf("runtime:");
    out.problems.push(new FloorError("This is only read above the program's first line", locAt(body, at, at + m[1].trimEnd().length), "check"));
  }
  return out;
}

function locAt(src: string, offset: number, end: number): Loc {
  const above = src.slice(0, offset).split("\n");
  return { line: above.length, col: above.at(-1)!.length + 1, offset, end };
}

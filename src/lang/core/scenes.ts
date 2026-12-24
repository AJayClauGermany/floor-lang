// The `at` blocks that have a name in place of a tick: `at "The storm" { … }`. They run in
// the order they are written, one a tick. Tests can name them, also before they are written.
//
// A test can have some of its own (model.ts, TestItem). One with a name the program uses
// takes that one's place, and its tick. A new name comes after the program's last. The same
// goes for what one query has of its own, `q given { … }`.

import { FloorError, type Loc } from "./errors.ts";
import type { Decl, TestItem, TestQuery } from "./model.ts";

type Scenes = Map<string, number>;

const MIXED = "Use either names or numbers for 'at' blocks, not both";

/** Give every named block its tick, and everything in a test that names one. Changes `decls`. */
export function numberScenes(decls: Decl[]) {
  const scenes: Scenes = new Map();
  let numbered = false;
  for (const d of decls) {
    if (d.k !== "at") continue;
    if (!d.scene) { numbered = true; continue; }
    if (scenes.has(d.label!)) throw new FloorError(`There are two 'at' blocks called "${d.label}"`, d.loc, "syntax");
    d.tick = scenes.size + 1;
    scenes.set(d.label!, d.tick);
  }
  if (numbered && scenes.size) throw new FloorError(MIXED, decls.find((d) => d.k === "at" && !d.scene)!.loc, "syntax");
  for (const d of decls) if (d.k === "test") inTest(d.items, scenes, numbered ? "numbers" : scenes.size ? "names" : undefined);
}

function inTest(items: TestItem[], outer: Scenes, uses: "names" | "numbers" | undefined) {
  const scenes = new Map(outer), own = new Set<string>();
  for (const it of items) {
    if (it.k !== "given" || it.decl.k !== "at") continue;
    const d = it.decl;
    const mine = d.scene ? "names" : "numbers";
    if ((uses ??= mine) !== mine) throw new FloorError(`${MIXED}: there are ${uses} already`, d.loc, "syntax");
    if (!d.scene) continue;
    if (own.has(d.label!)) throw new FloorError(`There are two 'at' blocks called "${d.label}"`, d.loc, "syntax");
    own.add(d.label!);
    d.tick = scenes.get(d.label!) ?? scenes.size + 1;
    scenes.set(d.label!, d.tick);
  }
  const at = (name: string, loc: Loc) => {
    const tick = scenes.get(name);
    if (tick === undefined) throw new FloorError(`There is no 'at' block called "${name}"`, loc, "syntax");
    return tick;
  };
  /** A query, with those in its comprehensions. */
  const query = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(query); return; }
    const it = x as TestQuery;
    if (it.k === "given") { inTest([...it.setup, { k: "expect", neg: false, body: it.items, loc: it.loc }], scenes, uses); return; }
    if (it.k === "at" && it.sceneName !== undefined) it.tick = { k: "num", v: at(it.sceneName, it.loc), loc: it.tick.loc };
    for (const [k, v] of Object.entries(it)) if (k !== "loc") query(v);
  };
  for (const it of items) {
    if (it.k === "expect") {
      if (it.sceneName !== undefined) it.at = at(it.sceneName, it.loc);
      query(it.body);
    } else if (it.k === "without") {
      if (it.sceneName !== undefined) it.tick = at(it.sceneName, it.loc);
    }
  }
}

// The effects a runtime offers. A program asks for something to happen outside it with
// `emit`, and the runtime it runs in decides what that means, so the runtime also says what
// there is to ask for: `print(text)`, `heater(room: String, power)`. An `emit` of anything
// else is an error before the program runs, whether it is a typo or something this runtime
// can't do.
//
// A program for another runtime names that one's effects in a comment at its top, so the tools
// that only show effects (the command line, the editor, the playground) know them too:
//
//   // runtime: effects heater(room, power), notify(text)

import { FloorError } from "../core/errors.ts";
import type { Annotations, Decl, Program, Stmt } from "../core/model.ts";
import { eachEmit, near } from "./events.ts";

/** An effect, and what it is given if the runtime says so. */
export interface Offer { name: string; params?: string[]; types?: Annotations }

/** What the tools here offer: they show it. */
export const JS_EFFECTS: readonly string[] = ["print(text)"];

/** Read `name` or `name(param: Type, …)`, with the notation's own parameters. */
export function readOffer(text: string, parse: (src: string) => Program): Offer {
  const t = text.trim();
  if (/^[a-z_][A-Za-z0-9_]*$/.test(t)) return { name: t };
  let d: Decl | undefined;
  try { [d] = /^[a-z_][A-Za-z0-9_]*\s*\(/.test(t) ? parse(`fn ${t} is 0`).decls : []; } catch { /* below */ }
  if (d?.k !== "fn" || d.pats) throw new FloorError(`'${t}' doesn't name an effect: write its name, and what it is given if you like, as in heater(room: String, power)`);
  return { name: d.name, params: d.params, ...(d.types ? { types: d.types } : {}) };
}

/** Commas outside parentheses separate effects. */
export const splitOffers = (text: string): string[] => text.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean);

/** Every `emit` of something that isn't offered, or that isn't given what it takes. `listed` is for a tool, which a program can tell of more. */
export function checkOffers(code: Decl[] | Stmt[], offers: ReadonlyMap<string, Offer>, listed: boolean): FloorError[] {
  const out: FloorError[] = [];
  const names = [...offers.keys()];
  const has = names.length ? `It has ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ` : ""}${names.at(-1)}` : "It has none";
  eachEmit(code, (s) => {
    const o = offers.get(s.name);
    if (!o) {
      const close = near(s.name, names);
      out.push(new FloorError(`This runtime has no effect '${s.name}'${close || `. ${has}`}${listed && !close ? `. If the program is for a runtime that does, name it in a comment at the top, runtime: effects ${s.name}` : ""}`, s.loc, "check"));
    } else if (o.params && o.params.length !== s.args.length) {
      out.push(new FloorError(`${o.name}(${o.params.join(", ")}) takes ${o.params.length} argument${o.params.length === 1 ? "" : "s"} but got ${s.args.length}`, s.loc, "check"));
    }
  });
  return out;
}

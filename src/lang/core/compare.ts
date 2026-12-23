// Structural comparison of semantic models.
//
// Two programs are "the same program" when their models are equal ignoring spans
// and comments. This is the test that makes a syntax change safe: parse a program
// in one notation, print it in another, parse it back, and compare.

import type { Program, Trivia } from "./model.ts";

const METADATA = new Set(["loc", "c", "order", "dot", "written", "asRelation", "asRecord", "patch", "sceneName", "bare"]);

/** A canonical JSON string of a model value, without spans, comments or print hints. */
export function canonical(x: unknown): string {
  return JSON.stringify(strip(x));
}

function strip(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(strip);
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(x).sort()) {
      if (METADATA.has(k)) continue;
      const v = (x as Record<string, unknown>)[k];
      if (v === undefined) continue;
      out[k] = strip(v);
    }
    return out;
  }
  return x;
}

export function samePrograms(a: Program, b: Program): boolean {
  return canonical(a) === canonical(b);
}

/** Every comment in a model, in document order (blank lines dropped). */
export function commentsOf(x: unknown): string[] {
  const out: string[] = [];
  const visit = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const c = o.c as Trivia | undefined;
    if (c?.before) for (const t of c.before) if (t !== null) out.push(t.trim());
    for (const k of Object.keys(o)) if (!METADATA.has(k)) visit(o[k]);
    if (c?.after !== undefined) out.push(c.after.trim());
    if (c?.trailing) for (const t of c.trailing) if (t !== null) out.push(t.trim());
  };
  visit(x);
  return out;
}

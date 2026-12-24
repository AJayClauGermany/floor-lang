// The Why tab: why a fact holds at the selected tick, or why it doesn't.
import { FloorError } from "../lang/index.ts";
import type { Loc, CompiledProgram, Runtime, Value, Why, WhyNot, Premise, Pattern, Origin, TickRecord } from "../lang/index.ts";

/** What the Why tab explains: facts matching a pattern, or a whole query. */
export type WhyTarget = { rel: string; pattern: Pattern; /** a question that is asked where this fact is, if it isn't at the selected tick */ there?: string } | { src: string };

export interface WhyHelpers {
  lisp?: boolean;
  esc: (s: string) => string;
  val: (v: Value) => string;
  sendHtml: (to: string, name: string, args: Value[]) => string;
  /** A place in the program, as a link to it where there is one. */
  line: (loc: Loc) => string;
  /** Register a target and get the index its link carries in data-why. */
  link: (t: WhyTarget) => number;
  /** The question that says which tick or world is looked at, if it isn't the selected tick. */
  there?: string;
}

/** The last answer to where a question is asked, since the tab is drawn often and another world has to run. */
let last: { rt: Runtime; tick: number; src: string; at: ReturnType<Runtime["elsewhere"]> } | null = null;
function elsewhere(rt: Runtime, src: string) {
  if (last?.rt !== rt || last.tick !== rt.tick || last.src !== src) last = { rt, tick: rt.tick, src, at: rt.elsewhere(src) };
  return last.at;
}

export function renderWhy(rt: Runtime, prog: CompiledProgram, tick: number, target: WhyTarget | null, canBack: boolean, h: WhyHelpers): string {
  const { esc } = h;
  const examples = h.lisp ? "(knows @ana s)   ·   (together @dov x)" : "knows(@ana, s)   ·   together(@dov, x)";
  let out = `<form id="whyform" class="whyform" autocomplete="off"><label class="sr" for="whyq">A fact or a query</label>` +
    `<input id="whyq" spellcheck="false" placeholder="${examples}   ·   any query" value="${target && "src" in target ? esc(target.src) : ""}">` +
    `<button type="submit">Why?</button></form>`;
  if (!target) {
    return out + `<p class="muted">Click a row in the State, Shown or Tick tab, or type a fact above, to see why it holds at tick ${tick}: ` +
      `the rule and facts that give it, down to the facts the program started with and the messages that changed them. ` +
      `If it doesn't hold, you see the first part of each rule that ruled it out.</p>`;
  }
  if (canBack) out += `<button class="whyback" data-whyback>← Back</button>`;
  try {
    let src = "src" in target ? target.src : "";
    const asked = "src" in target ? src : target.there;
    const at = asked === undefined ? null : elsewhere(rt, asked);
    if (at) {
      out += `<p class="muted small">At tick ${at.tick}${at.rt === rt ? "" : ` of another world, the one of <code>${esc(asked!)}</code>`}.</p>`;
      ({ rt, tick, src } = at);
      ({ prog } = rt);
      const { link } = h;
      h = { ...h, there: asked, link: (t) => link("src" in t ? t : { ...t, there: asked }) };
    } else out += `<p class="muted small">At tick ${tick}. Pick another tick on the timeline to ask again there.</p>`;
    if ("src" in target) {
      const w = rt.whyNot(src, tick);
      if (w.rel) return out + renderFacts(rt, prog, tick, { rel: w.rel, pattern: w.pattern }, h);
      if (w.present.length) {
        return out + `<p><code>${esc(src)}</code> has ${w.present.length}${w.present.length >= 20 ? "+" : ""} answer${w.present.length === 1 ? "" : "s"} at tick ${tick}. Click a fact to see why it holds.</p>`;
      }
      return out + renderWhyNot(rt, w, tick, h);
    }
    return out + renderFacts(rt, prog, tick, target, h);
  } catch (e) {
    return out + `<div class="errbox">${esc(e instanceof FloorError || e instanceof Error ? e.message : String(e))}</div>`;
  }
}

function renderFacts(rt: Runtime, prog: CompiledProgram, tick: number, t: { rel: string; pattern: Pattern }, h: WhyHelpers): string {
  const w = rt.whyNotFact(t.rel, t.pattern, tick);
  if (!w.present.length) return renderWhyNot(rt, w, tick, h);
  const shown = w.present.slice(0, 3);
  let out = shown.length > 1 ? `<p class="muted">${w.present.length}${w.present.length >= 20 ? "+" : ""} facts match ${h.esc(w.text)}; the first ${shown.length} are explained.</p>` : "";
  for (const tuple of shown) out += `<div class="why">${node(rt, prog, rt.whyFact(t.rel, tuple, tick, { depth: 8, nodes: 80 }), 0, h)}</div>`;
  return out;
}

function origin(rt: Runtime, tick: number, o: Origin | undefined, h: WhyHelpers): string {
  if (!o) return "";
  const m = o.message !== undefined ? rt.history[tick].messages[o.message] : undefined;
  return m ? ` by <span class="mono">${h.sendHtml(m.to.id, m.name, m.args)}</span>` : ` by ${h.esc(o.from)}`;
}

/** A tick, as a link to it on the timeline, if it is one of this run. */
const tickLink = (t: number, h: WhyHelpers) => (h.there === undefined ? `<a href="#" data-t="${t}">tick ${t}</a>` : `tick ${t}`);

function how(rt: Runtime, w: Why, h: WhyHelpers): string {
  const x = w.how;
  switch (x.k) {
    case "fact": return `a fact, ${h.line(x.loc)}`;
    case "clock": return "the clock";
    case "event": return x.rel === "received" ? "a message handled this tick" : x.rel === "emitted" ? "emitted this tick" : "why this tick was rejected";
    case "prev": return `it held at the end of ${tickLink(x.tick, h)}`;
    case "spawned": return x.since === 0 ? "set when the actor was spawned" : `set when the actor was spawned at ${tickLink(x.since, h)}`;
    case "input": return x.since === 0 ? "there from the start" : `inserted at ${tickLink(x.since, h)}${origin(rt, x.since, x.by, h)}`;
    case "state": {
      const r: TickRecord = rt.history[x.since];
      const ms = x.messages.map((i) => `<span class="mono">${h.sendHtml(r.messages[i].to.id, r.messages[i].name, r.messages[i].args)}</span>`);
      return `actor state since ${tickLink(x.since, h)}${ms.length ? `, handling ${ms.join(", ")}` : ""}`;
    }
    case "unknown": return h.esc(x.reason);
    case "rule": {
      const line = h.line(x.loc);
      if (x.library) return `by the library's rule <span class="mono">${h.esc(x.library)}</span>, used at ${line}`;
      return x.view ? `its query holds (${line})` : `by the rule at ${line}`;
    }
  }
}

function bindings(bs: [string, Value][], h: WhyHelpers): string {
  return bs.map(([n, v]) => `${h.esc(n)} = ${h.val(v)}`).join(", ");
}

function node(rt: Runtime, prog: CompiledProgram, w: Why, depth: number, h: WhyHelpers): string {
  const { esc } = h;
  const isView = !!prog.rels.get(w.rel)?.view;
  const info = prog.rels.get(w.rel);
  let text = factHtml(info?.of ?? w.rel, w.tuple, h);
  if (info?.kind === "prev") {
    text = `${esc(prog.frontend?.word("prev") ?? "prev")} ${text}`;
    if (h.lisp) text = `(${text})`;
  }
  const fact = isView ? `<strong>${esc(w.text)}</strong>` : `<span class="mono">${text}</span>`;
  const line = `${fact} <span class="how">${how(rt, w, h)}</span>`;
  if (w.how.k === "prev" && w.how.why) return `<details ${depth < 3 ? "open" : ""}><summary class="whyline">${line}</summary><ul><li>${node(rt, prog, w.how.why, depth + 1, h)}</li></ul></details>`;
  if (w.how.k !== "rule") return `<div class="whyline leaf">${line}</div>`;
  const r = w.how;
  let kids = r.bindings.length ? `<div class="muted small">with ${bindings(r.bindings, h)}</div>` : "";
  kids += `<ul>` + r.premises.map((p) => `<li>${premise(rt, prog, p, depth, h)}</li>`).join("") + `</ul>`;
  return `<details ${depth < 3 ? "open" : ""}><summary class="whyline">${line}</summary>${kids}</details>`;
}

function premise(rt: Runtime, prog: CompiledProgram, p: Premise, depth: number, h: WhyHelpers): string {
  const { esc } = h;
  if (p.k === "fact") {
    if (p.why) return node(rt, prog, p.why, depth + 1, h);
    return `<div class="whyline leaf"><span class="mono">${factHtml(p.rel, p.tuple, h)}</span> <button class="linkish" data-why="${h.link({ rel: p.rel, pattern: p.tuple })}">why?</button></div>`;
  }
  if (p.k === "absent") {
    return `<div class="whyline leaf"><span class="ok">✓</span> <span class="mono">${esc(p.item)}</span> <span class="how">no <button class="linkish mono" data-why="${h.link({ rel: p.rel, pattern: p.pattern })}">${esc(p.text)}</button></span></div>`;
  }
  return `<div class="whyline leaf"><span class="ok">✓</span> <span class="mono">${esc(p.item)}</span>${p.values.length ? ` <span class="how">${bindings(p.values, h)}</span>` : ""}</div>`;
}

function factHtml(rel: string, t: readonly (Value | null)[], h: WhyHelpers): string {
  const args = t.map((v) => v === null ? "_" : h.val(v));
  return h.lisp ? `(${[h.esc(rel), ...args].join(" ")})` : `${h.esc(rel)}(${args.join(", ")})`;
}

function renderWhyNot(rt: Runtime, w: WhyNot, tick: number, h: WhyHelpers): string {
  const { esc } = h;
  let out = `<div class="why"><p><span class="mono">${esc(w.text)}</span> does not hold at tick ${tick}.</p>`;
  if (w.input) {
    const r = w.removed;
    if (r?.kind === "event") out += `<p>It was at ${tickLink(r.tick - 1, h)}, and an event holds for one tick.</p>`;
    else if (r?.kind === "clock") out += `<p>The clock moved on at ${tickLink(r.tick, h)}.</p>`;
    else if (r?.kind === "state") {
      const ms = (r.messages ?? []).map((i) => rt.history[r.tick].messages[i]).map((m) => `<span class="mono">${h.sendHtml(m.to.id, m.name, m.args)}</span>`);
      out += `<p>The actor's state changed at ${tickLink(r.tick, h)}${ms.length ? `, handling ${ms.join(", ")}` : ""}.</p>`;
    } else if (r?.kind === "replaced") {
      out += `<p><span class="mono">${factHtml(w.rel, r.with!, h)}</span> replaced it at ${tickLink(r.tick, h)}${origin(rt, r.tick, r.by, h)}: <code>${esc(w.rel)}</code> has one row per key.</p>`;
    } else if (r) out += `<p>It was deleted at ${tickLink(r.tick, h)}${origin(rt, r.tick, r.by, h)}.</p>`;
    else out += `<p>It is not a fact of the program, and nothing has inserted it.</p>`;
    return out + `</div>`;
  }
  if (w.undef?.length) {
    out += `<p><strong>Undefined</strong>: neither true nor false. ${w.undef.slice(0, 3).map((t) => `<span class="mono">${factHtml(w.rel, t, h)}</span>`).join(", ")} depends on itself through <code>not</code>, and nothing founds an answer either way (the well-founded semantics). ` +
      `Checks, reactions and <code>show</code> don't count it as holding; a rule that reads it is undefined too.</p>`;
    if (!w.rules.length) return out + `</div>`;
    out += `<p class="muted">What each rule needs that is not certain:</p>`;
  }
  if (w.beaten) {
    const b = w.beaten;
    return out + `<p><code>${esc(w.rel)}</code> keeps the ${b.fn === "min" ? "smallest" : "largest"} <code>${esc(b.col)}</code>, and <button class="linkish mono" data-why="${h.link({ rel: w.rel, pattern: [...b.tuple] })}">${factHtml(w.rel, b.tuple, h)}</button> has a ${b.fn === "min" ? "smaller" : "larger"} one.</p></div>`;
  }
  if (!w.rules.length) return out + `<p>No rule gives <code>${esc(w.rel)}</code>.</p></div>`;
  if (w.rules.length > 1) out += `<p class="muted">Every rule that could give it is ruled out:</p>`;
  for (const m of w.rules) {
    out += `<div class="miss">`;
    if (m.rule >= 0) out += `<div>${h.line(m.loc)} <span class="mono">${esc(m.src)}</span></div>`;
    if (m.item) out += `<div>stops at <span class="mono bad">${esc(m.item)}</span></div>`;
    out += `<div>${esc(m.reason)}.</div>`;
    if (m.tried.length && m.tried.some((b) => b.length)) out += `<div class="muted small">tried ${m.tried.map((b) => bindings(b, h) || "no bindings").join(" · ")}</div>`;
    if (m.next) {
      const n = m.next;
      const idx = h.link(n.k === "why" ? { rel: n.rel, pattern: n.tuple } : { rel: n.rel, pattern: n.pattern });
      out += `<div><button class="linkish" data-why="${idx}">${n.k === "why" ? "Why does" : "Why doesn't"} ${esc(n.text)} hold?</button></div>`;
    }
    out += `</div>`;
  }
  return out + `</div>`;
}

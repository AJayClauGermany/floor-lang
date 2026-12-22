// EXPERIMENTAL. A page to look at docs/list-comprehensions.md in the playground's editor:
//   npx vite experiments/preview
// It isn't part of the playground's build.

import "../../src/playground/style.css";
import "./style.css";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { createEditor } from "../../src/playground/editor.ts";
import { CompileErrors, DEFAULT_SYNTAX, Runtime, compileModel, runTests, show } from "../../src/lang/index.ts";
import { keepLists } from "../comprehensions.ts";
import LIBRARY from "../library/text-and-lists.floor?raw";
import { MORE, OPTIONS, SOLUTIONS, TRY } from "./examples.ts";

const $ = (id: string) => document.getElementById(id)!;

// ---------- the editor's cue: `for` over a list ----------

const cue = $("cue") as HTMLInputElement;
const recolour = StateEffect.define<null>();
const overList = Decoration.mark({ class: "cm-over-list" });
/** Each `for` whose first source is a list: a pattern, then `in`. */
const marks = (view: EditorView): DecorationSet => cue.checked
  ? Decoration.set([...view.state.doc.toString().matchAll(/\bfor(?= (?:\[[^\]]*\]|\w+) in\b)/g)].map((m) => overList.range(m.index, m.index + 3)))
  : Decoration.none;
const cuePlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = marks(view); }
  update(u: ViewUpdate) { if (u.docChanged || u.transactions.some((t) => t.effects.some((e) => e.is(recolour)))) this.decorations = marks(u.view); }
}, { decorations: (p) => p.decorations });

// ---------- the lines that a pair's two sides don't share ----------

const setChanged = StateEffect.define<{ other: string; cls: string }>();
const changed = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setChanged)) {
      const theirs = new Set(e.value.other.split("\n")), out = [];
      for (let i = 1; i <= tr.state.doc.lines; i++) {
        const l = tr.state.doc.line(i);
        if (l.text.trim() && !theirs.has(l.text)) out.push(Decoration.line({ class: e.value.cls }).range(l.from));
      }
      deco = Decoration.set(out);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const views: EditorView[] = [];
function editor(parent: HTMLElement, doc: string, label: string, onChange: (src: string) => void) {
  const e = createEditor(parent, doc, DEFAULT_SYNTAX, onChange);
  e.view.contentDOM.setAttribute("aria-label", label);
  e.view.dispatch({ effects: StateEffect.appendConfig.of([cuePlugin, changed, EditorView.lineWrapping]) });
  views.push(e.view);
  return e;
}
// line heights are measured again once the web font is in
document.fonts?.ready.then(() => views.forEach((v) => v.requestMeasure()));
cue.addEventListener("change", () => views.forEach((v) => v.dispatch({ effects: recolour.of(null) })));

// ---------- running a program both ways ----------

const HELPERS = `\nfrom "text-and-lists.floor" use ${[...LIBRARY.matchAll(/^pub fn (\w+)/gm)].map((m) => m[1]).filter((n, i, all) => all.indexOf(n) === i).join(", ")}`;
const build = (src: string, proposed: boolean, library = false) => {
  const ast = DEFAULT_SYNTAX.parse(library ? src + HELPERS : src);
  return compileModel(proposed ? keepLists(ast).ast : ast, { syntax: DEFAULT_SYNTAX, read: () => LIBRARY });
};
const why = (e: unknown) => e instanceof CompileErrors ? e.errors.map((x) => `Line ${x.loc?.line ?? "?"}: ${x.message}`).join("\n") : e instanceof Error ? e.message : String(e);

/** What a program says, by the line that says it. */
function answers(src: string, proposed: boolean): Map<number, string> {
  const prog = build(src, proposed), rt = new Runtime(prog), out = new Map<number, string>();
  rt.run();
  for (const s of rt.shows) out.set(s.loc.line, s.text);
  for (const w of prog.watches) {
    const r = rt.watchRows(w);
    out.set(w.loc.line, r.rows.map((row) => row.map(show).join(", ")).join("\n") || "no answers");
  }
  const steps = rt.history.flatMap((t) => t.effects.map((e) => e.args.map(show).join(", ")));
  const emits = src.split("\n").findIndex((l) => /\bemit\b/.test(l)) + 1;
  if (emits && steps.length) out.set(emits, steps.join(" "));
  return out;
}

const row = (cells: string[], cls = "") => {
  const tr = document.createElement("tr");
  tr.className = cls;
  tr.append(...cells.map((c) => { const td = document.createElement("td"); td.textContent = c; return td; }));
  return tr;
};
function tryIt(src: string) {
  const body = $("answers");
  try {
    const [a, b] = [answers(src, false), answers(src, true)];
    body.replaceChildren(...[...new Set([...a.keys(), ...b.keys()])].sort((x, y) => x - y).map((l) => row([String(l), a.get(l) ?? "", b.get(l) ?? ""], a.get(l) === b.get(l) ? "" : "differs")));
  } catch (e) {
    const td = document.createElement("td");
    td.colSpan = 3; td.className = "problem"; td.textContent = why(e);
    const tr = document.createElement("tr");
    tr.append(td);
    body.replaceChildren(tr);
  }
}
editor($("try"), TRY, "A program to try", tryIt);
tryIt(TRY);

/** How a program's tests do, in words. */
function tests(src: string, proposed: boolean, library = false): string {
  try {
    const all = runTests(build(src, proposed, library)).flatMap((t) => t.expects), ok = all.filter((x) => x.passed).length;
    return !all.length ? "compiles" : ok === all.length ? `passes all ${all.length} checks` : `passes ${ok} of ${all.length} checks`;
  } catch (e) { return why(e); }
}

// ---------- the pairs ----------

/** Text with `code` in it. */
const prose = (el: Element, text: string) => el.replaceChildren(...text.split("`").map((part, i) => {
  if (i % 2 === 0) return document.createTextNode(part);
  const c = document.createElement("code");
  c.textContent = part;
  return c;
}));

function pairs<T extends { name: string; note: string; now: string; then: string }>(ids: { tabs: string; note: string; now: string; then: string }, items: T[], left: (src: string) => string, right: (src: string, item: T) => string) {
  let item = items[0], quiet = false;
  const l = editor($(ids.now), item.now, "Now", (src) => { if (!quiet) $(`${ids.now}-tests`).textContent = left(src); });
  const r = editor($(ids.then), item.then, "Changed", (src) => { if (!quiet) $(`${ids.then}-tests`).textContent = right(src, item); });
  const compare = () => {
    const [a, b] = [l.view.state.doc.toString(), r.view.state.doc.toString()];
    l.view.dispatch({ effects: setChanged.of({ other: b, cls: "cm-was" }) });
    r.view.dispatch({ effects: setChanged.of({ other: a, cls: "cm-becomes" }) });
  };
  const buttons = items.map((it) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = it.name;
    b.addEventListener("click", () => pick(it));
    return b;
  });
  $(ids.tabs).append(...buttons);
  function pick(it: T) {
    item = it;
    quiet = true; l.setDoc(it.now); r.setDoc(it.then); quiet = false;
    compare();
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(items[i] === it)));
    prose($(ids.note), it.note);
    $(`${ids.now}-tests`).textContent = left(it.now);
    $(`${ids.then}-tests`).textContent = right(it.then, it);
  }
  pick(item);
}
pairs({ tabs: "solutions", note: "solution-note", now: "before", then: "after" }, SOLUTIONS,
  (src) => `${tests(src, false)} today, ${tests(src, true).replace("passes ", "")} with the proposal`,
  (src) => `${tests(src, true)}, ${tests(src, false).replace("passes ", "")} today`);
pairs({ tabs: "more", note: "more-note", now: "now", then: "then" }, MORE,
  (src) => tests(src, false),
  (src, it) => it.sketch ? "a drawing: Floor can't read this yet" : `${tests(src, false, true)}, with the draft library`);

for (const o of OPTIONS) {
  const box = document.createElement("div"), h = document.createElement("h3"), p = document.createElement("p"), pane = document.createElement("div"), code = document.createElement("div");
  h.textContent = o.name; prose(p, o.note); pane.className = "pane"; code.className = "code";
  pane.append(code); box.append(h, p, pane); $("options").append(box);
  editor(code, o.code, o.name, () => {});
}

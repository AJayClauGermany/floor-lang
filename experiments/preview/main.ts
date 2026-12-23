// EXPERIMENTAL. The changes that docs/list-comprehensions.md suggests at its end, in the playground's editor:
//   npx vite experiments/preview
// It isn't part of the playground's build.

import "../../src/playground/style.css";
import "./style.css";
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { createEditor } from "../../src/playground/editor.ts";
import { CompileErrors, DEFAULT_SYNTAX, compileModel, runTests } from "../../src/lang/index.ts";
import LIBRARY from "../library/text-and-lists.floor?raw";
import { MORE } from "./examples.ts";

const $ = (id: string) => document.getElementById(id)!;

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
  e.view.dispatch({ effects: StateEffect.appendConfig.of([changed, EditorView.lineWrapping]) });
  views.push(e.view);
  return e;
}
// line heights are measured again once the web font is in
document.fonts?.ready.then(() => views.forEach((v) => v.requestMeasure()));

// ---------- running a program ----------

const HELPERS = `\nfrom "text-and-lists.floor" use ${[...LIBRARY.matchAll(/^pub fn (\w+)/gm)].map((m) => m[1]).filter((n, i, all) => all.indexOf(n) === i).join(", ")}`;
const build = (src: string, library = false) => {
  return compileModel(DEFAULT_SYNTAX.parse(library ? src + HELPERS : src), { syntax: DEFAULT_SYNTAX, read: () => LIBRARY });
};
const why = (e: unknown) => e instanceof CompileErrors ? e.errors.map((x) => `Line ${x.loc?.line ?? "?"}: ${x.message}`).join("\n") : e instanceof Error ? e.message : String(e);

/** How a program's tests do, in words. */
function tests(src: string, library = false): string {
  try {
    const all = runTests(build(src, library)).flatMap((t) => t.expects), ok = all.filter((x) => x.passed).length;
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
pairs({ tabs: "more", note: "more-note", now: "now", then: "then" }, MORE,
  (src) => tests(src),
  (src, it) => it.sketch ? "a drawing: Floor can't read this yet" : `${tests(src, true)}, with the draft library`);

// CodeMirror setup: Floor syntax highlighting, coloured by paradigm.

import { basicSetup } from "codemirror";
import { EditorView, Decoration, type DecorationSet, keymap } from "@codemirror/view";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StringStream } from "@codemirror/language";
import { indentWithTab } from "@codemirror/commands";
import { Tag, tags as t } from "@lezer/highlight";

const funTag = Tag.define();
const logicTag = Tag.define();
const objTag = Tag.define();
const reactTag = Tag.define();

const FUN = new Set(["type", "fn", "let", "in", "if", "then", "else", "match", "show", "true", "false"]);
const LOGIC = new Set(["rel", "fact", "rule", "never", "warn", "watch", "not", "and", "or", "for"]);
const OBJ = new Set(["actor", "interface", "spawn", "state", "on", "private", "self", "insert", "retract", "emit"]);
const REACT = new Set(["when", "at", "now"]);

interface S { str: boolean; depth: number }

const floorLang = StreamLanguage.define<S>({
  name: "floor",
  startState: () => ({ str: false, depth: 0 }),
  token(stream: StringStream, st: S) {
    if (st.str) {
      while (!stream.eol()) {
        const c = stream.next();
        if (c === "\\") { stream.next(); continue; }
        if (c === '"') { st.str = false; return "string"; }
      }
      return "string";
    }
    if (stream.eatSpace()) return null;
    if (stream.match("//")) { stream.skipToEnd(); return "comment"; }
    if (stream.match("/*")) {
      while (!stream.eol() && !stream.match("*/")) stream.next();
      return "comment";
    }
    if (stream.peek() === '"') { stream.next(); st.str = true; return "string"; }
    if (stream.match(/^[0-9]+(\.[0-9]+)?/)) return "number";
    if (stream.match(/^@[A-Za-z0-9_]+/)) return "objTag";
    if (stream.match("<-") || stream.match(":=")) return "objTag";
    if (stream.match(":-")) return "logicTag";
    if (stream.match("|>") || stream.match("=>")) return "funTag";
    const w = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
    if (w) {
      const word = w[0];
      if (FUN.has(word)) return "funTag";
      if (LOGIC.has(word)) return "logicTag";
      if (OBJ.has(word)) return "objTag";
      if (REACT.has(word)) return "reactTag";
      if (/^[A-Z]/.test(word)) return "typeName";
      if (stream.peek() === "(") return "variableName.function";
      return "variableName";
    }
    stream.next();
    return null;
  },
  tokenTable: { funTag, logicTag, objTag, reactTag },
  languageData: { commentTokens: { line: "//" } },
});

const style = HighlightStyle.define([
  { tag: funTag, color: "var(--fun)", fontWeight: "600" },
  { tag: logicTag, color: "var(--logic)", fontWeight: "600" },
  { tag: objTag, color: "var(--obj)", fontWeight: "600" },
  { tag: reactTag, color: "var(--react)", fontWeight: "600" },
  { tag: t.string, color: "light-dark(#7a4a00, #e8c48a)" },
  { tag: t.number, color: "var(--logic)" },
  { tag: t.comment, color: "var(--muted)", fontStyle: "italic" },
  { tag: t.typeName, color: "var(--react)" },
  { tag: t.function(t.variableName), color: "var(--ink)", fontWeight: "500" },
]);

const theme = EditorView.theme({
  "&": { backgroundColor: "var(--bg)", color: "var(--ink)" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--muted)", border: "none" },
  ".cm-activeLine": { backgroundColor: "light-dark(#f3f3f6, #1d1d21)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ink)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "light-dark(#d9d4ff, #3a3366) !important" },
  ".cm-cursor": { borderLeftColor: "var(--ink)" },
  ".cm-matchingBracket": { backgroundColor: "light-dark(#e2e2e8, #33333a)", outline: "none" },
});

// error-line decorations
const setErrors = StateEffect.define<number[]>();
const errorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setErrors)) {
        const lines = [...new Set(e.value)].filter((l) => l >= 1 && l <= tr.state.doc.lines).sort((a, b) => a - b);
        deco = Decoration.set(lines.map((l) => Decoration.line({ class: "cm-errline" }).range(tr.state.doc.line(l).from)));
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function createEditor(parent: HTMLElement, doc: string, onChange: (src: string) => void) {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab]),
        floorLang,
        syntaxHighlighting(style),
        theme,
        errorField,
        EditorView.updateListener.of((u) => { if (u.docChanged) onChange(u.state.doc.toString()); }),
      ],
    }),
  });
  return {
    view,
    setDoc(text: string) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    markErrors(lines: number[]) { view.dispatch({ effects: setErrors.of(lines) }); },
    goto(line: number, col = 1) {
      const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
      const pos = Math.min(l.from + col - 1, l.to);
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
      view.focus();
    },
  };
}

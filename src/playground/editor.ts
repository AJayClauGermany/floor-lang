// CodeMirror setup: Floor syntax highlighting, coloured by paradigm, for whichever syntax is chosen.

import { basicSetup } from "codemirror";
import { EditorView, Decoration, type DecorationSet, keymap } from "@codemirror/view";
import { Compartment, EditorState, StateEffect, StateField } from "@codemirror/state";
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type StringStream } from "@codemirror/language";
import { indentWithTab } from "@codemirror/commands";
import { Tag, tags as t } from "@lezer/highlight";
import type { Concept } from "../lang/index.ts";
import type { Syntax } from "../lang/index.ts";
import { recordWord } from "../lang/syntax/options.ts";

const funTag = Tag.define();
const logicTag = Tag.define();
const objTag = Tag.define();
const reactTag = Tag.define();

type Group = "funTag" | "logicTag" | "objTag" | "reactTag";

// Which paradigm each concept belongs to, for colouring keywords in any syntax.
const GROUPS: Record<Group, Concept[]> = {
  funTag: ["type", "fn", "let", "then", "else", "match", "case", "show", "true", "false"],
  logicTag: ["rel", "fact", "rule", "never", "warn", "not", "and", "or", "for"],
  objTag: ["actor", "interface", "implements", "spawn", "state", "on", "pub", "self", "insert", "retract", "emit"],
  reactTag: ["when", "now"],
};

interface S { str: boolean; block: boolean }

// Lisp uses list heads for calls and special forms, including symbols like set!.
function lispToken(stream: StringStream, words: Map<string, Group>) {
  const symbol = stream.match(/^[^\s()[\]{}";:]+/) as RegExpMatchArray | null;
  if (!symbol) { stream.next(); return null; }
  const w = symbol[0];
  if (/^-?\d+(\.\d+)?$/.test(w)) return "number";
  if (w.startsWith("@") || w.startsWith("$")) return "objTag";
  if (w.startsWith("?")) return "logicTag";
  if (w.startsWith("&")) return "funTag";
  const group = words.get(w);
  if (group) return group;
  if (/^[A-Z]/.test(w)) return "typeName";
  return /\(\s*$/.test(stream.string.slice(0, stream.start)) ? "variableName.function" : "variableName";
}

function floorLang(syntax: Syntax) {
  const o = syntax.options;
  // Words every syntax reserves, plus the ones this syntax's choices add.
  const words = new Map<string, Group>([["in", "funTag"], ["if", "funTag"], ["at", "reactTag"]]);
  if (o.older) {
    words.set("scene", "reactTag");
    words.set(o.words.watch, "logicTag");
  }
  if (o.definition === "is") words.set("is", "funTag");
  words.set(recordWord(o), "objTag");
  if (o.match === "haskell") words.set("of", "funTag");
  if (o.lambda === "python") words.set("lambda", "funTag");
  if (o.blocks === "end") { words.set("do", "funTag"); words.set("end", "funTag"); }
  if (o.blocks === "indent") words.set("pass", "funTag");
  for (const [g, cs] of Object.entries(GROUPS) as [Group, Concept[]][]) {
    for (const c of cs) {
      const w = syntax.word(c);
      if (/^[a-z]+$/.test(w) && !words.has(w)) words.set(w, g);
    }
  }
  if (o.lisp) {
    for (const w of ["interpolate", "var", "call", "+", "-", "*", "/", "%", "=", "==", "!=", "<", "<=", ">", ">=", "++", "|>"]) words.set(w, "funTag");
    for (const w of ["send", "set!"]) words.set(w, "objTag");
    for (const w of ["use", "as"]) words.set(w, "funTag");
    for (const w of ["alias", "atom", "query", "guard", "key", "lookup", "comp", "prev", "once", "forall"]) words.set(w, "logicTag");
    for (const w of ["test", "expect", "without", "given", "always", "eventually"]) words.set(w, "reactTag");
  }
  const ops: [string, Group][] = [];
  const op = (c: Concept, g: Group) => { const w = syntax.word(c); if (w && !/^[a-z]/.test(w)) ops.push([w, g]); };
  op("send", "objTag");
  if (o.assign === "walrus") ops.push([":=", "objTag"]);
  if (o.rules === "neck") ops.push([":-", "logicTag"]);
  ops.push(["|>", "funTag"], ["=>", "funTag"], ["->", "funTag"]);
  ops.sort((a, b) => b[0].length - a[0].length);
  const line = o.lisp ? ";" : o.comments === "slash" ? "//" : o.comments === "hash" ? "#" : "--";
  return StreamLanguage.define<S>({
    name: "floor",
    startState: () => ({ str: false, block: false }),
    token(stream: StringStream, st: S) {
      if (o.lisp && stream.sol()) st.str = false;
      if (st.block) {
        while (!stream.eol()) { if (stream.match("*/")) { st.block = false; break; } stream.next(); }
        return "comment";
      }
      if (st.str) {
        while (!stream.eol()) {
          const c = stream.next();
          if (c === "\\") { stream.next(); continue; }
          if (c === '"') { st.str = false; return "string"; }
        }
        return "string";
      }
      if (stream.eatSpace()) return null;
      if (stream.match(line)) { stream.skipToEnd(); return "comment"; }
      if (line === "//" && stream.match("/*")) { st.block = true; return "comment"; }
      if (stream.peek() === '"') { stream.next(); st.str = true; return "string"; }
      if (o.lisp) return lispToken(stream, words);
      if (stream.match(/^[0-9]+(\.[0-9]+)?/)) return "number";
      if (stream.match(/^@[A-Za-z0-9_]+/)) return "objTag";
      for (const [w, g] of ops) if (w.length > 1 && stream.match(w)) return g;
      if (o.sigils !== "current") {
        if (stream.match(/^\?[a-z_]\w*/)) return "logicTag";
        if (stream.match(/^&[a-z_]\w*/)) return "funTag";
        if (o.sigils === "explicit" && stream.match(/^\$[a-z_]\w*/)) return "objTag";
      }
      const m = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
      if (m) {
        const g = words.get(m[0]);
        if (g) return g;
        const before = stream.string.slice(0, stream.start), after = stream.string.slice(stream.pos);
        // contextual words: prev, once and forall before a relation (and those of older versions); test, expect and without starting a line, given before its braces
        const beforeRel = /^\s+[A-Za-z_@]/.test(after) && !/^\s+(in|if|and|or)\b/.test(after);
        if ((m[0] === o.words.prev || m[0] === o.words.once || (o.older && m[0] === o.words.historically) || m[0] === o.words.forall) && beforeRel) return "logicTag";
        if (o.older && m[0] === o.words.since && beforeRel && /[)]\s*$/.test(before)) return "logicTag";
        if (m[0] === o.words.test && /^\s*$/.test(before) && /^\s*"/.test(after)) return "reactTag";
        if ((m[0] === o.words.expect || m[0] === o.words.without) && /^\s*$/.test(before) && /^\s+\S/.test(after)) return "reactTag";
        if (m[0] === o.words.without && new RegExp(`\\b${o.words.given}\\s*\\{`).test(before) && /^\s+\S/.test(after)) return "reactTag";
        if (m[0] === o.words.given && /^\s*\{/.test(after)) return "reactTag";
        // inside an expectation: always and eventually after the expect word
        const inExpect = new RegExp(`^\\s*${o.words.expect}\\s`).test(before + " ");
        if (inExpect && (m[0] === o.words.always || m[0] === o.words.eventually) && new RegExp(`^\\s*${o.words.expect}\\s+$`).test(before)) return "reactTag";
        if (o.older && inExpect && /[)\w]\s+$/.test(before) && [o.words.leads_to, o.words.only_after, o.words.within].some((p) => p.split(" ").includes(m[0]))) return "reactTag";
        // the contextual key word: after a column (name or type), before ',' or ')'
        if (m[0] === o.words.key && /[A-Za-z0-9_\])]\s*$/.test(stream.string.slice(0, stream.start)) && /^\s*[,)]/.test(stream.string.slice(stream.pos))) return "logicTag";
        // an import: from and the use word starting a line, and each after the other's part
        const { from, use } = o.words;
        const starts = /^\s*$/.test(before);
        if (m[0] === from && (starts ? /^\s+("|[a-z_]\w*\s)/.test(after) : new RegExp(`^\\s*${use}\\s.*\\s$`).test(before) && /^\s+["a-z_]/.test(after))) return "funTag";
        if (m[0] === use && (starts ? /^\s+[A-Za-z_]/.test(after) && new RegExp(`\\s${from}\\s`).test(after) : new RegExp(`^\\s*${from}\\s+("[^"]*"|\\w+)\\s+$`).test(before))) return "funTag";
        if (m[0] === "as" && new RegExp(`^\\s*(${from}|${use})\\s`).test(before)) return "funTag";
        if (/^[A-Z]/.test(m[0])) return "typeName";
        if (stream.peek() === "(") return "variableName.function";
        return "variableName";
      }
      stream.next();
      return null;
    },
    tokenTable: { funTag, logicTag, objTag, reactTag },
    languageData: { commentTokens: { line } },
  });
}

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

export function createEditor(parent: HTMLElement, doc: string, syntax: Syntax, onChange: (src: string) => void) {
  const lang = new Compartment();
  const fresh = (doc: string, syntax: Syntax) => EditorState.create({
    doc,
    extensions: [
      basicSetup,
      keymap.of([indentWithTab]),
      lang.of(floorLang(syntax)),
      syntaxHighlighting(style),
      theme,
      errorField,
      EditorView.updateListener.of((u) => { if (u.docChanged) onChange(u.state.doc.toString()); }),
    ],
  });
  const view = new EditorView({ parent, state: fresh(doc, syntax) });
  /** Files not shown now, each with its own cursor and undo history. */
  const kept = new Map<string, EditorState>();
  let current = "";
  return {
    view,
    /** Show a file, where it was left if its text is the same. Doesn't count as a change. */
    open(name: string, text: string, syntax: Syntax) {
      if (current) kept.set(current, view.state);
      const was = kept.get(name);
      current = name;
      view.setState(was && was.doc.toString() === text ? was : fresh(text, syntax));
      view.dispatch({ effects: lang.reconfigure(floorLang(syntax)) });
    },
    /** Forget every file's cursor and undo history: another program is loaded. */
    forget() { kept.clear(); current = ""; },
    setDoc(text: string) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    /** Replace part of the document (an undoable edit), and show it. */
    edit(from: number, to: number, insert: string) {
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
    },
    setSyntax(syntax: Syntax) { view.dispatch({ effects: lang.reconfigure(floorLang(syntax)) }); },
    markErrors(lines: number[]) { view.dispatch({ effects: setErrors.of(lines) }); },
    goto(line: number, col = 1) {
      const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
      const pos = Math.min(l.from + col - 1, l.to);
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
      view.focus();
    },
  };
}

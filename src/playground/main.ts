import "./style.css";
import { createEditor } from "./editor.ts";
import { renderFlow, watchLabel } from "./dataflow.ts";
import { renderWhy, type WhyTarget } from "./why.ts";
import { guideHtml } from "./guide.ts";
import { setupLayout } from "./layout.ts";
import { markPublic } from "./saved.ts";
import { LESSONS, answerText, inSyntax, makeCtx, type Lesson } from "./lessons.ts";
import { LESSON_PREFIX, allDone, lessonProgramId, taskStates, tutorialHtml, updateTasks } from "./tutorial.ts";
import {
  compile, CompileErrors, FloorError, Runtime, show, display, key, Ref, Ctor, columnTypes, relLabel,
  Syntax, CLASSIC, CLASSIC_SYNTAX, DEFAULT_SYNTAX, PRESETS, FEATURES, VOCABULARY, validate, samePrograms, convert, runTests,
  readSource, frontMatterFor, parseFrontMatter, resolvePath,
} from "../lang/index.ts";
import type { CompiledProgram, Loc, TickRecord, Value, SyntaxOptions, Group, TestResult } from "../lang/index.ts";
import { LazySet, type Tuple } from "../lang/semantics/tuples.ts";

// ---------- examples ----------
/** A file of a program. The first page is the program: the others are there to import from. */
interface Page { name: string; text: string }
const MAIN = "main.floor";
interface Loadable { id: string; file: string; title: string; src: string; pages?: Page[] }

// An example is a file, or a folder with a main.floor and the files it imports from.
// The Exercism solutions are for reading in the repository, and too many for the menu.
const raw = import.meta.glob(["../../examples/**/*.floor", "!../../examples/exercism/**"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const EXAMPLES: Loadable[] = Object.entries(raw)
  .map(([path, src]) => [path.replace("../../examples/", ""), src] as const)
  .filter(([path]) => !path.includes("/") || path.endsWith(`/${MAIN}`))
  .map(([path, src]) => {
    const file = path.replace(`/${MAIN}`, "").replace(".floor", "");
    const id = file.replace(/^\d+-/, "");
    const title = src.split("\n")[0].replace(/^\/\/\s*/, "").replace(/[.:].*$/, "");
    const folder = `../../examples/${file}/`;
    const pages = Object.entries(raw).filter(([p]) => p.startsWith(folder) && p !== folder + MAIN).map(([p, text]) => ({ name: p.slice(folder.length), text }));
    return { id, file, title, src, pages };
  })
  .sort((a, b) => a.file.localeCompare(b.file));
const DEFAULT = "story";
/** Everything the editor can load: the examples, and each lesson's code. */
const PROGRAMS: Loadable[] = [
  ...EXAMPLES,
  ...LESSONS.map((l) => ({ id: lessonProgramId(l), file: "", title: l.title, src: l.code })),
];
const lessonOf = (programId: string) => LESSONS.find((l) => lessonProgramId(l) === programId);

// ---------- helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del(k: string) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

function val(v: Value): string {
  const cls = v instanceof Ref ? "v-ref" : typeof v === "string" ? "v-str" : typeof v === "number" ? "v-num" : v instanceof Ctor ? "v-ctor" : "v-other";
  return `<span class="${cls}">${esc(show(v))}</span>`;
}
const tupleText = (t: Tuple) => t.map((v) => key(v)).join("|");

// ---------- state ----------
let exampleId = DEFAULT;
/** The program's files, main.floor first, and which one the editor shows. */
let pages: Page[] = [{ name: MAIN, text: "" }];
let page = 0;
let prog: CompiledProgram | null = null;
let rt: Runtime | null = null;
let errors: FloorError[] = [];
let sel = -1;
let tab = "tick";
let prevPrints: string[] | null = null;
let rippled = new Set<number>();
let consoleInputs: string[] = []; // sends typed into the console, replayed after edits
let consoleLog: string[] = [];
let typed: string[] = []; // every line typed into the console since the program was loaded, for the tutorial's checks
let filter = "";
let whyTarget: WhyTarget | null = null;
let whyBack: (WhyTarget | null)[] = [];
let whyLinks: WhyTarget[] = []; // the targets of this render's data-why links
const whyLink = (t: WhyTarget) => whyLinks.push(t) - 1;
function openWhy(t: WhyTarget) {
  if (tab === "why") whyBack.push(whyTarget);
  else whyBack = [];
  whyTarget = t;
  tab = "why";
  renderPanel();
  $("panel").scrollTop = 0;
}
let playing: number | null = null;

// ---------- syntax ----------
// Examples are stored in the default syntax; the editor shows them in the chosen one.
function loadSyntax(): Syntax {
  try {
    const o = JSON.parse(store.get("floor:syntax") ?? "null") as SyntaxOptions | null;
    const merged = o && { ...CLASSIC, ...o, words: { ...CLASSIC.words, ...o.words } };
    if (merged && validate(merged).length === 0) return new Syntax(merged);
  } catch { /* ignore a bad stored value */ }
  return DEFAULT_SYNTAX;
}
let syntax = loadSyntax();
let syntaxNote: { ok: boolean; text: string } | null = null;

/** The files saved for an example, in the syntax they were written in; files of its own it was saved without are added. */
function savedPages(id: string): Page[] | null {
  const raw = store.get(`floor:src:${id}`);
  if (raw === null) return null;
  let text = raw, from = CLASSIC_SYNTAX, others: Page[] | undefined;
  let words: Record<string, string> = {}; // as saved: without a word for pub, it is from before there was one
  try {
    const j = JSON.parse(raw) as { text: string; syntax: SyntaxOptions; pages?: Page[] };
    if (j && typeof j.text === "string") {
      text = j.text;
      words = j.syntax.words ?? {};
      from = new Syntax({ ...CLASSIC, ...j.syntax, words: { ...CLASSIC.words, ...j.syntax.words } });
      others = j.pages?.filter((p) => typeof p?.name === "string" && typeof p.text === "string");
    }
  } catch { /* an older, plain-text save in classic Floor */ }
  const current = (t: string) => rewritten("pub" in words ? t : markPublic(t, from, words.private), from);
  return [{ name: MAIN, text: current(text) }, ...(others?.map((p) => ({ ...p, text: current(p.text) })) ?? originalPages(id).slice(1))];
}
/** A program's files as Floor ships them, in the chosen syntax. */
function originalPages(id: string): Page[] {
  const ex = PROGRAMS.find((e) => e.id === id)!;
  return [{ name: MAIN, text: ex.src }, ...(ex.pages ?? [])].map((p) => ({ ...p, text: rewritten(p.text, DEFAULT_SYNTAX) }));
}
const isOriginal = () => {
  const own = originalPages(exampleId);
  return own.length === pages.length && own.every((p, i) => p.name === pages[i].name && p.text === pages[i].text);
};
/** Save the files if they were changed. A saved copy hides later versions of the example, so there is none without a reason. */
function savePages() {
  if (isOriginal()) { store.del(`floor:src:${exampleId}`); return; }
  store.set(`floor:src:${exampleId}`, JSON.stringify({ text: pages[0].text, syntax: syntax.options, pages: pages.slice(1) }));
}
const sameSyntax = (a: Syntax, b: Syntax) => JSON.stringify(a.options) === JSON.stringify(b.options);
/** `text` in the chosen syntax, if it can be read. A file whose front matter names its syntax stays in it. */
function rewritten(text: string, from: Syntax): string {
  if (sameSyntax(from, syntax)) return text;
  try { return readSource(text, from).frontMatter ? text : convert(text, from, syntax); } catch { return text; }
}
/** What a page is written in: what its front matter says, or the chosen syntax. */
function pageSyntax(p: Page): Syntax {
  try { return readSource(p.text, syntax).syntax; } catch { return syntax; }
}

// ---------- editor ----------
const editor = createEditor($("editor"), "", syntax, (text) => {
  pages[page].text = text;
  if (page === 0) followFrontMatter(text);
  savePages();
  schedule();
});

// ---------- files ----------
/** The page a place is on, or -1 for a place in the standard library. */
const pageOf = (loc: Loc) => (loc.file === undefined ? 0 : pages.findIndex((p) => p.name === loc.file));
/** A place in the program: a button that shows it, unless it is in the standard library. */
function lineLink(loc: Loc, cls = "linkish"): string {
  const text = `${loc.file ? `${esc(loc.file)} ` : ""}line ${loc.line}`;
  const p = pageOf(loc);
  return p < 0 ? `<span class="muted">${text}</span>` : `<button class="${cls}" data-page="${p}" data-line="${loc.line}" data-col="${loc.col}">${text}</button>`;
}

function markErrors() {
  editor.markErrors(errors.filter((e) => e.loc && pageOf(e.loc) === page).map((e) => e.loc!.line));
  renderPages();
}

function openPage(i: number) {
  page = Math.max(0, Math.min(i, pages.length - 1));
  editor.open(pages[page].name, pages[page].text, page === 0 ? syntax : pageSyntax(pages[page]));
  markErrors();
}

let deleting = -1; // the file whose × was pressed once
let naming: { note: string; value: string } | null = null; // the name box, while a file is being added

/** Runs with nothing in scope but the prelude, so imports matter. */
let bare = store.get("floor:bare") === "1";

function renderPages() {
  const bad = new Set(errors.flatMap((e) => (e.loc ? [pageOf(e.loc)] : [])));
  $("pages").innerHTML = pages.map((p, i) =>
    `<div class="page${i === page ? " on" : ""}${bad.has(i) ? " bad" : ""}"><button data-open="${i}"${i === page ? ` aria-current="true"` : ""} title="${i === 0 ? "The program. It can import from the other files" : `Import from it with ${esc(importLine(p.name, "name"))}`}">${esc(p.name)}${bad.has(i) ? `<span class="sr"> (has errors)</span>` : ""}</button>` +
    `${i ? `<button class="del" data-del="${i}" aria-label="Delete ${esc(p.name)}" title="Delete this file">${i === deleting ? "Delete?" : "×"}</button>` : ""}</div>`).join("") +
    (naming
      ? `<input id="page-name" aria-label="Name of the new file" placeholder="dice.floor" spellcheck="false" value="${esc(naming.value)}">${naming.note ? `<span class="note" role="alert">${esc(naming.note)}</span>` : ""}`
      : `<button class="add" data-add title="Add a file to import from">+ File</button>`) +
    `<label class="env" title="Run without the libraries this playground brings into scope, so a program must import what it uses beyond the prelude"><input type="checkbox" data-bare${bare ? " checked" : ""}> Prelude only</label>`;
}

const importLine = (file: string, name: string) => inSyntax(syntax, `from "${file}" use ${name}`, "program");

function addPage(typed: string) {
  const name = resolvePath(typed.trim().replace(/(\.floor)?$/, ".floor"));
  const note = !/^[\w-]+(\/[\w-]+)*\.floor$/.test(name) ? "Use letters, digits, - and _"
    : pages.some((p) => p.name === name) ? `There is already a ${name}` : "";
  if (note) { naming = { note, value: typed }; renderPages(); $("page-name").focus(); return; }
  naming = null;
  const text = inSyntax(syntax, `// ${MAIN} can use what is defined here, once it asks for it by name:\n//   ${importLine(name, "double")}\npub fn double(x) is x * 2`, "program");
  pages.push({ name, text: text.trimEnd() + "\n" });
  savePages();
  openPage(pages.length - 1);
  editor.view.focus();
  schedule();
}

$("pages").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  if (b.dataset.open) { openPage(Number(b.dataset.open)); editor.view.focus(); }
  else if (b.dataset.del) {
    const i = Number(b.dataset.del);
    if (deleting !== i) { deleting = i; renderPages(); ($("pages").querySelector(`[data-del="${i}"]`) as HTMLElement).focus(); return; }
    deleting = -1;
    pages.splice(i, 1);
    savePages();
    openPage(i === page ? i - 1 : page > i ? page - 1 : page);
    schedule();
  } else { naming = { note: "", value: "" }; renderPages(); $("page-name").focus(); }
});
$("pages").addEventListener("change", (e) => {
  const box = e.target as HTMLInputElement;
  if (box.dataset.bare === undefined) return;
  bare = box.checked;
  store.set("floor:bare", bare ? "1" : "");
  runProgram(false);
});
$("pages").addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).id !== "page-name") return;
  if (e.key === "Enter") { e.preventDefault(); addPage((e.target as HTMLInputElement).value); }
  if (e.key === "Escape") { naming = null; renderPages(); ($("pages").querySelector("[data-add]") as HTMLElement).focus(); }
});
$("pages").addEventListener("focusout", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id !== "page-name" || !naming || t.value.trim()) return;
  naming = null;
  setTimeout(renderPages);
});
document.addEventListener("click", (e) => {
  if (deleting < 0 || (e.target as HTMLElement).closest(".del")) return;
  deleting = -1;
  renderPages();
}, true);
let timer: number | undefined;
function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(() => runProgram(false), 350);
}

// ---------- running ----------
function fingerprint(rec: TickRecord): string {
  const parts: string[] = [];
  for (const m of [rec.base, rec.derived]) {
    for (const [name, set] of [...m].sort((a, b) => a[0].localeCompare(b[0]))) {
      if (name === "now" || set instanceof LazySet) continue;
      parts.push(name + ":" + [...set.rows.keys()].sort().join(","));
    }
  }
  parts.push(rec.effects.map((e) => e.name + e.args.map(key).join(",")).join(";"));
  return parts.join("\n");
}

function runProgram(fresh: boolean) {
  const t0 = performance.now();
  try {
    prog = compile(pages[0].text, { syntax, effects: "listed", file: MAIN, ...(bare ? { env: [] } : {}), read: (path) => pages.find((p) => p.name === path)?.text });
    errors = [];
  } catch (e) {
    if (e instanceof CompileErrors) {
      errors = e.errors;
      markErrors();
      renderStatus(0);
      renderPanel();
      updateTutorial();
      return;
    }
    throw e;
  }
  markErrors();
  rt = new Runtime(prog);
  try {
    rt.run(200);
    for (const input of consoleInputs) {
      try { rt.perform(input); } catch { /* the edited program may no longer accept it */ }
    }
  } catch (e) {
    if (!(e instanceof FloorError)) throw e;
    errors = [e];
  }
  prog = rt.prog; // running it can find that a relation is too large to list
  const prints = rt.history.map(fingerprint);
  rippled = new Set();
  if (prevPrints && !fresh) {
    prints.forEach((p, i) => { if (prevPrints![i] !== p) rippled.add(i); });
  }
  prevPrints = prints;
  const last = rt.history.length - 1;
  if (sel < 0 || fresh || sel > last) sel = last;
  renderStatus(performance.now() - t0);
  renderAll();
  updateTutorial();
}

function loadExample(id: string, fresh = true) {
  const ex = PROGRAMS.find((e) => e.id === id) ?? EXAMPLES.find((e) => e.id === DEFAULT)!;
  exampleId = ex.id;
  ($("example") as HTMLSelectElement).value = ex.id;
  pages = savedPages(ex.id) ?? originalPages(ex.id);
  naming = null;
  deleting = -1;
  errors = [];
  consoleInputs = [];
  consoleLog = [];
  typed = [];
  const lesson = lessonOf(ex.id);
  if (lesson) {
    const changed = lesson !== currentLesson || !tutorialOpen;
    currentLesson = lesson;
    store.set("floor:lesson", lesson.id);
    if (lesson.tab) { tab = lesson.tab; store.set("floor:tab", tab); }
    if (!tutorialOpen) setTutorial(true, false);
    else if (changed) renderTutorial();
  }
  prevPrints = null;
  sel = -1;
  followFrontMatter(pages[0].text);
  editor.forget();
  openPage(0);
  clearTimeout(timer);
  runProgram(fresh);
}

// ---------- rendering ----------
function renderStatus(ms: number) {
  const s = $("status");
  if (errors.length && !rt?.history.length) {
    s.className = "status bad";
    s.textContent = `${errors.length} error${errors.length > 1 ? "s" : ""}`;
  } else if (errors.length) {
    s.className = "status bad";
    s.textContent = `${errors.length} error${errors.length > 1 ? "s" : ""} — showing the last good run`;
  } else if (rt) {
    const w = prog?.warnings.length ?? 0;
    s.className = w ? "status warn" : "status";
    s.textContent = `${rt.history.length} ticks · ${Math.max(1, Math.round(ms))} ms${w ? ` · ${w} warning${w > 1 ? "s" : ""}` : ""}`;
  }
}

function renderAll() {
  renderTimeline();
  renderOutput();
  renderPanel();
}

function renderTimeline() {
  const el = $("timeline");
  if (!rt) { el.innerHTML = ""; return; }
  el.innerHTML = rt.history.map((r) => {
    const marks: string[] = [];
    if (r.effects.length) marks.push(`<span class="m eff">${r.effects.length} out</span>`);
    if (r.rejected) marks.push(`<span class="m bad">rejected</span>`);
    else if (r.violations.length) marks.push(`<span class="m warn">${r.violations.length} warn</span>`);
    if (r.errors.length) marks.push(`<span class="m bad">error</span>`);
    if (r.reactions.length) marks.push(`<span class="m">${r.reactions.length} when</span>`);
    const label = r.labels.join(" · ") || (r.messages.length ? `${r.messages.length} message${r.messages.length > 1 ? "s" : ""}` : "quiet");
    const cls = ["tk", r.tick === sel ? "sel" : "", r.rejected ? "rejected" : "", rippled.has(r.tick) ? "ripple" : ""].join(" ");
    return `<button class="${cls}" data-t="${r.tick}" role="option" aria-selected="${r.tick === sel}" title="${esc(label)}${rippled.has(r.tick) ? " — changed by your edit" : ""}">` +
      `<span class="n">tick ${r.tick}</span><span class="l">${esc(label)}</span><span class="marks">${marks.join("")}</span></button>`;
  }).join("");
  const selEl = el.querySelector(".tk.sel") as HTMLElement | null;
  if (selEl) {
    const left = selEl.offsetLeft - el.offsetLeft;
    if (left < el.scrollLeft || left + selEl.offsetWidth > el.scrollLeft + el.clientWidth) {
      el.scrollLeft = left - el.clientWidth + selEl.offsetWidth + 8;
    }
  }
  const info = $("tl-info");
  info.textContent = rippled.size ? `Your edit changed ${rippled.size} tick${rippled.size > 1 ? "s" : ""} (dots)` : "";
}

function renderOutput() {
  const out = $("out");
  if (!rt) { out.innerHTML = ""; return; }
  let html = "";
  for (const s of rt.shows) {
    html += `<p class="o-line ${s.error ? "o-err" : "o-show"}"><span class="k">show:${s.loc.line}</span>${esc(s.text)}</p>`;
  }
  for (const r of rt.history) {
    const lines: string[] = [];
    for (const e of r.effects) {
      const text = e.args.length === 1 && typeof e.args[0] === "string" ? esc(e.args[0]) : e.args.map(val).join(" ");
      lines.push(`<p class="o-line"><span class="k">${esc(e.name)}</span>${text}</p>`);
    }
    if (r.rejected) for (const v of r.violations.filter((x) => x.level === "never")) lines.push(`<p class="o-line o-err"><span class="k">rejected</span>${esc(v.message)}</p>`);
    for (const e of r.errors) lines.push(`<p class="o-line o-err"><span class="k">error</span>${esc(e.message)}</p>`);
    if (!lines.length) continue;
    const cls = ["o-tick", r.tick > sel ? "later" : "", r.tick === sel ? "sel" : ""].join(" ");
    html += `<div class="${cls}"><span class="t" data-t="${r.tick}">t${r.tick}</span><div class="o-lines">${lines.join("")}</div></div>`;
  }
  html += consoleLog.join("");
  out.innerHTML = html || `<p class="muted">Effects (emit), show results and console answers appear here.</p>`;
}

function errorList(): string {
  const box = (cls: string, e: FloorError) =>
    `<div class="${cls}">${e.loc ? lineLink(e.loc, "") : ""}${esc(e.message)}</div>`;
  if (errors.length) return errors.map((e) => box("errbox", e)).join("");
  return [...(prog?.warnings ?? []).map((e) => box("warnbox", e)), ...(prog?.hints ?? []).map((e) => box("hintbox", e))].join("");
}

function renderPanel() {
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", (b as HTMLElement).dataset.tab === tab));
  const p = $("panel");
  if (tab === "guide") { p.innerHTML = guideHtml(syntax); return; }
  if (tab === "syntax") { p.innerHTML = syntaxView(); return; }
  whyLinks = [];
  const head = errorList();
  if (!rt || !prog || sel < 0) { p.innerHTML = head || `<p class="muted">Nothing to show yet.</p>`; return; }
  const rec = rt.history[sel];
  const prev = sel > 0 ? rt.history[sel - 1] : null;
  let body = "";
  if (tab === "tick") body = tickView(rec);
  if (tab === "state") body = stateView(rec, prev);
  if (tab === "watches") body = watchView(rec, prev);
  if (tab === "flow") body = flowView(rec);
  if (tab === "tests") body = testsView();
  if (tab === "why") body = renderWhy(rt, prog, rec.tick, whyTarget, whyBack.length > 0, { esc, val, sendHtml, link: whyLink, line: lineLink, lisp: syntax.options.lisp });
  p.innerHTML = head + body;
  if (tab === "state") {
    const f = document.getElementById("relfilter") as HTMLInputElement | null;
    if (f) f.value = filter;
  }
}

function tickView(rec: TickRecord): string {
  const title = `Tick ${rec.tick}${rec.labels.length ? ` · ${esc(rec.labels.join(" · "))}` : ""}`;
  let h = `<h2>${title}${rec.rejected ? `<span class="badge bad">rolled back</span>` : ""}</h2>`;
  if (rec.tick === 0) h += `<p class="muted">The initial state: facts, spawned actors and everything the rules derive from them.</p>`;
  if (rec.rejected) {
    const why = rec.violations.some((v) => v.level === "never") ? `A <code>${esc(syntax.word("never"))}</code> check failed` : "A calculation failed";
    h += rt?.stopped !== undefined && rec === rt.history[rt.history.length - 1]
      ? `<p>${esc(rt.stopped)}. There is no earlier state to go back to, so no tick runs after this one.</p>`
      : `<p>${why}, so none of this tick's changes, messages or effects happened. Time still moved on.</p>`;
  }

  if (rec.messages.length) {
    h += `<h3>Messages delivered</h3><ul class="rows">` + rec.messages.map((m) =>
      `<li><span class="from">${esc(m.from)} →</span><span class="mono">${sendHtml(m.to.id, m.name, m.args)}</span>` +
      `<span class="st${m.status === "handled" && !rec.rejected ? "" : " bad"}">${esc(rec.rejected && m.status === "handled" ? "rolled back" : m.status)}</span>${m.error ? `<span class="o-err" style="flex-basis:100%">${esc(m.error)}</span>` : ""}</li>`).join("") + `</ul>`;
  } else if (rec.tick > 0) h += `<h3>Messages delivered</h3><p class="muted">None.</p>`;

  if (rec.effects.length) {
    h += `<h3>Effects sent to the outside world</h3><ul class="rows">` + rec.effects.map((e) =>
      `<li><span class="mono" style="color:var(--obj)">${esc(e.name)}</span><span>${e.args.length === 1 && typeof e.args[0] === "string" ? esc(e.args[0]) : e.args.map(val).join(", ")}</span><span class="st">${esc(e.from)}</span></li>`).join("") + `</ul>`;
  }
  if (rec.violations.length) {
    h += `<h3>Checks</h3>` + rec.violations.map((v) => {
      const c = prog!.checks.find((c) => c.loc === v.loc);
      const why = c ? viewLink(c.view, c.plan.locals, v.bindings, syntax.printQuery(c.body)) : "";
      return `<div class="viol ${v.level}"><strong>${v.level}</strong> · ${esc(v.message)}${why}</div>`;
    }).join("");
  }
  if (rec.reactions.length) {
    h += `<h3>Reactions (when) that fired</h3><ul class="rows">` + rec.reactions.map((r) =>
      `<li><span class="mono">${esc(r.src)}</span><span class="from" style="flex-basis:100%">${r.bindings.map(([k, v]) => `${esc(k)} = ${val(v)}`).join(", ")} · its messages arrive next tick` +
      `${viewLink(prog!.whens[r.when].view, prog!.whens[r.when].plan.locals, r.bindings, r.src)}</span></li>`).join("") + `</ul>`;
  }
  if (rec.errors.length) h += `<h3>Errors</h3>` + rec.errors.map((e) => `<div class="errbox">${e.loc ? lineLink(e.loc, "") : ""}${esc(e.message)}</div>`).join("");

  const changed = [...rec.changes].filter(([n]) => n !== "now" && !prog!.rels.get(n)?.view);
  if (changed.length) {
    h += `<h3>What changed</h3><ul class="rows">` + changed.map(([n, d]) =>
      `<li><span class="mono">${esc(relLabel(prog!, n))}</span>${d.added.slice(0, 6).map((t) => `<button class="linkish mono" style="color:var(--fun)" data-why="${whyLink({ rel: n, pattern: t })}" title="Why?">+(${t.map(val).join(", ")})</button>`).join(" ")}` +
      `${d.removed.slice(0, 6).map((t) => `<button class="linkish mono" style="color:var(--err)" data-why="${whyLink({ rel: n, pattern: t })}" title="Why not, now?">−(${t.map(val).join(", ")})</button>`).join(" ")}` +
      `${d.added.length + d.removed.length > 12 ? `<span class="muted">…</span>` : ""}</li>`).join("") + `</ul>`;
  }
  const counts = { skipped: 0, incremental: 0, recomputed: 0 };
  for (const s of rec.stats) counts[s.mode]++;
  if (rec.stats.length) {
    h += `<h3>Reactive core</h3><p>${rec.stats.length} rule group${rec.stats.length > 1 ? "s" : ""}: ` +
      `<span class="mode skipped">${counts.skipped} skipped</span> <span class="mode incremental">${counts.incremental} incremental</span> <span class="mode recomputed">${counts.recomputed} recomputed</span>. ` +
      `<a href="#" data-tab-link="flow">See the dataflow</a>.</p>`;
  }
  return h;
}

/** A "why?" link for an answer of a check, reaction or watch, explained through its view. */
function viewLink(view: string | undefined, locals: string[], bindings: [string, Value][], src: string): string {
  const t: WhyTarget = view ? { rel: view, pattern: locals.map((n) => bindings.find(([k]) => k === n)?.[1] ?? null) } : { src };
  return ` <button class="linkish" data-why="${whyLink(t)}">why?</button>`;
}

function relTable(name: string, rec: TickRecord, prev: TickRecord | null, cols: string[]): string {
  const types = columnTypes(prog!, name);
  const set = rec.derived.get(name) ?? rec.base.get(name);
  if (!set) return "";
  if (set instanceof LazySet) {
    return `<div class="rel"><div class="rel-h"><span class="name">${esc(relLabel(prog!, name))}</span><span class="kind">rule · too many facts to list</span></div>` +
      `<p class="muted">Worked out where they are used, together with the conditions there.</p></div>`;
  }
  const d = rec.changes.get(name);
  const added = new Set((d?.added ?? []).map(tupleText));
  const rows = set.sorted();
  const removed = d?.removed ?? [];
  void prev;
  const limit = 60;
  let body = rows.slice(0, limit).map((t) => `<tr class="${added.has(tupleText(t)) ? "add" : ""}" data-why="${whyLink({ rel: name, pattern: t })}" title="Why?">${t.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("");
  body += removed.slice(0, 20).map((t) => `<tr class="del" data-why="${whyLink({ rel: name, pattern: t })}" title="Why not, now?">${t.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("");
  const undef = rec.undef.get(name)?.sorted() ?? [];
  body += undef.slice(0, 20).map((t) => `<tr class="undef" data-why="${whyLink({ rel: name, pattern: t })}" title="Undefined: neither true nor false. Why?">${t.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("");
  if (rows.length > limit) body += `<tr><td colspan="${cols.length}" class="muted">… ${rows.length - limit} more</td></tr>`;
  if (!rows.length && !removed.length && !undef.length) body = `<tr><td colspan="${Math.max(1, cols.length)}" class="muted">empty</td></tr>`;
  const info = prog!.rels.get(name)!;
  const kind = info.kind === "derived" ? "rule" : info.kind === "state" ? "actor state" : info.kind === "kind" ? "actors of this kind" : info.kind === "clock" ? "clock" : "facts";
  const chg = d && (d.added.length || d.removed.length) ? `<span class="chg"><span class="a">+${d.added.length}</span> <span class="r">−${d.removed.length}</span></span>` : "";
  return `<div class="rel"><div class="rel-h"><span class="name">${esc(info.instance ? relLabel(prog!, name) : name)}</span><span class="kind">${kind} · ${rows.length}${undef.length ? ` · ${undef.length} undefined` : ""}</span>${chg}</div>` +
    `<div class="scroll"><table><thead><tr>${cols.map((c, i) => {
      const lat = info.lattice;
      const isKey = lat
        ? (lat.col === i ? ` <span class="keycol" title="keeps the ${lat.fn === "min" ? "smallest" : "largest"} value for each value of the other columns">${lat.fn}</span>` : "")
        : info.keys?.includes(i) ? ` <span class="keycol" title="key column: one row per key, and inserting a row replaces the row with its key">${esc(syntax.options.words.key)}</span>` : "";
      const declared = !!info.types?.[i];
      const ty = types[i] ? `<span class="ty${declared ? " declared" : ""}" title="${declared ? "declared type" : "inferred type"}">${esc(types[i])}</span>` : "";
      return `<th>${esc(c)}${isKey}${ty}</th>`;
    }).join("")}</tr></thead><tbody>${body}</tbody></table></div></div>`;
}

function stateView(rec: TickRecord, prev: TickRecord | null): string {
  const p = prog!;
  let h = `<input id="relfilter" class="filter" placeholder="Filter relations" aria-label="Filter relations">`;
  // actors
  if (rec.actors.size) {
    h += `<h3>Actors</h3><div class="actors">`;
    for (const a of [...rec.actors.values()].sort((x, y) => x.id.localeCompare(y.id))) {
      if (filter && !(`@${a.id} ${a.cls}`).toLowerCase().includes(filter)) continue;
      const cls = p.actors.get(a.cls)!;
      const before = prev?.actors.get(a.id);
      h += `<div class="actor"><div class="hd"><span class="id">@${esc(a.id)}</span><span class="cls">${esc(a.cls)}${rec.spawned.includes(a.id) && rec.tick > 0 ? " · new" : ""}</span></div><dl>`;
      for (const [k, v] of a.fields) {
        const pub = cls.shown.has(k);
        const changed = before && key(before.fields.get(k)!) !== key(v);
        h += `<dt class="${pub ? "" : "priv"}"${pub ? "" : ` title="Private: rules can't read it"`}>${pub ? "pub " : ""}${esc(k)}</dt><dd class="${changed ? "changed" : ""}">${val(v)}</dd>`;
      }
      h += `</dl></div>`;
    }
    h += `</div>`;
  }
  const rels = [...p.rels.values()].filter((r) => !filter || r.name.toLowerCase().includes(filter));
  const derived = rels.filter((r) => r.kind === "derived" && !r.view && !r.past); // views and temporal operators are hidden
  const base = rels.filter((r) => r.kind === "base" && !r.owner);
  const owned = rels.filter((r) => r.kind === "base" && r.owner);
  const other = rels.filter((r) => r.kind === "state" || r.kind === "kind" || r.kind === "clock");
  if (derived.length) h += `<h3>Derived by rules</h3>` + derived.map((r) => relTable(r.name, rec, prev, r.cols)).join("");
  if (owned.length) h += `<h3>Actors' own tables</h3>` + owned.map((r) => relTable(r.name, rec, prev, r.cols)).join("");
  if (base.length) h += `<h3>Facts</h3>` + base.map((r) => relTable(r.name, rec, prev, r.cols)).join("");
  if (other.length) h += `<h3>Actor state and the clock, as relations rules can read</h3>` + other.map((r) => relTable(r.name, rec, prev, r.cols)).join("");
  return h;
}

// Tests run only when their tab is open, once per compiled program.
let testCache: { prog: CompiledProgram; results: TestResult[] } | null = null;
function testsView(): string {
  const p = prog!;
  if (!p.tests.length) {
    const example = inSyntax(syntax, `test "the alarm goes off" {
  expect alarm() at t, t <= 5
  without at 2 { expect not alarm() }
}`, "program");
    return `<p class="muted">No tests. A test runs the program and checks its timeline, e.g.</p>` +
      `<pre class="mono">${esc(example)}</pre>` +
      `<p class="muted"><code>${esc(syntax.word("expect"))}</code> checks the last tick, <code>at 3</code> tick 3, and <code>at t</code> any tick that fits. <code>${esc(syntax.word("without"))}</code> runs the program again without some of its input or facts, and what a test adds is there for that test only.</p>`;
  }
  if (testCache?.prog !== p) {
    try { testCache = { prog: p, results: runTests(p) }; } catch (e) { return `<div class="errbox">${esc((e as Error).message)}</div>`; }
  }
  const rs = testCache.results;
  const failed = rs.filter((r) => !r.passed).length;
  let h = `<p class="${failed ? "bad" : "muted"}">${rs.length - failed} of ${rs.length} test${rs.length === 1 ? "" : "s"} passed.</p>`;
  for (const r of rs) {
    h += `<div class="test ${r.passed ? "ok" : "bad"}"><div><span class="mark">${r.passed ? "✓" : "✗"}</span> <button class="linkish" data-page="0" data-line="${r.loc.line}" data-col="${r.loc.col}">${esc(r.name)}</button></div><ul>`;
    for (const e of r.expects) {
      const where = e.without.length ? ` <span class="muted">without ${esc(e.without.join(", "))}</span>` : "";
      h += `<li class="${e.passed ? "ok" : "bad"}"><span class="mark">${e.passed ? "✓" : "✗"}</span> <button class="linkish mono" data-page="0" data-line="${e.loc.line}" data-col="${e.loc.col}">${esc(e.src)}</button>${where}` +
        `<div class="${e.passed ? "muted small" : "o-err"}">${esc(e.detail)}</div></li>`;
    }
    h += `</ul></div>`;
  }
  return h;
}

function watchView(rec: TickRecord, prev: TickRecord | null): string {
  const p = prog!;
  if (!p.watches.length) return `<p class="muted">Nothing yet. Add to your program, e.g. <code>${esc(inSyntax(syntax, "show together(a, b)", "program"))}</code>: a query whose answer you follow over time, a signal.</p>`;
  let h = `<p class="muted">What <code>show</code> follows: each query is a signal. Green rows became true at this tick; struck rows stopped being true.</p>`;
  for (const w of p.watches) {
    let cols: string[] = [], rows: Value[][] = [], before: Value[][] = [], undef: Value[][] = [], err = "";
    try {
      const r = rt!.watchRows(w, rec.tick);
      cols = r.cols; rows = r.rows; undef = r.undef ?? [];
      if (prev) before = rt!.watchRows(w, prev.tick).rows;
    } catch (e) { err = e instanceof Error ? e.message : String(e); }
    const k = (r: Value[]) => r.map(key).join("|");
    const now = new Set(rows.map(k));
    const was = new Set(before.map(k));
    const gone = prev ? before.filter((r) => !now.has(k(r))) : [];
    const target = (r: Value[]): WhyTarget => (w.view ? { rel: w.view, pattern: w.plan.locals.map((n) => (cols.includes(n) ? r[cols.indexOf(n)] : null)) } : { src: w.src });
    let body = rows.map((r) => `<tr class="${prev && !was.has(k(r)) ? "add" : ""}" data-why="${whyLink(target(r))}" title="Why?">${r.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("");
    body += gone.map((r) => `<tr class="del">${r.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("");
    body += undef.map((r) => `<tr class="undef" data-why="${whyLink(target(r))}" title="Undefined: neither true nor false. Why?">${r.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("");
    if (!rows.length && !gone.length && !undef.length) body = `<tr><td colspan="${Math.max(1, cols.length)}" class="muted">${cols.length ? "no results" : "false"}</td></tr>`;
    if (!cols.length && rows.length) body = `<tr><td class="v-num">true</td></tr>`;
    h += `<div class="rel"><div class="rel-h"><span class="name">${esc(watchLabel(p, w.src))}</span><span class="kind">${rows.length} row${rows.length === 1 ? "" : "s"}</span></div>` +
      (err ? `<div class="errbox">${esc(err)}</div>` : `<div class="scroll"><table><thead><tr>${(cols.length ? cols : ["holds"]).map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>`) + `</div>`;
  }
  return h;
}

function flowView(rec: TickRecord): string {
  let h = `<p class="muted">Facts flow left to right through rules into checks, reactions and shown queries. At each tick only the rule groups whose inputs changed are evaluated again.</p>`;
  h += `<div class="flow-legend"><span><span class="sw" style="background:var(--obj-bg)"></span>actor state</span><span><span class="sw" style="background:var(--panel2)"></span>facts</span>` +
    `<span><span class="sw" style="background:var(--pure-bg)"></span>derived</span><span><span class="sw" style="border:2px solid var(--fun)"></span>incremental</span>` +
    `<span><span class="sw" style="border:2px solid var(--react)"></span>recomputed</span><span>dashed edge: read under not or in an aggregate</span></div>`;
  h += `<div class="flow">${renderFlow(prog!, rec)}</div>`;
  if (rec.stats.length) {
    h += `<h3>Rule groups at tick ${rec.tick}, in evaluation order</h3><ul class="rows stats">` + rec.stats.map((s) =>
      `<li><span class="mode ${s.mode}">${s.mode}</span><span class="mono">${esc(s.rels.map((r) => relLabel(prog!, r)).join(", "))}</span><span class="muted">${esc(s.reason)}${s.derivations ? ` · ${s.derivations} derived` : ""}</span></li>`).join("") + `</ul>`;
  }
  return h;
}

// ---------- syntax tab ----------
function sendHtml(to: string, name: string, args: Value[]): string {
  const ref = `<span class="v-ref">@${esc(to)}</span>`;
  if (syntax.options.lisp) return `(send ${ref} (${[esc(name), ...args.map(val)].join(" ")}))`;
  const call = `${esc(name)}(${args.map(val).join(", ")})`;
  const o = syntax.options;
  return o.send === "dot" ? `${ref}.${call}` : `${ref} ${o.send === "bang" ? "!" : "&lt;-"} ${call}`;
}

function updatePlaceholder() {
  const query = inSyntax(syntax, "knows(who, s)", "query");
  const send = inSyntax(syntax, `@ana <- go("cave")`, "stmts");
  const why = inSyntax(syntax, "why knows(@ana, s)", "why");
  const expr = inSyntax(syntax, "1 + 2", "expr");
  ($("cin") as HTMLInputElement).placeholder = `Query  ${query}   ·   send  ${send}   ·   ${why}   ·   evaluate  ${expr}`;
}

/** Keep replayed sends and the Why tab's queries readable after a syntax change. */
function convertInputs(from: Syntax, to: Syntax) {
  consoleInputs = consoleInputs.flatMap((line) => {
    try { return [to.printStmts(from.parseStmts(line))]; } catch { return []; }
  });
  for (const target of [whyTarget, ...whyBack]) {
    if (!target || !("src" in target)) continue;
    try { target.src = to.printQuery(from.parseQuery(target.src)); } catch { /* keep an incomplete query */ }
  }
}

/** Switch notation: rewrite the editor's code, and check the program is unchanged. */
function setSyntax(next: SyntaxOptions) {
  const problems = validate(next);
  if (problems.length) {
    syntaxNote = { ok: false, text: `That combination can't be used: ${problems.join("; ")}.` };
    renderPanel();
    return;
  }
  const to = new Syntax(next);
  const from = syntax;
  let same = true;
  const texts: string[] = [];
  for (const p of pages) {
    const which = pages.length > 1 ? p.name : "Your code";
    try {
      const read = readSource(p.text, from);
      if (read.frontMatter && p !== pages[0]) { texts.push(p.text); continue; } // it says what it is written in, and stays so
      const before = read.syntax.parse(read.body);
      const clash = to.clashes(before);
      if (clash.length) {
        syntaxNote = { ok: false, text: `${which} uses ${clash.map((n) => `'${n}'`).join(", ")} as a name, which is a keyword in that syntax. Rename it first.` };
        renderPanel();
        return;
      }
      const body = to.print(before);
      texts.push(read.frontMatter ? frontMatterFor(to) + body : body); // front matter, if there was one, names the new syntax
      same &&= samePrograms(before, to.parse(body));
    } catch (e) {
      syntaxNote = { ok: false, text: `Fix the errors in ${pages.length > 1 ? p.name : "your code"} first: it has to be read before it can be rewritten. (${e instanceof Error ? e.message : e})` };
      renderPanel();
      return;
    }
  }
  const untouched = isOriginal();
  convertInputs(from, to);
  syntax = to;
  store.set("floor:syntax", JSON.stringify(next));
  syntaxNote = same
    ? { ok: true, text: `Rewritten as ${syntaxLabel(to)}. Floor checked it is the same program.` }
    : { ok: false, text: "The rewritten code reads back as a different program. This is a bug in the printer; please report it." };
  updatePlaceholder();
  renderTutorial();
  if (untouched) pages = originalPages(exampleId);
  else pages.forEach((p, i) => { p.text = texts[i]; });
  editor.setSyntax(page === 0 ? syntax : pageSyntax(pages[page]));
  editor.setDoc(pages[page].text);
  savePages();
  clearTimeout(timer);
  runProgram(false);
}

/**
 * A program whose front matter names a syntax is read and shown in it: the playground
 * follows the file (highlighting, the console, the Syntax tab), without rewriting it.
 */
function followFrontMatter(text: string) {
  let read;
  try { read = readSource(text, syntax); } catch { return; } // a broken one is reported when the program runs
  if (!read.frontMatter || sameSyntax(read.syntax, syntax)) return;
  const from = syntax;
  syntax = read.syntax;
  store.set("floor:syntax", JSON.stringify(syntax.options));
  convertInputs(from, syntax);
  syntaxNote = { ok: true, text: `This program's front matter says it is written in ${syntaxLabel(syntax)}, so the playground reads it that way.` };
  editor.setSyntax(syntax);
  updatePlaceholder();
  renderTutorial();
  if (tab === "syntax") renderPanel();
}

/** Put front matter naming the current syntax at the top of the program, or take it away. */
function toggleFrontMatter() {
  let fm;
  const src = pages[page].text;
  try { fm = parseFrontMatter(src); } catch (e) {
    syntaxNote = { ok: false, text: `Fix the front matter first: ${e instanceof Error ? e.message : e}` };
    renderPanel();
    return;
  }
  const lines = src.split("\n");
  const text = fm ? lines.slice(fm.lines).join("\n").replace(/^\s*\n/, "") : frontMatterFor(syntax) + src;
  syntaxNote = fm
    ? { ok: true, text: "Front matter removed: the program is read in the syntax chosen here." }
    : { ok: true, text: `Front matter added: the file now says it is in ${syntaxLabel(syntax)}, wherever it goes.` };
  editor.setDoc(text);
  renderPanel();
}

const syntaxLabel = (s: Syntax) => (s.name === "custom" ? "a custom syntax" : PRESETS.find((p) => p.id === s.name)?.label ?? s.name);

const GROUP_TITLES: Record<Group, string> = {
  general: "General", functional: "Functions and expressions", logic: "Facts and rules", objects: "Actors", reactive: "Reactions",
};

let featuresOpen = false;

function syntaxView(): string {
  const o = syntax.options;
  const button = (p: (typeof PRESETS)[number]) =>
    `<button data-preset="${p.id}" class="${p.id === syntax.name ? "on" : ""}" aria-pressed="${p.id === syntax.name}"><strong>${esc(p.label)}</strong><small>${esc(p.blurb)}</small></button>`;
  const [floor, ...others] = PRESETS;
  let h = `<h2>How Floor looks</h2><p>Floor has one notation, and everything here is written in it. What a program means doesn't depend on it, so Floor can also rewrite the code in the editor to look like another language, and checks that it is still the same program.</p>`;
  if (syntaxNote) h += `<div class="${syntaxNote.ok ? "okbox" : "errbox"}">${esc(syntaxNote.text)}</div>`;
  h += `<div class="presets">${button(floor)}</div>
    <h3>Other looks</h3><p class="muted">They go on working, and newer parts of Floor look the same in all of them.</p><div class="presets">${others.map(button).join("")}</div>`;
  if (o.lisp) {
    const preview = inSyntax(syntax, `fn square(x) is x * x
fact goal(square(5))
show goal(a)`, "program");
    h += `<h3>Lisp preview</h3><pre class="mono">${esc(preview)}</pre>
      <p>Lisp uses fixed notation. Put the operation first, enclose parameters in <code>[]</code> and start comments with <code>;</code>. Choose another look to change single features and keywords.</p>`;
  }
  let hasFm = false;
  try { hasFm = !!parseFrontMatter(pages[page].text); } catch { hasFm = true; }
  h += `<h3>Front matter</h3><p class="muted">A file can start with a few lines between <code>---</code> that say which syntax it is in, so any tool reads it right.
    Without them it is in the latest default syntax; <code>syntax: 4</code> pins this version of it. See <code>docs/learn.md</code>.</p>
    <pre>${esc(frontMatterFor(syntax).trimEnd())}</pre>
    <button data-frontmatter class="fm-toggle">${hasFm ? `Remove the front matter from ${pages.length > 1 ? pages[page].name : "this program"}` : `Add this front matter to ${pages.length > 1 ? pages[page].name : "the program"}`}</button>`;
  if (o.lisp) return h;
  h += `<details class="features"${syntax.name === "custom" || featuresOpen ? " open" : ""}><summary>Change one feature at a time</summary>`;
  for (const g of Object.keys(GROUP_TITLES) as Group[]) {
    const feats = FEATURES.filter((f) => f.group === g);
    const vocab = VOCABULARY.filter((v) => v.group === g);
    if (!feats.length && !vocab.length) continue;
    h += `<h3>${GROUP_TITLES[g]}</h3>`;
    for (const f of feats) {
      const cur = o[f.key];
      const chosen = f.choices.find((c) => c.value === cur);
      h += `<div class="feat"><div class="ft"><strong>${esc(f.title)}</strong>${f.help ? ` <span class="muted">${esc(f.help)}</span>` : ""}</div>` +
        `<div class="seg" role="group" aria-label="${esc(f.title)}">` + f.choices.map((c) =>
          `<button data-feat="${f.key}" data-val="${esc(JSON.stringify(c.value))}" class="${c.value === cur ? "on" : ""}" aria-pressed="${c.value === cur}" title="Like ${esc(c.like)}">${esc(c.label)}</button>`).join("") +
        `</div>${chosen ? `<div class="like">Like ${esc(chosen.like)}</div>` : ""}</div>`;
    }
    if (vocab.length) {
      h += `<div class="vocab">` + vocab.map((v) => {
        const cur = o.words[v.word];
        const choices = v.choices.some((c) => c.value === cur) ? v.choices : [{ value: cur, label: cur, like: "custom" }, ...v.choices];
        return `<label><span class="muted">${esc(v.word)}</span><select data-word="${v.word}">` + choices.map((c) =>
          `<option value="${esc(c.value)}"${c.value === cur ? " selected" : ""}>${esc(c.value || "(no keyword)")} · ${esc(c.like)}</option>`).join("") + `</select></label>`;
      }).join("") + `</div>`;
    }
  }
  return h + `</details>`;
}

// ---------- console ----------
function runConsole(input: string) {
  if (!rt || !prog) return;
  const line = input.trim();
  if (!line) return;
  const srcHtml = `<div class="o-q"><div class="src">${esc(line)}</div>`;
  typed.push(line);
  const ask = /^why(\s+not)?\s+(.+)$/.exec(line);
  if (ask) {
    openWhy({ src: ask[2] });
    consoleLog.push(`${srcHtml}<div class="muted">explained in the Why tab, at tick ${sel}</div></div>`);
    renderOutput();
    updateTutorial();
    return;
  }
  try {
    let stmts = null;
    try { stmts = syntax.parseStmts(line); } catch { /* not a statement: a query or an expression */ }
    if (stmts && stmts.some((x) => x.k !== "let")) {
      if (sel !== rt.tick) sel = rt.tick;
      const rec = rt.performStmts(stmts);
      prog = rt.prog;
      consoleInputs.push(line);
      prevPrints?.push(fingerprint(rec));
      sel = rec.tick;
      consoleLog.push(`${srcHtml}<div class="muted">sent; ran tick ${rec.tick} (it replays after edits)</div></div>`);
    } else {
      const items = syntax.parseQuery(line);
      // A call like (square 3) is an expression, but (square 3 y) asks for a binding.
      const first = items[0];
      const kind = first?.k === "atom" && prog.interp.globals.has(first.atom.rel) && !first.once && !first.prev
        ? prog.interp.normalize(first).k : first?.k;
      const isQuery = items.length > 1 || kind !== "guard" ||
        (first?.k === "guard" && first.e.k === "ctor" && prog.interp.kinds.has(first.e.name));
      if (isQuery) {
        const r = rt.queryItems(items, sel);
        const table = r.cols.length
          ? `<div class="scroll"><table><thead><tr>${r.cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${r.rows.map((row) => `<tr>${row.map((v) => `<td>${val(v)}</td>`).join("")}</tr>`).join("") || `<tr><td colspan="${r.cols.length}" class="muted">no results</td></tr>`}</tbody></table></div>`
          : `<div>${r.rows.length ? val(true) : val(false)}</div>`;
        consoleLog.push(`${srcHtml}<div class="muted">at tick ${sel}</div>${table}</div>`);
      } else {
        const v = rt.evalExpr(line, sel);
        consoleLog.push(`${srcHtml}<div>${typeof v === "string" ? `${val(v)}` : val(v)}</div></div>`);
      }
    }
  } catch (e) {
    const msg = e instanceof FloorError ? e.message : String(e);
    consoleLog.push(`${srcHtml}<div class="o-err">${esc(msg)}</div></div>`);
  }
  renderAll();
  updateTutorial();
  const out = $("out");
  out.scrollTop = out.scrollHeight;
}

// ---------- wiring ----------
const exSel = $("example") as HTMLSelectElement;
exSel.innerHTML = `<optgroup label="Examples">${EXAMPLES.map((e) => `<option value="${e.id}">${esc(e.title)}</option>`).join("")}</optgroup>` +
  `<optgroup label="Tutorial">${LESSONS.map((l, i) => `<option value="${lessonProgramId(l)}">${i + 1}. ${esc(l.title)}</option>`).join("")}</optgroup>`;
exSel.addEventListener("change", () => {
  location.hash = exSel.value;
});
window.addEventListener("hashchange", () => {
  const id = location.hash.slice(1);
  if (id && id !== exampleId && PROGRAMS.some((e) => e.id === id)) loadExample(id);
});
$("reset").addEventListener("click", () => {
  store.del(`floor:src:${exampleId}`);
  loadExample(exampleId);
});
$("timeline").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("[data-t]") as HTMLElement | null;
  if (b) { sel = Number(b.dataset.t); renderAll(); }
});
$("out").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("[data-t]") as HTMLElement | null;
  if (b) { sel = Number(b.dataset.t); renderAll(); }
});
const step = (d: number) => {
  if (!rt) return;
  sel = Math.max(0, Math.min(rt.history.length - 1, sel + d));
  renderAll();
};
$("prev").addEventListener("click", () => step(-1));
$("next").addEventListener("click", () => step(1));
$("play").addEventListener("click", () => {
  if (playing !== null) { stopPlay(); return; }
  if (!rt) return;
  if (sel >= rt.history.length - 1) sel = 0;
  $("play").textContent = "Pause";
  renderAll();
  playing = window.setInterval(() => {
    if (!rt || sel >= rt.history.length - 1) { stopPlay(); return; }
    step(1);
  }, 900);
});
function stopPlay() {
  if (playing !== null) clearInterval(playing);
  playing = null;
  $("play").textContent = "Play";
}
document.addEventListener("keydown", (e) => {
  const tgt = e.target as HTMLElement;
  if (tgt.closest(".cm-editor") || tgt.tagName === "INPUT" || tgt.tagName === "SELECT") return;
  if (e.key === "ArrowLeft") { step(-1); e.preventDefault(); }
  if (e.key === "ArrowRight") { step(1); e.preventDefault(); }
});
$("tabs").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button") as HTMLElement | null;
  if (b?.dataset.tab) { tab = b.dataset.tab; store.set("floor:tab", tab); renderPanel(); }
});
$("panel").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const line = t.closest("[data-line]") as HTMLElement | null;
  if (line) { if (Number(line.dataset.page ?? page) !== page) openPage(Number(line.dataset.page)); editor.goto(Number(line.dataset.line), Number(line.dataset.col)); return; }
  const why = t.closest("[data-why]") as HTMLElement | null;
  if (why) { e.preventDefault(); openWhy(whyLinks[Number(why.dataset.why)]); return; }
  if (t.closest("[data-whyback]")) { whyTarget = whyBack.pop() ?? null; renderPanel(); return; }
  const tk = t.closest("a[data-t]") as HTMLElement | null;
  if (tk) { e.preventDefault(); sel = Number(tk.dataset.t); renderAll(); return; }
  const link = t.closest("[data-tab-link]") as HTMLElement | null;
  if (link) { e.preventDefault(); tab = link.dataset.tabLink!; renderPanel(); return; }
  const ex = t.closest("[data-example]") as HTMLElement | null;
  if (ex) { e.preventDefault(); location.hash = ex.dataset.example!; }
});
$("panel").addEventListener("submit", (e) => {
  const f = e.target as HTMLFormElement;
  if (f.id !== "whyform") return;
  e.preventDefault();
  const q = (document.getElementById("whyq") as HTMLInputElement).value.trim();
  if (q) openWhy({ src: q });
});
$("panel").addEventListener("input", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.id === "relfilter") {
    filter = t.value.toLowerCase();
    const pos = t.selectionStart;
    renderPanel();
    const f = document.getElementById("relfilter") as HTMLInputElement;
    f.focus();
    if (pos !== null) f.setSelectionRange(pos, pos);
  }
});
$("console").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("cin") as HTMLInputElement;
  runConsole(input.value);
  input.value = "";
});

$("panel").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  const pre = t.closest("[data-preset]") as HTMLElement | null;
  if (pre) { setSyntax(PRESETS.find((p) => p.id === pre.dataset.preset)!.options); return; }
  const f = t.closest("[data-feat]") as HTMLElement | null;
  if (f) { setSyntax({ ...syntax.options, [f.dataset.feat!]: JSON.parse(f.dataset.val!) }); return; }
  if (t.closest("[data-frontmatter]")) toggleFrontMatter();
});
$("panel").addEventListener("toggle", (e) => {
  const d = e.target as HTMLDetailsElement;
  if (d.classList.contains("features")) featuresOpen = d.open;
}, true);
$("panel").addEventListener("change", (e) => {
  const t = e.target as HTMLSelectElement;
  if (t.dataset.word) setSyntax({ ...syntax.options, words: { ...syntax.options.words, [t.dataset.word]: t.value } });
});

// ---------- tutorial ----------
let currentLesson: Lesson = LESSONS.find((l) => l.id === store.get("floor:lesson")) ?? LESSONS[0];
let tutorialOpen = false;
const done = new Set<string>((store.get("floor:tut:done") ?? "").split(",").filter(Boolean));
const layout = setupLayout(store);

function setTutorial(on: boolean, loadLesson = true) {
  tutorialOpen = on;
  store.set("floor:tut", on ? "open" : "closed");
  $("tut-toggle").setAttribute("aria-pressed", String(on));
  layout.showTutorial(on);
  if (on) {
    renderTutorial();
    if (loadLesson && exampleId !== lessonProgramId(currentLesson)) location.hash = lessonProgramId(currentLesson);
  } else $("tutorial").innerHTML = "";
}

function renderTutorial() {
  if (!tutorialOpen) return;
  $("tutorial").innerHTML = tutorialHtml(currentLesson, syntax, done);
  updateTutorial();
}

/** Tick off the lesson's tasks against the program as it runs now. */
function updateTutorial() {
  if (!tutorialOpen) return;
  const away = exampleId !== lessonProgramId(currentLesson);
  const ctx = away ? null : makeCtx(errors.length ? null : prog, errors.length ? null : rt, errors.length === 0, typed, syntax);
  const states = taskStates(currentLesson, ctx);
  updateTasks($("tutorial"), states, away);
  if (!away && allDone(states) && !done.has(currentLesson.id)) {
    done.add(currentLesson.id);
    store.set("floor:tut:done", [...done].join(","));
    const opt = document.querySelector(`#tut-lesson option[value="${currentLesson.id}"]`);
    if (opt) opt.textContent += " ✓";
  }
}

function useAnswer(task: number, k: number) {
  const a = currentLesson.tasks[task]?.answer?.[k];
  if (!a) return;
  if (exampleId !== lessonProgramId(currentLesson)) loadExample(lessonProgramId(currentLesson), false);
  const { kind, text } = answerText(a, syntax);
  if (kind !== "console" && page !== 0) openPage(0);
  const doc = editor.view.state.doc.toString();
  if (kind === "add") {
    const end = doc.length;
    const sep = doc.endsWith("\n\n") ? "" : doc.endsWith("\n") ? "\n" : "\n\n";
    editor.edit(end, end, sep + text + "\n");
  } else if (kind === "console") {
    const input = $("cin") as HTMLInputElement;
    input.value = text;
    input.focus();
  } else if ("replace" in a) {
    const old = inSyntax(syntax, a.replace, "program");
    const at = doc.indexOf(old);
    if (at < 0) {
      consoleLog.push(`<p class="o-line o-err">The tutorial couldn't find that code in the editor, because it has changed. Change it by hand, or use Start over.</p>`);
      renderOutput();
      return;
    }
    let to = at + old.length;
    if (!text) while (doc[to] === "\n" && doc[to + 1] === "\n") to++; // deleting: don't leave a gap
    editor.edit(at, to, text);
  }
}

$("tut-toggle").addEventListener("click", () => setTutorial(!tutorialOpen));
$("tutorial").addEventListener("click", (e) => {
  const t = e.target as HTMLElement;
  if (t.closest("#tut-close")) { setTutorial(false); return; }
  const go = t.closest("[data-tut-go]") as HTMLElement | null;
  if (go) {
    currentLesson = LESSONS.find((l) => l.id === go.dataset.tutGo) ?? currentLesson;
    store.set("floor:lesson", currentLesson.id);
    renderTutorial();
    location.hash = lessonProgramId(currentLesson);
    $("tut-body").scrollTop = 0;
    return;
  }
  if (t.closest("[data-tut-back]")) { location.hash = lessonProgramId(currentLesson); return; }
  if (t.closest("[data-tut-reset]")) {
    store.del(`floor:src:${lessonProgramId(currentLesson)}`);
    loadExample(lessonProgramId(currentLesson));
    return;
  }
  const ans = t.closest("[data-answer]") as HTMLElement | null;
  if (ans) { const [task, k] = ans.dataset.answer!.split(":").map(Number); useAnswer(task, k); return; }
  const cin = t.closest("[data-console]") as HTMLElement | null;
  if (cin) {
    const input = $("cin") as HTMLInputElement;
    input.value = cin.dataset.console!;
    input.focus();
    return;
  }
  const link = t.closest("[data-tab-link]") as HTMLElement | null;
  if (link) { e.preventDefault(); tab = link.dataset.tabLink!; store.set("floor:tab", tab); renderPanel(); return; }
  const ex = t.closest("[data-example]") as HTMLElement | null;
  if (ex) { e.preventDefault(); location.hash = ex.dataset.example!; }
});
$("tutorial").addEventListener("change", (e) => {
  const t = e.target as HTMLSelectElement;
  if (t.id !== "tut-lesson") return;
  currentLesson = LESSONS.find((l) => l.id === t.value) ?? currentLesson;
  store.set("floor:lesson", currentLesson.id);
  renderTutorial();
  location.hash = lessonProgramId(currentLesson);
});

tab = store.get("floor:tab") ?? "tick";
updatePlaceholder();
const initial = location.hash.slice(1);
const firstVisit = store.get("floor:tut") === null;
if (store.get("floor:tut") === "open" || firstVisit) {
  // a first visit starts with the tutorial, unless the link names an example
  if (!(firstVisit && initial && !initial.startsWith(LESSON_PREFIX) && PROGRAMS.some((e) => e.id === initial))) setTutorial(true, false);
}
const start = PROGRAMS.some((e) => e.id === initial) ? initial : tutorialOpen ? lessonProgramId(currentLesson) : DEFAULT;
if (start !== initial && tutorialOpen) history.replaceState(null, "", "#" + start);
loadExample(start);
void display;
(window as unknown as { floorEditor: unknown }).floorEditor = editor.view;

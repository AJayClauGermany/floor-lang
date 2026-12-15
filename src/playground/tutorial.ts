// The tutorial pane: one lesson at a time, beside the editor. The lessons themselves
// (text, code, checks) are in lessons.ts; this file only turns them into HTML.

import type { Syntax } from "../lang/index.ts";
import { LESSONS, PARTS, answerText, makeFmt, type Ctx, type Lesson, type Part } from "./lessons.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const LESSON_PREFIX = "learn-";
export const lessonProgramId = (l: Lesson) => LESSON_PREFIX + l.id;

const PART_CLASS: Record<Part, string> = { start: "", fun: "p-fun", logic: "p-logic", obj: "p-obj", react: "p-react", more: "" };

/** Which of a lesson's tasks are done: true/false for checked tasks, null for suggestions. */
export function taskStates(lesson: Lesson, ctx: Ctx | null): (boolean | null)[] {
  return lesson.tasks.map((t) => {
    if (!t.check) return null;
    if (!ctx) return false;
    try { return t.check(ctx); } catch { return false; }
  });
}

export const allDone = (states: (boolean | null)[]) => states.some((s) => s !== null) && states.every((s) => s !== false);

/** The lesson menu, grouped by part, with a tick for finished lessons. */
function lessonMenu(current: Lesson, done: Set<string>): string {
  let h = `<select id="tut-lesson" aria-label="Lesson">`;
  let part: Part | null = null;
  LESSONS.forEach((l, i) => {
    if (l.part !== part) {
      if (part) h += `</optgroup>`;
      part = l.part;
      h += `<optgroup label="${esc(PARTS[l.part])}">`;
    }
    h += `<option value="${l.id}"${l === current ? " selected" : ""}>${i + 1}. ${esc(l.title)}${done.has(l.id) ? " ✓" : ""}</option>`;
  });
  return h + `</optgroup></select>`;
}

/** The whole pane for one lesson. Task states are filled in by updateTasks. */
export function tutorialHtml(lesson: Lesson, syntax: Syntax, done: Set<string>): string {
  const f = makeFmt(syntax);
  const i = LESSONS.indexOf(lesson);
  const tasks = lesson.tasks.map((t, k) => {
    const answers = (t.answer ?? []).map((a, j) => {
      const { kind, text } = answerText(a, syntax);
      const label = kind === "add" ? "Add it to my code" : kind === "console" ? "Put it in the console" : text ? "Change my code" : "Delete it from my code";
      const what = kind === "replace" ? (text ? `<p class="small muted">Replace the declaration with:</p>` : `<p class="small muted">Delete that declaration.</p>`) : "";
      return `${what}${text ? `<pre>${esc(text)}</pre>` : ""}<button class="small-btn" data-answer="${k}:${j}">${label}</button>`;
    }).join("");
    return `<li data-task="${k}" class="${t.check ? "todo" : "try"}">` +
      `<span class="mark" aria-hidden="true">${t.check ? "" : "→"}</span>` +
      `<div class="task-body"><div>${t.text(f)}</div>` +
      (t.hint ? `<details><summary>Hint</summary><div>${t.hint(f)}</div></details>` : "") +
      (answers ? `<details><summary>Show answer</summary><div class="answer">${answers}</div></details>` : "") +
      `<span class="sr task-state"></span></div></li>`;
  }).join("");
  const prev = LESSONS[i - 1], next = LESSONS[i + 1];
  return /* html */ `
<div class="tut-head">
  <h2 class="sr">Tutorial</h2>
  ${lessonMenu(lesson, done)}
  <span class="muted tut-count">${i + 1} / ${LESSONS.length}</span>
  <button id="tut-close" class="icon" aria-label="Close the tutorial" title="Close the tutorial">×</button>
</div>
<div class="tut-body" id="tut-body">
  <div class="tut-part ${PART_CLASS[lesson.part]}">${esc(PARTS[lesson.part])}</div>
  <h2 class="tut-title">${esc(lesson.title)}</h2>
  <div id="tut-away" class="tut-away" hidden>The editor is showing another program. <button class="small-btn" data-tut-back>Back to this lesson's code</button></div>
  <div class="tut-text">${lesson.body(f)}</div>
  <h3>Your turn</h3>
  <ol class="tasks">${tasks}</ol>
  <div id="tut-done" class="tut-done" hidden>All done.${next ? ` <button class="small-btn primary" data-tut-go="${next.id}">Next: ${esc(next.title)} →</button>` : " That's the whole tutorial."}</div>
  ${lesson.recap ? `<div class="recap"><strong>Takeaway.</strong> ${lesson.recap(f)}</div>` : ""}
</div>
<div class="tut-foot">
  <button ${prev ? `data-tut-go="${prev.id}"` : "disabled"}>← Back</button>
  <button data-tut-reset title="Put back this lesson's starting code">Start over</button>
  <button class="primary" ${next ? `data-tut-go="${next.id}"` : "disabled"}>Next →</button>
</div>`;
}

/** Mark tasks done or not, without re-rendering (so open hints stay open). */
export function updateTasks(root: HTMLElement, states: (boolean | null)[], away: boolean) {
  states.forEach((s, k) => {
    const li = root.querySelector(`li[data-task="${k}"]`);
    if (!li || s === null) return;
    li.classList.toggle("done", s);
    li.classList.toggle("todo", !s);
    li.querySelector(".mark")!.textContent = s ? "✓" : "";
    li.querySelector(".task-state")!.textContent = s ? "(done)" : "(not done yet)";
  });
  const doneBox = root.querySelector("#tut-done") as HTMLElement | null;
  if (doneBox) doneBox.hidden = away || !allDone(states);
  const awayBox = root.querySelector("#tut-away") as HTMLElement | null;
  if (awayBox) awayBox.hidden = !away;
}

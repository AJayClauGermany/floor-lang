// Resizable panels: drag the bars between the tutorial, the code and the inspector, and
// between the editor and the output. Write, Balanced and Run are quick settings for
// writing code (a big editor) and for running it (a big inspector and output).

export interface Sizes {
  /** The code column's share of the width beside the tutorial. */
  left: number;
  /** The editor's share of the code column's height. */
  ed: number;
  /** The tutorial's width in pixels. */
  tut: number;
}

export const LAYOUTS: Record<string, Omit<Sizes, "tut">> = {
  write: { left: 0.66, ed: 0.8 },
  balanced: { left: 0.52, ed: 0.6 },
  run: { left: 0.36, ed: 0.42 },
};

const SPLIT = 7; // px, matches --split in style.css
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const KEY = "floor:layout";

export function setupLayout(store: { get(k: string): string | null; set(k: string, v: string): void }) {
  const app = document.getElementById("app")!;
  const left = app.querySelector(".left") as HTMLElement;
  const tutorial = document.getElementById("tutorial")!;
  const bars = {
    left: document.getElementById("split-main")!,
    ed: document.getElementById("split-ed")!,
    tut: document.getElementById("split-tut")!,
  };

  let sizes: Sizes = { ...LAYOUTS.balanced, tut: 400 };
  try { sizes = { ...sizes, ...(JSON.parse(store.get(KEY) ?? "{}") as Partial<Sizes>) }; } catch { /* keep the defaults */ }

  const tutSpace = () => (tutorial.hidden ? 0 : sizes.tut + SPLIT);

  function apply(save = true) {
    sizes.left = clamp(sizes.left, 0.2, 0.85);
    sizes.ed = clamp(sizes.ed, 0.15, 0.92);
    sizes.tut = clamp(sizes.tut, 260, Math.max(260, app.clientWidth * 0.5));
    app.style.setProperty("--left", String(sizes.left));
    app.style.setProperty("--ed", String(sizes.ed));
    app.style.setProperty("--tut", `${sizes.tut}px`);
    app.style.setProperty("--tut-space", `${tutSpace()}px`);
    bars.left.setAttribute("aria-valuenow", String(Math.round(sizes.left * 100)));
    bars.ed.setAttribute("aria-valuenow", String(Math.round(sizes.ed * 100)));
    bars.tut.setAttribute("aria-valuenow", String(Math.round(sizes.tut)));
    document.querySelectorAll<HTMLElement>("[data-layout]").forEach((b) => {
      const l = LAYOUTS[b.dataset.layout!];
      const on = Math.abs(l.left - sizes.left) < 0.005 && Math.abs(l.ed - sizes.ed) < 0.005;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
    if (save) store.set(KEY, JSON.stringify(sizes));
  }
  for (const b of Object.values(bars)) { b.setAttribute("aria-valuemin", "0"); b.setAttribute("aria-valuemax", "100"); }
  bars.tut.setAttribute("aria-valuemax", "2000");

  // where the pointer is, as a size for each bar
  const fromPointer: Record<keyof typeof bars, (e: PointerEvent) => void> = {
    left: (e) => {
      const r = left.getBoundingClientRect();
      sizes.left = (e.clientX - r.left) / (app.clientWidth - tutSpace() - SPLIT);
    },
    ed: (e) => {
      const r = left.getBoundingClientRect();
      sizes.ed = (e.clientY - r.top) / (r.height - SPLIT);
    },
    tut: (e) => { sizes.tut = e.clientX - app.getBoundingClientRect().left; },
  };

  for (const [name, bar] of Object.entries(bars) as [keyof typeof bars, HTMLElement][]) {
    bar.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      bar.setPointerCapture(e.pointerId);
      document.body.classList.add("resizing", bar.classList.contains("row") ? "resizing-row" : "resizing-col");
      const move = (ev: PointerEvent) => { fromPointer[name](ev); apply(false); };
      const up = () => {
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
        bar.removeEventListener("pointercancel", up);
        document.body.classList.remove("resizing", "resizing-row", "resizing-col");
        apply();
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up);
      bar.addEventListener("pointercancel", up);
    });
    // double-click puts the bar back where Balanced has it
    bar.addEventListener("dblclick", () => {
      if (name === "tut") sizes.tut = 400;
      else sizes[name] = LAYOUTS.balanced[name];
      apply();
    });
    bar.addEventListener("keydown", (e) => {
      const back = e.key === "ArrowLeft" || e.key === "ArrowUp", fwd = e.key === "ArrowRight" || e.key === "ArrowDown";
      if (!back && !fwd) return;
      e.preventDefault();
      const d = (fwd ? 1 : -1) * (e.shiftKey ? 5 : 1);
      if (name === "tut") sizes.tut += d * 20;
      else sizes[name] += d * 0.02;
      apply();
    });
  }

  document.querySelectorAll<HTMLElement>("[data-layout]").forEach((b) => b.addEventListener("click", () => {
    sizes = { ...sizes, ...LAYOUTS[b.dataset.layout!] };
    apply();
  }));
  window.addEventListener("resize", () => apply(false));
  apply(false);

  return {
    /** Show or hide the tutorial column. */
    showTutorial(on: boolean) {
      tutorial.hidden = !on;
      bars.tut.hidden = !on;
      apply(false);
    },
  };
}

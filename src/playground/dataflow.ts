// Dataflow view: relations as nodes, rules as edges, coloured by what happened this tick.

import type { BodyItem } from "../lang/core/model.ts";
import { exprRelations } from "../lang/semantics/interp.ts";
import { relLabel, type CompiledProgram } from "../lang/semantics/checker.ts";
import type { TickRecord } from "../lang/semantics/runtime.ts";
import { LazySet } from "../lang/semantics/tuples.ts";

interface Node {
  id: string;
  label: string;
  kind: "base" | "state" | "kind" | "clock" | "event" | "prev" | "derived" | "never" | "warn" | "when" | "watch";
  col: number;
  row: number;
  sub: string;
  stroke: string;
  fill: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function watchLabel(prog: CompiledProgram, query: string): string {
  const label = `${prog.frontend?.word("watch") ?? "watch"} ${query}`;
  return prog.frontend?.name === "lisp" ? `(${label})` : label;
}

function bodyRels(prog: CompiledProgram, body: BodyItem[]): { pos: Set<string>; neg: Set<string> } {
  const pos = new Set<string>(), neg = new Set<string>();
  for (const raw of body) {
    const it = prog.interp.normalize(raw);
    if (it.k === "atom") pos.add(it.atom.rel);
    if (it.k === "not") neg.add(it.atom.rel);
    const exprs = it.k === "atom" || it.k === "not" ? it.atom.args : it.k === "guard" ? [it.e] : it.k === "forall" ? [] : [it.pat, it.e];
    for (const e of exprs) exprRelations(e, prog.interp.isRel, neg);
  }
  return { pos, neg };
}

export function renderFlow(prog: CompiledProgram, rec: TickRecord): string {
  const edges: { from: string; to: string; neg: boolean }[] = [];
  const sinks: { id: string; label: string; kind: Node["kind"]; active: boolean }[] = [];
  for (const r of prog.rules) {
    if (prog.rels.get(r.head.rel)?.view) continue; // drawn below as the check's, reaction's or watch's sink
    const { posAtoms, nonPos } = r.written ?? r;
    for (const { rel } of posAtoms) edges.push({ from: rel, to: r.head.rel, neg: false });
    for (const rel of nonPos) edges.push({ from: rel, to: r.head.rel, neg: true });
  }
  const addSink = (id: string, label: string, kind: Node["kind"], body: BodyItem[], active: boolean) => {
    const { pos, neg } = bodyRels(prog, body);
    for (const p of pos) edges.push({ from: p, to: id, neg: false });
    for (const n of neg) if (!pos.has(n)) edges.push({ from: n, to: id, neg: true });
    sinks.push({ id, label, kind, active });
  };
  prog.checks.forEach((c, i) => addSink(`check#${i}`, `${prog.frontend?.word(c.level) ?? c.level} ${c.text}`, c.level, c.body,
    rec.violations.some((v) => v.loc === c.loc)));
  prog.whens.forEach((w, i) => addSink(`when#${i}`, `${prog.frontend?.word("when") ?? "when"} #${i + 1}`, "when", w.body, rec.reactions.some((r) => r.when === w.id)));
  prog.watches.forEach((w, i) => addSink(`watch#${i}`, watchLabel(prog, w.src), "watch", w.body, false));

  // dedupe edges
  const seen = new Set<string>();
  const E = edges.filter((e) => {
    const k = `${e.from}>${e.to}>${e.neg}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // columns
  const depth = new Map<string, number>();
  for (const r of prog.rels.values()) if (r.kind !== "derived") depth.set(r.name, 0);
  for (const s of prog.strata) {
    const d = 1 + Math.max(0, ...s.rules.map((r) => r.written ?? r).flatMap((r) => [...r.posAtoms.map((a) => a.rel), ...r.nonPos])
      .filter((x) => !s.rels.includes(x)).map((x) => depth.get(x) ?? 0));
    for (const r of s.rels) depth.set(r, d);
  }
  const used = new Set(E.flatMap((e) => [e.from, e.to]));
  for (const r of prog.rels.values()) if (r.kind === "derived") used.add(r.name);
  for (const r of prog.rels.values()) if (r.view) used.delete(r.name);
  const maxD = Math.max(0, ...[...used].map((u) => depth.get(u) ?? 0));
  const modeOf = new Map<string, string>();
  for (const s of rec.stats) for (const r of s.rels) modeOf.set(r, s.mode);

  const nodes = new Map<string, Node>();
  for (const name of used) {
    const info = prog.rels.get(name);
    if (!info) continue;
    const set = rec.derived.get(name) ?? rec.base.get(name);
    const ch = rec.changes.get(name);
    const chg = ch && (ch.added.length || ch.removed.length) ? ` +${ch.added.length} −${ch.removed.length}` : "";
    const mode = modeOf.get(name);
    let stroke = "var(--line)";
    if (info.kind === "derived") stroke = mode === "recomputed" ? "var(--react)" : mode === "incremental" ? "var(--fun)" : "var(--line)";
    else if (chg) stroke = "var(--obj)";
    const fill = info.kind === "derived" ? "var(--pure-bg)" : info.kind === "state" ? "var(--obj-bg)" : "var(--panel2)";
    nodes.set(name, {
      id: name, label: info.kind === "prev" || info.past || info.instance ? relLabel(prog, name) : name, kind: info.kind, col: depth.get(name) ?? 0, row: 0,
      sub: set instanceof LazySet ? "worked out where used" : `${set?.size ?? 0} facts${chg}${info.kind === "derived" && mode ? ` · ${mode}` : ""}`,
      stroke, fill,
    });
  }
  for (const s of sinks) {
    nodes.set(s.id, {
      id: s.id, label: s.label, kind: s.kind, col: maxD + 1, row: 0,
      sub: s.kind === "when" ? (s.active ? "fired" : "quiet") : s.kind === "watch" ? "signal" : s.active ? "violated" : "holds",
      stroke: s.active ? (s.kind === "never" ? "var(--err)" : s.kind === "warn" ? "var(--warn)" : "var(--react)") : "var(--line)",
      fill: s.kind === "never" || s.kind === "warn" ? "var(--panel)" : s.kind === "when" ? "var(--panel)" : "var(--bg)",
    });
  }

  // order rows by barycentre of inputs
  const cols: Node[][] = [];
  for (const n of nodes.values()) (cols[n.col] ??= []).push(n);
  cols.forEach((c, ci) => {
    if (!c) return;
    if (ci === 0) c.sort((a, b) => (a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind.localeCompare(b.kind)));
    else {
      const bary = (n: Node) => {
        const ins = E.filter((e) => e.to === n.id).map((e) => nodes.get(e.from)).filter((x): x is Node => !!x);
        return ins.length ? ins.reduce((s, x) => s + x.row, 0) / ins.length : 0;
      };
      c.sort((a, b) => bary(a) - bary(b));
    }
    c.forEach((n, i) => (n.row = i));
  });

  const W = 178, H = 42, GX = 64, GY = 12, PAD = 8;
  const colCount = cols.length;
  if (!colCount) return `<p class="muted">This program has no relations, rules, checks or reactions to draw.</p>`;
  const rowsMax = Math.max(1, ...Array.from(cols, (c) => c?.length ?? 0)); // a column can be empty: no facts
  const width = PAD * 2 + colCount * W + (colCount - 1) * GX;
  const height = PAD * 2 + rowsMax * (H + GY);
  const pos = (n: Node) => {
    const colN = cols[n.col].length;
    const offset = ((rowsMax - colN) * (H + GY)) / 2;
    return { x: PAD + n.col * (W + GX), y: PAD + offset + n.row * (H + GY) };
  };
  const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

  let svg = "";
  for (const e of E) {
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) continue;
    const pa = pos(a), pb = pos(b);
    const x1 = pa.x + W, y1 = pa.y + H / 2, x2 = pb.x, y2 = pb.y + H / 2;
    const ch = rec.changes.get(e.from);
    const hot = !!ch && (ch.added.length > 0 || ch.removed.length > 0);
    const mx = (x1 + x2) / 2;
    svg += `<path class="edge${e.neg ? " neg" : ""}${hot ? " hot" : ""}" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/>`;
  }
  for (const n of nodes.values()) {
    const p = pos(n);
    svg += `<g class="node"><title>${esc(n.label)}</title><rect x="${p.x}" y="${p.y}" width="${W}" height="${H}" rx="9" fill="${n.fill}" stroke="${n.stroke}"/>` +
      `<text x="${p.x + 9}" y="${p.y + 17}">${esc(trunc(n.label, 22))}</text>` +
      `<text class="sub" x="${p.x + 9}" y="${p.y + 33}">${esc(trunc(n.sub, 26))}</text></g>`;
  }
  return `<div class="scroll"><svg style="width:100%;max-width:${width}px;min-width:${Math.round(width * 0.62)}px;height:auto" viewBox="0 0 ${width} ${height}" role="img" aria-label="Dataflow from facts through rules to checks, reactions and watches">${svg}</svg></div>`;
}

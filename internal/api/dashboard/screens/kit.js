// The pieces the redesigned pages share: status icons, the banded grouped
// list, the page frame with its details sheet, and small sheet rows.
// Drawn from the Paper file "Pool dashboard redesign".
import { S, esc, logo, state } from "../core.js";
import { region } from "../paint.js";

const rerender = () => window.dispatchEvent(new Event("dash:render"));
const store = (() => { try { return globalThis.localStorage || null; } catch (e) { return null; } })();

// ---------- status icons ----------

// 14px glyphs on a 14 unit grid, 1.25 stroke, no enclosing circle.
const GLYPH = {
  ready: `<circle cx="7" cy="7" r="5.5"/>`,
  paused: `<path d="M5 3.5v7M9 3.5v7"/>`,
  cancelled: `<path d="M3.75 3.75l6.5 6.5M10.25 3.75l-6.5 6.5"/>`,
  alert: `<path d="M7 2.75v5.5"/><circle cx="7" cy="11" r=".85" fill="currentColor" stroke="none"/>`,
  ended: `<path d="M2.75 7.5l2.75 2.75 5.75-6.5"/>`,
};
const TONE = { ready: "", paused: "amber", cancelled: "", alert: "amber", ended: "" };
// How long one turn of the spinner takes. A redraw starts its animation at
// the turn the clock says, so a repainted row does not jump back to the top.
const SPIN_MS = 1100;

// kind: running | ready | paused | cancelled | alert | ended | refill.
export function statusIcon(kind, title = "") {
  const t = title ? ` title="${esc(title)}"` : "";
  if (kind === "running") return `<span class="si spin"${t} style="animation-delay:-${Date.now() % SPIN_MS}ms" role="img" aria-label="${esc(title || "Running")}"></span>`;
  if (kind === "refill") return `<span class="si"${t}>${resetGlyph(14)}</span>`;
  return `<span class="si ${TONE[kind] || ""}"${t}><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPH[kind] || GLYPH.ready}</svg></span>`;
}

// The Resets nav glyph on its own 16 unit grid.
export const resetGlyph = (size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${(20 / size).toFixed(3)}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5V5h2.5"/></svg>`;

// The icon for what an account is doing, from the proxy's one state for it.
// inUse: it is serving sessions now.
export function accountIconKind(a, inUse = false) {
  const s = state(a);
  switch (s.code) {
    case "off":
    case "no_plan": return "cancelled";
    case "sign_in":
    case "error":
    case "refused":
    case "unavailable": return "alert";
    case "used_up":
    case "resting": return "paused";
  }
  return inUse ? "running" : "ready";
}

// ---------- small glyphs ----------

const CARET = `<svg width="10" height="10" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3 3.732a1.5 1.5 0 0 1 2.305-1.265l6.706 4.267a1.5 1.5 0 0 1 0 2.531l-6.706 4.268A1.5 1.5 0 0 1 3 12.267V3.732Z"/></svg>`;
export const sortArrow = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 1.75v6.5M2.25 5.5 5 8.25 7.75 5.5"/></svg>`;

// A meter: a 56px track, the figure right-aligned beside it. tone: "amber"
// for a figure that is a problem.
export function meter(pct, { tone = "", w = 100 } = {}) {
  if (pct == null || !Number.isFinite(pct)) return `<span class="kdim">–</span>`;
  const p = Math.max(0, Math.min(100, pct));
  const text = p > 0 && p < 1 ? "<1%" : Math.round(p) + "%";
  return `<span class="kmeter ${tone}" style="width:${w}px"><span class="trk"><i style="width:${p}%"></i></span><span class="mfig">${text}</span></span>`;
}

// A sparkline of values over a fixed box.
export function spark(vals, w = 56, h = 16) {
  const v = vals.filter((x) => Number.isFinite(x));
  if (v.length < 2) return `<svg class="kspark" width="${w}" height="${h}" aria-hidden="true"></svg>`;
  const max = Math.max(...v, 1e-9), step = w / (v.length - 1);
  const d = v.map((x, i) => `${i ? "L" : "M"}${(1 + i * (w - 2) / (v.length - 1)).toFixed(1)} ${(h - 3 - (x / max) * (h - 6)).toFixed(1)}`).join(" ");
  return `<svg class="kspark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" aria-hidden="true"><path d="${d}" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

// "north" from "north@example.com": the short name a sheet row has room for.
export const shortName = (addr) => { const s = String(addr || ""); const at = s.indexOf("@"); return at > 0 ? s.slice(0, at) : s; };

// A session by its title, or "Untitled, a41c" for one that never got one.
export const sessionLabel = (s) => s.title || "Untitled, " + String(s.id).replace(/^[a-z]+:/, "").slice(0, 4);

// "16h 52m", "3h 13m", "2m", "under 1m".
export function ranFor(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  const m = Math.floor(ms / 60e3);
  if (m < 1) return "under 1m";
  if (m < 60) return m + "m";
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

// ---------- folded groups ----------

const FOLD_KEY = "cliproxy-dashboard-folded";
function folds() {
  if (S.ui.folds) return S.ui.folds;
  let list = [];
  try { list = JSON.parse(store?.getItem(FOLD_KEY) || "[]"); } catch (e) { list = []; }
  return (S.ui.folds = new Set(Array.isArray(list) ? list : []));
}
export const isFolded = (id) => folds().has(id);
export function setFolded(id, folded) {
  const f = folds();
  if (folded) f.add(id); else f.delete(id);
  try { store?.setItem(FOLD_KEY, JSON.stringify([...f])); } catch (e) { /* private mode */ }
}

// ---------- the banded list ----------

// A grouped list with no caption row: each group starts with a band that is
// its column header, and its rows are indented under the band's name.
//   id      names the list, for its folded groups
//   cols    [{label, w, r (right-aligned), sort (draw the sorted arrow)}]
//   groups  [{key, mark (html), name, count, cols (labels to blank: Set of
//            indexes), rows: [{icon, name, cells: [html], href, attrs, cls,
//            span: html that replaces every cell}]}]
//   total   {name, cells} for a summing row under the groups
export function bandList({ id, cols, groups, total = null, empty = "" }) {
  const lane = (c, html, head = false) => `<div class="bc ${c.r ? "r" : ""} ${head ? "bh" : ""}" style="width:${c.w}px">${html ?? ""}</div>`;
  const out = groups.map((g) => {
    const fid = `${id}:${g.key}`;
    const folded = isFolded(fid);
    const heads = cols.map((c, i) => lane(c, g.blank?.has(i) ? "" : `${esc(c.label)}${c.sort ? sortArrow : ""}`, true)).join("");
    const band = `<div class="band" data-group="${esc(g.key)}"><button class="b1" data-fold="${esc(fid)}" aria-expanded="${!folded}" title="${folded ? "Show" : "Hide"} ${esc(g.name)}"><span class="bcar">${CARET}</span><span class="bmark">${g.mark || ""}</span><span class="bname">${esc(g.name)}</span><span class="bcount">${esc(g.count ?? "")}</span></button>${heads}</div>`;
    if (folded) return `<div class="blg folded">${band}</div>`;
    const rows = g.rows.map((r) => {
      const tag = r.href ? "a" : "div";
      const cells = r.span != null ? `<div class="bc bspan">${r.span}</div>` : cols.map((c, i) => lane(c, r.cells[i])).join("");
      return `<${tag} class="brow ${r.cls || ""}"${r.href ? ` href="${esc(r.href)}"` : ""} ${r.attrs || ""}><div class="b1"><span class="bic">${r.icon || ""}</span><span class="bn">${r.name}</span></div>${cells}</${tag}>`;
    }).join("");
    return `<div class="blg">${band}${rows}</div>`;
  }).join("");
  const sum = total ? `<div class="brow btotal"><div class="b1"><span class="bic"></span><span class="bn">${esc(total.name)}</span></div>${cols.map((c, i) => lane(c, total.cells[i])).join("")}</div>` : "";
  return `<div class="bl" data-bl="${esc(id)}">${out}${sum}${!groups.length && empty ? `<div class="bempty">${esc(empty)}</div>` : ""}</div>`;
}

export function bindBands(root) {
  root.querySelectorAll("[data-fold]").forEach((b) => {
    b.onclick = (e) => {
      e.preventDefault();
      setFolded(b.dataset.fold, !isFolded(b.dataset.fold));
      rerender();
    };
  });
  // A row that opens a page does so from anywhere on it but its own buttons.
  root.querySelectorAll(".brow[data-href]").forEach((r) => {
    r.onclick = (e) => { if (!e.target.closest("button, a")) location.hash = r.dataset.href; };
  });
}

// A provider's mark in a band.
export const providerMark = (p) => logo(p, "sm");

// ---------- the details sheet ----------

// One open or closed choice for every page, as in the isomerra app: the
// sheet is a floating card beside the page with a toggle that stays put.
const SHEET_KEY = "cliproxy-dashboard-sheet";
export const SHEET_W = 320, SHEET_INSET = 8, SHEET_OVERLAY_BELOW = 1100;
const root = () => (typeof document === "undefined" ? null : document.documentElement);

export function sheetOpen() {
  const r = root();
  return r ? r.dataset.sheet !== "closed" : true;
}
export function setSheetOpen(open, { save = true } = {}) {
  const r = root();
  if (!r) return;
  r.dataset.sheet = open ? "open" : "closed";
  if (save) { try { store?.setItem(SHEET_KEY, open ? "open" : "closed"); } catch (e) { /* private mode */ } }
  document.querySelectorAll("[data-sheet-toggle]").forEach((b) => {
    b.setAttribute("aria-pressed", String(open));
    b.title = `${open ? "Hide" : "Show"} details   ]`;
  });
  // The plots lay their labels out for the width they get: redraw once the
  // card has moved.
  setTimeout(rerender, 180);
}

// Reads the saved choice. A narrow window starts with the sheet away, since
// there it floats over the page.
export function initSheet() {
  const r = root();
  if (!r) return;
  let saved = "";
  try { saved = store?.getItem(SHEET_KEY) || ""; } catch (e) { saved = ""; }
  r.dataset.sheet = saved === "closed" || window.innerWidth < SHEET_OVERLAY_BELOW + 240 ? "closed" : "open";
  document.addEventListener("keydown", (e) => {
    if (e.key !== "]" || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (!document.querySelector("[data-sheet-toggle]")) return;
    e.preventDefault();
    setSheetOpen(!sheetOpen());
  });
}

// The width the page's main column has for a plot, with the sheet where it is.
export function mainPlotWidth() {
  if (typeof document === "undefined") return 1096;
  const main = document.getElementById("main")?.clientWidth || 1200;
  const beside = sheetOpen() && window.innerWidth >= SHEET_OVERLAY_BELOW + 240 ? SHEET_W + SHEET_INSET * 2 : 0;
  return Math.max(120, main - 2 - beside - 40);
}

const TOGGLE = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path class="cell" d="M12.1 3.55H9.75V12.45H12.1A1.85 1.85 0 0 0 13.95 10.6V5.4A1.85 1.85 0 0 0 12.1 3.55Z" fill="currentColor"/><path d="M3.75 2.75H12.25A2.5 2.5 0 0 1 14.75 5.25V10.75A2.5 2.5 0 0 1 12.25 13.25H3.75A2.5 2.5 0 0 1 1.25 10.75V5.25A2.5 2.5 0 0 1 3.75 2.75Z" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><path d="M9.75 2.75V13.25" stroke="currentColor" stroke-width="1.1"/></svg>`;

// A page: its header row, its main column and its sheet.
//   title  the page's name; titleHtml: html in its place, for a breadcrumb
//   end    html at the header's right
//   main   html of the main column; sheet: html of the sheet's sections
export function page({ title, titleHtml = "", end = "", main, sheet = "", cls = "" }) {
  const open = sheetOpen();
  const bar = `<div class="bar titled pgbar"><span class="title">${titleHtml || esc(title)}</span><div class="end">${end}</div></div>`;
  // A page with nothing secondary to show has no sheet and no toggle.
  if (!sheet) return `${bar}<div class="body pg nosheet ${cls}"><div class="pgmain">${main}</div></div>`;
  return `${bar}
    <div class="body pg ${cls}">
      <div class="pgmain">${main}</div>
      <aside class="sheetwrap" aria-label="Details"><div class="sheet">${sheet}</div></aside>
      <button class="sheettoggle" data-sheet-toggle aria-pressed="${open}" aria-label="Details" title="${open ? "Hide" : "Show"} details   ]">${TOGGLE}</button>
    </div>`;
}

export function bindPage(rootEl) {
  const b = rootEl.querySelector("[data-sheet-toggle]");
  if (b) b.onclick = () => setSheetOpen(!sheetOpen());
  bindBands(rootEl);
}

// A sheet section: a 20px label row, then rows. Its html is a region, so a
// new reading redraws it without the rest of the page.
export function sheetSection(key, label, body, { count = "", note = "" } = {}) {
  const head = `<div class="shl"><b>${esc(label)}</b>${count !== "" ? `<span class="kdim">${esc(count)}</span>` : ""}${note ? `<span class="kdim">${esc(note)}</span>` : ""}</div>`;
  return region(key, head + body, "section", `class="shs"`);
}

// A sheet row: an optional icon, a name, and values at its right.
export function sheetRow({ icon = "", name, vals = [], href = "", cls = "", attrs = "" }) {
  const tag = href ? "a" : "div";
  return `<${tag} class="shr ${cls}"${href ? ` href="${esc(href)}"` : ""} ${attrs}>${icon ? `<span class="bic">${icon}</span>` : ""}<span class="shn">${name}</span>${vals.map((v) => `<span class="shv ${v.cls || ""}"${v.w ? ` style="width:${v.w}px"` : ""}>${v.html}</span>`).join("")}</${tag}>`;
}

// The header's "Live, read 19:10".
export const liveRead = (text) => `<span class="pgread">${esc(text)}</span>`;

// The sidebar's collapse, resize and rail. Behaviour and numbers are copied
// from the isomerra admin shell (components/shell/sidebar.tsx, lib/use-sidebar.ts
// and lib/motion/motion.ts): 232 wide by default, a 56 wide icon rail, an edge
// that follows the pointer between 200 and 320 and snaps to the rail below
// 144, a toggle in the header, and "[" on the keyboard.

export const SIDEBAR = { default: 232, min: 200, max: 320, rail: 56, collapseAt: 144, dragSlop: 4, keyStep: 16, keyStepShifted: 48 };
export const SIDEBAR_STORE = "cliproxy-dashboard-sidebar";
const SETTLE_MS = 260;      // fallback for a width change that fires no transitionend
const TIP_DELAY_MS = 200;   // before a tooltip opens
const TIP_GRACE_MS = 300;   // after one closes, the next opens at once
const DOUBLE_MS = 300;
const GLIDE_MS = 170;       // the width's own 160ms move, plus a frame

export const clampSidebarWidth = (w) => {
  const n = Number(w);
  return Math.round(Math.max(SIDEBAR.min, Math.min(SIDEBAR.max, Number.isFinite(n) && n > 0 ? n : SIDEBAR.default)));
};

// The saved preference, whatever is in storage: never throws, always usable.
export function parseSidebarPref(raw) {
  try {
    const p = JSON.parse(raw || "null");
    if (p && typeof p === "object") return { open: p.open !== false, width: clampSidebarWidth(p.width) };
  } catch (e) { /* not JSON */ }
  return { open: true, width: SIDEBAR.default };
}

// Where a drag that started at startWidth and has moved delta puts the edge:
// the rail below the snap line, otherwise the pointer's width within bounds.
export function dragTarget(startWidth, delta) {
  const pointer = startWidth + delta;
  return pointer < SIDEBAR.collapseAt ? { rail: true, width: SIDEBAR.rail } : { rail: false, width: clampSidebarWidth(pointer) };
}

// "[" toggles the sidebar unless the viewer is typing, a dialog is open, a
// modifier is held (Cmd+[ is the browser's Back) or something else took it.
export function ignoreToggleKey(e, doc = globalThis.document) {
  if (e.key !== "[" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return true;
  const t = e.target;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || "") || t.isContentEditable)) return true;
  return !!doc?.querySelector?.("dialog[open], [role='dialog'], [aria-modal='true']");
}

// The glyph shows the state it is in: a framed panel with its left cell
// filled while the sidebar is open, and the frame alone in the rail.
const FRAME = "M5.25 4.5h13.5a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H5.25a3 3 0 0 1-3-3v-9a3 3 0 0 1 3-3Z";
const CELL = "M9 4.5H5.25a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3H9Z";
export const toggleGlyph = () => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.875" stroke-linecap="round" stroke-linejoin="round"><path d="${FRAME}"/><path d="M9 4.5v15"/><path class="cell" d="${CELL}" fill="currentColor" stroke="none"/></svg>`;

export const toggleButton = () => `<button class="sidetoggle" data-side-toggle aria-label="Collapse sidebar" aria-keyshortcuts="[">${toggleGlyph()}</button>`;
export const handleHtml = () => `<div class="sidehandle" data-side-handle role="separator" tabindex="0" aria-orientation="vertical" aria-label="Sidebar width" aria-valuemin="${SIDEBAR.min}" aria-valuemax="${SIDEBAR.max}"><i></i></div>`;

function readPref() {
  try { return parseSidebarPref(localStorage.getItem(SIDEBAR_STORE)); } catch (e) { return parseSidebarPref(null); }
}
function writePref(p) {
  try { localStorage.setItem(SIDEBAR_STORE, JSON.stringify({ open: !!p.open, width: clampSidebarWidth(p.width) })); } catch (e) { /* storage blocked */ }
}

// Wires the sidebar inside app. Called once, after the shell is drawn.
export function initSidebar(app) {
  const root = document.documentElement;
  const side = app.querySelector(".side");
  const handle = app.querySelector("[data-side-handle]");
  const toggleBtn = app.querySelector("[data-side-toggle]");
  if (!side || !handle || !toggleBtn) return;
  let state = readPref();
  let settleTimer = 0;
  let resizing = false;

  const settle = () => {
    clearTimeout(settleTimer);
    if (state.open) delete root.dataset.sideRail; else root.dataset.sideRail = "true";
    window.dispatchEvent(new Event("resize"));
  };
  // Puts the sidebar where state says. The rail's own look (labels hidden,
  // rows the size of their icon) waits until the width has stopped moving,
  // so the panel slides over the labels instead of the labels jumping.
  const apply = (animate) => {
    root.style.setProperty("--side-w", state.width + "px");
    root.dataset.side = state.open ? "open" : "rail";
    if (state.open) delete root.dataset.sideRail;
    const label = state.open ? "Collapse sidebar" : "Expand sidebar";
    toggleBtn.setAttribute("aria-label", label);
    toggleBtn.setAttribute("aria-expanded", String(state.open));
    handle.setAttribute("aria-valuenow", String(state.open ? state.width : SIDEBAR.rail));
    clearTimeout(settleTimer);
    if (animate) settleTimer = setTimeout(settle, SETTLE_MS); else settle();
  };
  const set = (next, animate = true) => {
    state = { open: !!next.open, width: clampSidebarWidth(next.width) };
    writePref(state);
    apply(animate);
  };
  const toggle = () => set({ open: !state.open, width: state.width });

  side.addEventListener("transitionend", (e) => { if (e.target === side && e.propertyName === "width") settle(); });
  toggleBtn.addEventListener("click", () => { hideTip(); toggle(); });
  document.addEventListener("keydown", (e) => {
    if (ignoreToggleKey(e) || !wide()) return;
    e.preventDefault();
    toggle();
  });

  // The edge. A press that moves less than the slop is a click and toggles;
  // past it the width follows the pointer, and nothing is saved until release.
  let lastClick = 0;
  handle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !wide()) return;
    e.preventDefault();
    const startX = e.clientX, startWidth = state.open ? state.width : SIDEBAR.rail;
    let dragging = false, glideUntil = 0, live = { open: state.open, width: state.width };
    handle.setPointerCapture?.(e.pointerId);
    const move = (m) => {
      const delta = m.clientX - startX;
      if (!dragging) {
        if (Math.abs(delta) < SIDEBAR.dragSlop) return;
        dragging = resizing = true;
        hideTip();
        root.dataset.sideResizing = "true";
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      }
      const t = dragTarget(startWidth, delta);
      const crossing = t.rail === live.open;
      live = { open: !t.rail, width: t.rail ? live.width : t.width };
      // Crossing the snap line glides; following the pointer does not.
      if (crossing) { glideUntil = performance.now() + GLIDE_MS; delete root.dataset.sideResizing; }
      else if (performance.now() >= glideUntil) root.dataset.sideResizing = "true";
      if (!t.rail) root.style.setProperty("--side-w", t.width + "px");
      root.dataset.side = t.rail ? "rail" : "open";
      if (!t.rail) delete root.dataset.sideRail;
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      if (!dragging) {
        // A double click puts the default width back. Its first click has
        // already toggled, so undo that first.
        const now = Date.now();
        if (now - lastClick < DOUBLE_MS) {
          lastClick = 0;
          set({ open: true, width: SIDEBAR.default });
          return;
        }
        lastClick = now;
        toggle();
        return;
      }
      resizing = false;
      delete root.dataset.sideResizing;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      set(live, false);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
  handle.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? SIDEBAR.keyStepShifted : SIDEBAR.keyStep;
    let next = null;
    if (e.key === "Enter" || e.key === " ") next = { open: !state.open, width: state.width };
    else if (e.key === "ArrowRight") next = state.open ? { open: true, width: state.width + step } : { open: true, width: SIDEBAR.min };
    else if (e.key === "ArrowLeft" && state.open) next = { open: true, width: state.width - step };
    else if (e.key === "Home") next = { open: true, width: SIDEBAR.min };
    else if (e.key === "End") next = { open: true, width: SIDEBAR.max };
    if (!next) return;
    e.preventDefault();
    set(next);
  });

  // Tooltips: a rail row's name, the toggle and the edge. One at a time, to
  // the right of the rail at one x for every row.
  const tip = document.createElement("div");
  tip.className = "tip sm sidetip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.appendChild(tip);
  let tipTimer = 0, tipClosedAt = 0, tipFor = null;
  const key = `<kbd>[</kbd>`;
  function hideTip() {
    clearTimeout(tipTimer);
    if (!tip.hidden) tipClosedAt = Date.now();
    tip.hidden = true;
    tipFor = null;
  }
  const showTip = (el, html, place) => {
    if (resizing) return;
    clearTimeout(tipTimer);
    const open = () => {
      tipFor = el;
      tip.innerHTML = html;
      tip.hidden = false;
      const p = place(tip.getBoundingClientRect());
      tip.style.left = Math.max(8, Math.min(p.x, window.innerWidth - tip.offsetWidth - 8)) + "px";
      tip.style.top = Math.max(8, Math.min(p.y, window.innerHeight - tip.offsetHeight - 8)) + "px";
    };
    if (!tip.hidden || Date.now() - tipClosedAt < TIP_GRACE_MS) open(); else tipTimer = setTimeout(open, TIP_DELAY_MS);
  };
  const railX = () => side.getBoundingClientRect().left + SIDEBAR.rail + 6;
  const beside = (el) => (box) => { const r = el.getBoundingClientRect(); return { x: railX(), y: r.top + r.height / 2 - box.height / 2 }; };
  const inRail = () => root.dataset.side === "rail";
  const rowName = (el) => el.getAttribute("data-rail-name") || el.querySelector("[data-reveal]")?.textContent?.trim() || "";

  side.addEventListener("pointerover", (e) => {
    const t = e.target.closest?.("[data-side-toggle], [data-rail-tip]");
    if (!t || t === tipFor || !side.contains(t)) return;
    if (t.matches("[data-side-toggle]")) {
      const html = `<span>${state.open ? "Collapse sidebar" : "Expand sidebar"}</span>${key}`;
      showTip(t, html, inRail() ? beside(t) : (box) => { const r = t.getBoundingClientRect(); return { x: r.left + r.width / 2 - box.width / 2, y: r.bottom + 6 }; });
    } else if (inRail()) {
      const name = rowName(t);
      if (name) showTip(t, `<span>${name.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))}</span>`, beside(t));
    }
  });
  side.addEventListener("pointerout", (e) => {
    const t = e.target.closest?.("[data-side-toggle], [data-rail-tip]");
    if (t && !t.contains(e.relatedTarget)) hideTip();
  });
  handle.addEventListener("pointerenter", (e) => {
    const y = () => lastY;
    let lastY = e.clientY;
    const html = `<span>Drag to resize</span><span class="s">Click to ${state.open ? "collapse" : "expand"}</span>${key}`;
    const follow = (m) => { lastY = m.clientY; if (tipFor === handle) tip.style.top = Math.max(8, lastY - tip.offsetHeight / 2) + "px"; };
    handle.addEventListener("pointermove", follow);
    handle.addEventListener("pointerleave", () => { handle.removeEventListener("pointermove", follow); hideTip(); }, { once: true });
    showTip(handle, html, (box) => ({ x: handle.getBoundingClientRect().right + 8, y: y() - box.height / 2 }));
  });
  side.addEventListener("focusin", (e) => { if (!e.target.matches?.(":focus-visible")) return; e.target.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); });
  side.addEventListener("focusout", hideTip);

  apply(false);
}

// The rail is a wide-screen thing: on a phone the sidebar is a bar on top.
const wide = () => !window.matchMedia?.("(max-width: 860px)").matches;

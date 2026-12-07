// Sessions: what is running and what ran earlier as one banded list, and the
// picked session's details in the sheet beside it.
import { S, esc, int, fmt, money, icon, menu, sessions, sessionHref, names, accountById, accountScope, cacheReuse, tokens, apiCost, costKnown, clock, day, isToday, validTime } from "../core.js";
import { region, kept } from "../paint.js";
import { readAt, sessionInScope } from "./common.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { page, bindPage, bandList, sheetSection, sheetRow, statusIcon, meter, liveRead, shortName, ranFor, sheetOpen, setSheetOpen, sessionLabel } from "./kit.js";
import { isRunning } from "./overview.js";

const FIRST = 20, MORE = 10;
const RANGES = [
  { id: "today", label: "Today", band: "Earlier today", in: (t) => isToday(t) },
  { id: "24h", label: "Last 24 hours", band: "Earlier, last 24 hours", in: (t) => Date.now() - t < 864e5 },
  { id: "7d", label: "Last 7 days", band: "Earlier, last 7 days", in: (t) => Date.now() - t < 7 * 864e5 },
];
const SORTS = [
  ["active", "Active", (s) => Date.parse(s.last_seen) || 0],
  ["requests", "Requests", (s) => s.requests || 0],
  ["failed", "Failed", (s) => s.failed || 0],
  ["ran", "Ran for", (s) => (Date.parse(s.last_seen) || 0) - (Date.parse(s.first_seen) || 0)],
];
const rerender = () => window.dispatchEvent(new Event("dash:render"));

// The tabs' filters, for the list and its counts.
export const TABS = [
  { id: "all", label: "All", pick: () => true },
  { id: "switched", label: "Switched account", pick: (s) => (s.auth_ids || []).length > 1 },
  { id: "failed", label: "With failures", pick: (s) => s.failed > 0 },
];

// Running first, then the rest, each in the picked order.
export function sessionGroups(list, { now = Date.now(), sort = "active", earlier = "Earlier today" } = {}) {
  const by = (SORTS.find(([id]) => id === sort) || SORTS[0])[2];
  const ordered = list.slice().sort((a, b) => by(b) - by(a));
  const running = ordered.filter((s) => isRunning(s, now)), rest = ordered.filter((s) => !isRunning(s, now));
  return [{ key: "running", name: "Running", rows: running }, { key: "earlier", name: earlier, rows: rest }].filter((g) => g.rows.length);
}

const activeText = (s, now) => {
  const t = Date.parse(s.last_seen);
  if (now - t < 2 * 60e3) return "Now";
  return isToday(t) ? clock(t) : day(t).split(" ").slice(0, 2).join(" ");
};
const span = (s) => (Date.parse(s.last_seen) || 0) - (Date.parse(s.first_seen) || 0);

function accountText(s, nm) {
  const ids = s.auth_ids || [];
  if (!ids.length) return `<span class="kdim">No answer yet</span>`;
  if (ids.length > 1) return `${ids.length} accounts`;
  const e = String(nm[ids[0]] || ids[0]), at = e.indexOf("@");
  return `<span class="email know">${at > 0 ? `<b>${esc(e.slice(0, at))}</b><span>${esc(e.slice(at))}</span>` : `<b>${esc(e)}</b>`}</span>`;
}

export function detail(s, nm, now) {
  if (!s) return `<div class="shtitle">Session</div><div class="shempty">Pick a session to see its details</div>`;
  const running = isRunning(s, now);
  const first = Date.parse(s.first_seen), last = Date.parse(s.last_seen);
  const started = validTime(s.first_seen) ? `${isToday(first) ? "Today" : day(first).split(" ").slice(0, 3).join(" ")} ${clock(first)}` : "–";
  const row = (k, v, cls = "fg") => sheetRow({ name: `<span class="muted">${k}</span>`, vals: [{ html: v, cls }] });
  const reuse = cacheReuse(s);
  const ids = s.auth_ids || [], by = s.by_auth || {};
  const serving = s.serving_auth_id || (ids.length === 1 ? ids[0] : "");
  const used = ids.map((id) => {
    const a = accountById(id);
    return sheetRow({
      icon: statusIcon(id === serving && running ? "running" : "ready", id === serving && running ? "Serving now" : ""),
      name: esc(shortName(nm[id] || id)),
      href: a ? "#/accounts/" + encodeURIComponent(id) : "",
      vals: [{ html: by[id]?.failed ? `<span class="amber">${int(by[id].failed)} failed</span>` : "" }, { html: by[id] ? int(by[id].requests) : "–", cls: "fg", w: 48 }],
    });
  }).join("") || `<div class="shempty">No account has answered yet</div>`;
  return `<div class="shtitle">${statusIcon(running ? "running" : s.failed ? "alert" : "ended")}<a class="know" href="${esc(sessionHref(s))}" title="Open this session">${esc(sessionLabel(s))}</a></div>
    <section class="shs">${row("Status", running ? "Running" : "Ended")}${row("Started", esc(started))}${row("Ran for", esc(ranFor(last - first)))}${row("Machine", esc(s.machine || "–"))}${(s.threads || []).length ? row("Threads", int(s.threads.length)) : ""}</section>
    <section class="shs"><div class="shl"><b>Use</b></div>${row("Requests", int(s.requests))}${row("Failed", int(s.failed), s.failed ? "amber" : "")}${row("Tokens", esc(fmt(tokens(s))))}${row("Read from cache", reuse == null ? "–" : Math.round(reuse) + "%")}${costKnown() ? row("Value at API prices", esc(money(apiCost(s)))) : ""}</section>
    <section class="shs"><div class="shl"><b>Accounts used</b><span class="kdim">${ids.length || ""}</span></div>${used}</section>`;
}

export function view() {
  const sc = accountScope();
  const now = Date.now();
  const nm = names();
  const range = RANGES.find((r) => r.id === S.ui.seRange) || RANGES[0];
  const q = (S.ui.seQuery || "").trim().toLowerCase();
  const all = sessions().filter((s) => sessionInScope(s, sc) && range.in(Date.parse(s.last_seen)));
  const found = q
    ? all.filter((s) => `${sessionLabel(s)} ${s.machine || ""} ${(s.auth_ids || []).map((id) => nm[id] || "").join(" ")}`.toLowerCase().includes(q))
    : all;
  const tab = TABS.find((t) => t.id === S.ui.seTab) || TABS[0];
  const sort = SORTS.some(([id]) => id === S.ui.seSort) ? S.ui.seSort : "active";
  const list = found.filter(tab.pick);
  const limit = Math.max(FIRST, S.ui.seShown || FIRST);
  let room = limit;
  const groups = sessionGroups(list, { now, sort, earlier: range.band }).map((g) => {
    const rows = g.rows.slice(0, Math.max(0, room));
    room -= rows.length;
    return { ...g, total: g.rows.length, rows };
  });
  const shown = groups.reduce((t, g) => t + g.rows.length, 0);
  const visible = groups.flatMap((g) => g.rows);
  const sel = list.find((s) => s.id === S.ui.seSel) || visible[0] || null;

  const cols = [
    { label: "Account", w: 134 }, { label: "Requests", w: 64, r: true, sort: sort === "requests" }, { label: "Failed", w: 48, r: true, sort: sort === "failed" },
    { label: "From cache", w: 100 }, { label: "Active", w: 60, r: true, sort: sort === "active" }, { label: "Ran for", w: 64, r: true, sort: sort === "ran" },
  ];
  const bands = groups.filter((g) => g.rows.length).map((g) => ({
    key: g.key, name: g.name, count: String(g.total), mark: statusIcon(g.key === "running" ? "running" : "ended"),
    rows: g.rows.map((s) => {
      const running = isRunning(s, now), reuse = cacheReuse(s);
      return {
        icon: statusIcon(running ? "running" : s.failed ? "alert" : "ended", running ? "Running" : s.failed ? "Ended, with failures" : "Ended"),
        name: `<span class="t">${esc(sessionLabel(s))}</span>${s.machine ? `<span class="sub">${esc(s.machine)}</span>` : ""}`,
        cls: `click ${sel && sel.id === s.id ? "sel" : ""}`,
        attrs: `data-session="${esc(s.id)}"`,
        cells: [accountText(s, nm), `<span class="kfg">${int(s.requests)}</span>`, s.failed ? `<span class="amber">${int(s.failed)}</span>` : "", reuse == null ? `<span class="kdim">New</span>` : meter(reuse), esc(activeText(s, now)), `<span class="kdim">${esc(ranFor(span(s)))}</span>`],
      };
    }),
  }));
  const emptyText = q ? "No sessions match the search." : `No sessions ${range.id === "today" ? "today" : "in the " + range.label.toLowerCase()}.`;
  const listHtml = bandList({ id: "se", cols, groups: bands, empty: emptyText })
    + (list.length > shown ? `<div class="lfoot"><span>${shown} of ${list.length} shown</span><button class="kbtn" data-more>Show ${Math.min(MORE, list.length - shown)} more</button></div>` : "");

  const searching = S.ui.seSearch || !!q;
  const tabrow = `<div class="tabrow"><div class="tabs">${TABS.map((t) => {
    const n = found.filter(t.pick).length;
    return `<button class="tab ${t === tab ? "on" : ""}" data-tab="${t.id}">${t.label}<span class="n ${t.id === "failed" && n ? "warn" : ""}">${n}</span></button>`;
  }).join("")}</div>
    <div class="tools">${searching ? `<input class="input" data-q data-focus-key="se-q" placeholder="Search sessions" value="${esc(S.ui.seQuery || "")}" aria-label="Search sessions">` : ""}
      <button class="iconbtn ${searching ? "on" : ""}" data-search aria-label="Search" title="Search">${icon("search")}</button>
      <button class="iconbtn ${range.id !== "today" ? "on" : ""}" data-filter aria-label="Filter" title="Filter: ${esc(range.label)}">${FILTER}</button>
      <button class="iconbtn" data-display aria-label="Display" title="Display">${icon("adjust")}</button></div></div>`;

  const main = `<section class="listsec">${tabrow}${region("se|list", kept("se|list", () => listHtml), "div", `style="display:contents"`)}</section>`;
  const sheet = region("se|detail", detail(sel, nm, now), "div", `class="sedetail"`);
  const html = page({
    title: "Sessions",
    end: `${region("se|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`)}${accountPicker()}`,
    main, sheet, cls: "sesspage",
  });

  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      bindPage(root);
      const on = (sel2, f) => root.querySelectorAll(sel2).forEach((el) => { el.onclick = (e) => f(el, e); });
      on("[data-tab]", (el) => { S.ui.seTab = el.dataset.tab; S.ui.seShown = FIRST; rerender(); });
      on("[data-more]", () => { S.ui.seShown = limit + MORE; rerender(); });
      on("[data-search]", () => { S.ui.seSearch = !searching; if (!S.ui.seSearch) S.ui.seQuery = ""; rerender(); });
      on("[data-filter]", (el) => menu(el, RANGES.map((r) => ({ a: r.label, on: r.id === range.id, run: () => { S.ui.seRange = r.id; S.ui.seShown = FIRST; rerender(); } })), { width: 200 }));
      on("[data-display]", (el) => menu(el, SORTS.map(([id, a]) => ({ a: "Sort by " + a.toLowerCase(), on: sort === id, run: () => { S.ui.seSort = id; rerender(); } })), { width: 200 }));
      // A row shows its session in the sheet, and brings the sheet in.
      on("[data-session]", (el, e) => {
        if (e.target.closest("button, a")) return;
        S.ui.seSel = el.dataset.session;
        if (!sheetOpen()) setSheetOpen(true);
        rerender();
      });
      root.querySelectorAll("[data-session]").forEach((el) => { el.ondblclick = () => { location.hash = "#/sessions/" + encodeURIComponent(el.dataset.session); }; });
      const input = root.querySelector("[data-q]");
      if (input) {
        input.oninput = () => { S.ui.seQuery = input.value; S.ui.seShown = FIRST; rerender(); };
        input.onkeydown = (e) => { if (e.key === "Escape") { S.ui.seQuery = ""; S.ui.seSearch = false; rerender(); } };
        if (S.ui.seSearch && !S.ui.seQuery) input.focus();
      }
    },
  };
}

const FILTER = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3"/></svg>`;

// Usage: what the pool used over a stretch as one figure and one chart, a
// breakdown of it by account, day or session, and beside them the running
// totals, the split by provider and kind of token, and the busiest sessions.
import {
  S, esc, fmt, int, money, moneyAxis, tokens, cacheReuse, apiCost, costKnown, accountScope, email, state, sessions, sessionHref,
  providerTitle, dayKey, day, isToday, menu, icon, logo,
} from "../core.js";
import { region, kept } from "../paint.js";
import { readAt, sessionInScope } from "./common.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { panelContext, bucketName, loadSelection, snapGrid } from "./panels.js";
import { EMPTY, addC, usageSum, usageFigures, bucketsIn, bucketAt, displayBuckets } from "./series.js";
import { DAY, timeState, bindTime, spanLabel, backToNow, selectionLabel, zoomHint, midnight, addDays, rangeText, claimPlotWidth, timeTicks } from "./timeaxis.js";
import { dayTicks } from "./pool.js";
import { plot, bars, card, yTop } from "./tplot.js";
import { findView, V } from "./views.js";
import { page, bindPage, bandList, sheetSection, sheetRow, statusIcon, accountIconKind, meter, providerMark, liveRead, mainPlotWidth, sessionLabel } from "./kit.js";
import { sessionsOn } from "./acctbands.js";
import { isRunning } from "./overview.js";

const KEY = "usPage";
const PLOT_H = 122;
const RANGES = [["1d", 1], ["7d", 7], ["30d", 30]];
const rerender = () => window.dispatchEvent(new Event("dash:render"));

const rangeDays = () => (RANGES.find(([id]) => id === S.ui.usRange) || RANGES[1])[1];
// The window: whole days up to now, so "7d" is today and the six before it.
const pageTime = () => timeState(KEY, { defaultWindow: (now) => ({ start: midnight(addDays(dayKey(now), 1 - rangeDays())), end: now }), loads: true });

export function wants() {
  const w = pageTime().window;
  return { usage: w, perf: w, percentiles: false };
}

const MEASURES = [
  { id: "tokens", label: "Tokens", val: (x) => tokens(x), f: fmt, axis: fmt },
  { id: "cost", label: "Value at API prices", val: (x) => apiCost(x), f: money, axis: moneyAxis },
  { id: "requests", label: "Requests", val: (x) => x.requests || 0, f: int, axis: fmt },
];
const SORTS = [["tokens", "Tokens"], ["requests", "Requests"], ["cache", "From cache"], ["cost", "Value"]];
const sortVal = { tokens: (x) => tokens(x), requests: (x) => x.requests || 0, cache: (x) => cacheReuse(x) ?? -1, cost: (x) => apiCost(x) };
const TABS = [["account", "By account"], ["day", "By day"], ["session", "By session"]];

const pctOf = (part, whole) => (whole > 0 ? (part / whole) * 100 : 0);
const share1 = (p) => (p >= 99.95 || p === 0 ? Math.round(p) + "%" : p.toFixed(1) + "%");
const dash = `<span class="kdim">–</span>`;

// The five cells every breakdown row shows for one set of counters.
function cellsFor(x, whole, cost) {
  const r = cacheReuse(x);
  return [meter(pctOf(tokens(x), whole)), int(x.requests), fmt(tokens(x)), r == null ? dash : Math.round(r) + "%", cost ? money(apiCost(x)) : dash];
}

// A session's counters cover its whole life, so only a session that began and
// ended inside a stretch can be counted in it. One that began earlier
// overlaps the stretch and cannot be split by time.
const sessionIn = (s, from, to) => Date.parse(s.first_seen) >= from && Date.parse(s.last_seen) <= to;
const sessionOver = (s, from, to) => Date.parse(s.last_seen) >= from && Date.parse(s.first_seen) <= to;

// The breakdown's rows as data, so the list and the export say the same.
// Returns {groups: [{key, mark, name, rows: [{name, text, icon, x, href}]}],
// total, left: sessions in the stretch that began before it}.
export function breakdown(tab, { d, ids, shown, from, to, now, sort = "tokens", query = "", prov = "all", hideIdle = false, sessionList = [] }) {
  const by = sortVal[sort] || sortVal.tokens;
  const q = query.trim().toLowerCase();
  const match = (text) => !q || text.toLowerCase().includes(q);
  // A provider filter narrows every tab's figures and the total alike.
  if (prov !== "all") ids = ids.filter((id) => shown.some((a) => a.id === id && a.provider === prov));
  const sum = d ? usageSum(d, ids, from, to, now) : { sum: EMPTY(), per: {} };
  const groups = [];
  let left = 0;
  if (tab === "day") {
    const days = new Map();
    if (d) for (const i of bucketsIn(d, from, to)) {
      const k = dayKey(d.starts[i]);
      const x = days.get(k) || { t: d.starts[i], c: EMPTY() };
      for (const id of ids) addC(x.c, d.accounts[id]?.[i]);
      days.set(k, x);
    }
    const rows = [...days.values()].map((x) => ({ text: isToday(x.t) ? "Today" : day(x.t), x: x.c, t: x.t }))
      .filter((r) => match(r.text) && (!hideIdle || r.x.requests > 0)).sort((a, b) => (sort === "tokens" ? b.t - a.t : by(b.x) - by(a.x)));
    if (rows.length) groups.push({ key: "days", name: "Days", rows });
  } else if (tab === "session") {
    const mine = sessionList.filter((s) => sessionOver(s, from, to) && (prov === "all" || s.provider === prov));
    left = mine.filter((s) => !sessionIn(s, from, to)).length;
    const rows = mine.filter((s) => sessionIn(s, from, to))
      .map((s) => ({ text: sessionLabel(s), s, x: s, href: sessionHref(s), running: isRunning(s, now) }))
      .filter((r) => match(r.text + " " + (r.s.machine || ""))).sort((a, b) => by(b.x) - by(a.x));
    for (const [key, name, pick] of [["running", "Running", (r) => r.running], ["ended", "Ended", (r) => !r.running]]) {
      const list = rows.filter(pick).slice(0, 25);
      if (list.length) groups.push({ key, name, rows: list });
    }
  } else {
    for (const p of ["claude", "codex"]) {
      if (prov !== "all" && prov !== p) continue;
      const rows = shown.filter((a) => a.provider === p).map((a) => ({ text: String(a.email), a, x: sum.per[a.id] || EMPTY() }))
        .filter((r) => match(r.text) && (!hideIdle || r.x.requests > 0)).sort((a, b) => by(b.x) - by(a.x) || a.text.localeCompare(b.text));
      if (rows.length) groups.push({ key: p, name: providerTitle(p), rows });
    }
  }
  return { groups, total: sum.sum, left };
}

function csv(tab, b) {
  const head = [tab === "day" ? "Day" : tab === "session" ? "Session" : "Account", "Group", "Requests", "Tokens", "Input", "Output", "Read from cache", "Written to cache", "Value at API prices (USD)"];
  const line = (name, group, x) => [name, group, x.requests || 0, tokens(x), x.input_tokens || 0, x.output_tokens || 0, x.cache_read_tokens || 0, x.cache_write_tokens || 0, apiCost(x).toFixed(2)];
  const rows = b.groups.flatMap((g) => g.rows.map((r) => line(r.text, g.name, r.x)));
  return [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
}

export function view() {
  const sc = accountScope();
  claimPlotWidth(mainPlotWidth());
  const ts = pageTime();
  const ctx = panelContext(ts, sc);
  const now = ctx.now, v = ts.window, ids = sc.ids;
  const cost = costKnown();
  const measures = MEASURES.filter((m) => m.id !== "cost" || cost);
  const m = measures.find((x) => x.id === S.ui.usMeasure) || measures[0];
  const raw = ctx.usage;
  // Hours while there are few enough to draw, whole days beyond that.
  const d = raw && bucketsIn(raw, v.start, Math.min(v.end, now)).length > 400 ? displayBuckets(raw, v) : raw;
  const idx = d ? bucketsIn(d, v.start, Math.min(v.end, now)) : [];
  const totalAt = (i) => ids.reduce((t, id) => t + (d.accounts[id]?.[i] ? m.val(d.accounts[id][i]) : 0), 0);

  // ----- figures -----
  const span = usageFigures(ctx.span, ids, now);
  const t0 = midnight(dayKey(now));
  const todaySum = raw && v.end >= now - 60e3 && v.start <= t0 ? usageSum(raw, ids, t0, now, now) : null;
  const tabs = measures.map((x) => `<button class="ptab ${x === m ? "on" : ""}" data-measure="${x.id}" aria-pressed="${x === m}"><span class="pl">${esc(x.label)}</span><span class="pv"><b>${span?.any ? esc(x.f(x.val(span.sum))) : "–"}</b></span><span class="ps">${ts.range ? "in the selection" : todaySum?.any ? esc(x.f(x.val(todaySum.sum))) + " today" : "&nbsp;"}</span></button>`).join("");

  // ----- chart -----
  let content = "", max = 1;
  if (idx.length) {
    max = yTop(idx.map(totalAt));
    const today = dayKey(now);
    content = bars(idx.map((i) => {
      const live = d.starts[i] <= now && now < d.ends[i];
      return { t0: d.starts[i], t1: Math.min(d.ends[i], Math.max(d.starts[i] + 1, now)), segs: [{ v: totalAt(i), color: live ? "var(--brand)" : dayKey(d.starts[i]) === today ? "var(--bar-today)" : "var(--bar)" }] };
    }), v, max);
  } else content = `<div class="tp-empty">${ctx.loading ? "Loading" : "No usage in this window"}</div>`;
  // Each day is named under its bars; a longer or shorter window takes the shared ticks.
  const ticks = dayTicks(v, (t) => (isToday(t) ? "Today" : day(t).split(" ").slice(0, 2).join(" "))) || timeTicks(v, Math.max(3, Math.min(10, Math.floor(mainPlotWidth() / 120))));
  const plotHtml = plot({ group: KEY, panel: "usage", window: v, ticks, height: PLOT_H, labels: true, now: false, y: { max, fmt: (x) => (x ? m.axis(x).replace(/\.0+(?=[kMB]|$)/, "") : "") }, content, over: zoomHint() });
  const by = d && d.step >= DAY ? "by day" : "by hour";
  const sub = ts.range ? selectionLabel(ts.range, "data-us-clear") : `<span class="pgsub">${esc(spanLabel(v.start, v.end, { timed: v.end - v.start < 3 * DAY }))}, ${by}</span>`;
  const chips = `<div class="chips3" role="group" aria-label="Range">${RANGES.map(([id]) => `<button class="${!ts.moved && rangeDays() === RANGES.find((r) => r[0] === id)[1] ? "on" : ""}" data-us-range="${id}">${id}</button>`).join("")}</div>`;
  const head = `<b>Used</b>${sub}<span class="pgend">${ts.moved ? backToNow("data-us-home") : ""}${chips}<button class="iconbtn" data-us-export aria-label="Export as CSV" title="Export as CSV">${DOWNLOAD}</button></span>`;

  // ----- breakdown -----
  const tab = TABS.some(([id]) => id === S.ui.usTab) ? S.ui.usTab : "account";
  const sort = SORTS.some(([id]) => id === S.ui.usSort) ? S.ui.usSort : "tokens";
  const from = ts.range ? ts.range.start : v.start, to = ts.range ? Math.min(ts.range.end, now) : Math.min(v.end, now);
  const all = sessions().filter((s) => sessionInScope(s, sc));
  const b = breakdown(tab, { d: ctx.span.usage, ids, shown: sc.shown, from, to, now, sort, query: S.ui.usQuery || "", prov: S.ui.usProv || "all", hideIdle: !!S.ui.usHideIdle, sessionList: all });
  const whole = tab === "session" ? b.groups.reduce((t, g) => t + g.rows.reduce((n, r) => n + tokens(r.x), 0), 0) : tokens(b.total);
  const cols = [{ label: "Share", w: 100 }, { label: "Requests", w: 72, r: true, sort: sort === "requests" }, { label: "Tokens", w: 72, r: true, sort: sort === "tokens" }, { label: "From cache", w: 76, r: true, sort: sort === "cache" }, { label: "Value", w: 80, r: true, sort: sort === "cost" }];
  const groups = b.groups.map((g) => ({
    key: g.key, name: g.name, count: String(g.rows.length),
    mark: tab === "account" ? providerMark(g.key) : tab === "session" ? statusIcon(g.key === "running" ? "running" : "ended") : icon("calendar", 14),
    rows: g.rows.map((r) => ({
      icon: r.a ? statusIcon(accountIconKind(r.a, sessionsOn(r.a) > 0 && state(r.a).usable)) : r.s ? statusIcon(r.running ? "running" : r.s.failed && !r.running ? "alert" : "ended") : "",
      name: r.a ? email(r.a.email) : `<span class="t">${esc(r.text)}</span>${r.s?.machine ? `<span class="sub">${esc(r.s.machine)}</span>` : ""}`,
      href: r.href || "",
      cls: r.a ? "click" : "",
      attrs: r.a ? `data-href="#/accounts/${encodeURIComponent(r.a.id)}"` : "",
      ...(r.x.requests > 0 || tokens(r.x) > 0 ? { cells: cellsFor(r.x, whole, cost) } : { cells: [], span: "No use" }),
    })),
  }));
  const total = tab === "account" && b.groups.length ? { name: sc.some ? "Picked accounts" : "All accounts", cells: ["", int(b.total.requests), fmt(tokens(b.total)), cacheReuse(b.total) == null ? "" : Math.round(cacheReuse(b.total)) + "%", cost ? money(apiCost(b.total)) : ""] } : null;
  const leftOut = tab === "session" && b.left ? `<div class="lfoot"><span>${b.left === 1 ? "1 session that began earlier is left out, its use cannot be split by time" : int(b.left) + " sessions that began earlier are left out, their use cannot be split by time"}</span></div>` : "";
  const list = bandList({ id: "us-" + tab, cols, groups, total, empty: ctx.span.usage ? "Nothing to show for this stretch." : "Loading" }) + leftOut;
  const searching = S.ui.usSearch || !!S.ui.usQuery;
  const filtered = (S.ui.usProv && S.ui.usProv !== "all") || S.ui.usHideIdle;
  const tabrow = `<div class="tabrow lined"><div class="tabs">${TABS.map(([id, label]) => `<button class="tab ${tab === id ? "on" : ""}" data-us-tab="${id}">${label}</button>`).join("")}</div>
    <div class="tools">${searching ? `<input class="input" data-us-q data-focus-key="us-q" placeholder="Search" value="${esc(S.ui.usQuery || "")}" aria-label="Search the breakdown">` : ""}
      <button class="iconbtn ${searching ? "on" : ""}" data-us-search aria-label="Search" title="Search">${icon("search")}</button>
      <button class="iconbtn ${filtered ? "on" : ""}" data-us-filter aria-label="Filter" title="Filter">${FILTER}</button>
      <button class="iconbtn" data-us-display aria-label="Display" title="Display">${icon("adjust")}</button></div></div>`;

  // ----- sheet -----
  const h = S.data?.summary?.history || {};
  const whole2 = !sc.some && sc.prov === "all";
  const two = (x) => (x ? [{ html: cost ? esc(money(apiCost(x))) : "", w: 64 }, { html: esc(fmt(tokens(x))), cls: "fg", w: 64 }] : [{ html: "–", w: 64 }]);
  const totalsHtml = [["Today", whole2 && h.today ? h.today : todaySum?.any ? todaySum.sum : null], ["This month", whole2 ? h.this_month : null], ["All time", whole2 ? h.lifetime : null]]
    .filter(([, x], i) => x || i === 0 || whole2).map(([label, x]) => sheetRow({ name: `<span class="muted">${label}</span>`, vals: two(x) })).join("")
    + (whole2 ? "" : `<div class="shempty">Month and all time are kept for the whole pool only</div>`);
  const win = span?.any ? span : null;
  const provs = ["claude", "codex"].map((p) => ({ p, x: sc.shown.filter((a) => a.provider === p).reduce((t, a) => addC(t, win?.per[a.id]), EMPTY()) })).filter((r) => sc.shown.some((a) => a.provider === r.p));
  const winTokens = win ? tokens(win.sum) : 0;
  const provHtml = provs.map((r) => sheetRow({ icon: logo(r.p, "sm"), name: esc(providerTitle(r.p)), vals: [{ html: win ? share1(pctOf(tokens(r.x), winTokens)) : "–", w: 64 }, { html: win ? esc(fmt(tokens(r.x))) : "–", cls: "fg", w: 64 }] })).join("");
  const kinds = [["Read from cache", "cache_read_tokens"], ["Written to cache", "cache_write_tokens"], ["Input", "input_tokens"], ["Output", "output_tokens"]];
  const kindHtml = kinds.map(([label, k]) => sheetRow({ name: `<span class="muted">${label}</span>`, vals: [{ html: win ? share1(pctOf(win.sum[k] || 0, winTokens)) : "–", w: 64 }, { html: win ? esc(fmt(win.sum[k] || 0)) : "–", cls: "fg", w: 64 }] })).join("");
  const busy = all.filter((s) => sessionIn(s, from, to)).sort((x, y) => tokens(y) - tokens(x)).slice(0, 5);
  const busyHtml = busy.length
    ? busy.map((s) => sheetRow({ icon: statusIcon(isRunning(s, now) ? "running" : "ended"), name: esc(sessionLabel(s)), href: sessionHref(s), vals: [{ html: esc(fmt(tokens(s))), cls: "fg" }] })).join("")
    : `<div class="shempty">No sessions in this stretch</div>`;
  const sheet = sheetSection("us|totals", "Totals", totalsHtml)
    + sheetSection("us|prov", "By provider", provHtml || `<div class="shempty">No accounts picked</div>`)
    + sheetSection("us|kind", "By kind of token", kindHtml)
    + sheetSection("us|busy", "Busiest sessions", busyHtml);

  const main = `<section class="pgsec" data-us>
      ${region("us|head", head, "div", `class="pghead"`)}
      ${region("us|tabs", tabs, "div", `class="ptabs"`)}
      <div class="pgplot">${plotHtml}</div>
    </section>
    <section class="listsec">${tabrow}${region("us|list", kept("us|list", () => list), "div", `style="display:contents"`)}</section>`;
  const html = page({
    title: findView(V.store, "usage")?.name || "Usage",
    end: `${region("us|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`)}${accountPicker()}`,
    main, sheet,
  });

  const probe = (t, el, hovered) => {
    if (!d || t > now) return null;
    const i = bucketAt(d, t);
    if (i < 0) return null;
    const total = totalAt(i);
    const rows = sc.shown.map((a) => ({ k: String(a.email), val: d.accounts[a.id]?.[i] ? m.val(d.accounts[a.id][i]) : 0 })).filter((r) => r.val > 0).sort((x, y) => y.val - x.val).map((r) => ({ k: r.k, v: m.f(r.val) }));
    return { chip: m.f(total), dots: [], card: hovered ? card({ title: bucketName(d.starts[i], d.ends[i]), rows, foot: rows.length > 1 ? `${m.f(total)} in all` : "" }) : "" };
  };
  const selection = () => {
    if (!ts.range) return "";
    const s = usageFigures(ctx.span, ids, now);
    return card({ title: rangeText(ts.range), rows: s?.any ? measures.map((x) => ({ k: x.label, v: x.f(x.val(s.sum)) })) : [{ k: "Loading", v: "" }] });
  };

  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      bindPage(root);
      const on = (sel, f) => root.querySelectorAll(sel).forEach((el) => { el.onclick = (e) => f(el, e); });
      on("[data-measure]", (el) => { S.ui.usMeasure = el.dataset.measure; rerender(); });
      on("[data-us-range]", (el) => { S.ui.usRange = el.dataset.usRange; ts.setRange(null); ts.reset(); rerender(); });
      on("[data-us-home]", () => { ts.setRange(null); ts.setWindow(ts.defaultWindow()); });
      on("[data-us-clear]", () => ts.setRange(null));
      on("[data-us-tab]", (el) => { S.ui.usTab = el.dataset.usTab; rerender(); });
      on("[data-us-search]", () => { S.ui.usSearch = !searching; if (!S.ui.usSearch) S.ui.usQuery = ""; rerender(); });
      on("[data-us-filter]", (el) => menu(el, [
        ...[["all", "Every provider"], ["claude", "Claude only"], ["codex", "Codex only"]].map(([id, a]) => ({ a, on: (S.ui.usProv || "all") === id, run: () => { S.ui.usProv = id; rerender(); } })),
        "sep",
        { a: "Hide rows with no use", on: !!S.ui.usHideIdle, run: () => { S.ui.usHideIdle = !S.ui.usHideIdle; rerender(); } },
      ], { width: 220 }));
      on("[data-us-display]", (el) => menu(el, SORTS.filter(([id]) => id !== "cost" || cost).map(([id, a]) => ({ a: "Sort by " + a.toLowerCase(), on: sort === id, run: () => { S.ui.usSort = id; rerender(); } })), { width: 220 }));
      on("[data-us-export]", () => {
        const url = URL.createObjectURL(new Blob([csv(tab, b)], { type: "text/csv" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = `usage-${tab}-${dayKey(from)}-to-${dayKey(to)}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      const q = root.querySelector("[data-us-q]");
      if (q) {
        q.oninput = () => { S.ui.usQuery = q.value; rerender(); };
        q.onkeydown = (e) => { if (e.key === "Escape") { S.ui.usQuery = ""; S.ui.usSearch = false; rerender(); } };
        if (S.ui.usSearch && !S.ui.usQuery) q.focus();
      }
      const box = root.querySelector("[data-us]");
      bindTime(box, {
        key: KEY, window: ts.window, range: ts.range, grid: snapGrid(ctx), future: false,
        defaultWindow: ts.defaultWindow, setWindow: ts.setWindow, setRange: ts.setRange,
        selection, probe,
      });
      loadSelection(ctx);
    },
  };
}

const DOWNLOAD = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 13.25h10"/></svg>`;
const FILTER = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3"/></svg>`;

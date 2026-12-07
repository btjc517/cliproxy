// Telemetry: one page of stacked panels for the open view. Every panel shares
// the account picker's selection, one time window, one crosshair and one
// range selection; the table under them sums the same buckets per account.
import {
  S, esc, fmt, int, ms, money, clock, day, icon, email, state, tokens, cacheReuse, apiCost,
  providerTitle, accountScope, setAccountSelection, warnState, status, plan, planDay,
} from "../core.js";
import { accountColor, readAt } from "./common.js";
import { laneCount } from "./acctrow.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { pctRate, allowanceRange, resetsUntil, hasAllowance, blockedText } from "./burn.js";
import { PANELS, panelHtml, buildPanel, panelContext, snapGrid, allowanceLines, leftAt, availability, loadSelection, opt } from "./panels.js";
import { usageFigures, perfFigures, historyBefore } from "./series.js";
import { DAY, timeState, forgetTime, bindTime, windowText, selectionLabel, backToNow, zoomHint, endText, dayText, claimPlotWidth } from "./timeaxis.js";
import { V, COLUMN_IDS, findView, defaultId, sameView, viewWindow, hasForecast, loadViews, changedFields } from "./views.js";
import { openDisplay, displayOpen, startRename, renameBox, mountRename, setDefaultView, saveDraft, newViewDialog, viewMenu } from "./viewmenus.js";
import { region, kept } from "../paint.js";
import { resetTable, resetTag, suggestions, bindResetChips } from "./resets.js";
import { page, bindPage, bandList, statusIcon, accountIconKind, meter, providerMark, mainPlotWidth } from "./kit.js";
import { sessionsOn } from "./acctbands.js";
import { viewSheet } from "./viewsheet.js";

const KEY = "tv";
const copy = (v) => JSON.parse(JSON.stringify(v));
const rerender = () => window.dispatchEvent(new Event("dash:render"));

// ---------- the open view and its unsaved changes ----------

// The saved view, the view as edited (the draft) and whether they differ.
// A draft remembers the saved view it started from (its base). When the
// saved view changes under it, as when a save from this or another tab
// refreshes the views, the draft keeps only the fields the viewer changed
// from its base and takes every other field from the saved view. Saving it
// then sends just those fields, so it never undoes a change made elsewhere.
export function current(id) {
  const saved = findView(V.store, id);
  if (!saved) return null;
  const drafts = (S.ui.drafts ||= {}), bases = (S.ui.draftBases ||= {});
  if (drafts[id]) {
    const fields = changedFields(bases[id] || saved, drafts[id]);
    drafts[id] = { ...copy(saved), ...fields };
    bases[id] = copy(saved);
    if (sameView(drafts[id], saved) && drafts[id].name === saved.name) dropDraft(id);
  }
  const view = drafts[id] || saved;
  return { saved, view, dirty: !!drafts[id] };
}

// Changes the open view without saving it. change gets a copy to edit.
export function edit(id, change) {
  const c = current(id);
  if (!c) return;
  const next = copy(c.view);
  change(next);
  S.ui.drafts[id] = next;
  S.ui.draftBases[id] ||= copy(c.saved);
  if (sameView(next, c.saved) && next.name === c.saved.name) dropDraft(id);
  rerender();
}
export const dropDraft = (id) => {
  if (S.ui.drafts) delete S.ui.drafts[id];
  if (S.ui.draftBases) delete S.ui.draftBases[id];
};

// The shared window and selection for a view. Opening another view starts
// it on its own default window with nothing selected, and applies the
// account selection a view was saved with.
export function viewTime(view) {
  if (S.ui.tvFor !== view.id) {
    forgetTime(KEY);
    S.ui.tvFor = view.id;
    S.ui.tvAccountsFor = "";
  }
  // The saved accounts apply once both the views and the accounts are known:
  // before the first data they would all be filtered out, leaving every
  // account picked, and before the views load a built-in shows unsaved.
  if (S.ui.tvAccountsFor !== view.id && V.loaded && Array.isArray(S.data?.accounts)) {
    S.ui.tvAccountsFor = view.id;
    if (Array.isArray(view.accounts)) setAccountSelection(view.accounts);
  }
  return timeState(KEY, { defaultWindow: (now) => viewWindow(view.window, now), future: hasForecast(view), loads: true });
}

// The windows this page loads, for the router.
export function wants(params) {
  const c = current(params[0]);
  if (!c) return null;
  const w = viewTime(c.view).window;
  return { usage: w, perf: w, percentiles: showsPercentiles(c.view) };
}

// Whether a view shows percentiles for its window, which hold only for the
// exact window they were read for, so a pan asks for them once it settles.
const PCT_PANELS = ["ttft", "latency", "throughput"], PCT_COLS = ["ttft50", "ttft90", "throughput"];
const showsPercentiles = (v) => v.panels.some((p) => PCT_PANELS.includes(p.type)) || (v.columns || []).some((c) => PCT_COLS.includes(c));

// ---------- the table ----------

const resetName = (t, now) => (t - now < 6 * DAY ? `${day(t).split(" ")[0]} ${clock(t)}` : `${dayText(t, now)} ${clock(t)}`);
const ALLOWANCE_COLS = ["weekLeft", "fableLeft", "shortLeft", "shortReset", "perDay", "heading", "nextReset"];
const SHORT_COLS = ["shortLeft", "shortReset"];
const USAGE_COLS = ["tokens", "requests", "input", "cacheWrite", "cacheRead", "output", "cost", "cacheReuse"];
const PERF_COLS = ["requests", "ttft50", "ttft90", "throughput", "failures", "failovers"];
// Facts about the account itself, the same whatever window or range is set.
const PLAN_COLS = ["nextBill", "resets"];

// Column labels and widths, sized as the redesigned lists size theirs: the
// longest label in 12px, or a value in 13px, whichever is wider. r: right-aligned.
export const COLUMNS = {
  weekLeft: { label: "Week left", w: 100 },
  fableLeft: { label: "Fable left", w: 100 },
  shortLeft: { label: "5h left", w: 100 },
  shortReset: { label: "5h resets", w: 120 },
  perDay: { label: "Use per day", w: 88, r: true },
  heading: { label: "Heading for", w: 220 },
  nextReset: { label: "Week resets", w: 120 },
  nextBill: { label: "Next bill", w: 120 },
  resets: { label: "Resets", w: 56 },
  tokens: { label: "Tokens", w: 64, r: true },
  requests: { label: "Requests", w: 64, r: true },
  input: { label: "New input", w: 64, r: true },
  cacheWrite: { label: "Written to cache", w: 96, r: true },
  cacheRead: { label: "Read from cache", w: 96, r: true },
  output: { label: "Output", w: 64, r: true },
  cost: { label: "API cost", w: 72, r: true },
  cacheReuse: { label: "Cache reuse", w: 100 },
  ttft50: { label: "First token p50", w: 104, r: true },
  ttft90: { label: "First token p90", w: 104, r: true },
  throughput: { label: "Throughput", w: 100, r: true },
  failures: { label: "Failures", w: 64, r: true },
  failovers: { label: "Failovers", w: 72, r: true },
};
const SEL_COLS = { leftAt: { w: 100 }, usedIn: { label: "Used in range", w: 100, r: true }, resetsIn: { label: "Resets in range", w: 260 } };

const dash = `<span class="kdim">–</span>`;
const perSec = (x) => (x ? (x < 10 ? x.toFixed(1) : String(Math.round(x))) + " tokens/s" : "–");
// A provider's count of working accounts for its band, as the Accounts page
// words it: the lane the router picks first.
const laneText = (p) => laneCount(p).split("</span>")[0].replace(/<[^>]+>/g, "");

// A time within the coming months needs no year: the month says which, and
// the year pushed the time out of its column.
const NEAR = 300 * 864e5;
export const fullTime = (t, now = Date.now()) => `${Math.abs(t - now) < NEAR ? dayText(t).replace(/ \d{4}$/, "") : dayText(t)}, ${clock(t)}`;

// Where a next bill time comes from, for its tooltip.
const BILL_SOURCE = {
  plan_start: "Worked out from when the plan started. It bills each month at the same day and time.",
  token: "Worked out from the paid-until time in the sign-in. It bills each month at the same day and time.",
  manual: "The renewal date set on the account.",
};
// When the account's plan bills next: to the minute when the provider gives a
// time, the day alone for a date set by hand, and the end date for a plan
// that does not renew.
function nextBillHtml(a) {
  const p = plan(a);
  if (p.ends) return warnState("Ends " + planDay(p.ends), "sm");
  const text = p.nextBill ? fullTime(p.nextBill) : p.renews ? planDay(p.renews) : "";
  return text ? `<span title="${esc(BILL_SOURCE[p.source] || "")}">${esc(text)}</span>` : "";
}

// Where an account's week is heading, and under it what follows: after a
// used-up week, how the next one goes at the same rate.
// st: what the account can do for the kind of work its group counts. An
// account that is out for that work while its week has room (its Fable
// allowance is spent, say) would otherwise read as a week still running:
// it says what stops it and when it is back, in the words of every screen.
function headingFor(l, now, st) {
  const tr = l.tr;
  // One line: what happens, then the detail inline and muted. The whole of it
  // is in the tooltip for a column too narrow to show the detail.
  const plain = (h) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const two = (main, sub) => `<span class="two" title="${esc(plain(main) + (sub ? ", " + sub.charAt(0).toLowerCase() + sub.slice(1) : ""))}">${main}${sub ? `<span class="muted clamp">· ${esc(sub)}</span>` : ""}</span>`;
  const out = st && st.kind !== "ready" && st.text ? st : null;
  if (out && !tr.usedUp && !tr.blockedByWeek) return two(warnState(out.text), out.until && !/ until /.test(out.text) ? "Back " + fullTime(out.until) : "");
  if (tr.blockedByWeek) return warnState("Weekly limit used up");
  if (tr.rate == null && !tr.usedUp) return `<span class="muted">Too few readings yet</span>`;
  let main, sub = "";
  if (tr.usedUp) main = warnState(out ? out.text : "Used up");
  else if (tr.runsOut) main = warnState("Runs out " + fullTime(tr.runsOut));
  else main = "Lasts to reset";
  if (tr.usedUp && tr.reset > now && tr.rate > 0 && l.period) {
    const end = tr.reset + (100 / tr.rate) * 3600e3;
    sub = end < tr.reset + l.period ? "Runs out " + fullTime(end) : `${Math.max(0, Math.round(100 - tr.rate * (l.period / 3600e3)))}% left next week`;
  } else if (!tr.usedUp && !tr.runsOut && tr.leftAtReset != null) sub = `${Math.round(tr.leftAtReset)}% left`;
  return two(main, sub);
}

// Usable, measured allowance first. Unknown readings are not an empty meter.
// Use a stable tie-break so the server's account order cannot shuffle rows.
export function allowanceOrder(shown, weeks, shorts) {
  const rank = (a) => {
    const w = weeks.get(a.id)?.tr, s = shorts.get(a.id)?.tr;
    const st = status(a).kind;
    if (["off", "blocked", "error"].includes(st)) return 4;
    if (w?.usedUp || s?.blockedByWeek) return 3;
    if (s?.usedUp || st === "limited" || st === "usedup") return 2;
    return w?.leftNow > 0 || s?.leftNow > 0 ? 0 : 1;
  };
  return [...shown].sort((a, b) => rank(a) - rank(b)
    || (weeks.get(b.id)?.tr.leftNow ?? -1) - (weeks.get(a.id)?.tr.leftNow ?? -1)
    || (shorts.get(b.id)?.tr.leftNow ?? -1) - (shorts.get(a.id)?.tr.leftNow ?? -1)
    || a.id.localeCompare(b.id));
}

// The table for the view's columns: a banded list, one band per provider
// holding the column headers, one row per picked account, an All accounts
// row under usage columns and the local logs before per-account data.
export function tableHtml(view, ctx) {
  // Columns in their fixed order, so each group's columns sit together.
  // The limit columns follow the limits the accounts have, whatever the view
  // lists: the 5-hour ones go when no account has a 5-hour limit, and Fable
  // sits beside the week when one has a Fable allowance.
  const want = COLUMN_IDS.filter((c) => view.columns.includes(c) && COLUMNS[c] && (!SHORT_COLS.includes(c) || hasAllowance("5h")));
  const cols = want.flatMap((c) => (c === "weekLeft" && hasAllowance("fable") ? [c, "fableLeft"] : [c]));
  if (!cols.length) return "";
  const now = ctx.now, r = ctx.range;
  const from = r ? r.start : ctx.window.start;
  const sc = ctx.sc;
  const hasAllow = cols.some((c) => ALLOWANCE_COLS.includes(c));
  // Requests count from performance next to other performance columns, else from usage.
  const perfMode = cols.some((c) => PERF_COLS.includes(c) && c !== "requests");
  const perfCols = perfMode ? cols.filter((c) => PERF_COLS.includes(c)) : [];
  const usageCols = cols.filter((c) => USAGE_COLS.includes(c) && !perfCols.includes(c));
  // Allowance columns become the selection's columns while a range is set.
  const shownCols = [];
  for (const c of cols) {
    if (ALLOWANCE_COLS.includes(c) && r) {
      if (!shownCols.some((x) => x.sel)) shownCols.push({ id: "leftAt", sel: true, ...SEL_COLS.leftAt, label: `Left at ${endText(r.end, now)}` }, { id: "usedIn", sel: true, ...SEL_COLS.usedIn }, { id: "resetsIn", sel: true, ...SEL_COLS.resetsIn });
    } else shownCols.push({ id: c, ...COLUMNS[c] });
  }

  // Every figure reads the same span data as the panels above.
  const sd = ctx.span;
  const sums = usageFigures(sd, sc.ids, now);
  const lines = new Map(allowanceLines(sc.ids, true, now).map((l) => [l.id, l]));
  const shorts = new Map(allowanceLines(sc.ids, false, now).map((l) => [l.id, l]));
  const fables = new Map(allowanceLines(sc.ids, "fable", now).map((l) => [l.id, l]));
  const deadNow = availability(sc.ids, { start: now - 1, end: now + 30 * DAY }, now).filter((p) => p.at(now) === 0)
    .map((p) => { const back = p.segs.find((s) => s.from > now && s.n > 0)?.from; return [p.provider, `no ${providerTitle(p.provider)} allowance${back ? " until " + resetName(back, now) : ""}`]; });
  const deadText = new Map(deadNow);
  const groupOf = (c) => (c.sel || ALLOWANCE_COLS.includes(c.id) ? "allow" : PLAN_COLS.includes(c.id) ? "plan" : perfCols.includes(c.id) ? "perf" : "usage");

  // A row's cells, one per column in column order. msgs maps a group to a
  // message that replaces its values ("No requests"): it runs across the
  // group's first run of adjacent columns, and its other columns show a dash.
  const cellsFor = (msgs, valueOf) => {
    const out = [];
    const used = new Set();
    for (let i = 0; i < shownCols.length;) {
      const c = shownCols[i], g = groupOf(c), msg = msgs[g];
      if (msg == null) { out.push(valueOf(c, g)); i++; continue; }
      if (used.has(g)) { out.push(dash); i++; continue; }
      let w = 0, j = i;
      while (j < shownCols.length && groupOf(shownCols[j]) === g) w += shownCols[j++].w + (j > i + 1 ? 16 : 0);
      out.push(`<span class="vw-msg" style="width:${w}px">${msg}</span>`);
      for (let k = i + 1; k < j; k++) out.push("");
      used.add(g);
      i = j;
    }
    return out;
  };

  const allowCell = (l, c, a) => {
    if (!l) return dash;
    if (c.id === "shortLeft" || c.id === "fableLeft") return meter(l.tr.leftNow);
    if (c.id === "shortReset") return l.tr.blockedByWeek ? `<span class="kdim">Weekly limit used up</span>` : l.tr.reset > now ? esc(fullTime(l.tr.reset)) : dash;
    if (c.id === "weekLeft") return meter(l.tr.usedUp ? 0 : l.tr.leftNow, { tone: l.tr.usedUp ? "spent" : "" });
    if (c.id === "perDay") return l.tr.rate == null ? dash : esc(pctRate(l.tr.rate * 24));
    if (c.id === "heading") return headingFor(l, now, a ? status(a) : null);
    if (c.id === "nextReset") return l.tr.reset > now ? esc(fullTime(l.tr.reset)) : dash;
    if (c.id === "leftAt") { const v = leftAt(l, r.end, now); return v == null ? dash : meter(v); }
    if (c.id === "usedIn") { const u = allowanceRange(l.ser, l.tr, now, r.start, r.end); return u?.used == null ? dash : Math.round(u.used) + "%"; }
    const list = resetsUntil(l.tr, now, r.end, l.period).filter((t) => t >= r.start);
    // The first few by name, then a count: a long selection holds thousands
    // of five-hour resets, too many to format or read in one cell.
    const named = list.slice(0, 3).map((t) => resetName(t, now)).join(", ") + (list.length > 3 ? `, ${list.length - 3} more` : "");
    return list.length ? `<span class="vw-clip" title="${esc(named)}">${esc(named)}</span>` : `<span class="kdim">None</span>`;
  };
  // a: the row's account, or null on a row that sums accounts.
  const planCell = (a, c) => (a && (c.id === "resets" ? resetTag(a) : nextBillHtml(a))) || dash;
  const usageCell = (c, x) => {
    if (!x) return dash;
    if (c.id === "cacheReuse") { const rr = cacheReuse(x); return rr == null ? dash : meter(rr); }
    return esc({ tokens: fmt(tokens(x)), requests: int(x.requests), input: fmt(x.input_tokens), cacheWrite: fmt(x.cache_write_tokens), cacheRead: fmt(x.cache_read_tokens), output: fmt(x.output_tokens), cost: money(apiCost(x)) }[c.id]);
  };
  // Performance values for one account's scope, or the picked accounts'.
  // null while the span's data loads.
  const perfVals = (sel) => {
    const f = perfFigures(sd, sel);
    if (!f) return null;
    if (!f.requests) return { none: true };
    const q = f.q;
    return {
      requests: int(f.requests),
      ttft50: q?.ttft_ms?.p50 ? ms(q.ttft_ms.p50) : "–",
      ttft90: q?.ttft_ms?.p90 ? ms(q.ttft_ms.p90) : "–",
      throughput: perSec(q?.throughput?.p50),
      failures: int(f.failed),
      failovers: f.failovers == null ? "–" : int(f.failovers),
      warn: f.failed > 0,
    };
  };
  const perfCell = (c, vals) => (!vals ? dash : c.id === "failures" && vals.warn ? `<span class="amber">${esc(vals.failures)}</span>` : esc(vals[c.id]));

  // Where the panels draw a line per account, its row carries the line's key.
  const keyed = (view.panels || []).some((p) => p.type === "allowance" || (["tokens", "cost", "requests", "output"].includes(p.type) && opt(p.type, p.options, "format") === "lines"));
  const ordered = hasAllow ? allowanceOrder(sc.shown, lines, shorts) : sc.shown;
  const rowFor = (a) => {
    const l = hasAllow ? lines.get(a.id) : null;
    const short = hasAllow ? shorts.get(a.id) : null;
    const pv = perfCols.length ? perfVals({ some: false, prov: a.id, ids: [a.id] }) : null;
    const msgs = {};
    // An account that cannot be used says why across its allowance columns:
    // its last reading is not allowance anyone can use.
    // Off and a cancelled plan are choices, so they read quietly.
    const blocked = hasAllow ? blockedText(a.id) : "";
    if (blocked) msgs.allow = status(a).kind === "off" ? `<span class="kdim">${esc(blocked)}</span>` : warnState(blocked);
    else if (hasAllow && !l && !short) msgs.allow = `<span class="kdim">No allowance reading yet</span>`;
    if (pv?.none) { const extra = deadText.get(a.provider); msgs.perf = `<span class="kdim">No requests${extra ? ", " + esc(extra) : ""}</span>`; }
    const cells = cellsFor(msgs, (c, g) => (g === "allow" ? allowCell(c.id === "shortLeft" || c.id === "shortReset" ? short : c.id === "fableLeft" ? fables.get(a.id) : l, c, a) : g === "plan" ? planCell(a, c) : g === "perf" ? perfCell(c, pv) : usageCell(c, sums?.per[a.id])));
    return {
      icon: statusIcon(accountIconKind(a, sessionsOn(a) > 0 && state(a).usable)),
      name: `${email(a.email || a.id)}${keyed ? `<i class="vw-key" style="border-top-color:${accountColor(a.id)}" title="Its line on the charts"></i>` : ""}`,
      cls: "click",
      // data-row-acct last: it lights the account's lines on every panel.
      attrs: `data-href="#/accounts/${encodeURIComponent(a.id)}" data-row-acct="${esc(a.id)}"`,
      cells,
    };
  };
  const bandCols = shownCols.map((c) => ({ label: c.label, w: c.w, r: !!c.r }));
  // Claude and Codex are two pools used apart, so each gets its own band
  // with its count of working accounts, Claude first.
  const groups = ["claude", "codex"].filter((p) => ordered.some((a) => a.provider === p)).map((p) => ({
    key: p, mark: providerMark(p), name: providerTitle(p), count: laneText(p),
    rows: ordered.filter((a) => a.provider === p).map(rowFor),
  }));
  // An All accounts row under usage and performance columns, never under allowance.
  let total = null;
  if (!hasAllow && sc.shown.length > 1) {
    const pv = perfCols.length ? perfVals(sc) : null;
    total = { name: "All accounts", cells: cellsFor(pv?.none ? { perf: `<span class="kdim">No requests</span>` } : {}, (c, g) => (g === "plan" ? planCell(null, c) : g === "perf" ? perfCell(c, pv) : usageCell(c, sums?.sum))) };
  }
  // Earlier history only makes sense for the usage columns.
  let earlier = "";
  const onlyUsage = usageCols.length && !hasAllow && !perfCols.length;
  if (onlyUsage && sums?.any && sums.first > from + 60e3 && !sc.some) {
    // Per-account counts start later than the provider history from local logs.
    const early = historyBefore(sums.first, from, sc.prov === "all" ? null : [sc.prov], sd.to);
    if (early) earlier = `<div class="brow vw-earlier"><div class="b1"><span class="bic"></span><span class="bn">Earlier, from local logs</span></div>${shownCols.map((c) => `<div class="bc ${c.r ? "r" : ""}" style="width:${c.w}px">${groupOf(c) === "plan" ? dash : usageCell(c, early)}</div>`).join("")}</div>`;
  }
  let list = bandList({ id: "tv-" + (view.id || "table"), cols: bandCols, groups, total, empty: "No accounts picked." });
  // The local logs row closes the list, under its total.
  if (earlier) list = list.replace(/<\/div>$/, earlier + "</div>");
  const head = `<div class="pghead"><b>Accounts</b>${r ? selectionLabel(r) : `<span class="pgsub">${esc(windowText(ctx.window, now))}</span>`}</div>`;
  return `<section class="listsec vw-table">${head}<div class="vw-scroll">${list}</div></section>`;
}

// The unused resets of the picked accounts under a table that shows the
// Resets column: what each clears, the advice on it and a button that uses it.
// Returns {html, mount}.
export function resetsSection(view, sc) {
  if (!view.columns.includes("resets")) return { html: "", mount() {} };
  const tbl = resetTable(sc.shown);
  const shown = new Set(sc.shown.map((a) => a.id));
  const use = suggestions().filter((s) => shown.has(s.auth_id)).length;
  const title = tbl.count ? `${tbl.count === 1 ? "1 reset" : tbl.count + " resets"} ready to use` : "No resets to use right now";
  const sub = !tbl.count ? "New ones show here within 20 minutes of a provider granting them." : use ? `${use} worth using now. Each works once.` : "None needs using right now. Each works once.";
  const html = `<section class="pgsec vw-resets"><div class="pghead"><b>${esc(title)}</b><span class="pgsub">${esc(sub)}</span><span class="pgend"><a class="kbtn" href="#/resets">All resets</a></span></div><div class="vw-resettbl">${tbl.html}</div></section>`;
  return { html, mount: tbl.mount };
}

// ---------- the page ----------

const STAR = (on) => `<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="${"M11.48 3.499a.562.562 0 0 1 1.04 0l2.125 5.111a.563.563 0 0 0 .475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 0 0-.182.557l1.285 5.385a.562.562 0 0 1-.84.61l-4.725-2.885a.562.562 0 0 0-.586 0L6.982 20.54a.562.562 0 0 1-.84-.61l1.285-5.386a.562.562 0 0 0-.182-.557l-4.204-3.602a.562.562 0 0 1 .321-.988l5.518-.442a.563.563 0 0 0 .475-.345L11.48 3.5Z"}"/></svg>`;

// The view's options (rename, duplicate, delete) in the header, for narrow
// screens where the sidebar's options button is hidden.
const MORE = `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">${[3.5, 8, 12.5].map((x) => `<circle cx="${x}" cy="8" r="1.25" fill="currentColor"/>`).join("")}</svg>`;

export function view(ctx) {
  const id = ctx.params[0];
  if (!V.loaded) loadViews().then(rerender);
  const c = current(id);
  if (!c) {
    const missing = V.loaded ? `<div class="bempty">This view was deleted. <a class="kbtn" href="#/telemetry">Open the default view</a></div>` : "";
    return { html: page({ title: V.loaded ? "View not found" : "Loading", main: missing }) };
  }
  const v = c.view;
  const ts = viewTime(v);
  const sc = accountScope();
  const forecast = hasForecast(v);
  // The plots take the main column's width, with the sheet where it is.
  claimPlotWidth(mainPlotWidth());
  const base = panelContext(ts, sc, { forecast });
  const axisIdx = v.panels.map((p, i) => (PANELS[p.type]?.axis === false ? -1 : i)).filter((i) => i >= 0);
  const firstAxis = axisIdx[0];
  // Each panel is its own section with its own time labels, as on Usage.
  const built = v.panels.map((p, i) => buildPanel(p.type, p.options, { ...base, mono: true, labels: true, hint: i === firstAxis ? zoomHint() : "" }));
  const panels = v.panels.map((p, i) => panelHtml(p.type, i, built[i], p.options)).join("");
  const resets = resetsSection(v, sc);
  const isDefault = defaultId(V.store) === v.id;
  const sheet = viewSheet(v, base);
  const title = renameBox(v.id) ?? `<span class="vname" data-rename tabindex="0" role="button" title="Rename this view">${esc(v.name)}</span>`;
  const ib = (attrs, label, glyph, on = false) => `<button class="iconbtn vw-ib ${on ? "on" : ""}" ${attrs} aria-label="${esc(label)}" title="${esc(label)}">${glyph}</button>`;
  const end = `${region("tv|when", `<span class="pgread">${esc(windowText(ts.window, base.now))}</span>${ts.moved ? backToNow("data-home") : ""}`, "div", `style="display:contents"`)}
    <span class="vw-tools">
      ${ib(`data-display data-anchor="display" aria-haspopup="dialog" aria-expanded="${displayOpen()}"`, "Display", icon("adjust"), displayOpen())}
      ${ib(`data-star aria-pressed="${isDefault}"`, isDefault ? "Default view, opens first under Telemetry" : "Set as default view", STAR(isDefault), isDefault)}
      ${ib(`data-rename-btn`, "Rename this view", icon("pencil"))}
      <button class="iconbtn vw-ib vopts" data-vopts data-anchor="vopts-${esc(v.id)}" aria-label="${esc(v.name)} options" title="Options" aria-haspopup="menu">${MORE}</button>
    </span>
    ${accountPicker()}`;
  const unsaved = c.dirty ? `<div class="vw-ubar" role="status"><span>You changed this view</span><span class="pgend"><button class="kbtn vw-ghost" data-u-reset>Reset</button><button class="kbtn" data-u-new>Save as new view</button><button class="kbtn vw-pri" data-u-save>Save</button></span></div>` : "";
  const main = `${unsaved}
    <div class="vw-stack" data-tele>
      ${panels || `<div class="bempty">This view has no panels. Add some from Display.</div>`}
      ${region("tv|table", kept("tv|table", () => tableHtml(v, base)), "div", `style="display:contents"`)}
      ${region("tv|resets", resets.html, "div", `style="display:contents"`)}
      ${sheet ? "" : region("tv|read", `<div class="lfoot">${esc(readAt())}</div>`, "div", `style="display:contents"`)}
    </div>`;
  const html = page({ titleHtml: title, end, main, sheet, cls: "vwpage" + (c.dirty ? " vw-dirty" : "") });

  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      bindPage(root);
      const tele = root.querySelector("[data-tele]");
      const setWindow = (w) => { ts.setRange(null); ts.setWindow(w); };
      bindTime(tele, {
        key: KEY,
        window: ts.window,
        range: ts.range,
        grid: snapGrid(base),
        future: forecast,
        defaultWindow: ts.defaultWindow,
        setWindow: ts.setWindow,
        setRange: ts.setRange,
        selection(el) {
          const i = v.panels.findIndex((p) => p.type === el.dataset.panel);
          return i >= 0 ? built[i].selection || "" : "";
        },
        probe(t, el, hovered) {
          const i = v.panels.findIndex((p) => p.type === el.dataset.panel);
          return i >= 0 ? built[i].probe?.(t, el, hovered) || null : null;
        },
      });
      built.forEach((b) => b.mount?.(root, setWindow));
      bindResetChips(root);
      resets.mount(root);
      tele.querySelectorAll("[data-opt]").forEach((b) => {
        b.onclick = () => edit(v.id, (d) => { const p = d.panels[Number(b.dataset.opt)]; if (p) p.options = { ...p.options, [b.dataset.key]: b.dataset.val }; });
      });
      tele.querySelectorAll("[data-clear-range]").forEach((b) => { b.onclick = () => ts.setRange(null); });
      // A table wider than the column fades at the edge that has more.
      tele.querySelectorAll(".vw-scroll").forEach((box) => {
        const edge = () => {
          box.classList.toggle("vw-more", box.scrollLeft + box.clientWidth < box.scrollWidth - 1);
          box.classList.toggle("vw-less", box.scrollLeft > 1);
        };
        box.onscroll = edge;
        edge();
      });
      // A redraw that keeps the page binds it again: handlers are set as
      // properties, so they replace the last ones and read this drawing's state.
      tele.onkeydown = (e) => { if (e.key === "Escape" && ts.range && !e.defaultPrevented) ts.setRange(null); };
      // A table row lights its account's lines on every panel.
      const marks = () => tele.querySelectorAll("[data-acct]");
      tele.querySelectorAll("[data-row-acct]").forEach((row) => {
        row.onmouseenter = () => { const id2 = row.dataset.rowAcct; marks().forEach((m) => { m.style.opacity = m.dataset.acct === id2 ? "" : ".25"; }); };
        row.onmouseleave = () => marks().forEach((m) => { m.style.opacity = ""; });
      });
      const home = root.querySelector("[data-home]");
      if (home) home.onclick = () => { ts.setRange(null); ts.setWindow(ts.defaultWindow()); };
      root.querySelector("[data-display]").onclick = (e) => openDisplay(e.currentTarget, v.id);
      root.querySelector("[data-star]").onclick = () => setDefaultView(v.id);
      root.querySelector("[data-rename-btn]").onclick = () => startRename(v.id);
      const opts = root.querySelector("[data-vopts]");
      if (opts) opts.onclick = () => viewMenu(opts, v.id);
      const nm = root.querySelector("[data-rename]");
      if (nm) {
        nm.ondblclick = () => startRename(v.id);
        nm.onkeydown = (e) => { if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); startRename(v.id); } };
      }
      mountRename(root);
      const u = (sel, f) => { const b = root.querySelector(sel); if (b) b.onclick = f; };
      u("[data-u-reset]", () => { dropDraft(v.id); forgetTime(KEY); rerender(); });
      u("[data-u-save]", () => saveDraft(v.id));
      u("[data-u-new]", () => newViewDialog(v));
      // A selection's figures read its own data, loaded for exactly it.
      loadSelection(base);
    },
  };
}

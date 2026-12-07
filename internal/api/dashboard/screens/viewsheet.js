// The sheet beside a stacked-panel view: the window's figures as one-line
// rows, each with a sparkline of its series, then the notes that qualify
// them. Every part is a region, so a pan or zoom redraws it in place.
import { S, esc, fmt, int, ms, money, pctText, rateText, tokens, cacheReuse, apiCost, costKnown, validTime, isToday, day, clock } from "../core.js";
import { costTitle, readAt } from "./common.js";
import { displayBuckets, bucketsIn, usageFigures, perfFigures, EMPTY, addC } from "./series.js";
import { dateText } from "./timeaxis.js";
import { sheetSection, sheetRow, spark } from "./kit.js";

const USAGE_PANELS = ["tokens", "cost", "requests", "output", "cache"];
const PERF_PANELS = ["ttft", "latency", "throughput", "failures"];
// Requests alone does not make a usage view: performance counts them too.
const USAGE_COLS = ["tokens", "input", "cacheWrite", "cacheRead", "output", "cost", "cacheReuse"];
const PERF_COLS = ["ttft50", "ttft90", "throughput", "failures", "failovers"];

// How the API cost is priced, without naming a model (the UI never does).
function costText() {
  const p = S.data?.summary?.pricing || {};
  const since = validTime(p.exact_since);
  return ["At public API list prices.",
    since ? `Per request since ${isToday(since) ? "today" : day(since)} ${clock(since)}.` : "",
    p.fallback ? `Earlier use is estimated${p.history_by_model ? ", older use is priced from local logs" : ""}.` : ""].filter(Boolean).join(" ");
}

const perSec = (x) => (x ? (x < 10 ? x.toFixed(1) : String(Math.round(x))) + " tokens/s" : "–");

// Which figures a view's sheet lists, from its panels and table columns, in
// a fixed order. Exported for tests.
export function sheetFigures(view) {
  const panel = (t) => view.panels.some((p) => p.type === t);
  const col = (c) => (view.columns || []).includes(c);
  const perf = PERF_PANELS.some(panel) || PERF_COLS.some(col);
  const usage = USAGE_PANELS.some(panel) || USAGE_COLS.some(col);
  const out = [];
  if (perf) {
    if (panel("ttft") || col("ttft50") || col("ttft90")) out.push("ttft50", "ttft90");
    if (panel("latency")) out.push("latency50");
    if (panel("throughput") || col("throughput")) out.push("throughput");
    if (panel("failures") || col("failures")) out.push("failRate");
    out.push("perfRequests");
  }
  if (usage) {
    out.push("tokens");
    if (costKnown()) out.push("cost");
    if (!perf) out.push("requests");
    if (panel("output") || col("output")) out.push("output");
    if (panel("cache") || col("cacheReuse") || col("cacheRead")) out.push("cache");
  }
  return out;
}

// The sheet's html, or "" for a view with nothing to list.
export function viewSheet(view, ctx) {
  const ids = sheetFigures(view);
  if (!ids.length) return "";
  const v = ctx.window, now = ctx.now;
  const pf = perfFigures(ctx.span, ctx.sc);
  const uf = usageFigures(ctx.span, ctx.sc.ids, now);
  const q = pf?.q;
  // The window's buckets, for the sparklines.
  const perfList = (ctx.perf?.series || []).filter((b) => b.t1 > v.start && b.t0 < Math.min(v.end, now));
  const pser = (f) => perfList.map((b) => (b.requests ? Number(f(b)) || null : null));
  const d = displayBuckets(ctx.usage, v);
  const uidx = d ? bucketsIn(d, v.start, Math.min(v.end, now)) : [];
  const userie = (f) => uidx.map((i) => f(ctx.sc.ids.reduce((t, id) => addC(t, d.accounts[id]?.[i]), EMPTY())));
  const usum = uf?.any ? uf.sum : null;
  const defs = {
    ttft50: ["First token, p50", q?.ttft_ms?.p50 ? ms(q.ttft_ms.p50) : "–", () => pser((b) => b.ttft_p50_ms)],
    ttft90: ["First token, p90", q?.ttft_ms?.p90 ? ms(q.ttft_ms.p90) : "–", () => pser((b) => b.ttft_p90_ms)],
    latency50: ["Full response, p50", q?.latency_ms?.p50 ? ms(q.latency_ms.p50) : "–", () => pser((b) => b.latency_p50_ms)],
    throughput: ["Throughput, p50", perSec(q?.throughput?.p50), () => pser((b) => b.throughput_p50)],
    failRate: ["Failure rate", pf?.requests ? rateText(pf.failed, pf.requests) : "–", () => perfList.map((b) => (b.requests ? ((Number(b.failed) || 0) / b.requests) * 100 : null)), pf?.failed > 0],
    perfRequests: ["Requests", pf?.any ? int(pf.requests) : "–", () => perfList.map((b) => Number(b.requests) || 0)],
    tokens: ["Tokens", usum ? fmt(tokens(usum)) : "–", () => userie(tokens)],
    cost: ["Value at API prices", usum ? money(apiCost(usum)) : "–", () => userie(apiCost)],
    requests: ["Requests", usum ? int(usum.requests) : "–", () => userie((x) => x.requests || 0)],
    output: ["Output", usum ? fmt(usum.output_tokens || 0) : "–", () => userie((x) => x.output_tokens || 0)],
    cache: ["Read from cache", usum ? pctText(cacheReuse(usum)) : "–", () => userie(cacheReuse)],
  };
  const rows = ids.map((id) => {
    const [label, value, series, warn] = defs[id];
    return sheetRow({ name: `<span class="muted">${esc(label)}</span>`, vals: [{ html: spark(series()) }, { html: esc(value), cls: warn ? "amber" : "fg", w: 84 }] });
  }).join("");

  // What qualifies the figures, as plain lines.
  const notes = [];
  if (ctx.perfLabel && ids.includes("perfRequests")) notes.push(`Speed figures cover ${ctx.perfLabel}.`);
  if (pf?.requests && ids.includes("failRate")) notes.push(`${int(pf.failed)} of ${int(pf.requests)} requests failed${pf.failovers != null ? `, ${int(pf.failovers)} moved to another account` : ""}.`);
  if (uf?.any && !uf.covered && uf.first > (ctx.range ? ctx.range.start : v.start)) notes.push(`Counts per account start ${dateText(uf.first, now)}.`);
  if (ids.includes("cost")) {
    notes.push(costText());
    const left = costTitle();
    if (left) notes.push(left + ".");
  }
  const read = readAt("Read");
  if (read) notes.push(read + ".");
  const label = ctx.range ? "In the selection" : "In this window";
  return sheetSection("vw|fig", label, rows)
    + sheetSection("vw|notes", "Notes", notes.map((n) => `<p class="vw-note">${esc(n)}</p>`).join(""));
}

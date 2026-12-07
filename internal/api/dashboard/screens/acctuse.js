// One account's use over time, in the shape of the Usage page's chart: a tab
// per measure with its figure, grey bars under them on the shared time
// controller, and the figures the sheet lists for the same stretch.
import { S, esc, fmt, int, ms, money, moneyAxis, tokens, cacheReuse, apiCost, costKnown, rateText, dayKey, day, isToday } from "../core.js";
import { panelContext, bucketName, loadSelection, snapGrid } from "./panels.js";
import { usageSum, usageFigures, perfFigures, bucketsIn, displayBuckets } from "./series.js";
import { DAY, timeState, bindTime, spanLabel, backToNow, selectionLabel, zoomHint, midnight, addDays, rangeText, timeTicks } from "./timeaxis.js";
import { dayTicks } from "./pool.js";
import { plot, bars, lines, card, yTop } from "./tplot.js";
import { region } from "../paint.js";
import { mainPlotWidth } from "./kit.js";

const PLOT_H = 122;
const RANGES = [["1d", 1], ["7d", 7], ["30d", 30]];
const rangeDays = () => (RANGES.find(([id]) => id === S.ui.acUseRange) || RANGES[1])[1];

// The window: whole days up to now, so "7d" is today and the six before it.
export const useTime = (id) => timeState("acUse:" + id, { defaultWindow: (now) => ({ start: midnight(addDays(dayKey(now), 1 - rangeDays())), end: now }), loads: true });

const MEASURES = [
  { id: "tokens", label: "Tokens", val: (x) => tokens(x), f: fmt, axis: fmt },
  { id: "cost", label: "Value at API prices", val: (x) => apiCost(x), f: money, axis: moneyAxis },
  { id: "requests", label: "Requests", val: (x) => x.requests || 0, f: int, axis: fmt },
];

// Rates are picked from the sheet's figures and drawn as a line by default.
// pts gives [{t0, t1, v}] from the usage buckets (d, idx) or the performance
// buckets (ps); v is null where nothing was measured.
const pct1 = (x) => (x > 0 && x < 10 ? x.toFixed(1) : Math.round(x)) + "%";
const perfPts = (f) => ({ ps, v, now }) => (ps?.series || []).filter((b) => b.t1 > v.start && b.t0 < Math.min(v.end, now)).map((b) => ({ t0: b.t0, t1: b.t1, v: b.requests ? f(b) : null }));
const RATES = [
  { id: "cache", label: "Read from cache", rate: true, f: (x) => Math.round(x) + "%", axis: (x) => Math.round(x) + "%", top: 100,
    pts: ({ d, idx, id }) => idx.map((i) => ({ t0: d.starts[i], t1: d.ends[i], v: d.accounts[id]?.[i] ? cacheReuse(d.accounts[id][i]) : null })) },
  { id: "ttft", label: "First token, median", rate: true, f: ms, axis: ms, pts: perfPts((b) => Number(b.ttft_p50_ms) || null) },
  { id: "throughput", label: "Throughput", rate: true, f: (x) => Math.round(x) + " tokens/s", axis: (x) => String(Math.round(x)), pts: perfPts((b) => Number(b.throughput_p50) || null) },
  { id: "failure", label: "Failure rate", rate: true, f: pct1, axis: pct1, pts: perfPts((b) => ((Number(b.failed) || 0) / b.requests) * 100) },
];
const DRAWS = [["lines", "Lines"], ["bars", "Bars"]];

// One account as an account scope. Its performance scope is keyed by its id,
// so its percentiles stay exact.
export const oneScope = (a, all) => ({ all, shown: [a], ids: [a.id], prov: a.id, some: false });

// The figures for a stretch, each with the series behind it for a spark:
// [{id, label, text, vals, tone}]. u: usage totals; idx and d: the usage
// buckets in the stretch; pf: performance figures; ps: its buckets.
export function useFigures({ u, d, idx, id, pf, ps, from, to }) {
  const per = (f) => (d ? idx.map((i) => (d.accounts[id]?.[i] ? f(d.accounts[id][i]) : 0)) : []);
  const pb = (ps?.series || []).filter((b) => b.t1 > from && b.t0 < to);
  const q = pf?.q;
  const failed = pf?.any ? rateText(pf.failed, pf.requests) : "–";
  const rows = [
    { id: "requests", label: "Requests", text: u ? int(u.requests) : "–", vals: per((x) => x.requests || 0) },
    { id: "tokens", label: "Tokens", text: u ? fmt(tokens(u)) : "–", vals: per((x) => tokens(x)) },
    ...(costKnown() ? [{ id: "cost", label: "Value at API prices", text: u ? money(apiCost(u)) : "–", vals: per((x) => apiCost(x)) }] : []),
    { id: "cache", label: "Read from cache", text: u && cacheReuse(u) != null ? Math.round(cacheReuse(u)) + "%" : "–", vals: per((x) => cacheReuse(x)) },
    { id: "ttft", label: "First token, median", text: q?.ttft_ms?.p50 ? ms(q.ttft_ms.p50) : "–", vals: pb.map((b) => (b.requests ? Number(b.ttft_p50_ms) || null : null)) },
    { id: "throughput", label: "Throughput", text: q?.throughput?.p50 ? Math.round(q.throughput.p50) + " tokens/s" : "–", vals: pb.map((b) => (b.requests ? Number(b.throughput_p50) || null : null)) },
    { id: "failure", label: "Failure rate", text: failed, vals: pb.map((b) => (b.requests ? (Number(b.failed) || 0) / b.requests : null)) },
  ];
  return rows.map((r) => ({ ...r, vals: r.vals.map((x) => (x == null ? NaN : x)) }));
}

// The chart and the stretch's figures. Returns {html, mount, figures, label}.
export function accountUse(a, all) {
  const sc = oneScope(a, all);
  const ts = useTime(a.id);
  const key = ts.key;
  const ctx = panelContext(ts, sc);
  const now = ctx.now, v = ts.window, id = a.id;
  const measures = MEASURES.filter((x) => x.id !== "cost" || costKnown());
  const m = [...measures, ...RATES].find((x) => x.id === S.ui.acMeasure) || measures[0];
  // Counts are bars and rates a line unless the other is asked for.
  const draw = DRAWS.some(([k]) => k === S.ui.acDraw) ? S.ui.acDraw : m.rate ? "lines" : "bars";
  const raw = ctx.usage;
  // Hours while there are few enough to draw, whole days beyond that.
  const d = raw && bucketsIn(raw, v.start, Math.min(v.end, now)).length > 400 ? displayBuckets(raw, v) : raw;
  const idx = d ? bucketsIn(d, v.start, Math.min(v.end, now)) : [];
  const valAt = (i) => (d.accounts[id]?.[i] ? m.val(d.accounts[id][i]) : 0);
  const pts = !d ? [] : m.rate ? m.pts({ d, idx, id, ps: ctx.perf, v, now }) : idx.map((i) => ({ t0: d.starts[i], t1: d.ends[i], v: valAt(i) }));

  const span = usageFigures(ctx.span, [id], now);
  const t0 = midnight(dayKey(now));
  const todaySum = raw && v.end >= now - 60e3 && v.start <= t0 ? usageSum(raw, [id], t0, now, now) : null;
  // The sheet's figures cover the same stretch: the selection, else the window.
  const pf = perfFigures(ctx.span, sc);
  const from = ctx.span.from, to = ctx.span.to;
  const fidx = ctx.span.usage ? bucketsIn(ctx.span.usage, from, to) : [];
  const figures = useFigures({ u: span?.any ? span.sum : null, d: ctx.span.usage, idx: fidx, id, pf, ps: pf?.ps, from, to });

  const tabs = measures.map((x) => `<button class="ptab ${x === m ? "on" : ""}" data-ac-measure="${x.id}" aria-pressed="${x === m}"><span class="pl">${esc(x.label)}</span><span class="pv"><b>${span?.any ? esc(x.f(x.val(span.sum))) : "–"}</b></span><span class="ps">${ts.range ? "in the selection" : todaySum?.any ? esc(x.f(x.val(todaySum.sum))) + " today" : "&nbsp;"}</span></button>`).join("")
    // A rate picked from the sheet gets a tab of its own beside the counts.
    + (m.rate ? `<button class="ptab on" data-ac-measure="${m.id}" aria-pressed="true"><span class="pl">${esc(m.label)}</span><span class="pv"><b>${esc(figures.find((f) => f.id === m.id)?.text || "–")}</b></span><span class="ps">${ts.range ? "in the selection" : "&nbsp;"}</span></button>` : "");

  let content = "", max = 1;
  if (pts.some((p) => p.v != null && (m.rate || p.v > 0))) {
    max = m.top || yTop(pts.map((p) => p.v || 0));
    const today = dayKey(now);
    content = draw === "bars"
      ? bars(pts.filter((p) => p.v != null).map((p) => {
        const live = p.t0 <= now && now < p.t1;
        return { t0: p.t0, t1: Math.min(p.t1, Math.max(p.t0 + 1, now)), segs: [{ v: p.v, color: live ? "var(--brand)" : dayKey(p.t0) === today ? "var(--bar-today)" : "var(--bar)" }] };
      }), v, max)
      : lines([{ color: "var(--fg)", width: 1.5, pts: pts.map((p) => (p.v == null ? null : { t: (p.t0 + Math.min(p.t1, now)) / 2, v: p.v })) }], v, max, PLOT_H);
  } else content = `<div class="tp-empty">${ctx.loading ? "Loading" : m.rate ? "Nothing measured in this window" : "No use in this window"}</div>`;
  const ticks = dayTicks(v, (t) => (isToday(t) ? "Today" : day(t).split(" ").slice(0, 2).join(" "))) || timeTicks(v, Math.max(3, Math.min(10, Math.floor(mainPlotWidth() / 120))));
  const plotHtml = plot({ group: key, panel: "acuse", window: v, ticks, height: PLOT_H, labels: true, now: false, y: { max, fmt: (x) => (x ? m.axis(x).replace(/\.0+(?=[kMB]|$)/, "") : "") }, content, over: zoomHint() });
  const by = d && d.step >= DAY ? "by day" : "by hour";
  const label = ts.range ? "In the selection" : spanLabel(v.start, v.end, { timed: v.end - v.start < 3 * DAY });
  const sub = ts.range ? selectionLabel(ts.range, "data-acuse-clear") : `<span class="pgsub">${esc(label)}, ${by}</span>`;
  const chips = `<div class="chips3" role="group" aria-label="Range">${RANGES.map(([rid, n]) => `<button class="${!ts.moved && rangeDays() === n ? "on" : ""}" data-acuse-range="${rid}">${rid}</button>`).join("")}</div>`;
  const drawn = `<div class="chips3" role="group" aria-label="Drawn as">${DRAWS.map(([k, name]) => `<button class="${draw === k ? "on" : ""}" data-ac-draw="${k}" aria-pressed="${draw === k}">${name}</button>`).join("")}</div>`;
  const head = `<b>Use</b>${sub}<span class="pgend">${ts.moved ? backToNow("data-acuse-home") : ""}${drawn}${chips}</span>`;

  const html = `<section class="pgsec" data-acuse="${esc(key)}">
    ${region(key + "|head", head, "div", `class="pghead"`)}
    ${region(key + "|tabs", tabs, "div", `class="ptabs"`)}
    <div class="pgplot">${plotHtml}</div>
  </section>`;

  const probe = (t, el, hovered) => {
    if (!d || t > now) return null;
    const p = pts.find((x) => t >= x.t0 && t < x.t1);
    if (!p || p.v == null) return null;
    return { chip: m.f(p.v), dots: [], card: hovered ? card({ title: bucketName(p.t0, p.t1), rows: [{ k: m.label, v: m.f(p.v) }] }) : "" };
  };
  const selection = () => {
    if (!ts.range) return "";
    const s = usageFigures(ctx.span, [id], now);
    return card({ title: rangeText(ts.range), rows: s?.any ? measures.map((x) => ({ k: x.label, v: x.f(x.val(s.sum)) })) : [{ k: "Loading", v: "" }] });
  };

  const mount = (root) => {
    const box = root.querySelector(`[data-acuse="${key}"]`);
    if (!box) return;
    const rerender = () => window.dispatchEvent(new Event("dash:render"));
    const on = (sel, f) => box.querySelectorAll(sel).forEach((el) => { el.onclick = () => f(el); });
    on("[data-ac-measure]", (el) => { S.ui.acMeasure = el.dataset.acMeasure; rerender(); });
    on("[data-ac-draw]", (el) => { S.ui.acDraw = el.dataset.acDraw; rerender(); });
    on("[data-acuse-range]", (el) => { S.ui.acUseRange = el.dataset.acuseRange; ts.setRange(null); ts.reset(); rerender(); });
    on("[data-acuse-home]", () => { ts.setRange(null); ts.setWindow(ts.defaultWindow()); });
    on("[data-acuse-clear]", () => ts.setRange(null));
    bindTime(box, {
      key, window: ts.window, range: ts.range, grid: snapGrid(ctx), future: false,
      defaultWindow: ts.defaultWindow, setWindow: ts.setWindow, setRange: ts.setRange,
      selection, probe,
    });
    loadSelection(ctx);
  };
  return { html, mount, figures, label, measure: m.id };
}

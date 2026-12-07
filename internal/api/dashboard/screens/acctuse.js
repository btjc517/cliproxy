// One account's use over time, in the shape of the Usage page's chart: a tab
// per measure with its figure, grey bars under them on the shared time
// controller, and the figures the sheet lists for the same stretch.
import { S, esc, fmt, int, ms, money, moneyAxis, tokens, cacheReuse, apiCost, costKnown, rateText, dayKey, day, isToday } from "../core.js";
import { panelContext, bucketName, loadSelection, snapGrid } from "./panels.js";
import { usageSum, usageFigures, perfFigures, bucketsIn, bucketAt, displayBuckets } from "./series.js";
import { DAY, timeState, bindTime, spanLabel, backToNow, selectionLabel, zoomHint, midnight, addDays, rangeText, timeTicks } from "./timeaxis.js";
import { dayTicks } from "./pool.js";
import { plot, bars, card, yTop } from "./tplot.js";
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
  const m = measures.find((x) => x.id === S.ui.acMeasure) || measures[0];
  const raw = ctx.usage;
  // Hours while there are few enough to draw, whole days beyond that.
  const d = raw && bucketsIn(raw, v.start, Math.min(v.end, now)).length > 400 ? displayBuckets(raw, v) : raw;
  const idx = d ? bucketsIn(d, v.start, Math.min(v.end, now)) : [];
  const valAt = (i) => (d.accounts[id]?.[i] ? m.val(d.accounts[id][i]) : 0);

  const span = usageFigures(ctx.span, [id], now);
  const t0 = midnight(dayKey(now));
  const todaySum = raw && v.end >= now - 60e3 && v.start <= t0 ? usageSum(raw, [id], t0, now, now) : null;
  const tabs = measures.map((x) => `<button class="ptab ${x === m ? "on" : ""}" data-ac-measure="${x.id}" aria-pressed="${x === m}"><span class="pl">${esc(x.label)}</span><span class="pv"><b>${span?.any ? esc(x.f(x.val(span.sum))) : "–"}</b></span><span class="ps">${ts.range ? "in the selection" : todaySum?.any ? esc(x.f(x.val(todaySum.sum))) + " today" : "&nbsp;"}</span></button>`).join("");

  let content = "", max = 1;
  if (idx.length && idx.some((i) => valAt(i) > 0)) {
    max = yTop(idx.map(valAt));
    const today = dayKey(now);
    content = bars(idx.map((i) => {
      const live = d.starts[i] <= now && now < d.ends[i];
      return { t0: d.starts[i], t1: Math.min(d.ends[i], Math.max(d.starts[i] + 1, now)), segs: [{ v: valAt(i), color: live ? "var(--brand)" : dayKey(d.starts[i]) === today ? "var(--bar-today)" : "var(--bar)" }] };
    }), v, max);
  } else content = `<div class="tp-empty">${ctx.loading ? "Loading" : "No use in this window"}</div>`;
  const ticks = dayTicks(v, (t) => (isToday(t) ? "Today" : day(t).split(" ").slice(0, 2).join(" "))) || timeTicks(v, Math.max(3, Math.min(10, Math.floor(mainPlotWidth() / 120))));
  const plotHtml = plot({ group: key, panel: "acuse", window: v, ticks, height: PLOT_H, labels: true, now: false, y: { max, fmt: (x) => (x ? m.axis(x).replace(/\.0+(?=[kMB]|$)/, "") : "") }, content, over: zoomHint() });
  const by = d && d.step >= DAY ? "by day" : "by hour";
  const label = ts.range ? "In the selection" : spanLabel(v.start, v.end, { timed: v.end - v.start < 3 * DAY });
  const sub = ts.range ? selectionLabel(ts.range, "data-acuse-clear") : `<span class="pgsub">${esc(label)}, ${by}</span>`;
  const chips = `<div class="chips3" role="group" aria-label="Range">${RANGES.map(([rid, n]) => `<button class="${!ts.moved && rangeDays() === n ? "on" : ""}" data-acuse-range="${rid}">${rid}</button>`).join("")}</div>`;
  const head = `<b>Use</b>${sub}<span class="pgend">${ts.moved ? backToNow("data-acuse-home") : ""}${chips}</span>`;

  const html = `<section class="pgsec" data-acuse="${esc(key)}">
    ${region(key + "|head", head, "div", `class="pghead"`)}
    ${region(key + "|tabs", tabs, "div", `class="ptabs"`)}
    <div class="pgplot">${plotHtml}</div>
  </section>`;

  // The sheet's figures cover the same stretch: the selection, else the window.
  const pf = perfFigures(ctx.span, sc);
  const from = ctx.span.from, to = ctx.span.to;
  const fidx = ctx.span.usage ? bucketsIn(ctx.span.usage, from, to) : [];
  const figures = useFigures({ u: span?.any ? span.sum : null, d: ctx.span.usage, idx: fidx, id, pf, ps: pf?.ps, from, to });

  const probe = (t, el, hovered) => {
    if (!d || t > now) return null;
    const i = bucketAt(d, t);
    if (i < 0) return null;
    const val = valAt(i);
    return { chip: m.f(val), dots: [], card: hovered ? card({ title: bucketName(d.starts[i], d.ends[i]), rows: [{ k: m.label, v: m.f(val) }] }) : "" };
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
  return { html, mount, figures, label };
}

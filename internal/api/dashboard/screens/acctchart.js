// One account's allowance over time, in the shape of the pool chart on
// Overview: a tab per limit the account has, each with what is left and
// where it heads, and the picked limit drawn under them. The line is the
// account's readings, the dashed line where it heads at this rate, stepping
// back up at each refill. Zoom, pan and the dragged range are the shared
// controller's (timeaxis.js bindTime), as on every time chart.
import { S, esc, limits, left, clock, day, isToday } from "../core.js";
import { accountTrajectory } from "./burn.js";
import { allowanceLines } from "./panels.js";
import { heldAt, poolForecast, dayTicks } from "./pool.js";
import { DAY, fracOf, timeState, bindTime, backToNow, zoomHint, timeTicks, rangeText } from "./timeaxis.js";
import { plot, lines, dot, card } from "./tplot.js";
import { region } from "../paint.js";
import { mainPlotWidth } from "./kit.js";
import { whenShort } from "./acctbands.js";

const PLOT_H = 180;
const pctText = (v) => (v > 0 && v < 1 ? "<1%" : Math.round(v) + "%");

// The window the chart opens on: three and a half days back and ahead.
export const allowanceTime = (id) => timeState("acAllowance:" + id, { defaultWindow: (now) => ({ start: now - 3.5 * DAY, end: now + 3.5 * DAY }), future: true });

// The limits the account has, one tab each: the week, its Fable allowance,
// its 5-hour window. [{id, label, kind, item}]; kind is what burn.js reads.
export function limitTabs(a) {
  const lim = limits(a);
  return [
    { id: "week", label: "Week", kind: "week", item: lim.week },
    ...(lim.fable ? [{ id: "fable", label: "Fable", kind: "fable", item: lim.fable }] : []),
    ...(lim.short ? [{ id: "5h", label: "5 hours", kind: "5h", item: lim.short }] : []),
  ];
}

// A limit's figure and the one line under it: what is left now, from the
// proxy's reading of the limit (the figure every other page shows), and
// where it heads. tone "amber" when it is out or runs out before its refill.
export function limitSummary(item, tr, now = Date.now()) {
  if (tr?.blockedByWeek) return { left: 0, sub: "Weekly limit used up" + (tr.weeklyReset > now ? ", back " + whenShort(tr.weeklyReset, now) : ""), tone: "amber" };
  if (!item) return { left: null, sub: "No reading yet", tone: "" };
  if (item.notStarted) return { left: 100, sub: "Starts at the next request", tone: "" };
  const v = left(item);
  const reset = item.reset > now ? item.reset : 0;
  // The proxy counts a limit as used up a little before its reading is zero.
  if (item.spent || v <= 0) return { left: v, sub: reset ? `Used up, refills ${whenShort(reset, now)}` : "Used up", tone: "amber" };
  if (tr?.runsOut > now) return { left: v, sub: `Runs out ${whenShort(tr.runsOut, now)}`, tone: "amber" };
  if (reset) return { left: v, sub: `Refills ${whenShort(reset, now)}`, tone: "" };
  return { left: v, sub: "No refill time yet", tone: "" };
}

// The chart. Its window's key names its plot too. Returns {html, mount}.
export function accountChart(a) {
  const now = Date.now();
  const ts = allowanceTime(a.id);
  const key = ts.key;
  const v = ts.window;
  const tabs = limitTabs(a);
  const tab = tabs.find((t) => t.id === S.ui.acWindow) || tabs[0];
  const sums = new Map(tabs.map((t) => [t.id, limitSummary(t.item, accountTrajectory(a.id, t.kind, now), now)]));
  const tabHtml = tabs.map((t) => {
    const s = sums.get(t.id);
    return `<button class="ptab ${t === tab ? "on" : ""}" data-ac-limit="${esc(t.id)}" aria-pressed="${t === tab}"><span class="pl">${esc(t.label)}</span><span class="pv"><b>${s.left == null ? "–" : pctText(s.left)}</b><span>left</span></span><span class="ps ${s.tone}">${esc(s.sub)}</span></button>`;
  }).join("");

  const l = allowanceLines([a.id], tab.kind, now)[0] || null;
  const step = Math.max(600e3, (v.end - v.start) / 600);
  const series = [], past = [];
  let content = "", marks = "";
  if (l) {
    for (let t = v.start - step; t < Math.min(now, v.end + step); t += step) {
      const val = heldAt(l, t, now);
      past.push(val == null ? null : { t, v: val });
    }
    if (now <= v.end + step && !l.blocked) past.push({ t: now, v: l.tr.leftNow });
    series.push({ color: "var(--fg)", width: 1.5, pts: past });
    // An account that cannot be used holds nothing ahead: no forecast.
    if (v.end > now && !l.blocked) {
      const fc = poolForecast([l], now, v.end);
      series.push({ color: "var(--pool-forecast)", width: 1.25, dash: "4 4", pts: fc.pts });
      // The same run-out time as the tab above, not the hourly sample's.
      if (l.tr.runsOut > now) marks += mark(l.tr.runsOut, 0, v, `Runs out, ${whenShort(l.tr.runsOut, now)}`, "amber");
    }
    content = lines(series, v, 100, PLOT_H) + marks;
    if (!l.blocked && now >= v.start && now <= v.end) content += dot(now, l.tr.leftNow, 100, "var(--brand)", v, "end");
  } else {
    content = `<div class="tp-empty">No readings of this limit yet. They appear once the account is used.</div>`;
  }
  const ticks = dayTicks(v) || timeTicks(v, Math.max(3, Math.min(14, Math.floor(mainPlotWidth() / 96))));
  const plotHtml = plot({ group: key, panel: "acallow", window: v, ticks, height: PLOT_H, labels: true, y: { max: 100, fmt: (x) => (x ? Math.round(x) + "%" : "") }, content, over: zoomHint() });

  const legend = `<span><i class="lg solid"></i>Measured</span><span><i class="lg dash"></i>Forecast</span>`;
  const end = ts.moved ? backToNow("data-ac-home") : "";
  const html = `<section class="pgsec" data-acchart="${esc(key)}">
    ${region(key + "|head", `<b>Allowance left</b><span class="pgend">${end}<span class="plegend">${legend}</span></span>`, "div", `class="pghead"`)}
    ${region(key + "|tabs", tabHtml, "div", `class="ptabs"`)}
    <div class="pgplot">${plotHtml}</div>
  </section>`;

  const probe = (t, el, hovered) => {
    if (!l) return null;
    const val = heldAt(l, t, now);
    if (val == null) return null;
    const title = `${isToday(t) ? "Today" : day(t)} ${clock(t)}${t > now ? ", at this rate" : ""}`;
    return {
      chips: [{ text: pctText(val), y: val / 100, color: "var(--fg)" }],
      dots: [{ y: val / 100, color: "var(--fg)" }],
      card: hovered ? card({ title, rows: [{ k: tab.label, v: pctText(val) + " left" }] }) : "",
    };
  };
  // A dragged range says what the limit had at each end of it.
  const selection = () => {
    const r = ts.range;
    if (!r || !l) return "";
    const x = heldAt(l, r.start, now), y = heldAt(l, r.end, now);
    const row = (k, val) => ({ k, v: val == null ? "No reading" : pctText(val) + " left" });
    return card({ title: rangeText(r), rows: [row("At its start", x), row("At its end", y)], foot: x != null && y != null ? `${tab.label}, ${y >= x ? "up" : "down"} ${pctText(Math.abs(y - x))}` : "" });
  };

  const mount = (root) => {
    const box = root.querySelector(`[data-acchart="${key}"]`);
    if (!box) return;
    box.querySelectorAll("[data-ac-limit]").forEach((b) => {
      b.onclick = () => { S.ui.acWindow = b.dataset.acLimit; window.dispatchEvent(new Event("dash:render")); };
    });
    const home = box.querySelector("[data-ac-home]");
    if (home) home.onclick = () => { ts.setRange(null); ts.setWindow(ts.defaultWindow()); };
    bindTime(box, {
      key, window: ts.window, range: ts.range, grid: null, future: true,
      defaultWindow: ts.defaultWindow, setWindow: ts.setWindow, setRange: ts.setRange,
      selection, probe,
    });
  };
  return { html, mount, tabs, sums };
}

// A ring on the line with a label beside it, as on the pool chart.
function mark(t, val, v, text, tone = "") {
  const f = fracOf(v, t);
  if (f < 0 || f > 1) return "";
  const top = (1 - Math.max(0, Math.min(100, val)) / 100) * 100;
  const flip = f > 0.82;
  return `<i class="pmark ${tone}" style="left:${(f * 100).toFixed(3)}%;top:${top.toFixed(2)}%"></i><span class="pmarkl ${tone} ${flip ? "flip" : ""} ${top > 80 ? "up" : ""}" style="left:${(f * 100).toFixed(3)}%;top:${top.toFixed(2)}%">${esc(text)}</span>`;
}

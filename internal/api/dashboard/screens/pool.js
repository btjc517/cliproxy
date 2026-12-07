// A pool is one kind of work across the accounts that can do it: Fable on
// the Claude accounts, every other model on them, and Codex. Overview and
// Allowance show each pool's allowance left as one figure and one line, with
// where it is heading. Every number comes from the same readings and the
// same projection as the per-account lines (burn.js), so the pool agrees
// with the rows under it.
import { S, esc, lanes, lane, setLane, accounts, logo, providerTitle, clock, day, dayKey, isToday } from "../core.js";
import { projectedAt, resetsUntil } from "./burn.js";
import { allowanceLines, leftAt } from "./panels.js";
import { DAY, HOUR, fracOf, timeState, bindTime, backToNow, zoomHint, timeTicks, addDays, midnight, rangeText } from "./timeaxis.js";
import { plot, lines, dot, card } from "./tplot.js";
import { region } from "../paint.js";
import { mainPlotWidth, shortName } from "./kit.js";

const PLOT_H = 180;

// The pools the picked accounts have, Claude's first: [{id, provider, key,
// title, kind, usable, total}]. kind is the allowance its lines read.
export function pools(ids) {
  const have = new Set(accounts().filter((a) => ids.includes(a.id)).map((a) => a.provider));
  const out = [];
  for (const provider of ["claude", "codex"]) {
    if (!have.has(provider)) continue;
    for (const l of lanes(provider)) {
      out.push({ id: `${provider}:${l.key}`, provider, key: l.key, title: l.title || providerTitle(provider), kind: l.key === "fable" ? "fable" : "week", usable: l.usable, total: l.total });
    }
  }
  return out;
}

// The pool shown: the one picked, else the kind of Claude work the rows
// under it show, so the chart and the rows open on the same thing.
export function pickedPool(list) {
  return list.find((p) => p.id === S.ui.pool) || list.find((p) => p.provider === "claude" && p.key === lane("claude").key) || list[0] || null;
}
export function pickPool(p) {
  S.ui.pool = p.id;
  // The rows under the chart show the same kind of work as the chart.
  if (lanes(p.provider).length > 1) setLane(p.provider, p.key);
}

// The lines of a pool's accounts. An account that cannot be used at all (off,
// plan cancelled, sign-in refused) holds no allowance anyone can use and is
// left out of the pool.
export function poolLines(pool, ids, now) {
  const mine = accounts().filter((a) => a.provider === pool.provider && ids.includes(a.id)).map((a) => a.id);
  const ls = allowanceLines(mine, pool.kind, now).filter((l) => !l.blocked);
  if (pool.kind !== "fable") return ls;
  // Fable work also draws on the week every model shares, so an account
  // holds the lower of the two.
  const week = new Map(allowanceLines(mine, "week", now).map((l) => [l.id, l]));
  return ls.map((l) => ({ ...l, week: week.get(l.id) || null }));
}

// What one limit holds at t: the reading up to now, the projection after.
// With no rate to project it holds what it has until its refill.
const lineAt = (l, t, now) => (t <= now ? leftAt(l, t, now) : projectedAt(l.tr, now, l.period, t) ?? (t < l.tr.reset || !(l.tr.reset > now) ? l.tr.leftNow : 100));
// What an account holds at t, the one answer the line, the forecast and the
// hover all give.
export function heldAt(l, t, now) {
  const v = lineAt(l, t, now);
  const w = l.week ? lineAt(l.week, t, now) : null;
  return v == null || w == null ? v : Math.min(v, w);
}

const mean = (vals) => { const v = vals.filter((x) => x != null); return v.length ? v.reduce((t, x) => t + x, 0) / v.length : null; };
// Allowance left across a pool at t: the mean of its accounts, each counted
// as empty where it has run out. Accounts hold equal allowances, so the mean
// is the share of the pool's whole allowance that is left.
export const poolAt = (ls, t, now) => mean(ls.map((l) => heldAt(l, t, now)));

// Where a pool is heading from now to end: {pts, low: {t, v}, out: time it
// first has nothing left, refill: its next refill}. Sampled every hour and
// either side of every refill, so a refill is a step and the lowest point
// before one is exact.
export function poolForecast(ls, now, end) {
  const times = new Set([now]);
  for (let t = now + HOUR; t < end; t += HOUR) times.add(t);
  let refill = 0;
  for (const l of ls.flatMap((x) => (x.week ? [x, x.week] : [x]))) {
    for (const r of resetsUntil(l.tr, now, end, l.period)) { times.add(r - 1); times.add(r); if (!refill || r < refill) refill = r; }
    if (l.tr.runsOut > now && l.tr.runsOut < end) times.add(l.tr.runsOut);
  }
  times.add(end);
  const pts = [];
  let low = null, out = 0;
  for (const t of [...times].sort((a, b) => a - b)) {
    const v = poolAt(ls, t, now);
    if (v == null) continue;
    pts.push({ t, v });
    if (!low || v < low.v) low = { t, v };
    if (!out && v <= 0.5) out = t;
  }
  return { pts, low, out, refill };
}

const when = (t) => (isToday(t) ? clock(t) : `${day(t).split(" ")[0]} ${clock(t)}`);
const pctText = (v) => (v > 0 && v < 1 ? "<1%" : Math.round(v) + "%");

// A pool's figure and the line under it.
export function poolSummary(pool, ids, now) {
  const ls = poolLines(pool, ids, now);
  if (!ls.length) return { ls, left: null, sub: "No reading yet", tone: "" };
  const left = poolAt(ls, now, now);
  const fc = poolForecast(ls, now, now + 7 * DAY);
  let sub = "", tone = "";
  if (left <= 0.5) { sub = fc.refill ? `Used up, refills ${when(fc.refill)}` : "Used up"; tone = "amber"; }
  else if (fc.out) { sub = `Runs out ${when(fc.out)}`; tone = "amber"; }
  else if (fc.low && fc.low.v < left - 1) sub = `Lasts to every refill, lowest ${pctText(fc.low.v)} on ${day(fc.low.t).split(" ")[0]}`;
  else if (fc.refill) sub = `Refills ${when(fc.refill)}`;
  else sub = "No refill time yet";
  return { ls, left, sub, tone, fc };
}

// The window both pages open on: a week back, a week ahead.
export const poolTime = (key) => timeState(key, { defaultWindow: (now) => ({ start: now - 7 * DAY, end: now + 7 * DAY }), future: true, loads: false });

// The pool tabs and the chart under them.
//   key    names the page's window and selection
//   sc     the accounts in view
//   label  the section's name; acct: an account to draw beside the pool
// Returns {html, mount, pool}.
export function poolChart({ key, sc, label, acct = null }) {
  const now = Date.now();
  const ts = poolTime(key);
  const v = ts.window;
  const list = pools(sc.ids);
  const pool = pickedPool(list);
  const sums = new Map(list.map((p) => [p.id, poolSummary(p, sc.ids, now)]));
  const tabs = list.map((p) => {
    const s = sums.get(p.id);
    return `<button class="ptab ${p === pool ? "on" : ""}" data-pool="${esc(p.id)}" aria-pressed="${p === pool}"><span class="pl">${logo(p.provider, "sm")}${esc(p.title)}</span><span class="pv"><b>${s.left == null ? "–" : pctText(s.left)}</b><span>left</span></span><span class="ps ${s.tone}">${esc(s.sub)}</span></button>`;
  }).join("");

  const sum = pool ? sums.get(pool.id) : null;
  const ls = sum?.ls || [];
  const step = Math.max(600e3, (v.end - v.start) / 600);
  let content = "", marks = "";
  const past = [];
  if (ls.length) {
    for (let t = v.start - step; t < Math.min(now, v.end + step); t += step) {
      const val = poolAt(ls, t, now);
      past.push(val == null ? null : { t, v: val });
    }
    if (now <= v.end + step) past.push({ t: now, v: sum.left });
  }
  const series = [];
  const one = acct ? ls.find((l) => l.id === acct) : null;
  // The picked account behind the pool: its readings, then where it heads.
  if (one) {
    const pts = [];
    for (let t = v.start - step; t < Math.min(now, v.end + step); t += step) { const r = heldAt(one, t, now); pts.push(r == null ? null : { t, v: r }); }
    pts.push({ t: now, v: heldAt(one, now, now) });
    series.push({ color: "var(--pool-acct)", width: 1.25, pts });
    if (v.end > now) {
      const f = poolForecast([one], now, v.end);
      series.push({ color: "var(--pool-acct)", width: 1.25, dash: "4 4", pts: f.pts });
      if (f.out > now) marks += mark(f.out, 0, v, `${shortName(one.label)} out, ${when(f.out)}`, "amber");
    }
  }
  series.push({ color: "var(--fg)", width: 1.5, pts: past });
  let fc = null;
  if (ls.length && v.end > now) {
    fc = poolForecast(ls, now, v.end);
    series.push({ color: "var(--pool-forecast)", width: 1.25, dash: "4 4", pts: fc.pts });
    if (fc.low && fc.low.v < sum.left - 1 && fc.low.t > now) marks += mark(fc.low.t, fc.low.v, v, `Lowest, ${pctText(fc.low.v)}`);
  }
  if (ls.length) {
    content = lines(series, v, 100, PLOT_H) + marks;
    if (now >= v.start && now <= v.end) content += dot(now, sum.left, 100, "var(--brand)", v, "end");
  } else {
    content = `<div class="tp-empty">${esc(sc.ids.length ? "No allowance readings yet. They appear once an account is used." : "No accounts picked.")}</div>`;
  }
  const ticks = dayTicks(v) || timeTicks(v, Math.max(3, Math.min(14, Math.floor(mainPlotWidth() / 96))));
  const plotHtml = plot({ group: key, panel: "pool", window: v, ticks, height: PLOT_H, labels: true, y: { max: 100, fmt: (x) => (x ? Math.round(x) + "%" : "") }, content, over: zoomHint() });

  const legend = [`<span><i class="lg solid"></i>${acct && one ? "Pool" : "Measured"}</span>`, one ? `<span><i class="lg solid acct"></i>${esc(shortName(one.label))}</span>` : "", `<span><i class="lg dash"></i>Forecast</span>`].join("");
  const end = ts.moved ? backToNow("data-pool-home") : "";
  const html = `<section class="pgsec poolsec" data-poolchart="${esc(key)}">
    ${region(key + "|head", `<b>${esc(label)}</b><span class="pgend">${end}<span class="plegend">${legend}</span></span>`, "div", `class="pghead"`)}
    ${region(key + "|tabs", tabs, "div", `class="ptabs"`)}
    <div class="pgplot">${plotHtml}</div>
  </section>`;

  const probe = (t, el, hovered) => {
    if (!ls.length) return null;
    const val = poolAt(ls, t, now);
    if (val == null) return null;
    const rows = ls.map((l) => ({ l, val: heldAt(l, t, now) })).filter((x) => x.val != null)
      .map((x) => ({ k: x.l.label, v: pctText(x.val) + " left" }));
    const title = `${isToday(t) ? "Today" : day(t)} ${clock(t)}${t > now ? ", at this rate" : ""}`;
    return {
      chips: [{ text: pctText(val), y: val / 100, color: "var(--fg)" }],
      dots: [{ y: val / 100, color: "var(--fg)" }],
      card: hovered ? card({ title, rows, foot: `${pool.title}, ${pctText(val)} left across ${rows.length} ${rows.length === 1 ? "account" : "accounts"}` }) : "",
    };
  };

  // A dragged range says what the pool had at each end of it.
  const selection = () => {
    const r = ts.range;
    if (!r || !ls.length) return "";
    const a = poolAt(ls, r.start, now), b = poolAt(ls, r.end, now);
    const row = (k, x) => ({ k, v: x == null ? "No reading" : pctText(x) + " left" });
    return card({ title: rangeText(r), rows: [row("At its start", a), row("At its end", b)], foot: a != null && b != null ? `${pool.title}, ${b >= a ? "up" : "down"} ${pctText(Math.abs(b - a))}` : "" });
  };

  const mount = (root) => {
    const box = root.querySelector(`[data-poolchart="${key}"]`);
    if (!box) return;
    box.querySelectorAll("[data-pool]").forEach((b) => {
      b.onclick = () => { const p = list.find((x) => x.id === b.dataset.pool); if (p) { pickPool(p); window.dispatchEvent(new Event("dash:render")); } };
    });
    const home = box.querySelector("[data-pool-home]");
    if (home) home.onclick = () => { ts.setRange(null); ts.setWindow(ts.defaultWindow()); };
    bindTime(box, {
      key, window: ts.window, range: ts.range, grid: null, future: true,
      defaultWindow: ts.defaultWindow, setWindow: ts.setWindow, setRange: ts.setRange,
      selection, probe,
    });
  };
  return { html, mount, pool, lines: ls, now };
}

// A window of up to sixteen days names each day under its middle, as the
// boards do; anything else takes the shared ticks.
// name: the label for a day's midpoint.
export function dayTicks(v, name = (t) => day(t).split(" ")[0]) {
  if (v.end - v.start > 16 * DAY || v.end - v.start < 5 * DAY) return null;
  const out = [];
  for (let k = dayKey(v.start); ; k = addDays(k, 1)) {
    const t0 = midnight(k);
    if (t0 >= v.end) break;
    const mid = t0 + 12 * HOUR;
    if (mid > v.start && mid < v.end) out.push({ t: mid, text: name(mid) });
  }
  return out;
}

// A ring on the line with a label beside it: the lowest point, or where an
// account runs out.
function mark(t, val, v, text, tone = "") {
  const f = fracOf(v, t);
  if (f < 0 || f > 1) return "";
  const top = (1 - Math.max(0, Math.min(100, val)) / 100) * 100;
  const flip = f > 0.82;
  return `<i class="pmark ${tone}" style="left:${(f * 100).toFixed(3)}%;top:${top.toFixed(2)}%"></i><span class="pmarkl ${tone} ${flip ? "flip" : ""} ${top > 80 ? "up" : ""}" style="left:${(f * 100).toFixed(3)}%;top:${top.toFixed(2)}%">${esc(text)}</span>`;
}

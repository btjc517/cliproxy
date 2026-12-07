// Overview: how much allowance the pool has and where it heads, what every
// account is doing, and beside them what needs someone, what comes next,
// what is running and today's use.
import { S, esc, int, money, accounts, accountScope, sessions, sessionHref, state, laneLimit, lane, costKnown, apiCost, dayKey, rate, pctText } from "../core.js";
import { region, kept } from "../paint.js";
import { readAt, sessionInScope } from "./common.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { accountBands, whenShort } from "./acctbands.js";
import { poolChart } from "./pool.js";
import { accountTrajectory } from "./burn.js";
import { suggestions, unusedResets } from "./resets.js";
import { usageData, usageSum, bucketsIn } from "./series.js";
import { DAY, timeState, midnight, claimPlotWidth } from "./timeaxis.js";
import { page, bindPage, sheetSection, sheetRow, statusIcon, liveRead, spark, shortName, ranFor, mainPlotWidth, sessionLabel } from "./kit.js";

const KEY = "ovPool";
// Today's use loads its own window: the last 24 hours.
const todayTime = () => timeState("ovToday", { defaultWindow: (now) => ({ start: now - DAY, end: now }), loads: true });

export function wants() {
  const w = todayTime().window;
  return { usage: w, perf: w, percentiles: false };
}

// A session counts as running while it has answered in the last ten minutes.
export const RUNNING_MS = 10 * 60e3;
export const isRunning = (s, now = Date.now()) => now - Date.parse(s.last_seen) < RUNNING_MS;

// ---------- needs you ----------

const DISMISS_KEY = "cliproxy-dashboard-dismissed";
function dismissed() {
  if (S.ui.dismissed) return S.ui.dismissed;
  let list = [];
  try { list = JSON.parse(localStorage.getItem(DISMISS_KEY) || "[]"); } catch (e) { list = []; }
  return (S.ui.dismissed = new Set(Array.isArray(list) ? list : []));
}
function dismiss(key) {
  const d = dismissed();
  d.add(key);
  // Keys carry the state they were dismissed for, so the list stays short.
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...d].slice(-50))); } catch (e) { /* private mode */ }
}

// What only a person can settle: resets about to expire or worth using, and
// accounts that need signing in or whose plan has ended. Each has a key that
// changes with the thing it reports, so dismissing one hides that and no more.
export function needsYou(accts, now = Date.now()) {
  const items = [];
  const soon = accts.flatMap((a) => unusedResets(a).map((g) => Date.parse(g.ends_at || "") || 0)).filter((t) => t > now && t < now + 7 * DAY).sort((a, b) => a - b);
  if (soon.length) {
    const first = soon[0], n = soon.filter((t) => t - first < 3600e3).length;
    items.push({ key: `expire:${first}:${n}`, text: `${n === 1 ? "1 reset expires" : n + " resets expire"} ${whenShort(first, now)}`, act: "Choose", href: "#/resets" });
  }
  const use = suggestions().filter((s) => accts.some((a) => a.id === s.auth_id));
  if (use.length) items.push({ key: `use:${use.map((s) => s.grant?.id || s.auth_id).join(",")}`, text: use.length === 1 ? `A reset on ${shortName(use[0].a.email)} is worth using` : `${use.length} resets are worth using`, act: "Choose", href: "#/resets" });
  for (const a of accts) {
    const s = state(a), href = "#/accounts/" + encodeURIComponent(a.id), who = shortName(a.email);
    if (s.code === "sign_in") items.push({ key: `acct:${a.id}:sign_in`, text: `${who} needs signing in`, act: "Open", href });
    else if (s.code === "refused") items.push({ key: `acct:${a.id}:refused`, text: `${who} is refused by the provider`, act: "Open", href });
    else if (s.code === "error") items.push({ key: `acct:${a.id}:error`, text: `${who} has an error`, act: "Open", href });
    else if (s.code === "no_plan") items.push({ key: `acct:${a.id}:no_plan`, text: `${who}'s plan is cancelled`, act: "Open", href });
  }
  return items.filter((i) => !dismissed().has(i.key));
}

// ---------- coming up ----------

// The next things that change what the pool can do, soonest first: an
// account refills, comes back, or runs out at the rate it is being used.
export function comingUp(accts, now = Date.now(), max = 6) {
  const out = [];
  for (const a of accts) {
    const s = state(a);
    if (["off", "no_plan", "sign_in", "refused", "error"].includes(s.code)) continue;
    const who = shortName(a.email) + (a.provider === "codex" && accts.some((b) => b !== a && b.provider === "claude" && shortName(b.email) === shortName(a.email)) ? " on Codex" : "");
    const l = s.lanes.find((x) => x.key === lane(a.provider).key) || s.lanes[0];
    const item = laneLimit(a);
    const back = l && !l.usable ? l.until || s.until : s.code === "used_up" ? s.until : 0;
    if (back > now) out.push({ t: back, text: `${who} is back`, kind: "refill" });
    else if (item?.reset > now) out.push({ t: item.reset, text: `${who} refills`, kind: "refill" });
    const tr = s.usable ? accountTrajectory(a.id, lane(a.provider).key === "fable" ? "fable" : "week", now) : null;
    if (tr?.runsOut > now) out.push({ t: tr.runsOut, text: `${who} runs out`, kind: "paused", tone: "amber" });
  }
  return out.filter((e) => e.t < now + 8 * DAY).sort((a, b) => a.t - b.t).slice(0, max);
}

// ---------- today ----------

function today(ids, now) {
  const d = usageData();
  if (!d) return null;
  const from = midnight(dayKey(now));
  const sum = usageSum(d, ids, from, now, now);
  if (!sum) return null;
  const idx = bucketsIn(d, from, now);
  const series = (f) => idx.map((i) => ids.reduce((t, id) => t + (d.accounts[id]?.[i] ? f(d.accounts[id][i]) : 0), 0));
  return { sum: sum.sum, any: sum.any, requests: series((x) => x.requests || 0), cost: series((x) => apiCost(x)), failed: series((x) => x.failed || 0) };
}

export function view() {
  const sc = accountScope();
  const now = Date.now();
  claimPlotWidth(mainPlotWidth());
  const chart = poolChart({ key: KEY, sc, label: "Allowance" });
  const accts = accountBands(new Set(sc.ids), { id: "ov" });

  const needs = needsYou(sc.shown, now);
  const needsHtml = needs.length
    ? needs.map((n) => sheetRow({ icon: statusIcon("alert"), name: esc(n.text), vals: [{ html: `<a class="kbtn" href="${esc(n.href)}">${esc(n.act)}</a>` }, { html: `<button class="kx" data-dismiss="${esc(n.key)}" aria-label="Dismiss" title="Dismiss">${X}</button>` }] })).join("")
    : `<div class="shempty">Nothing needs you</div>`;

  const next = comingUp(sc.shown, now);
  const nextHtml = next.length
    ? next.map((e) => sheetRow({ icon: statusIcon(e.kind), name: esc(e.text), cls: e.tone || "", vals: [{ html: esc(whenShort(e.t, now)) }] })).join("")
    : `<div class="shempty">Nothing in the next week</div>`;

  const running = sessions().filter((s) => sessionInScope(s, sc) && isRunning(s, now));
  const runHtml = running.length
    ? running.slice(0, 6).map((s) => sheetRow({ icon: statusIcon("running"), name: esc(sessionLabel(s)), href: sessionHref(s), vals: [{ html: esc(ranFor(Date.parse(s.last_seen) - Date.parse(s.first_seen))) }] })).join("") + (running.length > 6 ? `<a class="shr dimrow" href="#/sessions"><span class="shn">${running.length - 6} more</span></a>` : "")
    : `<div class="shempty">No sessions in the last 10 minutes</div>`;

  const t = today(sc.ids, now);
  const fig = (label, vals, text) => sheetRow({ name: `<span class="muted">${label}</span>`, vals: [{ html: spark(vals) }, { html: esc(text), cls: "fg", w: 48 }] });
  const todayHtml = t?.any
    ? fig("Requests", t.requests, int(t.sum.requests)) + (costKnown() ? fig("Cost", t.cost, money(apiCost(t.sum))) : "") + fig("Failed", t.failed, t.sum.requests ? pctText1(rate(t.sum.failed, t.sum.requests)) : "–")
    : `<div class="shempty">No use yet today</div>`;

  const sheet = sheetSection("ov|needs", "Needs you", needsHtml, { count: needs.length || "" })
    + sheetSection("ov|next", "Coming up", nextHtml)
    + sheetSection("ov|run", "Running", runHtml, { count: running.length || "" })
    + sheetSection("ov|today", "Today", todayHtml);

  const main = `${chart.html}${region("ov|accts", kept("ov|accts", () => accts.html), "section", `class="pgsec"`)}`;
  const html = page({
    title: "Overview",
    end: `${region("ov|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`)}${accountPicker()}`,
    main, sheet,
  });
  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      bindPage(root);
      chart.mount(root);
      accts.mount(root);
      root.querySelectorAll("[data-dismiss]").forEach((b) => {
        b.onclick = (e) => { e.preventDefault(); dismiss(b.dataset.dismiss); window.dispatchEvent(new Event("dash:render")); };
      });
    },
  };
}

const X = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true"><path d="M3.75 3.75l6.5 6.5M10.25 3.75l-6.5 6.5"/></svg>`;
// A failure rate keeps one decimal: 0.2% must not read as none.
const pctText1 = (p) => (p == null ? "–" : p > 0 && p < 10 ? p.toFixed(1) + "%" : pctText(p));

// One account: its allowance over time, its use over time and its sessions,
// and beside them its status, plan, limits, resets and the figures for the
// stretch the use chart shows.
import {
  S, esc, int, logo, icon, accountById, accounts, state, limits, left, plan, planDay, planDaysAway, inDays, clock, day, isToday,
  resetLong, modeMenu, modeTitle, sessions, sessionHref, cacheReuse,
} from "../core.js";
import { region, kept } from "../paint.js";
import { readAt } from "./common.js";
import { accountTrajectory } from "./burn.js";
import { resetChips, bindResetChips, resetKinds, unusedResets } from "./resets.js";
import { DAY, claimPlotWidth } from "./timeaxis.js";
import { page, bindPage, bandList, sheetSection, sheetRow, statusIcon, accountIconKind, meter, spark, liveRead, ranFor, sessionLabel, mainPlotWidth } from "./kit.js";
import { nowWords, sessionsOn, whenShort } from "./acctbands.js";
import { accountChart } from "./acctchart.js";
import { accountUse, useTime } from "./acctuse.js";
import { sessionGroups } from "./sessions.js";
import { isRunning } from "./overview.js";
import { moreMenu, canSignInAgain, signInAgain } from "./accounts.js";

// The windows an Account page loads: its use chart's. The sheet's first
// token figure is a median for that window.
export function wants(params) {
  const w = useTime(params[0]).window;
  return { usage: w, perf: w, percentiles: true };
}

const EARLIER_SHOWN = 15;
const CHEVRON = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>`;
const noReading = (s) => ["off", "no_plan", "sign_in", "refused", "error"].includes(s.code);

// What stops the account, or the kind of work it is out of, in a sentence.
// Empty when the status row says it all.
export function stateNote(a) {
  const s = state(a);
  if (["sign_in", "refused", "error", "unavailable"].includes(s.code)) {
    const tail = s.code === "refused" ? " Skipped for new sessions until it answers again." : "";
    return `${s.text}${s.detail && s.detail !== s.text ? ": " + s.detail : ""}.${tail}`;
  }
  if (s.code === "no_plan") return "No sessions go here. It is used again once the provider reports the plan as active, which is checked every hour.";
  if (s.code === "used_up" || s.code === "resting") {
    // A limit row already says which limit is out. Say it here only when the
    // hold comes from the provider with no limit reading to show for it.
    const lim = limits(a);
    if ([lim.week, lim.fable, lim.short, ...lim.extra].some((m) => m?.spent)) return "";
    return `${s.until ? "Back " + resetLong(s.until) + ". " : ""}No new sessions go here until then.`;
  }
  if (s.code !== "ready" && s.code !== "reserve") return "";
  const out = s.lanes.filter((l) => !l.usable);
  const rest = s.lanes.filter((l) => l.usable).map((l) => l.title.toLowerCase());
  if (!out.length || !rest.length) return "";
  return `${out.map((l) => l.reason).join(", ")}${out[0].until ? ", back " + resetLong(out[0].until) : ""}. Still serves ${rest.join(" and ")}.`;
}

// ---------- sheet ----------

const muted = (t) => `<span class="muted">${esc(t)}</span>`;

function statusSection(a) {
  const s = state(a);
  const n = sessionsOn(a);
  const kind = accountIconKind(a, n > 0 && s.usable);
  const words = nowWords(a, s);
  const alert = kind === "alert";
  const val = canSignInAgain(a)
    ? { html: `<button class="kbtn" data-ac-reauth>Sign in again</button>` }
    : { html: n && s.usable ? esc(n === 1 ? "1 session" : n + " sessions") : s.until && !s.usable ? "back " + esc(whenShort(s.until)) : "" };
  const note = stateNote(a);
  return sheetSection("acp|status", "Status", sheetRow({ icon: statusIcon(kind, words), name: esc(words), cls: alert ? "amber" : "", vals: [val] })
    + sheetRow({ name: muted("Mode"), vals: [{ html: esc(modeTitle(a.mode)), cls: "fg" }] })
    + (note ? `<p class="ac-note">${esc(note)}</p>` : ""));
}

function planSection(a) {
  const p = plan(a);
  const rows = p.type ? [sheetRow({ name: muted("Plan"), vals: [{ html: esc(p.type), cls: "fg" }] })] : [];
  if (p.ended || state(a).code === "no_plan") rows.push(sheetRow({ name: muted("Renews"), vals: [{ html: "Cancelled" }] }));
  else if (p.ends) rows.push(sheetRow({ name: muted("Ends"), vals: [{ html: esc(inDays(planDaysAway(p.ends))) + ", no renewal" }, { html: esc(planDay(p.ends)), cls: "amber" }] }));
  else if (p.renews) {
    const from = p.source === "token" ? "From the sign-in token" : p.source === "plan_start" ? "Worked out from when the plan started" : "Set by hand";
    rows.push(sheetRow({ name: muted("Renews"), attrs: `title="${esc(from)}"`, vals: [{ html: esc(inDays(planDaysAway(p.renews)) + (p.nextBill ? " at " + clock(p.nextBill) : "")) }, { html: esc(planDay(p.renews)), cls: "fg" }] }));
  } else rows.push(sheetRow({ name: muted("Renews"), vals: [{ html: `<button class="kbtn" data-ac-plan>Set date</button>` }] }));
  return sheetSection("acp|plan", "Plan", rows.join(""));
}

function limitsSection(a, now) {
  const s = state(a);
  const lim = limits(a);
  const list = [["Week", lim.week, "week"], ["Fable", lim.fable, "fable"], ["5 hours", lim.short, "5h"], ...lim.extra.map((m) => [m.title || m.name, m, ""])].filter(([, item]) => item);
  const rows = list.map(([label, item, kind]) => {
    const tr = kind ? accountTrajectory(a.id, kind, now) : null;
    let bar = `<span class="kdim">–</span>`;
    if (!noReading(s)) {
      const v = item.notStarted ? 100 : left(item);
      bar = meter(v, { tone: item.spent || v <= 0 ? "amber spent" : tr?.runsOut && tr.runsOut - now < 2 * DAY ? "amber" : "" });
    }
    let reset = item.reset && !noReading(s) ? "refills " + whenShort(item.reset, now) : "";
    let why = "";
    // A used up week stops the 5-hour limit too, as the chart's tab says.
    if (tr?.blockedByWeek && !noReading(s)) {
      bar = meter(0, { tone: "amber spent" });
      reset = tr.weeklyReset > now ? "back " + whenShort(tr.weeklyReset, now) : "";
      why = "Weekly limit used up";
    }
    return sheetRow({ name: muted(label), attrs: why ? `title="${why}"` : "", vals: [{ html: esc(reset), w: 96 }, { html: bar }] });
  }).join("");
  return sheetSection("acp|limits", "Limits", rows || `<div class="shempty">No reading yet</div>`);
}

// One row per kind of unused reset, with when its soonest one expires.
export function resetRows(a, now = Date.now()) {
  const mine = unusedResets(a);
  return resetKinds(a).map((k) => {
    const ends = mine.filter((g) => (g.title || "Usage reset") === k.name).map((g) => Date.parse(g.ends_at || "") || 0).filter(Boolean).sort((x, y) => x - y)[0] || 0;
    return { name: k.n > 1 ? `${k.n} ${k.name}s` : k.name, n: k.n, use: k.use, ends, soon: ends && ends - now < 7 * DAY };
  });
}

function resetsSection(a, now) {
  const rows = resetRows(a, now);
  const body = rows.map((r) => sheetRow({
    icon: statusIcon("refill"), name: esc(r.name) + (r.use ? ` <span class="kdim">worth using now</span>` : ""),
    vals: [{ html: r.ends ? "until " + esc(whenShort(r.ends, now)) : "no expiry", cls: r.soon ? "amber" : "" }],
  })).join("");
  const total = rows.reduce((t, r) => t + r.n, 0);
  const tail = sheetRow({ name: `<a class="ac-link" href="#/resets">All resets</a>`, vals: rows.length ? [{ html: resetChips(a) }] : [] });
  return sheetSection("acp|resets", "Resets to use", (body || `<div class="shempty">No resets to use</div>`) + tail, { count: total || "" });
}

function figuresSection(use) {
  const TITLES = { ttft: "Median time to the first token", throughput: "Median output tokens a second", failure: "Requests that failed" };
  const rows = use.figures.map((f) => sheetRow({
    name: muted(f.id === "ttft" ? "First token" : f.label),
    // A figure is also how its measure is put on the chart.
    cls: "ac-pick" + (use.measure === f.id ? " on" : ""),
    attrs: `data-ac-pick="${f.id}" role="button" tabindex="0" aria-pressed="${use.measure === f.id}" title="${TITLES[f.id] ? TITLES[f.id] + ". " : ""}Show on the chart"`,
    vals: [{ html: spark(f.vals) }, { html: esc(f.id === "throughput" ? f.text.replace(" tokens/s", "/s") : f.text), cls: f.tone || "fg", w: 64 }],
  })).join("");
  return sheetSection("acp|figs", "Use", rows, { note: use.label });
}

// ---------- sessions ----------

const activeText = (s, now) => {
  const t = Date.parse(s.last_seen);
  if (now - t < 2 * 60e3) return "Now";
  return isToday(t) ? clock(t) : day(t).split(" ").slice(0, 2).join(" ");
};

// The account's sessions of the last seven days: running, then earlier.
export function accountSessions(a, now = Date.now()) {
  const mine = sessions().filter((s) => (s.auth_ids || []).includes(a.id) && now - Date.parse(s.last_seen) < 7 * DAY);
  return sessionGroups(mine, { now, earlier: "Earlier, last 7 days" });
}

function sessionList(a, now) {
  const groups = accountSessions(a, now);
  const total = groups.reduce((t, g) => t + g.rows.length, 0);
  let room = EARLIER_SHOWN;
  const cols = [{ label: "Requests", w: 64, r: true }, { label: "Failed", w: 48, r: true }, { label: "From cache", w: 100 }, { label: "Active", w: 60, r: true }, { label: "Ran for", w: 64, r: true }];
  const bands = groups.map((g) => {
    const rows = g.key === "running" ? g.rows : g.rows.slice(0, Math.max(0, room));
    if (g.key !== "running") room -= rows.length;
    return {
      key: g.key, name: g.name, count: String(g.rows.length), mark: statusIcon(g.key === "running" ? "running" : "ended"),
      rows: rows.map((s) => {
        const running = isRunning(s, now), reuse = cacheReuse(s);
        const span = (Date.parse(s.last_seen) || 0) - (Date.parse(s.first_seen) || 0);
        return {
          icon: statusIcon(running ? "running" : s.failed ? "alert" : "ended", running ? "Running" : s.failed ? "Ended, with failures" : "Ended"),
          name: `<span class="t">${esc(sessionLabel(s))}</span>${s.machine ? `<span class="sub">${esc(s.machine)}</span>` : ""}`,
          href: sessionHref(s),
          cells: [`<span class="kfg">${int(s.requests)}</span>`, s.failed ? `<span class="amber">${int(s.failed)}</span>` : "", reuse == null ? `<span class="kdim">New</span>` : meter(reuse), esc(activeText(s, now)), `<span class="kdim">${esc(ranFor(span))}</span>`],
        };
      }),
    };
  });
  const shown = bands.reduce((t, g) => t + g.rows.length, 0);
  const foot = shown < total ? `<div class="lfoot"><span>${shown} of ${total} shown</span></div>` : "";
  return bandList({ id: "acs", cols, groups: bands, empty: "No sessions on this account in the last 7 days." }) + foot;
}

// ---------- page ----------

export function view(ctx) {
  const id = ctx.params[0];
  const a = accountById(id);
  const crumb = (here) => `<span class="ac-crumb"><a href="#/accounts">Accounts</a>${CHEVRON}<span class="ac-here">${here}</span></span>`;
  if (!a) {
    return { html: page({ titleHtml: crumb("Not found"), main: `<div class="bempty">This account is not signed in on the proxy.</div>` }), mount: bindPage };
  }
  const now = Date.now();
  claimPlotWidth(mainPlotWidth());
  const chart = accountChart(a);
  const use = accountUse(a, accounts());

  const main = `${chart.html}${use.html}
    <section class="pgsec">
      <div class="pghead"><b>Sessions</b><span class="pgend"><a class="ac-link" href="#/sessions">All sessions</a></span></div>
      ${region("acp|sessions", kept("acp|sessions", () => `<div class="ac-sess">${sessionList(a, now)}</div>`), "div", `style="display:contents"`)}
    </section>`;
  const sheet = statusSection(a) + planSection(a) + limitsSection(a, now) + resetsSection(a, now) + figuresSection(use);
  const end = `${region("acp|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`)}
    <button class="ac-modebtn" data-ac-mode title="Change mode" aria-label="Mode: ${esc(modeTitle(a.mode))}"><span class="k">Mode</span><span>${esc(modeTitle(a.mode))}</span>${icon("chevronDown", 12, "currentColor")}</button>
    <button class="iconbtn ac-add" data-ac-more aria-label="More" title="More">${icon("more", 16, "currentColor")}</button>`;
  const html = page({ titleHtml: crumb(`${logo(a.provider, "sm")}<span class="clamp">${esc(a.email)}</span>`), end, main, sheet });
  return {
    html,
    mount(root) {
      bindPage(root);
      chart.mount(root);
      use.mount(root);
      root.querySelectorAll("[data-ac-pick]").forEach((el) => {
        const pick = () => { S.ui.acMeasure = el.dataset.acPick; window.dispatchEvent(new Event("dash:render")); };
        el.onclick = pick;
        el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } };
      });
      bindResetChips(root);
      const more = root.querySelector("[data-ac-more]");
      root.querySelector("[data-ac-mode]").onclick = (e) => modeMenu(e.currentTarget, a);
      more.onclick = () => moreMenu(more, a);
      const setPlan = root.querySelector("[data-ac-plan]");
      if (setPlan) setPlan.onclick = () => moreMenu(setPlan, a);
      const reauth = root.querySelector("[data-ac-reauth]");
      if (reauth) reauth.onclick = () => { reauth.disabled = true; signInAgain(a); };
    },
  };
}

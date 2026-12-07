// The account row every screen shares: what the account is doing in one
// line, how much of each allowance is left, and the resets it holds. All of
// it reads the proxy's account state through core.js, so two screens cannot
// say different things about one account.
import {
  S, esc, logo, email, pill, warnIcon, state, limits, left, lanes, lane, setLane, queue, clock, resetShort, resetLong, isToday, meterCell,
  table, accounts, providerTitle,
} from "../core.js";
import { resetChips, bindResetChips } from "./resets.js";

export const sessionsOn = (a) => S.data?.router?.accounts?.[a.id]?.active_sessions || 0;

const DASH = `<span class="muted">–</span>`;
// A lane's name inside a sentence: "Fable", "other models".
export const laneName = (l) => (l.title === "Fable" ? "Fable" : l.title.toLowerCase());
const back = (t) => (t ? "back " + (isToday(t) ? clock(t) : resetShort(t)) : "");

// States with no reading worth drawing: the account is off, or the provider
// is turning it away, so a bar would promise allowance nobody can use.
const noReading = (s) => s.code === "off" || s.code === "no_plan" || s.code === "sign_in" || s.code === "refused" || s.code === "error";

// The account's state in one line: a dot, a few words, and when it changes.
//   on: serving sessions; idle: ready; part: out of one kind of work;
//   out: used up or resting; off.
export function stateCell(a, opts = {}) {
  const s = state(a);
  const line = (dot, main, sub = "", title = "") => `<span class="st"${title ? ` title="${esc(title)}"` : ""}><i class="sdot ${dot}"></i><span class="clamp">${esc(main)}${sub ? `<span class="muted"> · ${esc(sub)}</span>` : ""}</span></span>`;
  const warn = (text, title = "") => `<span class="state" title="${esc(title || text)}">${warnIcon(14)}<span class="clamp">${esc(text)}</span></span>`;
  switch (s.code) {
    case "off": return line("off", "Off");
    // A plan that was cancelled is a choice, not a fault: it reads like Off.
    case "no_plan": return line("off", s.text, "", (s.detail ? s.detail + ". " : "") + "Used again once the plan is active.");
    case "sign_in":
    case "error":
      // The way back in sits on the row that needs it.
      if (a.can_reauthenticate && opts.reauth) return `<button class="btn outline" data-reauth="${esc(a.id)}" title="${esc(s.detail || s.text)}" aria-label="Sign in again as ${esc(a.email)}">${warnIcon(14)}Sign in again</button>`;
      return warn(s.text, s.detail);
    case "refused": return warn("Refused by the provider", s.detail ? `The provider answers ${s.detail}. Skipped for new sessions.` : "Skipped for new sessions");
    case "unavailable": return warn("Unavailable");
    case "used_up": return line("out", s.text, back(s.until), s.until ? "Back " + resetLong(s.until) : "");
    case "resting": return line("out", "Resting", s.until ? "until " + clock(s.until) : "");
  }
  const n = sessionsOn(a);
  const working = n ? "In use" : s.code === "reserve" ? "Reserve" : "Ready";
  // Fine, but out of one kind of work: Fable used up, other models still
  // served. Seen through the kind it is out of, that is the headline; seen
  // through a kind it serves, it is working, with the gap noted.
  const out = s.lanes.find((l) => !l.usable);
  if (out) {
    const rest = s.lanes.filter((l) => l.usable).map(laneName).join(", ");
    const seen = s.lanes.find((l) => l.key === lane(a.provider).key);
    if (seen && seen.usable) return line(n ? "on" : "idle", working, `no ${laneName(out)}${out.until ? " until " + (isToday(out.until) ? clock(out.until) : resetShort(out.until)) : ""}`, out.reason);
    if (s.code === "reserve") return line("part", out.reason, "reserve for " + rest, "Used for " + rest + " once the other accounts run out");
    return line("part", out.reason, back(out.until), rest ? `Still serves ${rest}.${out.until ? " " + out.title + " is back " + resetLong(out.until) + "." : ""}` : "");
  }
  if (n) return line("on", "In use", n === 1 ? "1 session" : n + " sessions");
  if (s.code === "reserve") return line("idle", "Reserve", "", "Used once the other accounts run out");
  return line("idle", "Ready");
}

// How much of one limit is left: a bar and a figure, or a dash when the
// account has no such limit or no reading worth drawing.
export function leftCell(a, item) {
  if (!item || noReading(state(a))) return DASH;
  if (item.notStarted) return `<span title="The new ${esc(item.title || "week")} starts at the next request">${meterCell(100)}</span>`;
  return meterCell(left(item));
}

// When a limit resets, or nothing for an account with no reading worth
// drawing. long: with the date.
export function resetsAtCell(a, item, long = false) {
  if (!item?.reset || noReading(state(a))) return "";
  return `<span class="nowrap" title="${esc(resetLong(item.reset))}">${esc(long ? resetLong(item.reset) : resetShort(item.reset))}</span>`;
}

// "1 of 6 working", and for a provider with two kinds of work the other
// kind's count beside it.
export function laneCount(provider) {
  const pick = lane(provider);
  const all = lanes(provider);
  const one = (l) => `${l.usable} of ${l.total}`;
  if (all.length < 2) return `<span class="muted">${one(pick)} working</span>`;
  const others = all.filter((l) => l.key !== pick.key).map((l) => `${one(l)} for ${laneName(l)}`).join(", ");
  return `<span class="muted">${one(pick)} working for ${esc(laneName(pick))}</span><span class="muted faint">${esc(others)}</span>`;
}

// The switch between a provider's kinds of work, when it has more than one.
export function laneSwitch(provider) {
  const all = lanes(provider);
  if (all.length < 2) return "";
  const on = lane(provider).key;
  return `<div class="po" role="group" aria-label="${esc(providerTitle(provider))} work shown">${all.map((l) => `<button class="${l.key === on ? "on" : ""}" data-lane="${esc(provider)}:${esc(l.key)}" aria-pressed="${l.key === on}" title="Order, next account and forecasts for ${esc(l.title)}">${esc(l.title)}</button>`).join(`<span aria-hidden="true">·</span>`)}</div>`;
}

// The same switch in the new look: small chips, the picked one lifted.
// bindLaneSwitch binds both.
export function laneChips(provider) {
  const all = lanes(provider);
  if (all.length < 2) return "";
  const on = lane(provider).key;
  return `<div class="chips3" role="group" aria-label="${esc(providerTitle(provider))} work shown">${all.map((l) => `<button class="${l.key === on ? "on" : ""}" data-lane="${esc(provider)}:${esc(l.key)}" aria-pressed="${l.key === on}" title="Order, next account and forecasts for ${esc(l.title)}">${esc(l.title)}</button>`).join("")}</div>`;
}

export function bindLaneSwitch(root) {
  root.querySelectorAll("[data-lane]").forEach((b) => {
    b.onclick = (e) => {
      e.preventDefault();
      const [provider, key] = b.dataset.lane.split(":");
      setLane(provider, key);
      window.dispatchEvent(new Event("dash:render"));
    };
  });
}

// The accounts of the given ids as one table, grouped by provider and in the
// order new sessions take them. extra: more columns after the shared ones,
// [{label, w, r, cls, cell: (a) => html}]. Returns {html, mount, count}.
export function accountsTable(keep, { extra = [], reauth = false, weekResets = true, empty = "No accounts signed in." } = {}) {
  const all = accounts();
  const groups = ["claude", "codex"].map((provider) => {
    const q = queue(provider);
    return { provider, q, list: [...q.order, ...q.rest].filter((a) => keep.has(a.id)) };
  }).filter((g) => g.list.length);
  const shown = groups.flatMap((g) => g.list);
  const lims = new Map(shown.map((a) => [a.id, limits(a)]));
  // A column for a limit only when some account has that limit.
  const hasFable = shown.some((a) => lims.get(a.id).fable);
  const hasShort = shown.some((a) => lims.get(a.id).short);
  // Widths are what each column holds, no more: with every column shown the
  // table must still fit a 1440px window without scrolling sideways.
  const cols = [
    { label: "", w: 16, cls: "ic" },
    { label: "Account" },
    { label: "Now", w: 232 },
    ...(hasFable ? [{ label: "Fable left", w: 104 }] : []),
    { label: "Week left", w: 104 },
    ...(weekResets ? [{ label: "Week resets", w: 96 }] : []),
    ...(hasShort ? [{ label: "5 hours left", w: 104 }] : []),
    { label: "Resets to use", w: 148 },
    ...extra.map(({ label, w, r, cls }) => ({ label, w, r, cls })),
  ];
  const rows = [];
  for (const g of groups) {
    rows.push({
      group: true,
      html: `<div class="c ic" style="width:16px;flex:0 0 16px">${logo(g.provider)}</div><div class="c g"><span class="ui strong">${providerTitle(g.provider)}</span>${laneCount(g.provider)}</div><div class="c">${laneSwitch(g.provider)}</div>`,
    });
    for (const a of g.list) {
      const lim = lims.get(a.id);
      const next = g.q.next && g.q.next.id === a.id;
      rows.push({
        cls: "click",
        attrs: `data-href="#/accounts/${encodeURIComponent(a.id)}"`,
        cells: [
          "",
          `${email(a.email)}${next ? pill("Next") : ""}`,
          stateCell(a, { reauth }),
          ...(hasFable ? [leftCell(a, lim.fable)] : []),
          leftCell(a, lim.week),
          ...(weekResets ? [resetsAtCell(a, lim.week)] : []),
          ...(hasShort ? [leftCell(a, lim.short)] : []),
          resetChips(a),
          ...extra.map((c) => c.cell(a)),
        ],
      });
    }
  }
  return {
    html: table(cols, rows, { empty }),
    count: shown.length,
    total: all.length,
    mount(root) {
      bindLaneSwitch(root);
      bindResetChips(root);
      root.querySelectorAll(".tr.click[data-href]").forEach((r) => {
        r.onclick = (e) => { if (!e.target.closest("button, a")) location.hash = r.dataset.href; };
      });
    },
  };
}

// The accounts as a banded list, grouped by provider and in the order new
// sessions take them: the Overview's rows and the Allowance page's rows.
// Every cell reads the proxy's one state for the account through core.js.
import { S, esc, email, icon, state, limits, left, lane, laneLimit, queue, clock, day, isToday, providerTitle, plan, planDay, modeTitle } from "../core.js";
import { accountTrajectory, pctRate } from "./burn.js";
import { resetChips, bindResetChips } from "./resets.js";
import { bandList, statusIcon, accountIconKind, meter, providerMark, bindBands } from "./kit.js";
import { DAY } from "./timeaxis.js";

export const sessionsOn = (a) => S.data?.router?.accounts?.[a.id]?.active_sessions || 0;

// "20:00" today, "Thu 20:00" this week, "Mon 4 Jan" further off.
export function whenShort(t, now = Date.now()) {
  if (!t) return "";
  if (isToday(t)) return clock(t);
  const d = day(t).split(" ");
  return t - now < 6 * DAY && t > now - DAY ? `${d[0]} ${clock(t)}` : d.slice(0, 3).join(" ");
}

const tag = (text) => `<span class="ktag">${esc(text)}</span>`;
const amber = (text, title = "") => `<span class="amber know"${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</span>`;
// States with no reading worth drawing: the account is off, or the provider
// is turning it away, so a bar would promise allowance nobody can use.
const noReading = (s) => ["off", "no_plan", "sign_in", "refused", "error"].includes(s.code);
const quiet = (s) => s.code === "off" || s.code === "no_plan";

// What the account is doing now, in a few words. tr: where the limit of the
// kind of work shown is heading, to say when a working account runs out.
function nowText(a, s, tr) {
  if (quiet(s)) return `<span class="kdim" title="${esc(s.detail || "")}">${esc(s.text || "Off")}</span>`;
  if (["sign_in", "error", "refused", "unavailable"].includes(s.code)) return amber(s.code === "refused" ? "Refused by the provider" : s.text, s.detail);
  if (s.code === "used_up") return amber(s.text || "Used up");
  if (s.code === "resting") return amber("Resting" + (s.until ? " until " + clock(s.until) : ""));
  const out = s.lanes.find((l) => l.key === lane(a.provider).key && !l.usable);
  if (out) return amber(out.reason || "Used up");
  const n = sessionsOn(a);
  const main = n ? "In use" : s.code === "reserve" ? "Reserve" : "Ready";
  const title = n ? (n === 1 ? "1 session" : n + " sessions") : "";
  if (tr?.runsOut) return `<span class="know"${title ? ` title="${title}"` : ""}>${main}, <span class="amber">out ${esc(whenShort(tr.runsOut))}</span></span>`;
  return `<span class="know"${title ? ` title="${title}"` : ""}>${main}</span>`;
}

// How much is left as a meter, amber when it is empty or runs out within two
// days: a run-out further off is said in words, not painted on the bar.
function leftMeter(a, s, item, tr, now = Date.now()) {
  if (!item || noReading(s)) return "";
  if (item.notStarted) return meter(100);
  const v = left(item);
  return meter(v, { tone: v <= 0 ? "amber spent" : tr?.runsOut && tr.runsOut - now < 2 * DAY ? "amber" : "" });
}

const refills = (s, item) => (item?.reset && !noReading(s) ? esc(whenShort(item.reset)) : "");

// Where the week is heading: runs out, or lasts with some to spare.
function pace(s, tr) {
  if (quiet(s)) return `<span class="kdim">${esc(s.text || "Off")}</span>`;
  if (noReading(s)) return amber(s.text, s.detail);
  if (!tr) return `<span class="kdim">No reading yet</span>`;
  if (tr.usedUp || tr.blockedByWeek) return amber("Used up");
  if (tr.rate == null) return `<span class="kdim">Too few readings yet</span>`;
  if (tr.runsOut) return amber("Runs out " + whenShort(tr.runsOut));
  if (tr.leftAtReset == null) return `<span class="kdim">No refill time yet</span>`;
  return `<span class="know">Lasts, <span class="kdim">${Math.round(tr.leftAtReset)}% to spare</span></span>`;
}

const kindOf = (a) => (lane(a.provider).key === "fable" ? "fable" : "week");

// What the account is doing now in plain words: the words its Now cell
// shows, for a count or a sheet row that names the state without the cell.
export function nowWords(a, s = state(a)) {
  if (quiet(s)) return s.text || "Off";
  if (["sign_in", "error", "refused", "unavailable"].includes(s.code)) return s.code === "refused" ? "Refused by the provider" : s.text;
  if (s.code === "used_up") return s.text || "Used up";
  if (s.code === "resting") return "Resting";
  const out = s.lanes.find((l) => l.key === lane(a.provider).key && !l.usable);
  if (out) return out.reason || "Used up";
  return sessionsOn(a) ? "In use" : s.code === "reserve" ? "Reserve" : "Ready";
}

// When the plan bills next, or that it ends or was cancelled.
export function renewsCell(a) {
  const p = plan(a);
  if (p.ended || state(a).code === "no_plan") return `<span class="kdim" title="${state(a).code === "no_plan" ? "The provider reports this subscription as cancelled" : "Cancelled at the provider, and still inside the time already paid for"}">Cancelled</span>`;
  if (p.ends) return amber("Ends " + planDay(p.ends).split(" ").slice(1).join(" "), "Plan ends " + planDay(p.ends) + ", no renewal");
  if (p.renews) return esc(planDay(p.renews));
  return `<span class="kdim">–</span>`;
}

// The row's routing mode and its more menu, dim until the row is hovered.
const actions = (a) => `<span class="ac-act"><button class="ac-mode" data-mode="${esc(a.id)}" title="Mode: ${esc(modeTitle(a.mode))}" aria-label="Mode for ${esc(a.email)}: ${esc(modeTitle(a.mode))}">${esc(modeTitle(a.mode))}${icon("chevronUpDown", 12, "currentColor")}</button><button class="ac-more" data-more="${esc(a.id)}" title="More" aria-label="More for ${esc(a.email)}">${icon("more", 16, "currentColor")}</button></span>`;

// The Accounts page's orders: as new sessions take them (the default), most
// left first, or by name.
const ORDERS = {
  left: (x, y) => (left(laneLimit(y)) ?? -1) - (left(laneLimit(x)) ?? -1),
  name: (x, y) => String(x.email).localeCompare(String(y.email)),
};

// variant: "overview" (what each account is doing), "allowance" (how much
// each has and where it heads) or "accounts" (the Accounts page: both
// allowances, resets, renewal and mode). selected: the account drawn on the
// chart. order: the Accounts page's order, see ORDERS.
export function accountBands(keep, { id = "accounts", variant = "overview", selected = "", order = "" } = {}) {
  const now = Date.now();
  const groups = ["claude", "codex"].map((provider) => {
    const q = queue(provider);
    return { provider, q, list: [...q.order, ...q.rest].filter((a) => keep.has(a.id)) };
  }).filter((g) => g.list.length);
  if (variant === "accounts" && ORDERS[order]) for (const g of groups) g.list.sort(ORDERS[order]);
  const shown = groups.flatMap((g) => g.list);
  const lims = new Map(shown.map((a) => [a.id, limits(a)]));
  const hasFable = shown.some((a) => lims.get(a.id).fable);
  const cols = variant === "overview"
    ? [{ label: "Now", w: 180 }, { label: "Left", w: 100 }, { label: "Refills", w: 96 }, { label: "Resets", w: 76, r: true }]
    : variant === "accounts"
    ? [{ label: "Now", w: 150 }, ...(hasFable ? [{ label: "Fable left", w: 100 }] : []), { label: "Week left", w: 100 }, { label: "Resets", w: 44, r: true }, { label: "Renews", w: 80 }, { label: "Mode", w: 104 }]
    : [...(hasFable ? [{ label: "Fable left", w: 100 }] : []), { label: "Week left", w: 100 }, { label: "Per day", w: 56, r: true }, { label: "At this pace", w: 170 }, { label: "Refills", w: 96 }];
  const out = groups.map((g) => {
    const l = lane(g.provider);
    const fableHere = g.list.some((a) => lims.get(a.id).fable);
    const rows = g.list.map((a) => {
      const s = state(a), lim = lims.get(a.id);
      const next = g.q.next && g.q.next.id === a.id;
      const inUse = sessionsOn(a) > 0 && s.usable;
      const base = {
        icon: statusIcon(accountIconKind(a, inUse), s.text || ""),
        name: `${email(a.email)}${next ? tag("Next") : ""}`,
        cls: `click ${quiet(s) ? "dimrow" : ""} ${selected === a.id ? "sel" : ""}`,
      };
      if (variant === "overview") {
        const item = laneLimit(a), tr = accountTrajectory(a.id, kindOf(a), now);
        return { ...base, attrs: `data-href="#/accounts/${encodeURIComponent(a.id)}" data-row-acct="${esc(a.id)}"`, cells: [nowText(a, s, tr), leftMeter(a, s, item, tr), refills(s, item), resetChips(a)] };
      }
      if (variant === "accounts") {
        const tr = accountTrajectory(a.id, kindOf(a), now);
        const ftr = lim.fable ? accountTrajectory(a.id, "fable", now) : null, wtr = accountTrajectory(a.id, "week", now);
        // The way back in sits on the row that needs it.
        const reauth = (s.code === "sign_in" || s.code === "error") && a.can_reauthenticate;
        const nowCell = reauth ? `<button class="kbtn" data-reauth="${esc(a.id)}" title="${esc(s.detail || s.text)}" aria-label="Sign in again as ${esc(a.email)}">Sign in again</button>` : nowText(a, s, tr);
        const cells = [nowCell, ...(hasFable ? [leftMeter(a, s, lim.fable, ftr)] : []), leftMeter(a, s, lim.week, wtr), resetChips(a), renewsCell(a), actions(a)];
        return { ...base, attrs: `data-href="#/accounts/${encodeURIComponent(a.id)}" data-row-acct="${esc(a.id)}"`, cells };
      }
      const wtr = accountTrajectory(a.id, "week", now), ftr = lim.fable ? accountTrajectory(a.id, "fable", now) : null;
      const cells = [
        ...(hasFable ? [leftMeter(a, s, lim.fable, ftr)] : []),
        leftMeter(a, s, lim.week, wtr),
        noReading(s) || !wtr || wtr.rate == null ? "" : esc(pctRate(wtr.rate * 24)),
        pace(s, wtr),
        refills(s, lim.week),
      ];
      return { ...base, attrs: `data-pick-acct="${esc(a.id)}" data-row-acct="${esc(a.id)}"`, cells };
    });
    return {
      key: g.provider, mark: providerMark(g.provider), name: providerTitle(g.provider), count: `${l.usable} of ${l.total}`,
      blank: variant === "allowance" && hasFable && !fableHere ? new Set([0]) : variant === "accounts" && hasFable && !fableHere ? new Set([1]) : null, rows,
    };
  });
  return {
    html: bandList({ id, cols, groups: out, empty: "No accounts picked." }),
    count: shown.length,
    mount(root) { bindBands(root); bindResetChips(root); },
  };
}

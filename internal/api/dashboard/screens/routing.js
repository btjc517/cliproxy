// Routing: the queue new sessions take, how they pick an account, and the
// scorer's reasons. The queue is one banded list grouped by provider; the
// settings and what the scorer weighs sit in the sheet.
import {
  S, esc, icon, email, queue, state, status, limits, left, plan, planDaysAway, lanes,
  resetLong, clock, names, menu, api, write, providerTitle, accounts, lane,
} from "../core.js";
import { laneChips, bindLaneSwitch, sessionsOn } from "./acctrow.js";
import { whenShort } from "./acctbands.js";
import { accountTrajectory } from "./burn.js";
import { page, bindPage, bandList, sheetSection, sheetRow, statusIcon, accountIconKind, meter, providerMark, shortName } from "./kit.js";
import { DAY } from "./timeaxis.js";

export const STRATEGIES = {
  "soonest-reset": { a: "Soonest reset first", b: "Uses up the allowance that renews first, so less of it goes to waste." },
  "fill-first": { a: "Fill first", b: "Keeps using one account until it runs out, then moves to the next." },
  "round-robin": { a: "Round robin", b: "Takes turns between accounts for each new session." },
  "weighted-round-robin": { a: "Weighted round robin", b: "Takes turns, giving accounts with a higher weight more sessions." },
};

const tag = (text) => `<span class="ktag">${esc(text)}</span>`;
const amber = (text) => `<span class="amber">${esc(text)}</span>`;
const dim = (text) => (text ? `<span class="kdim">${esc(text)}</span>` : "");
const quiet = (s) => s.code === "off" || s.code === "no_plan";
// States with no reading worth drawing: a bar would promise allowance nobody can use.
const noReading = (s) => ["off", "no_plan", "sign_in", "refused", "error"].includes(s.code);
const sentence = (t) => String(t || "").charAt(0).toUpperCase() + String(t || "").slice(1);

// How much is left as a meter, as Overview draws it: amber when empty or when
// it runs out within two days.
function leftMeter(s, item, tr, now) {
  if (!item || noReading(s)) return "";
  if (item.notStarted) return `<span title="The new ${esc(item.title || "week")} starts at the next request">${meter(100)}</span>`;
  const v = left(item);
  return meter(v, { tone: v <= 0 ? "amber spent" : tr?.runsOut && tr.runsOut - now < 2 * DAY ? "amber" : "" });
}

// What the account is doing, in the words Overview uses, then muted on the
// same line why it is skipped or when it is back. The full line is the
// tooltip, since the cell clips it.
//   cand: the scorer's entry for the account, when the scorer ranks it.
export function nowCell(a, { why = "", cand = null, tr = null } = {}) {
  const s = state(a);
  const st = status(a);
  const line = (main, sub = "", title = "") => {
    const tip = title || [main.replace(/<[^>]+>/g, ""), sub].filter(Boolean).join(", ");
    return `<span class="rt-now" title="${esc(tip)}">${main}${sub ? `<span class="rt-nsub">${esc(sub)}</span>` : ""}</span>`;
  };
  if (quiet(s)) return line(dim(s.text || "Off"), "", s.detail || "Takes no sessions");
  if (s.code === "refused") return line(amber("Refused by the provider"), s.detail ? "skipped for new sessions" : "", s.detail ? `The provider answers ${s.detail}. Skipped for new sessions.` : "");
  if (["sign_in", "error", "unavailable"].includes(s.code)) return line(amber(s.text), "", s.detail || s.text);
  if (s.code === "used_up") {
    const p = plan(a);
    const reset = st.until || limits(a).week?.reset;
    if (p.ends && reset && planDaysAway(p.ends) <= Math.ceil((reset - Date.now()) / DAY)) return line(amber("Used up, plan ends before reset"));
    return line(amber(s.text || "Used up"), "", s.until ? `${s.text || "Used up"}, back ${resetLong(s.until)}` : "");
  }
  if (s.code === "resting") return line(amber("Resting" + (s.until ? " until " + clock(s.until) : "")));
  // Fine overall, but out of the kind of work the queue shows.
  // When it is back is the tooltip, as on Overview: the cell keeps to the state.
  if (st.kind !== "ready") return line(amber(st.text || "Used up"), "", st.until ? `${st.text}, back ${resetLong(st.until)}` : "");
  const n = sessionsOn(a);
  const main = n ? "In use" : s.code === "reserve" || st.standby ? "Reserve" : "Ready";
  const out = tr?.runsOut ? `, <span class="amber">out ${esc(whenShort(tr.runsOut))}</span>` : "";
  const problems = (cand?.problems || []).map(sentence).join(", ");
  // A reserve says so already; the scorer's reason only adds to a ready one.
  const sub = problems || main === "Reserve" ? "" : why;
  const title = [main + (n ? `, ${n === 1 ? "1 session" : n + " sessions"}` : ""), main === "Reserve" && !why ? "Used once the others run out" : "", problems, why || cand?.summary || ""].filter(Boolean).join(". ");
  return line(`<span class="kfg">${main}</span>${out}${problems ? `, <span class="amber">${esc(problems.charAt(0).toLowerCase() + problems.slice(1))}</span>` : ""}`, sub, title);
}

const kindOf = (a) => (lane(a.provider).key === "fable" ? "fable" : "week");

// The queue for one provider as a band group: the accounts new sessions take
// in order, numbered, then the ones they skip.
export function queueGroup(provider, { hasFable, ranking = null, now = Date.now() } = {}) {
  const q = queue(provider);
  const list = [...q.order, ...q.rest];
  if (!list.length) return null;
  const l = lane(provider);
  const cands = new Map((ranking?.candidates || []).map((c) => [c.auth_id, c]));
  const rows = list.map((a) => {
    const s = state(a), lim = limits(a);
    const rank = q.order.indexOf(a);
    const next = q.next && q.next.id === a.id;
    const inUse = sessionsOn(a) > 0 && s.usable;
    const wtr = accountTrajectory(a.id, "week", now), ftr = lim.fable ? accountTrajectory(a.id, "fable", now) : null;
    const tr = kindOf(a) === "fable" ? ftr : wtr;
    return {
      icon: statusIcon(accountIconKind(a, inUse), s.text || ""),
      name: `<span class="rt-rank">${rank >= 0 ? rank + 1 : ""}</span>${email(a.email)}${next ? tag("Next") : ""}`,
      cls: `click ${quiet(s) ? "dimrow" : ""}`,
      attrs: `data-href="#/accounts/${encodeURIComponent(a.id)}" data-row-acct="${esc(a.id)}"`,
      cells: [
        nowCell(a, { why: rank < 0 ? q.why[a.id] || "" : "", cand: cands.get(a.id) || null, tr: s.usable ? tr : null }),
        ...(hasFable ? [leftMeter(s, lim.fable, ftr, now)] : []),
        leftMeter(s, lim.week, wtr, now),
        !noReading(s) && lim.week?.reset ? `<span title="${esc(resetLong(lim.week.reset))}">${esc(whenShort(lim.week.reset))}</span>` : "",
      ],
    };
  });
  const fableHere = list.some((a) => limits(a).fable);
  return { key: provider, mark: providerMark(provider), name: providerTitle(provider), count: `${l.usable} of ${l.total}`, blank: hasFable && !fableHere ? new Set([1]) : null, rows };
}

function candidateWhy(c) {
  const problems = (c.problems || []).map((p) => `<span class="amber">${esc(sentence(p))}.</span> `).join("");
  return `<span class="rt-why">${problems}${esc(c.summary || "")}</span>`;
}

// Why an account takes no new session, in the words its row uses on every
// other screen. The scorer's own line is kept only when the state has none.
export function skippedWhy(c, laneKey) {
  const a = accounts().find((x) => x.id === c.auth_id);
  if (!a) return candidateWhy(c);
  const st = status(a, laneKey);
  if (st.kind === "ready") return `<span class="rt-why">${esc(st.standby ? "Reserve: used when every rotation account is out" : c.summary || "")}</span>`;
  const back = st.until && !/ until /.test(st.text) ? ", back " + resetLong(st.until) : "";
  const detail = st.detail && st.detail !== st.text ? " (" + st.detail + ")" : "";
  return `<span class="rt-why">${esc(st.text + back + detail)}</span>`;
}

// The kind of work a model id belongs to, by its lane's name: the page never
// shows a model id.
const workOf = (provider, model) => {
  const l = lanes(provider).find((x) => x.model && x.model === model);
  return l?.title || providerTitle(provider);
};

// In a shadow test the scorer does not place sessions, so its own ranking
// and the picks it would have made differently are listed under the queue.
function shadowSection(R) {
  const nm = names();
  const groups = (R.rankings || []).filter((x) => !x.lane || x.lane === lane(x.provider).key).map((r) => {
    const ranked = (r.candidates || []).filter((c) => !c.excluded);
    const excluded = (r.candidates || []).filter((c) => c.excluded);
    const many = lanes(r.provider).length > 1;
    return {
      key: "sc-" + r.provider, mark: providerMark(r.provider), name: providerTitle(r.provider) + (many ? ", " + lane(r.provider).title : ""), count: `${ranked.length} ranked`,
      rows: [...ranked, ...excluded].map((c) => ({
        icon: "",
        name: `<span class="rt-rank">${c.excluded ? "" : ranked.indexOf(c) + 1}</span><span class="t">${esc(nm[c.auth_id] || c.account || c.auth_id)}</span>`,
        cls: c.excluded ? "dimrow" : "",
        attrs: `title="${esc(c.excluded ? skippedWhy(c, r.lane || lane(r.provider).key).replace(/<[^>]+>/g, "") : [...(c.problems || []), c.summary || ""].filter(Boolean).join(". "))}"`,
        cells: [c.excluded ? skippedWhy(c, r.lane || lane(r.provider).key) : candidateWhy(c)],
      })),
    };
  });
  const disagreed = (R.shadow || {}).disagreed || [];
  if (disagreed.length) {
    groups.push({
      key: "sc-diff", mark: statusIcon("alert"), name: "Picked differently", count: String(disagreed.length),
      rows: disagreed.map((d) => {
        const top = (d.ranking || []).find((c) => c.auth_id === d.shadow) || {};
        return {
          icon: "",
          name: `<span class="t">${esc(shortName(nm[d.shadow] || d.shadow))}</span><span class="kdim">instead of ${esc(shortName(nm[d.live] || d.live))}</span>`,
          attrs: `title="${esc(`The scorer would pick ${nm[d.shadow] || d.shadow}; the live router picked ${nm[d.live] || d.live}. ${[...(top.problems || []), top.summary || ""].filter(Boolean).join(". ")}`)}"`,
          cells: [candidateWhy(top), esc(d.provider ? workOf(d.provider, d.model) : ""), esc(clock(d.at))],
        };
      }),
    });
  }
  // Where the groups differ in columns, the band of the ranking says "Why",
  // the band of the differences adds the work and the time.
  const cols = [{ label: "Why", w: 360 }, { label: "Work", w: 96 }, { label: "When", w: 48, r: true }];
  const blank = new Set([1, 2]);
  const html = bandList({ id: "rtsc", cols, groups: groups.map((g) => (g.key === "sc-diff" ? g : { ...g, blank, rows: g.rows.map((r) => ({ ...r, cells: [...r.cells, "", ""] })) })) });
  return `<section class="pgsec"><div class="pghead"><b>If a new session started now</b><span class="pgsub">The scorer's ranking, shadow test</span></div>${html}</section>`;
}

// The sheet's explanation of the order: one line per thing the scorer
// weighs, or the strategy's own sentence when no scorer runs.
function orderExplained(R, mode, curInfo) {
  if (mode === "off") {
    return sheetSection("rt|why", "How the order is set", `<p class="rt-note">${esc(curInfo.b || "")}</p>`);
  }
  const row = (name, val = "", title = "") => sheetRow({ name: esc(name), vals: val ? [{ html: esc(val), cls: "fg" }] : [], attrs: title ? `title="${esc(title)}"` : "" });
  let rows = "";
  if (mode === "shadow") {
    const sh = R.shadow || {};
    rows += row("Runs beside the live router", "Changes nothing", "The live order still places new sessions. The scorer only records what it would pick.");
    rows += sh.choices
      ? row("Agreed with the live pick", `${sh.agreed || 0} of ${sh.choices}`, `In the last 24 hours it agreed with the live pick on ${sh.agreed || 0} of ${sh.choices} new sessions.`)
      : row("Agreed with the live pick", "No choices yet", "No choices recorded in the last 24 hours: a choice needs two ready accounts.");
  } else {
    rows += row("Places new sessions", "Live", "The queue follows this ranking.");
  }
  rows += row("Allowance left before each refill", "", "Sends new sessions where allowance would otherwise go unused.");
  rows += row("How fast each must spend to use it all", "", "An account that needs more an hour to use its allowance before it refills ranks higher.");
  rows += row("Sessions already on the account", "", "Steers new sessions away from busy accounts.");
  // The headroom line is kept on the 5-hour window, so it says nothing once
  // no account has one.
  const headroom = accounts().some((a) => limits(a).short) ? Object.entries(R.headroom || {}) : [];
  for (const [who, line] of headroom) rows += row(`Keeps ${shortName(who)} under its 5-hour window`, Math.round(line * 100) + "%", `Keeps ${who} below ${Math.round(line * 100)}% of its 5-hour window while another account has room.`);
  return sheetSection("rt|why", mode === "shadow" ? "What the scorer weighs, shadow test" : "What the scorer weighs", rows);
}

const SWITCH = (on, attr, label) => `<button class="rt-sw ${on ? "on" : ""}" ${attr} role="switch" aria-checked="${on}" aria-label="${esc(label)}" title="${esc(label)}"></button>`;

export function view() {
  const routing = S.data?.routing || {};
  const strategies = routing.strategies || Object.keys(STRATEGIES);
  const cur = routing.strategy || "round-robin";
  const curInfo = STRATEGIES[cur] || { a: cur, b: "" };
  const affinity = !!routing.session_affinity;
  const prime = (routing.prime_after_reset || []).map(providerTitle);
  // With the scorer live the strategy no longer places sessions, so the page
  // shows the scorer as the order. In shadow the strategy still places them.
  const R = S.data?.router || {};
  const mode = R.mode || "off";
  const live = mode === "live";
  const now = Date.now();

  const hasFable = accounts().some((a) => limits(a).fable);
  // The scorer's ranking for the kind of work the queue shows, per provider.
  const rankingFor = (p) => (live ? (R.rankings || []).find((r) => r.provider === p && (!r.lane || r.lane === lane(p).key)) || null : null);
  const groups = ["claude", "codex"].map((p) => queueGroup(p, { hasFable, ranking: rankingFor(p), now })).filter(Boolean);
  const cols = [{ label: "Now", w: 200 }, ...(hasFable ? [{ label: "Fable left", w: 100 }] : []), { label: "Week left", w: 100 }, { label: "Week resets", w: 68 }];
  const queueNote = live ? "Scorer ranking" : mode === "shadow" ? "Live order, " + curInfo.a.toLowerCase() : "";
  const chips = ["claude", "codex"].map(laneChips).join("");
  const main = `<section class="pgsec rt-queue">
      <div class="pghead"><b>Queue right now</b>${queueNote ? `<span class="pgsub">${esc(queueNote)}</span>` : ""}<span class="pgend">${chips}</span></div>
      ${bandList({ id: "rt", cols, groups, empty: "No accounts signed in." })}
    </section>${mode === "shadow" ? shadowSection(R) : ""}`;

  const orderVal = live
    ? { html: `<span class="kfg">Scorer</span>` }
    : { html: `<button class="kbtn rt-pick" data-strategy aria-label="Order: ${esc(curInfo.a)}">${esc(curInfo.a)}${icon("chevronUpDown", 12, "currentColor")}</button>` };
  const orderTip = live ? "The scorer sends new sessions where allowance would otherwise go unused, and away from busy accounts." : curInfo.b;
  const how = sheetRow({ name: "Order", vals: [orderVal], attrs: `title="${esc(orderTip)}"` })
    + sheetRow({ name: "Keep a session on one account", vals: [{ html: SWITCH(affinity, "data-affinity", "Keep a session on one account") }], attrs: `title="The prompt cache belongs to one account. A session moves only when its account runs out."` })
    + (prime.length ? sheetRow({ name: "Start new weeks early", vals: [{ html: esc(prime.join(", ")), cls: "fg" }], attrs: `title="Sends a first request after a weekly reset so the new week starts at once."` }) : "");
  const sheet = sheetSection("rt|how", "How new sessions pick an account", how) + orderExplained(R, mode, curInfo);

  const html = page({ title: "Routing", main, sheet, cls: "rtpage" });

  return {
    html,
    mount(root) {
      bindPage(root);
      bindLaneSwitch(root);
      const pick = root.querySelector("[data-strategy]");
      if (pick) pick.onclick = (e) => menu(e.currentTarget, strategies.map((id) => ({
        a: (STRATEGIES[id] || { a: id }).a, b: (STRATEGIES[id] || {}).b, on: id === cur,
        run: () => { if (id !== cur) write(() => api("/config/routing/strategy", { method: "PUT", body: JSON.stringify(id) }), "Order set to " + (STRATEGIES[id] || { a: id }).a); },
      })), { width: 320 });
      root.querySelector("[data-affinity]").onclick = () => write(() => api("/config/routing/session-affinity", { method: "PUT", body: JSON.stringify(!affinity) }), affinity ? "Sessions can now move between accounts" : "Sessions now stay on one account");
    },
  };
}

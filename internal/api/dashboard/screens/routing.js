// Routing: how new sessions pick an account, the queue right now, and the
// scorer's ranking and shadow comparison when it is on.
import {
  S, esc, icon, logo, email, pill, warnState, queue, status, limits, plan, planDaysAway,
  resetLong, clock, names, table, menu, api, write, providerTitle, accounts, lane,
} from "../core.js";
import { stateCell, leftCell, resetsAtCell, laneCount, laneSwitch, bindLaneSwitch } from "./acctrow.js";

export const STRATEGIES = {
  "soonest-reset": { a: "Soonest reset first", b: "Uses up the allowance that renews first, so less of it goes to waste." },
  "fill-first": { a: "Fill first", b: "Keeps using one account until it runs out, then moves to the next." },
  "round-robin": { a: "Round robin", b: "Takes turns between accounts for each new session." },
  "weighted-round-robin": { a: "Weighted round robin", b: "Takes turns, giving accounts with a higher weight more sessions." },
};

// The status column says why an account is where it is in the queue. An
// account that takes sessions has the scorer's reason, if any; one that does
// not has the same state line as every other screen.
function statusCell(a, isNext, why) {
  if (isNext) return pill("Next");
  const st = status(a);
  if (st.kind === "ready") return st.standby ? `<span class="muted">Reserve, used once the others run out</span>` : why ? `<span class="muted">${esc(why)}</span>` : "";
  if (st.kind === "usedup" && st.code === "used_up") {
    const p = plan(a);
    const reset = st.until || limits(a).week?.reset;
    if (p.ends && reset && planDaysAway(p.ends) <= Math.ceil((reset - Date.now()) / 864e5)) return warnState("Used up, plan ends before reset");
  }
  return stateCell(a);
}

function queueRows(provider, hasFable) {
  const q = queue(provider);
  const list = [...q.order, ...q.rest];
  if (!list.length) return [];
  const rows = [{
    group: true,
    html: `<div class="c" style="width:40px;flex:0 0 40px"></div><div class="c ic" style="width:16px;flex:0 0 16px">${logo(provider)}</div><div class="c g"><span class="ui strong">${providerTitle(provider)}</span>${laneCount(provider)}</div><div class="c">${laneSwitch(provider)}</div>`,
  }];
  list.forEach((a) => {
    const rank = q.order.indexOf(a);
    const lim = limits(a);
    rows.push({
      href: "#/accounts/" + encodeURIComponent(a.id),
      cells: [
        rank >= 0 ? `<span class="muted">${rank + 1}</span>` : "",
        "",
        email(a.email),
        resetsAtCell(a, lim.week, true),
        ...(hasFable ? [leftCell(a, lim.fable)] : []),
        leftCell(a, lim.week),
        statusCell(a, q.next && a.id === q.next.id, q.why[a.id]),
      ],
    });
  });
  return rows;
}

function candidateWhy(c) {
  const problems = (c.problems || []).map((p) => `<span class="warn">${esc(p.charAt(0).toUpperCase() + p.slice(1))}.</span> `).join("");
  return `<span>${problems}${esc(c.summary || "")}</span>`;
}

// Why an account takes no new session, in the words its row uses on every
// other screen. The scorer's own line is kept only when the state has none.
export function skippedWhy(c, laneKey) {
  const a = accounts().find((x) => x.id === c.auth_id);
  if (!a) return candidateWhy(c);
  const st = status(a, laneKey);
  if (st.kind === "ready") return `<span>${esc(st.standby ? "Reserve: used when every rotation account is out" : c.summary || "")}</span>`;
  const back = st.until && !/ until /.test(st.text) ? ", back " + resetLong(st.until) : "";
  const detail = st.detail && st.detail !== st.text ? " (" + st.detail + ")" : "";
  return `<span>${esc(st.text + back + detail)}</span>`;
}

// The scorer: how it would place a new session now, and how its shadow
// picks compared with the live router's.
function scorer() {
  const R = S.data?.router || {};
  if (!R.mode || R.mode === "off") return "";
  const nm = names();
  const shadow = R.shadow || {};
  const choices = shadow.choices || 0, agreed = shadow.agreed || 0;
  let lead = R.mode === "shadow"
    ? (choices
      ? `Runs next to the live router without changing anything. In the last 24 hours it agreed with the live pick on <b class="strong">${agreed} of ${choices}</b> new sessions.`
      : "Runs next to the live router without changing anything. No choices recorded in the last 24 hours: a choice needs two ready accounts.")
    : "Places new sessions. The queue above follows this ranking.";
  // The headroom line is kept on the 5-hour window, so it says nothing once
  // no account has one.
  const headroom = accounts().some((a) => limits(a).short) ? Object.entries(R.headroom || {}) : [];
  if (headroom.length) lead += ` Keeps ${headroom.map(([a, line]) => `${esc(a)} below <b class="strong">${Math.round(line * 100)}%</b> of its 5-hour window`).join(", ")} while another account has room.`;

  const cols = [{ label: "#", w: 40 }, { label: "", w: 16, cls: "ic" }, { label: "Account", w: 280 }, { label: "Why", cls: "why" }];
  let html = `<div class="sec">
    <div class="sech tall"><div class="t"><b>${R.mode === "shadow" ? "Scorer, shadow test" : "Scorer"}</b></div></div>
    <div class="ui muted" style="padding:0 24px 16px;max-width:820px">${lead}</div>`;
  // One ranking per provider: the one for the kind of work the queue shows.
  for (const r of (R.rankings || []).filter((x) => !x.lane || x.lane === lane(x.provider).key)) {
    const ranked = (r.candidates || []).filter((c) => !c.excluded);
    const excluded = (r.candidates || []).filter((c) => c.excluded);
    const rows = [...ranked, ...excluded].map((c) => ({
      cells: [
        c.excluded ? `<span class="muted">–</span>` : `<span class="muted">${ranked.indexOf(c) + 1}</span>`,
        logo(r.provider),
        `<span class="${c.excluded ? "muted" : ""} clamp">${esc(nm[c.auth_id] || c.account || c.auth_id)}</span>`,
        c.excluded ? skippedWhy(c, r.lane || lane(r.provider).key) : candidateWhy(c),
      ],
      cls: c.excluded ? "dim" : "",
    }));
    html += `<div class="subhead">If a new ${esc(providerTitle(r.provider))} session started now${r.model ? ` <span class="mono">${esc(r.model)}</span>` : ""}</div>${table(cols, rows)}`;
  }
  const disagreed = shadow.disagreed || [];
  if (R.mode === "shadow" && disagreed.length) {
    const dcols = [{ label: "When", w: 64 }, { label: "Model", w: 180 }, { label: "Live picked", w: 220 }, { label: "Scorer picks", w: 220 }, { label: "Why", cls: "why" }];
    const rows = disagreed.map((d) => {
      const top = (d.ranking || []).find((c) => c.auth_id === d.shadow) || {};
      return { cells: [clock(d.at), `<span class="mono clamp">${esc(d.model || "")}</span>`, `<span class="clamp">${esc(nm[d.live] || d.live)}</span>`, `<span class="clamp">${esc(nm[d.shadow] || d.shadow)}</span>`, candidateWhy(top)] };
    });
    html += `<div class="subhead">Where it would have picked differently</div>${table(dcols, rows)}`;
  }
  return html + `</div>`;
}

export function view() {
  const routing = S.data?.routing || {};
  const strategies = routing.strategies || Object.keys(STRATEGIES);
  const cur = routing.strategy || "round-robin";
  const curInfo = STRATEGIES[cur] || { a: cur, b: "" };
  const affinity = !!routing.session_affinity;
  const prime = (routing.prime_after_reset || []).map(providerTitle);
  // With the scorer live the strategy no longer places sessions, so the page
  // shows the scorer as the order. In shadow the strategy still places them.
  const mode = S.data?.router?.mode || "off";
  const live = mode === "live";
  const order = live
    ? `<div class="setrow"><div class="k"><b>Order</b><span>The scorer sends new sessions where allowance would otherwise go unused, and away from busy accounts.</span></div><div class="v">Scorer</div></div>`
    : `<div class="setrow"><div class="k"><b>Order</b><span>${esc(curInfo.b)}</span></div><div class="v"><button class="btn outline" data-strategy>${esc(curInfo.a)}${icon("chevronUpDown", 14)}</button></div></div>`;
  const queueNote = live ? "Scorer ranking" : mode === "shadow" ? "Live order, " + curInfo.a.toLowerCase() : "";

  const hasFable = accounts().some((a) => limits(a).fable);
  const cols = [{ label: "#", w: 40 }, { label: "", w: 16, cls: "ic" }, { label: "Account" }, { label: "Week resets", w: 160 }, ...(hasFable ? [{ label: "Fable left", w: 120 }] : []), { label: "Week left", w: 120 }, { label: "Status", w: 280 }];
  const rows = [...queueRows("claude", hasFable), ...queueRows("codex", hasFable)];

  const html = `
    <div class="bar titled"><span class="title">Routing</span></div>
    <div class="body">
      <div class="setgrp">
        <h3>How new sessions pick an account</h3>
        ${order}
        <div class="setrow"><div class="k"><b>Keep a session on one account</b><span>The prompt cache belongs to one account. A session moves only when its account runs out.</span></div><div class="v"><button class="toggle ${affinity ? "on" : ""}" data-affinity role="switch" aria-checked="${affinity}" aria-label="Keep a session on one account"></button></div></div>
        ${prime.length ? `<div class="setrow"><div class="k"><b>Start new weeks early</b><span>Sends a first request after a weekly reset so the new week starts at once.</span></div><div class="v">${esc(prime.join(", "))}</div></div>` : ""}
      </div>
      <div class="sec ${mode !== "off" ? "" : "last"}">
        <div class="sech tall"><div class="t"><b>Queue right now</b>${queueNote ? `<span class="muted">${esc(queueNote)}</span>` : ""}</div></div>
        ${table(cols, rows, { empty: "No accounts signed in." })}
      </div>
      ${scorer()}
    </div>`;

  return {
    html,
    mount(root) {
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

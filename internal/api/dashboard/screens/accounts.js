// Accounts: every signed-in account as one banded list, grouped by provider
// in the order new sessions take them, with each one's allowance, resets,
// renewal and mode. Beside it: what needs someone, the next bills and a count
// by state. #/accounts/add opens the Add account drawer over it.
import {
  S, esc, icon, logo, email, pill, warnState, warnIcon, askKey, accounts, state, plan, planDay, day, lanes, lane, setLane,
  modeMenu, planMenu, MODES, api, setMode, toast, fetchData, accountScope, menu,
} from "../core.js";
import { region, kept } from "../paint.js";
import { readAt } from "./common.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { accountBands, nowWords, sessionsOn } from "./acctbands.js";
import { needsYou } from "./overview.js";
import { who } from "./allowance.js";
import { page, bindPage, sheetSection, sheetRow, statusIcon, accountIconKind, liveRead } from "./kit.js";

const rerender = () => window.dispatchEvent(new Event("dash:render"));

// The badge beside an account's name where a screen lists accounts without
// the full row: the way back in when it cannot be used, else Next.
export function accountBadge(a, next) {
  const s = state(a);
  if (s.code === "sign_in" || s.code === "refused" || s.code === "error") {
    if (s.code !== "refused" && a.can_reauthenticate) {
      return `<button class="btn outline" data-reauth="${esc(a.id)}" title="${esc(s.detail || s.text)}" aria-label="Sign in again as ${esc(a.email)}">${warnIcon(14)}Sign in again</button>`;
    }
    return warnState(s.text);
  }
  if (next.has(a.id)) return pill("Next");
  return "";
}

export function planCell(a) {
  const p = plan(a);
  if (p.ended) return `<span class="muted" title="${state(a).code === "no_plan" ? "The provider reports this subscription as cancelled" : "Cancelled at the provider, and still inside the time already paid for"}">Cancelled</span>`;
  if (p.ends) return warnState("Ends " + planDay(p.ends), "sm");
  if (p.renews) return esc(planDay(p.renews));
  return `<span class="muted">–</span>`;
}

// Whether the account can be signed in again from here.
export const canSignInAgain = (a) => !!a.can_reauthenticate && ["sign_in", "error"].includes(state(a).code);

// Opens the drawer on a sign-in as this account again.
export function signInAgain(a) {
  location.hash = "#/accounts/add";
  startSignIn(a);
}

// The more menu of an account: sign in again where it can, then the plan dates.
export function moreMenu(anchor, a, extra = []) {
  planMenu(anchor, a, [...extra, ...(canSignInAgain(a) ? [{ a: "Sign in again", b: "Opens the provider's sign-in for this account", run: () => signInAgain(a) }] : [])]);
}

// ---------- the sheet ----------

// The accounts by what they are doing now, in the words their rows use, in
// the order: working, out of one kind of work or held, needing someone, off.
// [{text, kind, n}], kind being the status icon of the group's accounts.
const WORKING = { "In use": 0, Ready: 1, Reserve: 2 };
const KIND_RANK = { running: 3, ready: 3, paused: 3, alert: 4, cancelled: 5 };
const rankOf = (g) => WORKING[g.text] ?? KIND_RANK[g.kind] ?? 3;
export function stateCounts(accts) {
  const by = new Map();
  for (const a of accts) {
    const s = state(a);
    const text = nowWords(a, s);
    const kind = accountIconKind(a, sessionsOn(a) > 0 && s.usable);
    const g = by.get(text) || { text, kind, n: 0 };
    g.n++;
    if (kind === "running") g.kind = kind;
    by.set(text, g);
  }
  return [...by.values()].sort((x, y) => rankOf(x) - rankOf(y) || y.n - x.n || x.text.localeCompare(y.text));
}

// When each plan bills next, soonest first, cancelled last. As on Allowance.
export function nextBills(accts) {
  return accts.map((a) => {
    const p = plan(a), ended = p.ended || state(a).code === "no_plan";
    const t = p.nextBill || Date.parse(p.renews || "") || 0;
    return { a, p, ended, t };
  }).filter((b) => b.ended || b.t || b.p.ends).sort((x, y) => (x.ended ? 1 : 0) - (y.ended ? 1 : 0) || (x.t || Infinity) - (y.t || Infinity));
}
const billText = (b) => (b.ended ? "Cancelled" : b.p.ends ? "Ends " + planDay(b.p.ends) : b.p.nextBill ? day(b.p.nextBill).split(" ").slice(0, 3).join(" ") : planDay(b.p.renews));

// Dismissing a Needs you line, as Overview does: the same stored list.
const DISMISS_KEY = "cliproxy-dashboard-dismissed";
function dismiss(key) {
  const d = S.ui.dismissed || new Set();
  d.add(key);
  S.ui.dismissed = d;
  try { localStorage.setItem(DISMISS_KEY, JSON.stringify([...d].slice(-50))); } catch (e) { /* private mode */ }
}

function sheetHtml(sc) {
  const needs = needsYou(sc.shown);
  const needsHtml = needs.length
    ? needs.map((n) => sheetRow({ icon: statusIcon("alert"), name: esc(n.text), vals: [{ html: `<a class="kbtn" href="${esc(n.href)}">${esc(n.act)}</a>` }, { html: `<button class="kx" data-dismiss="${esc(n.key)}" aria-label="Dismiss" title="Dismiss">${X}</button>` }] })).join("")
    : `<div class="shempty">Nothing needs you</div>`;
  const bills = nextBills(sc.shown);
  const billsHtml = bills.length
    ? bills.map((b) => sheetRow({ name: who(b.a, sc.shown), href: "#/accounts/" + encodeURIComponent(b.a.id), cls: b.ended ? "dimrow" : "", vals: [{ html: esc(billText(b)), cls: !b.ended && b.p.ends ? "amber" : "" }] })).join("")
    : `<div class="shempty">No billing dates known</div>`;
  const counts = stateCounts(sc.shown);
  const countHtml = counts.length
    ? counts.map((c) => sheetRow({ icon: statusIcon(c.kind), name: esc(c.text), cls: c.kind === "alert" ? "amber" : "", vals: [{ html: String(c.n), cls: "fg" }] })).join("")
    : `<div class="shempty">No accounts picked</div>`;
  return sheetSection("ac|needs", "Needs you", needsHtml, { count: needs.length || "" })
    + sheetSection("ac|bills", "Next bill", billsHtml)
    + sheetSection("ac|states", "By state", countHtml, { count: sc.shown.length || "" });
}

// ---------- the list ----------

const ORDERS = [["", "New session order"], ["left", "Most left first"], ["name", "Name"]];

// The accounts the list shows: the picked ones, narrowed by the search and
// the filter.
export function listed(shown, { query = "", prov = "all", hideOff = false } = {}) {
  const q = query.trim().toLowerCase();
  return shown.filter((a) => (!q || String(a.email).toLowerCase().includes(q))
    && (prov === "all" || a.provider === prov)
    && (!hideOff || !["off", "no_plan"].includes(state(a).code)));
}

function tabRow(searching, filtered, order) {
  // The kind of Claude work the order, Next, counts and Now show.
  const ls = lanes("claude");
  const on = lane("claude").key;
  const tabs = ls.length > 1
    ? ls.map((l) => `<button class="tab ${l.key === on ? "on" : ""}" data-ac-lane="${esc(l.key)}" aria-pressed="${l.key === on}" title="Order, next account and what each account is doing, for ${esc(l.title)}">${esc(l.title)}</button>`).join("")
    : "";
  return `<div class="tabrow"><div class="tabs">${tabs}</div>
    <div class="tools">${searching ? `<input class="input" data-ac-q data-focus-key="ac-q" placeholder="Search accounts" value="${esc(S.ui.acQuery || "")}" aria-label="Search accounts">` : ""}
      <button class="iconbtn ${searching ? "on" : ""}" data-ac-search aria-label="Search" title="Search">${icon("search")}</button>
      <button class="iconbtn ${filtered ? "on" : ""}" data-ac-filter aria-label="Filter" title="Filter">${FILTER}</button>
      <button class="iconbtn ${order ? "on" : ""}" data-ac-display aria-label="Display" title="Display">${icon("adjust")}</button></div></div>`;
}

export function view(ctx) {
  const sc = accountScope();
  const all = accounts();
  const filt = { query: S.ui.acQuery || "", prov: S.ui.acProv || "all", hideOff: !!S.ui.acHideOff };
  const list = listed(sc.shown, filt);
  const order = ORDERS.some(([id]) => id === S.ui.acOrder) ? S.ui.acOrder : "";
  const bands = accountBands(new Set(list.map((a) => a.id)), { id: "ac", variant: "accounts", order });
  const searching = S.ui.acSearch || !!filt.query;
  const filtered = filt.prov !== "all" || filt.hideOff;
  const foot = list.length < sc.shown.length ? `<div class="lfoot"><span>${list.length} of ${sc.shown.length} shown</span></div>` : "";
  const empty = !all.length ? `<div class="bempty">No accounts signed in yet.</div>` : "";
  const main = `<section class="listsec">${tabRow(searching, filtered, order)}${region("ac|list", kept("ac|list", () => `<div class="ac-wrap">${empty || bands.html}</div>${foot}`), "div", `style="display:contents"`)}</section>`;
  const html = page({
    title: "Accounts",
    end: `${region("ac|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`)}<a class="iconbtn ac-add" href="#/accounts/add" aria-label="Add account" title="Add account">${icon("plus", 16, "currentColor")}</a>${accountPicker()}`,
    main, sheet: sheetHtml(sc),
  }) + (ctx.add ? drawer() : "");
  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      bindPage(root);
      bands.mount(root);
      const on = (sel, f) => root.querySelectorAll(sel).forEach((el) => { el.onclick = (e) => f(el, e); });
      on("[data-reauth]", (b) => {
        const target = all.find((a) => a.id === b.dataset.reauth);
        b.disabled = true;
        signInAgain(target);
      });
      on("[data-mode]", (b) => modeMenu(b, all.find((a) => a.id === b.dataset.mode)));
      on("[data-more]", (b) => {
        const a = all.find((x) => x.id === b.dataset.more);
        moreMenu(b, a, [{ a: "Open details", run: () => { location.hash = "#/accounts/" + encodeURIComponent(a.id); } }]);
      });
      on("[data-ac-lane]", (b) => { setLane("claude", b.dataset.acLane); rerender(); });
      on("[data-ac-search]", () => { S.ui.acSearch = !searching; if (!S.ui.acSearch) S.ui.acQuery = ""; rerender(); });
      on("[data-ac-filter]", (el) => menu(el, [
        ...[["all", "Every provider"], ["claude", "Claude only"], ["codex", "Codex only"]].map(([id, a]) => ({ a, on: filt.prov === id, run: () => { S.ui.acProv = id; rerender(); } })),
        "sep",
        { a: "Hide accounts that are off", b: "Off, or with a cancelled plan", on: filt.hideOff, run: () => { S.ui.acHideOff = !filt.hideOff; rerender(); } },
      ], { width: 240 }));
      on("[data-ac-display]", (el) => menu(el, ORDERS.map(([id, a]) => ({ a: "Order: " + a.charAt(0).toLowerCase() + a.slice(1), on: order === id, run: () => { S.ui.acOrder = id; rerender(); } })), { width: 240 }));
      on("[data-dismiss]", (b, e) => { e.preventDefault(); dismiss(b.dataset.dismiss); rerender(); });
      const q = root.querySelector("[data-ac-q]");
      if (q) {
        q.oninput = () => { S.ui.acQuery = q.value; rerender(); };
        q.onkeydown = (e) => { if (e.key === "Escape") { S.ui.acQuery = ""; S.ui.acSearch = false; rerender(); } };
        if (S.ui.acSearch && !S.ui.acQuery) q.focus();
      }
      if (ctx.add) mountDrawer(root);
    },
  };
}

const X = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true"><path d="M3.75 3.75l6.5 6.5M10.25 3.75l-6.5 6.5"/></svg>`;
const FILTER = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" aria-hidden="true"><path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3"/></svg>`;

// ---------- Add account ----------

const PROVIDERS = [{ id: "claude", label: "Claude" }, { id: "codex", label: "Codex" }];

function drawer() {
  const target = S.ui.reauthTarget;
  const prov = target?.provider || S.ui.addProv || "claude";
  const mode = S.ui.addMode || "rotation";
  const st = S.ui.addState || null;
  const host = S.data?.server?.host || "the proxy";
  const title = target ? "Sign in again" : "Add account";
  const busy = st?.phase === "starting" || st?.phase === "waiting";
  let body;
  if (st?.phase === "waiting") {
    const privacy = st.prov === "codex" ? "https://chatgpt.com/#settings/DataControls" : "https://claude.ai/settings/data-privacy-controls";
    body = `<div class="note"><b>Finish signing in in the new tab.</b><span>${target ? `Choose ${esc(target.email)} and its original workspace.` : "Sign in as the account you want to add and click Authorize."} On a Mac with the sign-in helper, the tab comes back to the dashboard by itself, and this page updates when the account is saved.</span><span>Then switch off model training on its <a class="strong" href="${privacy}" target="_blank" rel="noopener">privacy page</a>.</span></div>
      ${st.link ? `<a class="btn outline" href="${esc(st.link)}" target="_blank" rel="noopener">Open sign-in page</a>` : ""}
      <div><label class="k">If the tab shows an error page after Authorize instead, copy its address and paste it here</label>
      <div class="row gap8"><input class="input grow" data-paste value="${esc(S.ui.addPaste || "")}" placeholder="http://localhost:.../callback?code=..."><button class="btn outline" data-submit>Send</button></div></div>`;
  } else if (st?.phase === "starting") {
    body = `<div class="muted">Opening sign-in...</div>`;
  } else if (st?.phase === "error") {
    body = `<div class="note"><b class="warn">${esc(st.title || "Sign-in did not finish.")}</b><span>${esc(st.msg)}</span></div>`;
  } else {
    body = `<div class="muted">Sign in from home with no VPN on, as with cliproxy-login. The sign-in opens in a new tab.</div>`;
  }
  return `<div class="scrim" data-close></div>
  <div class="drawer ac-drawer" role="dialog" aria-label="${title}">
    <div class="dh"><span>${title}</span><button class="iconbtn" data-close aria-label="Close">${icon("close")}</button></div>
    <div class="db">
      ${target ? `<div><label class="k">Account</label>${email(target.email)}</div>` : `<div><label class="k">Provider</label><div class="provseg">${PROVIDERS.map((p) => `<button class="${p.id === prov ? "on" : ""}" data-prov-pick="${p.id}" ${busy ? "disabled" : ""}>${logo(p.id)}${p.label}</button>`).join("")}</div></div>
      <div><label class="k">Mode</label><div class="radios">${MODES.map((m) => `<button class="${m.id === mode ? "on" : ""}" data-mode-pick="${m.id}"><span class="dot"></span><span class="tx"><div class="a">${m.a}</div><div class="b">${m.b}</div></span></button>`).join("")}</div></div>`}
      ${body}
    </div>
    <div class="df"><button class="btn" data-close>Cancel</button><button class="btn primary" data-start ${busy ? "disabled" : ""}>Sign in on ${esc(host)}${icon("external", 14)}</button></div>
  </div>`;
}

let poll = null;
let flow = 0; // bumped on every start and stop, so replies for an older flow are dropped

function cancelPending(state) {
  if (state && S.key) api(`/oauth/session?state=${encodeURIComponent(state)}`, { method: "DELETE" }).catch((e) => toast(e.message, true));
}

function stopFlow() {
  flow++;
  cancelPending(S.ui.addState?.state);
  if (poll) clearTimeout(poll);
  poll = null;
  S.ui.addState = null;
  S.ui.addPaste = "";
}

// Leaving the drawer by any route (Back, a nav link, Close) ends the flow,
// including a sign-in link request that has not answered yet.
window.addEventListener("hashchange", () => {
  if (location.hash !== "#/accounts/add") { stopFlow(); S.ui.reauthTarget = null; }
});

function fail(id, msg, title) {
  if (id !== flow) return;
  if (poll) clearTimeout(poll);
  poll = null;
  S.ui.addState = { phase: "error", msg, title };
  window.dispatchEvent(new Event("dash:render"));
}

function mountDrawer(root) {
  const rerender = () => window.dispatchEvent(new Event("dash:render"));
  const close = () => { stopFlow(); location.hash = "#/accounts"; };
  root.querySelectorAll("[data-close]").forEach((b) => { b.onclick = close; });
  root.querySelectorAll("[data-prov-pick]").forEach((b) => { b.onclick = () => { S.ui.addProv = b.dataset.provPick; rerender(); }; });
  root.querySelectorAll("[data-mode-pick]").forEach((b) => { b.onclick = () => { S.ui.addMode = b.dataset.modePick; rerender(); }; });
  root.querySelector("[data-start]").onclick = () => startSignIn(S.ui.reauthTarget);
  const paste = root.querySelector("[data-paste]");
  if (paste) paste.oninput = () => { S.ui.addPaste = paste.value; };
  const submit = root.querySelector("[data-submit]");
  if (submit) {
    submit.onclick = async () => {
      const v = root.querySelector("[data-paste]").value.trim();
      if (!v || !S.ui.addState?.state) return;
      try {
        await api("/oauth/callback", { method: "POST", body: JSON.stringify({ redirect_url: v, state: S.ui.addState.state }) });
        toast("Sent. Waiting for the proxy to finish.");
      } catch (e) { toast(e.message, true); }
    };
  }
}

async function startSignIn(target = null) {
  const prov = target?.provider || S.ui.addProv || "claude";
  stopFlow();
  S.ui.reauthTarget = target;
  S.ui.addState = { phase: "starting" };
  const id = flow;
  let win;
  try {
    if (!S.key && !(await askKey())) return fail(id, "Sign-in was cancelled.");
    if (id !== flow) return;
    win = window.open("", "_blank");
    const before = accounts().map((a) => a.id);
    const query = new URLSearchParams({ provider: prov, is_webui: "true" });
    if (target) query.set("reauth_id", target.id);
    window.dispatchEvent(new Event("dash:render"));
    const res = await api(`/oauth/auth-url?${query}`);
    if (id !== flow) { cancelPending(res?.state); if (win) win.close(); return; }
    if (!res?.url || !res?.state) throw new Error("The proxy did not return a sign-in link.");
    if (win) { win.opener = null; win.location = res.url; }
    S.ui.addState = { phase: "waiting", state: res.state, prov, before, target, link: win ? "" : res.url };
    window.dispatchEvent(new Event("dash:render"));
    watch(id);
  } catch (e) {
    if (win) win.close();
    fail(id, e.cancelled ? "Sign-in was cancelled." : e.message);
  }
}

// One status check at a time, two seconds apart, until the flow ends.
function watch(id) {
  const tick = async () => {
    poll = null;
    const st = S.ui.addState;
    if (id !== flow || st?.phase !== "waiting") return;
    let r;
    try {
      r = await api(`/oauth/status?state=${encodeURIComponent(st.state)}`);
    } catch (e) {
      if (e.auth || e.cancelled) return fail(id, "This page stopped checking because it has no valid management key. Start again to enter it.");
      if (id === flow) poll = setTimeout(tick, 2000); // a network blip should not end the flow
      return;
    }
    if (id !== flow) return;
    if (r?.status === "ok") return finish(st, id);
    if (r?.status === "error") return fail(id, r.error || "The sign-in failed.");
    poll = setTimeout(tick, 2000);
  };
  poll = setTimeout(tick, 2000);
}

async function finish(st, id) {
  const mode = S.ui.addMode || "rotation";
  try {
    await fetchData();
  } catch (e) {
    return fail(id, e.message + ". Close this panel; the account shows up when the page next refreshes.", "Signed in, but this page could not reload.");
  }
  if (id !== flow) return;
  if (st.target) {
    S.ui.addState = null;
    toast(st.target.email + " signed in again");
    location.hash = "#/accounts";
    window.dispatchEvent(new Event("dash:refresh"));
    return;
  }
  const added = accounts().find((a) => a.provider === st.prov && !st.before.includes(a.id));
  if (added && mode !== "rotation") {
    try { await setMode(added, mode); } catch (e) { toast("Signed in, but the mode did not change: " + e.message, true); }
  }
  toast(added ? added.email + " added" : "Signed in");
  // The account is saved either way; only move the page if the drawer is still open.
  if (id === flow) {
    S.ui.addState = null;
    location.hash = added ? "#/accounts/" + encodeURIComponent(added.id) : "#/accounts";
  }
  window.dispatchEvent(new Event("dash:refresh"));
}

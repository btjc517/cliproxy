// Resets: the one-off limit resets each account holds, what each one clears,
// the advice on it, a button that uses it, and the record of past uses. The
// page is one banded list grouped by account; the automatic switch, the
// resets worth using, the ones expiring and past uses sit in the sheet.
import {
  S, esc, menu, closeMenu, api, write, accounts, names, state, limits, left,
  resetLong, clock, isToday,
} from "../core.js";
import { region } from "../paint.js";
import { readAt } from "./common.js";
import { resetGlyph, page, bindPage, bandList, bindBands, sheetSection, sheetRow, statusIcon, providerMark, liveRead, shortName } from "./kit.js";
import { whenShort } from "./acctbands.js";

const router = () => S.data?.router || {};

export const resetMode = () => (router().reset_mode === "auto" ? "auto" : "off");

const grants = (a) => router().accounts?.[a.id]?.resets || [];
const unused = (a) => grants(a).filter((g) => g.left > 0);
// The resets an account holds and has not used, for the screens that list them.
export const unusedResets = unused;

// The resets worth using now, best first, with their accounts.
export function suggestions() {
  const byId = Object.fromEntries(accounts().map((a) => [a.id, a]));
  return (router().reset_suggestions || []).map((s) => ({ ...s, a: byId[s.auth_id] })).filter((s) => s.a);
}

// What a reset clears, biggest first: the week, a model's week, the 5-hour window.
const clearRank = (t) => (t === "week" ? 0 : /week$/.test(t) ? 1 : 2);
const clearsList = (g) => [...(g.clears_titles || [])].sort((x, y) => clearRank(x) - clearRank(y));

// "the week, the Fable week and the 5-hour window"
function clearsSentence(g) {
  const t = clearsList(g).map((x) => "the " + x);
  if (!t.length) return "the limit";
  return t.length === 1 ? t[0] : t.slice(0, -1).join(", ") + " and " + t[t.length - 1];
}
// "Week, Fable week, 5-hour window"
const clearsShort = (g) => { const s = clearsList(g).join(", "); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ""; };
const title = (g) => g.title || "Usage reset";
// A reset's name inside a sentence: "full reset", and "Fable reset" as it is.
const named = (g) => { const t = title(g); return /^Fable/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1); };

// Where the account stands, in a few words: what a reset would change.
function standing(a) {
  const s = state(a);
  if (s.code !== "ready" && s.code !== "reserve") return s.text + (s.until ? ", back " + resetLong(s.until) : "");
  const lim = limits(a);
  const parts = s.lanes.filter((l) => !l.usable).map((l) => l.reason);
  const fableOut = s.lanes.some((l) => !l.usable && l.key === "fable");
  if (lim.fable && !fableOut) parts.push(Math.round(left(lim.fable)) + "% of Fable left");
  if (lim.week) parts.push(Math.round(left(lim.week)) + "% of week left");
  return parts.join(", ") || "No reading yet";
}

// The advice as the small tag, then its reason muted on the same line.
function adviceCell(g) {
  const adv = g.advice || {};
  const reason = esc(adv.reason || "");
  const tag = adv.action === "use" ? `<span class="ktag rt-use">Use now</span>` : `<span class="ktag">${adv.action === "wait" ? "Wait" : "Hold"}</span>`;
  return `<span class="rt-adv" title="${reason}">${tag}<span class="rt-why">${reason}</span></span>`;
}

// Asks before using a reset: it works once and cannot be undone.
function confirmUse(anchor, a, g) {
  const adv = g.advice || {};
  const lead = adv.action === "use" ? "Worth using now" : adv.action === "wait" ? "Better to wait" : "Better to hold";
  const advice = adv.reason ? `<div class="muted"><span class="strong" style="color:var(--fg)">${lead}.</span> ${esc(adv.reason)}</div>` : "";
  const many = g.total > 1 ? ` ${g.left} of ${g.total} left.` : "";
  menu(anchor, [{
    html: `<div class="field" style="gap:10px"><div class="ui strong">Use the ${esc(named(g))} on ${esc(a.email)}?</div>
      <div class="muted">Clears ${esc(clearsSentence(g))} now. It works once and cannot be undone.${many}</div>${advice}
      <div class="row gap8" style="justify-content:flex-end"><button class="btn" data-x>Cancel</button><button class="btn primary" data-ok>Use reset</button></div></div>`,
    mount: (el) => {
      el.querySelector("[data-x]").onclick = () => closeMenu();
      el.querySelector("[data-ok]").onclick = () => {
        closeMenu();
        write(async () => {
          const r = await api("/routing/resets/use", { method: "POST", body: JSON.stringify({ auth_id: a.id, grant_id: g.id }) });
          if (r?.result !== "reset") throw new Error(r?.text || "The provider did not apply the reset");
        }, title(g) + " used on " + a.email);
      };
    },
  }], { width: 340 });
}

// One row per unused reset: what it is and what it clears, the advice, when it
// expires, and the button that opens the confirmation. A reset that ends
// within a week has its date in amber.
const SOON = 7 * 864e5;
const COLS = [{ label: "Advice", w: 340 }, { label: "Expires", w: 80 }, { label: "", w: 76, r: true }];

function resetRow(a, g, i, now) {
  const button = g.usable_now
    ? `<button class="kbtn ${g.advice?.action === "use" ? "rt-use" : ""}" data-reset-use="${i}" aria-label="Use the ${esc(named(g))} on ${esc(a.email)}">Use reset</button>`
    : `<span class="kdim" title="${esc(g.advice?.reason || "")}">Not usable now</span>`;
  const ends = Date.parse(g.ends_at || "") || 0;
  const more = g.total > 1 ? `, ${g.left} of ${g.total} left` : "";
  return {
    icon: `<span class="si">${resetGlyph(14)}</span>`,
    name: `<span class="t" title="${esc(g.label || "")}">${esc(title(g))}</span><span class="rt-sub">${esc(clearsShort(g) + more)}</span>`,
    cells: [
      adviceCell(g),
      ends ? `<span class="${ends - now < SOON ? "amber" : ""}" title="${esc(resetLong(ends))}">${esc(whenShort(ends, now))}</span>` : `<span class="kdim">No expiry</span>`,
      button,
    ],
  };
}

// The account's standing beside its band's name: a link to the account.
// bandList has no slot for it, so it goes in right after the band's fold
// button.
function withStanding(html, notes) {
  for (const [key, extra] of notes) {
    const at = html.indexOf(`data-group="${esc(key)}"`);
    const end = at < 0 ? -1 : html.indexOf("</button>", at);
    if (end < 0) continue;
    html = html.slice(0, end + 9) + extra + html.slice(end + 9);
  }
  return html;
}

// The unused resets of the given accounts as one banded list, a band per
// account. opts.flat: one band for them all, for a page about one account.
// opts.id: the list's name, for its folded groups. Returns {html, count, mount}.
export function resetTable(accts, opts = {}) {
  const now = Date.now();
  const list = [];
  const groups = [];
  const notes = new Map();
  // Accounts with a reset worth using now come first.
  const worth = (a) => (unused(a).some((g) => g.advice?.action === "use") ? 0 : 1);
  for (const a of [...accts].sort((x, y) => worth(x) - worth(y))) {
    const mine = unused(a).sort((x, y) => (y.advice?.action === "use") - (x.advice?.action === "use"));
    if (!mine.length) continue;
    const rows = mine.map((g) => { list.push({ a, g }); return resetRow(a, g, list.length - 1, now); });
    groups.push({ key: a.id, mark: providerMark(a.provider), name: a.email, count: String(mine.length), rows });
    notes.set(a.id, `<a class="rt-stand" href="#/accounts/${encodeURIComponent(a.id)}" title="Open ${esc(a.email)}">${esc(standing(a))}</a>`);
  }
  const id = opts.id || (opts.flat ? "rsone" : "rs");
  const shown = opts.flat && groups.length ? [{ key: "all", mark: `<span class="si">${resetGlyph(14)}</span>`, name: "Resets to use", count: String(list.length), rows: groups.flatMap((g) => g.rows) }] : groups;
  return {
    html: list.length ? withStanding(bandList({ id, cols: COLS, groups: shown }), opts.flat ? new Map() : notes) : "",
    count: list.length,
    mount(root) {
      bindBands(root);
      root.querySelectorAll("[data-reset-use]").forEach((b) => {
        const { a, g } = list[Number(b.dataset.resetUse)];
        b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); confirmUse(b, a, g); };
      });
    },
  };
}

// The accounts with no reset to use, one line each, so every account is
// accounted for.
export function noneLeft(accts) {
  return accts.filter((a) => !unused(a).length).map((a) => {
    const all = grants(a);
    const read = router().accounts?.[a.id]?.resets_observed_at;
    const why = all.length ? `${all.length} used` : read ? "None granted" : state(a).code === "sign_in" ? "Not read: sign in again" : "Not read yet";
    return { a, why };
  });
}

// The record of uses, newest first.
export function resetEvents() {
  return (router().reset_events || []).slice(0, 10);
}

// The unused resets ending within a week, soonest first.
export function expiringSoon(accts, now = Date.now()) {
  return accts.flatMap((a) => unused(a).map((g) => ({ a, g, t: Date.parse(g.ends_at || "") || 0 })))
    .filter((x) => x.t > now && x.t - now < SOON).sort((x, y) => x.t - y.t);
}

// An account's unused resets on any row of the dashboard: the Resets icon as
// a quiet button with a count badge, dim until hovered. Its tooltip names each
// kind it holds. One kind opens the same confirmation as the Resets page; two
// or more open a menu that names them first, so a reset is used from wherever
// the account is shown and never without its name on the button that uses it.
export function resetKinds(a) {
  const mine = unused(a);
  if (!mine.length || state(a).code === "off") return [];
  const kinds = new Map();
  for (const g of mine) {
    const k = kinds.get(title(g)) || { name: title(g), first: g, n: 0, use: false };
    k.n += g.left > 1 ? g.left : 1;
    if (g.advice?.action === "use" && !k.use) { k.use = true; k.first = g; }
    kinds.set(title(g), k);
  }
  return [...kinds.values()];
}
const kindText = (k) => (k.n > 1 ? `${k.n} ${k.name}s` : k.name);
// When the account's soonest unused reset expires, or 0.
export const resetsExpire = (a) => unused(a).reduce((t, g) => { const e = Date.parse(g.ends_at || "") || 0; return e && (!t || e < t) ? e : t; }, 0);

export function resetChips(a) {
  const kinds = resetKinds(a);
  if (!kinds.length) return "";
  const n = kinds.reduce((t, k) => t + k.n, 0);
  const use = kinds.some((k) => k.use);
  const tip = `${kinds.map(kindText).join(", ")}${use ? ". Worth using now" : ""}`;
  return `<button class="rbtn ${use ? "use" : ""}" data-resets="${esc(a.id)}" title="${esc(tip)}" aria-label="${esc(n === 1 ? "1 reset to use" : n + " resets to use")}: ${esc(tip)}">${resetGlyph(14)}<b>${n}</b></button>`;
}

function openReset(anchor, a, g) {
  if (g.usable_now) confirmUse(anchor, a, g);
  else location.hash = "#/resets";
}

export function bindResetChips(root) {
  root.querySelectorAll("[data-resets]").forEach((b) => {
    b.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const a = accounts().find((x) => x.id === b.dataset.resets);
      const kinds = a ? resetKinds(a) : [];
      if (!kinds.length) return;
      if (kinds.length === 1) return openReset(b, a, kinds[0].first);
      menu(b, kinds.map((k) => ({ a: kindText(k), b: `Clears ${clearsSentence(k.first)}${k.use ? ". Worth using now" : ""}`, run: () => openReset(b, a, k.first) })), { width: 280 });
    };
  });
}

// The same chips where a screen draws its rows itself.
export const resetTag = resetChips;

// One line for Overview when a reset is worth using now.
export function suggestionBanner() {
  const list = suggestions();
  if (!list.length) return "";
  const s = list[0];
  const more = list.length > 1 ? ` and ${list.length - 1} more` : "";
  const g = grants(s.a).find((x) => x.id === s.grant?.id) || {};
  return `<a class="banner hint" href="#/resets"><span class="clamp"><b>Worth using now: the ${esc(named(g))} on ${esc(s.a.email)}${more}.</b> ${esc(s.advice?.reason || "")}</span><span class="pill">Open resets</span></a>`;
}

// The Resets page.
export function view() {
  const now = Date.now();
  const accts = accounts();
  const nm = names();
  const tbl = resetTable(accts);
  const auto = resetMode() === "auto";
  const holders = accts.filter((a) => unused(a).length).length;
  const ICON = `<span class="si">${resetGlyph(14)}</span>`;

  const main = region("rs|list", tbl.html || bandList({ id: "rs", cols: COLS, groups: [], empty: "No resets to use right now. New ones show here within 20 minutes of a provider granting them." }), "section", `class="pgsec"`);

  const autoRow = sheetRow({
    name: "Use resets automatically",
    vals: [{ html: `<button class="rt-sw ${auto ? "on" : ""}" data-reset-auto role="switch" aria-checked="${auto}" aria-label="Use resets automatically"></button>` }],
    attrs: `title="Experimental. Uses a reset by itself when the advice is Use now, at most one per provider every 30 minutes."`,
  });

  const sugg = suggestions();
  const suggRows = sugg.map((s, i) => {
    const g = grants(s.a).find((x) => x.id === s.grant?.id) || {};
    const act = g.usable_now ? { html: `<button class="kbtn" data-reset-sugg="${i}" aria-label="Use the ${esc(named(g))} on ${esc(s.a.email)}">Use</button>` } : { html: "Not usable now" };
    return sheetRow({ icon: ICON, name: `${esc(title(g))}<span class="kdim"> on ${esc(shortName(s.a.email))}</span>`, vals: [act], attrs: `title="${esc(s.advice?.reason || "")}"` });
  }).join("") || `<div class="shempty">None needs using now</div>`;

  const soon = expiringSoon(accts, now);
  const soonRows = soon.map(({ a, g, t }) => sheetRow({
    icon: ICON, name: `${esc(title(g))}<span class="kdim"> on ${esc(shortName(a.email))}</span>`,
    vals: [{ html: esc(whenShort(t, now)), cls: "amber" }], attrs: `title="${esc(`${title(g)} on ${a.email}, expires ${resetLong(t)}`)}"`,
  })).join("") || `<div class="shempty">None in the next 7 days</div>`;

  const countLine = `<div class="shempty" title="A reset clears an account's limit before it resets by itself. The providers grant them from time to time, and new ones show here within 20 minutes.">${tbl.count ? `${tbl.count} ${tbl.count === 1 ? "reset" : "resets"} on ${holders} ${holders === 1 ? "account" : "accounts"}, each works once` : "No resets to use right now"}</div>`;

  const events = resetEvents();
  const eventRows = events.map((e) => sheetRow({
    icon: statusIcon(e.result === "reset" ? "ended" : "alert"),
    name: `${esc(shortName(nm[e.auth_id] || e.account || e.auth_id))}<span class="kdim"> ${esc(e.text || e.result)}</span>`,
    vals: [{ html: esc(isToday(e.at) ? clock(e.at) : whenShort(Date.parse(e.at), now)) }],
    attrs: `title="${esc(`${e.label || e.grant_id}. ${e.text || e.result}. By ${e.by === "auto" ? "the system" : "you"}.`)}"`,
  })).join("");

  const none = noneLeft(accts);
  const noneRows = none.map(({ a, why }) => sheetRow({ icon: providerMark(a.provider), name: esc(shortName(a.email)), href: "#/accounts/" + encodeURIComponent(a.id), cls: "dimrow", vals: [{ html: esc(why) }], attrs: `title="${esc(a.email)}"` })).join("");

  const sheet = sheetSection("rs|auto", "Automatic", autoRow)
    + sheetSection("rs|use", "Worth using now", suggRows, { count: sugg.length || "" })
    + sheetSection("rs|soon", "Expiring soon", soonRows, { count: soon.length || "" })
    + sheetSection("rs|count", "Ready to use", countLine)
    + (eventRows ? sheetSection("rs|events", "Recent uses", eventRows) : "")
    + (noneRows ? sheetSection("rs|none", "No reset to use", noneRows, { count: none.length }) : "");

  const html = page({
    title: "Resets",
    end: region("rs|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`),
    main, sheet, cls: "rspage",
  });
  return {
    html,
    mount(root) {
      bindPage(root);
      tbl.mount(root);
      root.querySelectorAll("[data-reset-sugg]").forEach((b) => {
        const s = sugg[Number(b.dataset.resetSugg)];
        const g = s && grants(s.a).find((x) => x.id === s.grant?.id);
        if (g) b.onclick = (e) => { e.preventDefault(); confirmUse(b, s.a, g); };
      });
      root.querySelector("[data-reset-auto]").onclick = () => write(() => api("/config/routing/resets/mode", { method: "PUT", body: JSON.stringify(auto ? "off" : "auto") }), auto ? "Resets are no longer used automatically" : "Resets are now used automatically");
    },
  };
}

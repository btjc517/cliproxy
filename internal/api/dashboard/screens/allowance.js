// Allowance: how much each pool has left and where it heads, every account's
// own allowance under it, and beside them the resets to use, the use per day
// and when each plan bills next.
import { S, esc, accounts, accountScope, state, plan, planDay, day } from "../core.js";
import { region, kept } from "../paint.js";
import { readAt } from "./common.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { accountBands, whenShort } from "./acctbands.js";
import { poolChart, pools, poolLines, pickPool } from "./pool.js";
import { readingAt, pctRate } from "./burn.js";
import { resetChips, bindResetChips, resetKinds, resetsExpire } from "./resets.js";
import { DAY, timeState, claimPlotWidth } from "./timeaxis.js";
import { findView, V } from "./views.js";
import { page, bindPage, sheetSection, sheetRow, statusIcon, accountIconKind, liveRead, spark, shortName, mainPlotWidth } from "./kit.js";
import { sessionsOn } from "./acctbands.js";

const KEY = "alPool";
const loadTime = () => timeState("alLoad", { defaultWindow: (now) => ({ start: now - DAY, end: now }), loads: true });

export function wants() {
  const w = loadTime().window;
  return { usage: w, perf: w, percentiles: false };
}

// "north", or "north on Codex" where the same person has a Claude account too.
export function who(a, accts) {
  const n = shortName(a.email);
  const twin = a.provider === "codex" && accts.some((b) => b.provider === "claude" && shortName(b.email) === n);
  return twin ? `${esc(n)} <span class="kdim">on Codex</span>` : esc(n);
}

// A pool's use on each of the last seven days, as a share of its allowance:
// every drop between two readings counts, a refill does not. The mean over
// the pool's accounts, so it is in the same units as the pool's figure.
export function dailyUse(ls, now, days = 7) {
  const out = new Array(days).fill(0);
  if (!ls.length) return out;
  const from = now - days * DAY;
  for (const l of ls) {
    const step = Math.max(60e3, (Number(l.ser.step_seconds) || 600) * 1000);
    let prev = null;
    for (let t = from; t <= now; t += step) {
      const r = readingAt(l.ser, t);
      if (r != null && prev != null && r < prev) out[Math.min(days - 1, Math.floor((t - from) / DAY))] += prev - r;
      if (r != null) prev = r;
    }
  }
  return out.map((x) => x / ls.length);
}

export function view() {
  const sc = accountScope();
  const now = Date.now();
  claimPlotWidth(mainPlotWidth());
  const picked = sc.shown.find((a) => a.id === S.ui.alAcct) || null;
  const chart = poolChart({ key: KEY, sc, label: "Allowance left", acct: picked?.id || null });
  const accts = accountBands(new Set(sc.ids), { id: "al", variant: "allowance", selected: picked?.id || "" });

  const holders = sc.shown.map((a) => ({ a, kinds: resetKinds(a), ends: resetsExpire(a) })).filter((x) => x.kinds.length)
    .sort((x, y) => (x.ends || Infinity) - (y.ends || Infinity));
  const total = holders.reduce((t, x) => t + x.kinds.reduce((n, k) => n + k.n, 0), 0);
  const resetsHtml = holders.length
    ? holders.map(({ a, ends }) => sheetRow({
      icon: statusIcon(accountIconKind(a, sessionsOn(a) > 0 && state(a).usable)),
      name: who(a, sc.shown),
      vals: [{ html: ends ? `until ${esc(whenShort(ends, now))}` : "no expiry", cls: ends && ends - now < 7 * DAY ? "amber" : "" }, { html: resetChips(a) }],
    })).join("")
    : `<div class="shempty">No resets to use right now</div>`;

  const useHtml = pools(sc.ids).map((p) => {
    const ls = poolLines(p, sc.ids, now);
    const d = dailyUse(ls, now);
    const avg = d.reduce((t, x) => t + x, 0) / d.length;
    return sheetRow({ name: `<span class="muted">${esc(p.title)}</span>`, vals: [{ html: spark(d) }, { html: ls.length ? esc(pctRate(avg)) : "–", cls: "fg", w: 48 }] });
  }).join("") || `<div class="shempty">No accounts picked</div>`;

  const bills = sc.shown.map((a) => {
    const p = plan(a), ended = p.ended || state(a).code === "no_plan";
    const t = p.nextBill || Date.parse(p.renews || "") || 0;
    return { a, p, ended, t };
  }).filter((b) => b.ended || b.t || b.p.ends).sort((x, y) => (x.ended ? 1 : 0) - (y.ended ? 1 : 0) || (x.t || Infinity) - (y.t || Infinity));
  const billText = (b) => (b.ended ? "Cancelled" : b.p.ends ? "Ends " + planDay(b.p.ends) : b.p.nextBill ? day(b.p.nextBill).split(" ").slice(0, 3).join(" ") : planDay(b.p.renews));
  const billsHtml = bills.length
    ? bills.map((b) => sheetRow({ name: who(b.a, sc.shown), href: "#/accounts/" + encodeURIComponent(b.a.id), cls: b.ended ? "dimrow" : "", vals: [{ html: esc(billText(b)), cls: !b.ended && b.p.ends ? "amber" : "" }] })).join("")
    : `<div class="shempty">No billing dates known</div>`;

  const sheet = sheetSection("al|resets", "Resets to use", resetsHtml, { count: total || "" })
    + sheetSection("al|use", "Use per day", useHtml, { note: "last 7 days" })
    + sheetSection("al|bills", "Next bill", billsHtml);

  const main = `${chart.html}${region("al|accts", kept("al|accts", () => accts.html), "section", `class="pgsec"`)}`;
  const html = page({
    title: findView(V.store, "allowance")?.name || "Allowance",
    end: `${region("al|read", liveRead(readAt("Live, read")), "div", `style="display:contents"`)}${accountPicker()}`,
    main, sheet,
  });
  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      bindPage(root);
      chart.mount(root);
      accts.mount(root);
      bindResetChips(root);
      // A row puts its account on the chart beside the pool, and takes it off again.
      root.querySelectorAll("[data-pick-acct]").forEach((r) => {
        r.onclick = (e) => {
          if (e.target.closest("button, a")) return;
          const id = r.dataset.pickAcct;
          S.ui.alAcct = S.ui.alAcct === id ? "" : id;
          const a = accounts().find((x) => x.id === id);
          // Its line belongs to its own provider's pool.
          if (S.ui.alAcct && a && chart.pool && chart.pool.provider !== a.provider) { const p = pools(sc.ids).find((x) => x.provider === a.provider); if (p) pickPool(p); }
          window.dispatchEvent(new Event("dash:render"));
        };
      });
    },
  };
}

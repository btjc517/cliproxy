// One session: the accounts that served it, its tokens by kind and its agent
// threads, with the same details the Sessions page shows for it in the sheet.
import { esc, int, fmt, ms, icon, email, sessions, sessionHref, names, accountById, status, seen, toast } from "../core.js";
import { region } from "../paint.js";
import { page, bindPage, bandList, sheetRow, statusIcon, accountIconKind, meter, providerMark, sessionLabel } from "./kit.js";
import { detail } from "./sessions.js";
import { isRunning } from "./overview.js";

const pct = (part, whole) => (whole > 0 ? (part / whole) * 100 : 0);
const agentId = (id) => String(id).split(":agent:")[1] || String(id);

// Finds a session, or an agent thread inside one (with its parent).
function find(id) {
  const all = sessions();
  const s = all.find((x) => x.id === id);
  if (s) return s;
  for (const p of all) {
    const t = (p.threads || []).find((x) => x.id === id);
    if (t) return { ...t, threads: [], parent: p };
  }
  return null;
}

// The rows of the Tokens list: each kind of token with its share. Exported
// for tests.
export function tokenKinds(s) {
  const kinds = [["Read from cache", s.cache_read_tokens], ["Written to cache", s.cache_write_tokens], ["Input", s.input_tokens], ["Output", s.output_tokens]]
    .map(([label, v]) => ({ label, v: Number(v) || 0 }));
  const total = kinds.reduce((t, k) => t + k.v, 0);
  return { total, kinds: kinds.map((k) => ({ ...k, share: pct(k.v, total) })) };
}

// The Sessions page's details for this session, without its Accounts used
// section, which the main column shows in full.
export function sheetDetail(s, nm, now) {
  const html = detail(s, nm, now);
  const cut = html.indexOf(`<section class="shs"><div class="shl"><b>Accounts used</b>`);
  return cut < 0 ? html : html.slice(0, cut);
}

const crumbs = (s) => {
  const chev = icon("chevronRight", 14);
  const parent = s?.parent ? `<a href="${esc(sessionHref(s.parent))}">${esc(sessionLabel(s.parent))}</a>${chev}` : "";
  const here = !s ? "Not found" : s.parent ? "Thread " + agentId(s.id) : sessionLabel(s);
  return `<span class="vw-crumbs"><a href="#/sessions">Sessions</a>${chev}${parent}<span class="here">${esc(here)}</span></span>`;
};

export function view(ctx) {
  const s = find(ctx.params[0]);
  if (!s) {
    return { html: page({ titleHtml: crumbs(null), main: `<div class="bempty">The proxy keeps the most recent sessions only. This one is no longer in its list.</div>` }) };
  }
  const now = Date.now();
  const nm = names();
  const ids = s.auth_ids || [];
  const byAuth = s.by_auth || {};
  const live = isRunning(s, now);
  const serving = s.serving_auth_id || (ids.length === 1 ? ids[0] : "");

  // ----- accounts used -----
  const switched = ids.length > 1 ? (ids.length === 2 ? "Switched once" : `Switched ${ids.length - 1} times`) : "One account";
  const acctRows = ids.map((aid) => {
    const a = accountById(aid);
    const st = a ? status(a) : null;
    const now2 = aid === serving && live;
    const b = byAuth[aid];
    const warn = st && (st.kind === "blocked" || st.kind === "error") ? `<span class="sub amber">${esc(st.text)}</span>` : "";
    return {
      icon: a ? statusIcon(accountIconKind(a, now2), now2 ? "Serving now" : st?.text || "") : statusIcon("ready"),
      name: `${email(nm[aid] || aid)}${now2 ? `<span class="ktag">Serving now</span>` : ""}${warn}`,
      href: a ? "#/accounts/" + encodeURIComponent(aid) : "",
      cells: [b ? meter(pct(b.requests, s.requests)) : "", b ? `<span class="kfg">${int(b.requests)}</span>` : "", b?.failed ? `<span class="amber">${int(b.failed)}</span>` : ""],
    };
  });
  const accts = bandList({
    id: "ss-accts",
    cols: [{ label: "Share", w: 100 }, { label: "Requests", w: 72, r: true }, { label: "Failed", w: 56, r: true }],
    groups: ids.length ? [{ key: s.provider || "accounts", mark: providerMark(s.provider), name: "Accounts used", count: switched, rows: acctRows }] : [],
    empty: "No account has answered this session yet.",
  });

  // ----- tokens -----
  const tk = tokenKinds(s);
  const toks = bandList({
    id: "ss-tokens",
    cols: [{ label: "Share", w: 100 }, { label: "Tokens", w: 72, r: true }],
    groups: [{ key: "tokens", name: "Tokens", count: `${fmt(tk.total)} in all`, rows: tk.kinds.map((k) => ({ name: `<span class="t">${esc(k.label)}</span>`, cells: [meter(k.share), `<span class="kfg">${esc(fmt(k.v))}</span>`] })) }],
  });

  // ----- threads -----
  const threads = (s.threads || []).slice().sort((a, b) => String(b.last_seen).localeCompare(String(a.last_seen)));
  const thr = threads.length ? bandList({
    id: "ss-threads",
    cols: [{ label: "Requests", w: 72, r: true }, { label: "Failed", w: 56, r: true }, { label: "Last seen", w: 88, r: true }],
    groups: [{ key: "threads", name: "Threads", count: `${threads.length} agent ${threads.length === 1 ? "thread" : "threads"}`, rows: threads.map((t) => {
      const run = isRunning(t, now);
      return {
        icon: statusIcon(run ? "running" : t.failed ? "alert" : "ended", run ? "Running" : t.failed ? "Ended, with failures" : "Ended"),
        name: `<span class="t mono">${esc(agentId(t.id))}</span>`,
        href: sessionHref(t),
        cells: [`<span class="kfg">${int(t.requests)}</span>`, t.failed ? `<span class="amber">${int(t.failed)}</span>` : "", esc(seen(t.last_seen))],
      };
    }) }],
  }) : "";

  const main = region("ss|accts", accts, "section", `class="listsec"`)
    + region("ss|tokens", toks, "section", `class="listsec"`)
    + region("ss|threads", thr, "section", `class="listsec"`);
  const speed = s.ttft_ms_p50 ? `<section class="shs"><div class="shl"><b>Speed</b></div>${sheetRow({ name: `<span class="muted">First token, median</span>`, vals: [{ html: esc(ms(s.ttft_ms_p50)), cls: "fg" }] })}</section>` : "";
  const sheet = region("ss|detail", sheetDetail(s, nm, now) + speed, "div", `class="sedetail"`);
  const end = `${s.machine ? `<span class="pgread vw-machine">${icon("desktop", 14)}${esc(s.machine)}</span>` : ""}<button class="iconbtn vw-ib" data-copy aria-label="Copy session id" title="Copy session id">${icon("copy")}</button>`;
  const html = page({ titleHtml: crumbs(s), end, main, sheet, cls: "vwpage vw-session" });
  return {
    html,
    mount(root) {
      bindPage(root);
      root.querySelector("[data-copy]").onclick = async () => {
        const raw = String(s.id).replace(/^[a-z]+:/, "");
        try { await navigator.clipboard.writeText(raw); toast("Session id copied"); } catch (e) { toast(raw); }
      };
    },
  };
}

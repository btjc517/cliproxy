// Overview: every account's state right now, the forecast, the last 24
// hours and the active sessions.
import { esc, icon, sessions, isToday, accountScope } from "../core.js";
import { readAt, sessionTable, sessionInScope } from "./common.js";
import { timeStrip, stripTime } from "./strip.js";
import { accountPicker, bindAccountPicker } from "./account-picker.js";
import { timeline } from "./timeline.js";
import { region } from "../paint.js";
import { suggestionBanner } from "./resets.js";
import { accountsTable } from "./acctrow.js";

// The windows Overview loads: its strip's.
export function wants() {
  const w = stripTime("ovStrip").window;
  // The strip's first-token figure is a median for its window.
  return { usage: w, perf: w, percentiles: true };
}

export function view() {
  const sc = accountScope();
  const accts = accountsTable(new Set(sc.ids));
  const tl = timeline(sc.shown);
  const strip = timeStrip({ key: "ovStrip", sc });

  const all = sessions().filter((s) => sessionInScope(s, sc));
  const active = all.filter((s) => Date.now() - Date.parse(s.last_seen) < 10 * 60e3);
  const today = all.filter((s) => isToday(s.last_seen)).length;

  const html = `
    <div class="bar titled"><span class="title">Overview</span><div class="end">${region("ov|read", esc(readAt("Live, read")), "span", `class="muted nowrap"`)}${accountPicker()}</div></div>
    <div class="body">
      ${region("ov|resets", suggestionBanner(), "div", `style="display:contents"`)}
      ${region("ov|accounts", accts.html, "div", `class="sec acctsec"`)}
      ${tl.html}
      ${strip.html}
      ${region("ov|sessions", `
        <div class="sech">
          <div class="t"><b>Active sessions</b><span class="muted">Seen in the last 10 minutes</span></div>
          <a class="linkbtn" href="#/sessions">All ${today} today ${icon("chevronRight", 14)}</a>
        </div>
        ${sessionTable(active, { empty: "No sessions in the last 10 minutes." })}`, "div", `class="sec last"`)}
    </div>`;
  return {
    html,
    mount(root) {
      bindAccountPicker(root);
      accts.mount(root);
      tl.mount(root);
      strip.mount(root);
    },
  };
}

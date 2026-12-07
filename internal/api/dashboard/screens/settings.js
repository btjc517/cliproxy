// Settings: connection details, display, and the management key on this
// device. One narrow column of labelled sections, one line per setting: the
// name, its explanation muted beside it, and the value or control at the right.
import { S, esc, icon, theme, setTheme, askKey, setKey, keyHome, toast } from "../core.js";
import { page } from "./kit.js";

// A setting on one line. The explanation is clipped where it does not fit,
// and its full text is the row's tooltip.
const row = (name, note, value) => `<div class="rt-srow" title="${esc(note)}"><span class="rt-sk">${esc(name)}</span><span class="rt-sn">${esc(note)}</span><span class="rt-sv">${value}</span></div>`;
const section = (label, rows) => `<section class="rt-ssec"><div class="rt-slabel">${esc(label)}</div>${rows}</section>`;

const THEMES = [{ id: "light", label: "Light" }, { id: "dark", label: "Dark" }, { id: "system", label: "Follow system" }];

export function view() {
  const server = S.data?.server || {};
  const address = server.address || location.host;
  const tz = S.data?.summary?.timezone || "";
  const city = tz ? tz.split("/").pop().replace(/_/g, " ") : "This device";
  const t = theme();

  const main = `<div class="rt-settings">
    ${section("Connection",
      row("Address", "Point Claude Code and Codex here instead of their own servers.", `<span class="mono">${esc(address)}</span><button class="kx" data-copy aria-label="Copy address" title="Copy address">${icon("copy", 14, "currentColor")}</button>`)
      + row("Host", "Every request leaves from this machine's home connection.", esc(server.host || "Unknown"))
      + row("Reachable from", "Machines outside the tailnet cannot open this page or send requests.", "Your tailnet only")
      + (server.version ? row("Build", "The commit this proxy was built from.", `<span class="mono">${esc(server.version)}</span>`) : ""))}
    ${section("Display",
      row("Theme", "Follow system matches this device, and changes when it does.", `<div class="chips3" role="group" aria-label="Theme">${THEMES.map((x) => `<button class="${x.id === t ? "on" : ""}" data-theme-pick="${x.id}" aria-pressed="${x.id === t}">${esc(x.label)}</button>`).join("")}</div>`)
      + row("Time zone", "Where a day starts for usage, and how reset times are shown. Set on the proxy.", esc(city)))}
    ${section("Management key",
      row("Changes in this browser", `Needed to change routing, account modes and sign-ins. ${keyHome()} Viewing needs no key.`,
        S.key ? `<span class="kdim">Saved in this browser</span><button class="kbtn" data-forget>Forget</button>` : `<button class="kbtn" data-key>${icon("key", 12, "currentColor")}Enter key</button>`))}
  </div>`;

  return {
    html: page({ title: "Settings", main, cls: "rt-setpage" }),
    mount(root) {
      const rerender = () => window.dispatchEvent(new Event("dash:render"));
      root.querySelector("[data-copy]").onclick = async () => {
        try { await navigator.clipboard.writeText(address); toast("Address copied"); } catch (e) { toast(address); }
      };
      root.querySelectorAll("[data-theme-pick]").forEach((b) => { b.onclick = () => { setTheme(b.dataset.themePick); rerender(); }; });
      const k = root.querySelector("[data-key]");
      if (k) k.onclick = async () => { if (await askKey()) toast("Key saved on this device"); rerender(); };
      const f = root.querySelector("[data-forget]");
      if (f) f.onclick = () => { setKey(""); toast("Key removed from this device"); rerender(); };
    },
  };
}

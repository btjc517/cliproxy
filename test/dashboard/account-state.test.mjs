// Every screen answers "what can this account do now" from one place: the
// state the proxy sends. These tests pin that the screens agree with it and
// with each other, using a reading shaped like the live pool on 3 Dec 2026,
// when four screens showed four different counts of working accounts.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = { addEventListener() {}, dispatchEvent() {} };
const { S, state, status, limits, lanes, lane, queue, left } = await import('../../internal/api/dashboard/core.js');
const { accountsTable, stateCell, leftCell } = await import('../../internal/api/dashboard/screens/acctrow.js');
const { model, available, holdText } = await import('../../internal/api/dashboard/screens/timeline.js');
const { availability, allowanceLines, leftAt, buildPanel, panelContext, countsText } = await import('../../internal/api/dashboard/screens/panels.js');
const { tableHtml } = await import('../../internal/api/dashboard/screens/telemetry.js');
const { accountScope } = await import('../../internal/api/dashboard/core.js');

const HOUR = 3600e3, DAY = 24 * HOUR;
const now = Date.now();
const iso = (t) => new Date(t).toISOString();
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

const meter = (name, role, used, extra = {}) => ({ name, role, title: role === 'fable' ? 'Fable week' : role === 'short' ? '5-hour window' : 'week',
  utilization: used, reset_at: iso(now + 3 * DAY), window_seconds: role === 'short' ? 18000 : 604800, long: role !== 'short', observed_at: iso(now - 60e3), ...extra });
const series = (role, used, lastAt = now) => ({ name: role === 'fable' ? '7d_oi' : '7d', role, long: true, start: iso(now - 4 * HOUR), step_seconds: 1800,
  window_seconds: 604800, used: Array(9).fill(Math.round(used * 1000)), utilization: used, reset_at: iso(now + 3 * DAY), first_at: iso(now - 4 * HOUR),
  last_at: iso(lastAt), burned: 0, burned_since: iso(now - DAY), burn_per_hour: 0 });
const laneOf = (key, usable, leftShare, extra = {}) => ({ key, title: key === 'fable' ? 'Fable' : key === 'other' ? 'Other models' : '', usable, left: leftShare, meter: key === 'fable' ? '7d_oi' : '7d', reset_at: iso(now + 3 * DAY), ...extra });

// Five Claude accounts and one Codex account, as the proxy would report them.
function pool() {
  const fableBack = iso(now + 3 * DAY);
  const accounts = {
    ready: { state: { code: 'ready', text: 'Ready', usable: true, lanes: [laneOf('fable', true, 0.44), laneOf('other', true, 0.54)] },
      meters: [meter('7d', 'week', 0.46), meter('7d_oi', 'fable', 0.56)], active_sessions: 7 },
    fableout: { state: { code: 'ready', text: 'Ready', usable: true, lanes: [laneOf('fable', false, 0, { reason: 'Fable week used up', until: fableBack }), laneOf('other', true, 0.31)] },
      meters: [meter('7d', 'week', 0.69), meter('7d_oi', 'fable', 1)], active_sessions: 6,
      resets: [{ id: 'f', title: 'Fable reset', left: 1, total: 1, usable_now: true, clears_titles: ['Fable week'], advice: { action: 'hold', reason: 'Another account has Fable left' } },
        { id: 'w', title: 'Full reset', left: 1, total: 1, usable_now: true, clears_titles: ['week', 'Fable week'], advice: { action: 'hold', reason: 'Another account has Fable left' } }] },
    weekout: { state: { code: 'used_up', text: 'Week used up', usable: false, until: fableBack, lanes: [laneOf('fable', false, 0, { reason: 'Week used up', until: fableBack }), laneOf('other', false, 0, { reason: 'Week used up', until: fableBack })] },
      meters: [meter('7d', 'week', 1), meter('7d_oi', 'fable', 1)] },
    // The provider refuses this one. Its last reading is a week old and its
    // window has reset since, so the meters read as a fresh, full week.
    refused: { state: { code: 'refused', text: 'Refused by the provider', detail: 'oauth_not_allowed_for_organization', usable: false, lanes: [laneOf('fable', false, 1, { reason: 'Refused by the provider' }), laneOf('other', false, 1, { reason: 'Refused by the provider' })] },
      meters: [meter('7d', 'week', 0, { reset_since_reading: true, observed_at: iso(now - 6 * DAY) }), meter('7d_oi', 'fable', 0, { reset_since_reading: true, observed_at: iso(now - 6 * DAY) })] },
    reserve: { state: { code: 'reserve', text: 'Reserve', usable: true, lanes: [laneOf('fable', false, 0, { reason: 'Fable week used up', until: fableBack }), laneOf('other', true, 0.04, { standby: true })] },
      meters: [meter('7d', 'week', 0.96), meter('7d_oi', 'fable', 1)] },
    // Codex calls its week "primary". The proxy says it is the week.
    codex: { state: { code: 'ready', text: 'Ready', usable: true, lanes: [{ key: 'all', usable: true, left: 0.9, meter: 'primary', reset_at: iso(now + 5 * DAY) }] },
      meters: [{ ...meter('primary', 'week', 0.1), title: 'week' }] },
  };
  S.data = {
    accounts: [...['ready', 'fableout', 'weekout', 'refused', 'reserve'].map((id) => ({ id, provider: 'claude', email: id + '@example.test', priority: id === 'reserve' ? -1 : 0 })),
      { id: 'codex', provider: 'codex', email: 'codex@example.test' }],
    router: {
      mode: 'live', accounts,
      lanes: [{ provider: 'claude', key: 'fable', title: 'Fable', model: 'claude-fable-5-2', usable: 1, total: 5, next: 'ready' },
        { provider: 'claude', key: 'other', title: 'Other models', model: 'claude-opus-5-5', usable: 3, total: 5, next: 'fableout' },
        { provider: 'codex', key: 'all', usable: 1, total: 1, next: 'codex' }],
      rankings: [
        { provider: 'claude', lane: 'fable', candidates: [{ auth_id: 'ready' }, ...['fableout', 'refused', 'reserve', 'weekout'].map((id) => ({ auth_id: id, excluded: true, summary: 'Out' }))] },
        { provider: 'claude', lane: 'other', candidates: [{ auth_id: 'fableout' }, { auth_id: 'ready' }, ...['refused', 'reserve', 'weekout'].map((id) => ({ auth_id: id, excluded: true, summary: 'Out' }))] },
        { provider: 'codex', lane: 'all', candidates: [{ auth_id: 'codex' }] },
      ],
    },
    allowance: {
      ready: [series('week', 0.46), series('fable', 0.56)], fableout: [series('week', 0.69), series('fable', 1)],
      weekout: [series('week', 1), series('fable', 1)], refused: [series('week', 0, now - 6 * DAY), series('fable', 0, now - 6 * DAY)],
      reserve: [series('week', 0.96), series('fable', 1)], codex: [{ ...series('week', 0.1), name: 'primary' }],
    },
    summary: {},
  };
  S.readAt = now;
}
const acct = (id) => S.data.accounts.map((a) => ({ ...a, mode: 'rotation' })).find((a) => a.id === id);

test('limits are sorted by what they are, not by the provider\'s name for them', () => {
  pool();
  const codex = limits(acct('codex'));
  assert.equal(Math.round(left(codex.week)), 90, 'a week-long Codex "primary" window is the week');
  assert.equal(codex.short, null, 'and there is no 5-hour limit to show');
  const claude = limits(acct('fableout'));
  assert.equal(Math.round(left(claude.fable)), 0);
  assert.equal(Math.round(left(claude.week)), 31);
  // A reading with no role, such as an older proxy's, is sorted by its length.
  S.data.router.accounts.codex.meters = [{ name: 'primary', title: 'week', utilization: 0.1, long: true, window_seconds: 604800, reset_at: iso(now + DAY) }];
  assert.equal(Math.round(left(limits(acct('codex')).week)), 90);
  assert.equal(limits(acct('codex')).short, null);
});

test('one count of working accounts, the same on every screen', () => {
  pool();
  assert.equal(lane('claude').key, 'fable', 'Claude is shown through Fable first');
  const fableCount = lanes('claude')[0].usable;
  assert.equal(fableCount, 1);
  // The proxy's own states add up to its count.
  const claude = S.data.accounts.filter((a) => a.provider === 'claude');
  assert.equal(claude.filter((a) => state(a).lanes[0].usable).length, fableCount);
  // The Overview and Accounts table says it in its group row.
  const tbl = accountsTable(new Set(S.data.accounts.map((a) => a.id)));
  assert.match(text(tbl.html), /Claude 1 of 5 working for Fable 3 of 5 for other models/);
  assert.match(text(tbl.html), /Codex 1 of 1 working/);
  // The queue places sessions on exactly that many accounts.
  assert.equal(queue('claude').order.length, fableCount);
  assert.equal(queue('claude').next.id, 'ready', 'the next Fable session goes to the account with Fable left');
  // The forecast (Overview timeline, Available accounts panel) starts from it.
  const fr = { start: now - DAY, end: now + 7 * DAY };
  const models = claude.map((a) => model({ ...a, mode: 'rotation' }, now, fr));
  assert.equal(models.filter((m) => available(m, now, now)).length, fableCount);
  const rows = availability(S.data.accounts.map((a) => a.id), { start: now - DAY, end: now + DAY }, now);
  assert.equal(rows.find((r) => r.provider === 'claude').at(now), fableCount);
  assert.equal(rows.find((r) => r.provider === 'codex').at(now), 1);
});

test('an account out of Fable is not shown as ready for it', () => {
  pool();
  const a = acct('fableout');
  assert.equal(status(a).kind, 'usedup');
  assert.equal(status(a).text, 'Fable week used up');
  assert.equal(status(a, 'other').kind, 'ready', 'it still serves other models');
  assert.match(text(stateCell(a)), /^Fable week used up · back /);
  const tbl = text(accountsTable(new Set(['fableout'])).html);
  assert.match(tbl, /Fable left Week left/, 'both limits have a column');
  assert.match(tbl, /0% 31%/, 'Fable left, then week left');
});

test('an account the provider refuses is never drawn as allowance to use', () => {
  pool();
  const a = acct('refused');
  assert.equal(state(a).usable, false);
  assert.match(text(stateCell(a)), /^Refused by the provider$/);
  assert.equal(text(leftCell(a, limits(a).week)), '–', 'no bar: its last reading says nothing about now');
  // The chart ends its line at the last reading: nothing now, no forecast.
  const [line] = allowanceLines(['refused'], 'week', now);
  assert.equal(line.blocked, 'Refused by the provider');
  assert.equal(leftAt(line, now, now), null);
  assert.equal(leftAt(line, now + DAY, now), null);
  // The Allowance table says why across its allowance columns.
  const ctx = panelContext({ key: 'state-test', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, accountScope());
  const html = tableHtml({ columns: ['weekLeft', 'perDay', 'heading', 'nextReset'] }, ctx);
  const row = text(html.split('data-row-acct="refused">')[1].split('<div class="tr ')[0]);
  assert.match(row, /Refused by the provider/);
  assert.doesNotMatch(row, /100%|Lasts to reset/);
});

test('a limit an account does not have gets no column, and Fable gets one', () => {
  pool();
  const ctx = panelContext({ key: 'state-test', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, accountScope());
  // The saved view still lists the 5-hour columns. No account has that limit.
  const html = tableHtml({ columns: ['weekLeft', 'shortLeft', 'shortReset', 'nextReset'] }, ctx);
  const head = text(html.split('class="tr head"')[1].split('<div class="tr ')[0]);
  assert.doesNotMatch(head, /5h/);
  assert.match(head, /Week left Fable left Week resets/);
  assert.doesNotMatch(text(accountsTable(new Set(S.data.accounts.map((a) => a.id))).html), /5 hours left/);
  // The allowance chart offers Fable and no 5-hour choice.
  const panel = buildPanel('allowance', { window: '5h' }, { ...ctx, labels: true });
  assert.ok(panel.html.length > 0, 'a saved 5-hour choice falls back to the week');
  // Once an account has a 5-hour limit, its columns are back.
  S.data.router.accounts.ready.meters.push(meter('5h', 'short', 0.2));
  S.data.allowance.ready.push({ ...series('week', 0.2), name: '5h', role: 'short', long: false, window_seconds: 18000 });
  assert.match(text(accountsTable(new Set(['ready'])).html), /5 hours left/);
  assert.match(text(tableHtml({ columns: ['weekLeft', 'shortLeft'] }, ctx).split('class="tr head"')[1]), /5h left/);
});

test('every reset an account holds is named and usable from its row', () => {
  pool();
  const html = accountsTable(new Set(['fableout'])).html;
  assert.match(html, /data-reset-chip="fableout\|f"[^>]*>Fable reset</);
  assert.match(html, /data-reset-chip="fableout\|w"[^>]*>Full reset</);
  // Two of a kind are counted, not hidden behind one tag.
  S.data.router.accounts.fableout.resets.push({ id: 'f2', title: 'Fable reset', left: 1, total: 1, usable_now: true, clears_titles: ['Fable week'], advice: { action: 'hold' } });
  assert.match(accountsTable(new Set(['fableout'])).html, />2 Fable resets</);
});

test('the timeline names a held account in the words its row uses', () => {
  pool();
  const fr = { start: now - DAY, end: now + 30 * DAY };
  const a = S.data.accounts.find((x) => x.id === 'fableout');
  const m = model({ ...a, provider: 'claude', priority: 0, mode: 'rotation' }, now, fr);
  // The Fable week is used up while the week still has allowance left.
  assert.ok(m.hold);
  assert.equal(holdText(m, now), status({ ...a, provider: 'claude' }, 'fable').text);
  assert.equal(holdText(m, now), 'Fable week used up');
});

test('the scorer list says why an account is skipped in the words its row uses', async () => {
  const { skippedWhy } = await import('../../internal/api/dashboard/screens/routing.js');
  pool();
  const why = (id, key) => text(skippedWhy({ auth_id: id, excluded: true, summary: 'Cooling down until Sun 14:00' }, key));
  assert.match(why('fableout', 'fable'), /^Fable week used up, back /);
  assert.match(why('weekout', 'other'), /^Week used up, back /);
  assert.equal(why('refused', 'fable'), 'Refused by the provider (oauth_not_allowed_for_organization)');
  assert.equal(why('reserve', 'other'), 'Reserve: used when every rotation account is out');
});

test('rows keep one order however the proxy lists the accounts', () => {
  pool();
  const ids = (key) => { const q = queue('claude', key); return [...q.order, ...q.rest].map((a) => a.id); };
  const fable = ids('fable'), other = ids('other');
  // Fable: the working account, the reserve that is out of Fable, the ones
  // back on a known day, then the one that needs someone.
  assert.equal(fable[0], 'ready');
  assert.equal(fable.at(-1), 'refused');
  S.data.accounts.reverse();
  assert.deepEqual(ids('fable'), fable);
  assert.deepEqual(ids('other'), other);
});

test('a limit is drawn as used up only when the proxy says that limit is spent', () => {
  // A spent 5-hour window with most of the week left: the account is used
  // up, and it is the 5-hour limit that says so, never the week.
  S.data = {
    accounts: [{ id: 'a', provider: 'claude', email: 'a@example.test' }],
    router: { mode: 'live', lanes: [{ provider: 'claude', key: 'all', usable: 0, total: 1 }], rankings: [],
      accounts: { a: { state: { code: 'used_up', text: '5-hour window used up', usable: false, until: iso(now + HOUR), lanes: [{ key: 'all', usable: false, reason: '5-hour window used up', until: iso(now + HOUR), left: 0.8, meter: '7d', reset_at: iso(now + 4 * DAY) }] },
        meters: [meter('5h', 'short', 1, { reset_at: iso(now + HOUR), spent: true }), meter('7d', 'week', 0.2, { reset_at: iso(now + 4 * DAY) })] } } },
  };
  const lim = limits(S.data.accounts[0]);
  assert.equal(lim.short.spent, true);
  assert.equal(lim.week.spent, false);
  assert.equal(Math.round(left(lim.week)), 80);
});

test('the key prompt says where the management key is kept', async () => {
  const { keyHome } = await import('../../internal/api/dashboard/core.js');
  S.data = { server: { host: 'desktop-home' } };
  assert.equal(keyHome(), "It is kept on desktop-home, in the proxy's secrets folder, in the file mgmt-key.");
  S.data = {};
  assert.match(keyHome(), /^It is kept on the proxy's machine,/);
});

test('a cancelled plan reads quietly as no plan, never as an error', () => {
  pool();
  const id = 'refused';
  S.data.router.accounts[id].state = { code: 'no_plan', text: 'Plan cancelled', detail: 'The provider reports this subscription as canceled and turns its sign-in away', usable: false,
    lanes: [laneOf('fable', false, 1, { reason: 'Plan cancelled' }), laneOf('other', false, 1, { reason: 'Plan cancelled' })] };
  S.data.accounts.find((a) => a.id === id).plan = { ended: true };
  const a = acct(id);
  assert.equal(status(a).kind, 'off', 'the same kind as an account turned off');
  const cell = stateCell(a);
  assert.match(text(cell), /^Plan cancelled$/);
  assert.doesNotMatch(cell, /class="state"/, 'no warning mark');
  // No bar for allowance nobody can use, and the queue puts it last.
  assert.equal(text(leftCell(a, limits(a).week)), '–');
  assert.equal(queue('claude').rest.at(-1).id, id);
});

test('the chart counts out of every account, like the rest of its page', () => {
  // An account with no reading has no line. The chart said "of 4" while the
  // panel under it said "of 5": one total per page.
  pool();
  delete S.data.allowance.refused;
  const ctx = panelContext({ key: 'total-test', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, accountScope());
  const panel = buildPanel('allowance', {}, { ...ctx, labels: true });
  assert.match(panel.figure, /^\d of 5 Claude · \d of 1 Codex$/);
});

test('the figures keep their row whatever the legend needs', async () => {
  // Five long account names beside the figures took the whole row and folded
  // the figures into a column. The legend has a row of its own.
  const { timeStrip } = await import('../../internal/api/dashboard/screens/strip.js');
  pool();
  const strip = timeStrip({ key: 'row-test', sc: accountScope() }).html;
  const row = strip.split('<div class="figrow">')[1].split('<div class="tstrip-plot">')[0];
  const figend = row.split('<div class="figend">')[1].split('</div>')[0];
  assert.doesNotMatch(figend, /class="legend"/, 'no legend beside the figures');
  assert.match(strip, /<div[^>]*class="figtop"[^>]*><div class="figrow">/);
  const css = (await import('node:fs')).readFileSync(new URL('../../internal/api/dashboard/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.figtabs \{[^}]*flex: 1 1 auto; min-width: 0;/, 'the figures take the row and wrap only when they must');
  assert.match(css, /\.figend \{[^}]*flex-shrink: 0;/);
});

test('every page says which page it is', async () => {
  // With the sidebar folded to icons, the header is the only name on screen.
  pool();
  const overview = await import('../../internal/api/dashboard/screens/overview.js');
  const accountsScreen = await import('../../internal/api/dashboard/screens/accounts.js');
  assert.match(overview.view().html, /<div class="bar titled"><span class="title">Overview<\/span>/);
  assert.match(accountsScreen.view({}).html, /<div class="bar titled"><span class="title">Accounts<\/span>/);
  const sessionsScreen = await import('../../internal/api/dashboard/screens/sessions.js');
  assert.match(sessionsScreen.view({}).html, /<div class="bar wrap titled">\s*<span class="title">Sessions<\/span>\s*<div class="tabs">/, 'ahead of its tabs');
});

test('the timeline writes an account on one line, as the tables do', async () => {
  const fs = await import('node:fs');
  const css = fs.readFileSync(new URL('../../internal/api/dashboard/app.css', import.meta.url), 'utf8');
  const rule = css.match(/\.tl-row \.nm \{([^}]*)\}/)[1];
  assert.match(rule, /white-space: nowrap/);
  assert.match(rule, /text-overflow: ellipsis/);
  assert.doesNotMatch(rule, /flex-direction: column/, 'the domain is not a second line');
  const src = fs.readFileSync(new URL('../../internal/api/dashboard/screens/timeline.js', import.meta.url), 'utf8');
  assert.match(src, /<span class="nm" title="\$\{esc\(e\)\}">/, 'a name cut short is whole in its tooltip');
  // The "Now" line is drawn in an overlay. It must start where the plots
  // start, or "Now" sits hours off the readings: one width for both.
  assert.match(css, /\.tl \.lab \{ width: var\(--tl-lab\);/);
  assert.match(css, /\.tl-layer \{[^}]*left: calc\(var\(--tl-lab\) \+ var\(--tl-pad\)\);/);
  assert.doesNotMatch(css.match(/\.tl-layer \{[^}]*\}/)[0], /left: \d+px/);
});

test('a time in the coming months is written without its year', async () => {
  const { fullTime } = await import('../../internal/api/dashboard/screens/telemetry.js');
  const at = Date.parse('2026-12-05T12:00:00Z');
  assert.doesNotMatch(fullTime(Date.parse('2027-01-04T12:05:00Z'), at), /2027/, 'next month, in another year');
  assert.match(fullTime(Date.parse('2027-01-04T12:05:00Z'), at), /^Mon 4 Jan, /);
  assert.match(fullTime(Date.parse('2028-03-01T12:00:00Z'), at), /2028/, 'far enough away to need it');
});

test('working accounts are counted per provider, not as one sum', () => {
  assert.equal(countsText([{ provider: 'claude', have: 1, total: 6 }, { provider: 'codex', have: 2, total: 2 }]), '1 of 6 Claude · 2 of 2 Codex');
  assert.equal(countsText([{ provider: 'claude', have: 3, total: 6 }, { provider: 'codex', have: 0, total: 0 }]), '3 of 6');
});

test('the Allowance table keeps Claude and Codex in their own groups, Claude first', () => {
  pool();
  const ctx = panelContext({ key: 'group-test', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, accountScope());
  const html = tableHtml({ columns: ['weekLeft', 'perDay', 'heading', 'nextReset', 'resets'] }, ctx);
  const order = [...html.matchAll(/data-group="(\w+)"|data-row-acct="(\w+)"/g)].map((m) => m[1] ? 'group:' + m[1] : m[2]);
  assert.equal(order[0], 'group:claude');
  const codexAt = order.indexOf('group:codex');
  assert.ok(codexAt > 0, 'Codex has its own heading');
  assert.deepEqual(order.slice(codexAt + 1), ['codex'], 'every Codex account sits under it, and only those');
  assert.ok(!order.slice(0, codexAt).includes('codex'));
  assert.match(text(html.split('data-group="codex">')[1].split('<div class="tr ')[0]), /^Codex 1 of 1 working$/);
  // A cancelled plan fills the allowance columns quietly, with no warning mark.
  S.data.router.accounts.refused.state = { code: 'no_plan', text: 'Plan cancelled', usable: false, lanes: [laneOf('fable', false, 1, { reason: 'Plan cancelled' }), laneOf('other', false, 1, { reason: 'Plan cancelled' })] };
  const again = tableHtml({ columns: ['weekLeft', 'perDay', 'heading', 'nextReset', 'resets'] }, ctx);
  const row = again.split('data-row-acct="refused">')[1].split('<div class="tr ')[0];
  assert.match(text(row), /Plan cancelled/);
  assert.doesNotMatch(row, /class="state/);
  // One provider picked: no heading.
  const solo = panelContext({ key: 'group-test-solo', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, { ...accountScope(), ids: ['codex'], shown: accountScope().shown.filter((a) => a.id === 'codex') });
  assert.doesNotMatch(tableHtml({ columns: ['weekLeft', 'nextReset'] }, solo), /data-group=/);
});

test('the Accounts table fits a 1440px window with every column shown', async () => {
  // The page gives a table 1198px at 1440 (232px of sidebar and frame). A row
  // is 48px of padding, a 16px gap between columns, the fixed columns and at
  // least 160px for the account name. Wider than that scrolls sideways.
  pool();
  const { view } = await import('../../internal/api/dashboard/screens/accounts.js');
  const head = view({}).html.split('class="tr head"')[1].split('</div></div>')[0];
  const widths = [...head.matchAll(/width:(\d+)px/g)].map((m) => Number(m[1]));
  const columns = (head.match(/class="c /g) || []).length;
  const flexible = columns - widths.length;
  assert.equal(flexible, 1, 'only the account name stretches');
  const needed = 48 + (columns - 1) * 16 + widths.reduce((a, b) => a + b, 0) + 160;
  assert.ok(needed <= 1198, `the table needs ${needed}px`);
});

test('an account with a sliver of Fable left is still working', () => {
  // The proxy holds nothing back: 2% left is 2% it still uses. No screen may
  // call that used up on its own.
  pool();
  const st = S.data.router.accounts.fableout;
  st.state.lanes[0] = laneOf('fable', true, 0.02);
  st.meters = [meter('7d', 'week', 0.69), meter('7d_oi', 'fable', 0.98)];
  S.data.allowance.fableout = [series('week', 0.69), series('fable', 0.98)];
  const a = acct('fableout');
  assert.equal(status(a, 'fable').kind, 'ready');
  assert.equal(Math.round(left(limits(a).fable)), 2);
  assert.doesNotMatch(text(stateCell(a)), /used up/i);
  const ctx = panelContext({ key: 'sliver-test', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, accountScope());
  const html = tableHtml({ columns: ['weekLeft', 'perDay', 'heading', 'nextReset'] }, ctx);
  const row = text(html.split('data-row-acct="fableout">')[1].split('<div class="tr ')[0]);
  assert.match(row, /31% 2% /);
  assert.doesNotMatch(row, /used up/i);
});

test('an Allowance row says why its account is not counted as working', () => {
  // The group says "1 of 5 working for Fable". A row with week left and no
  // Fable left must say it is out for Fable, not forecast its week as if it
  // were working.
  pool();
  const ctx = panelContext({ key: 'why-test', window: { start: now - HOUR, end: now + 3 * HOUR }, range: null }, accountScope());
  const html = tableHtml({ columns: ['weekLeft', 'perDay', 'heading', 'nextReset'] }, ctx);
  const row = (id) => text(html.split(`data-row-acct="${id}">`)[1].split('<div class="tr ')[0]);
  assert.match(row('fableout'), /31% 0% .*Fable week used up · Back /);
  assert.doesNotMatch(html, /class="two"><span>/, 'one line a row: the detail is inline, not a second line');
  assert.doesNotMatch(row('fableout'), /Lasts to reset|Runs out/);
  assert.match(row('weekout'), /Week used up/);
  assert.match(row('reserve'), /Fable week used up/);
  assert.doesNotMatch(row('ready'), /used up/);
  // Counted rows and working rows agree: one row without a reason, one working.
  const working = ['ready', 'fableout', 'weekout', 'refused', 'reserve'].filter((id) => !/used up|Refused|cancelled|blocked/i.test(row(id)));
  assert.deepEqual(working, ['ready']);
});

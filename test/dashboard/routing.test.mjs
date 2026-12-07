import test from 'node:test';
import assert from 'node:assert/strict';
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.window = { dispatchEvent() {}, addEventListener() {} };
globalThis.Event = class { constructor(t) { this.type = t; } };
const { S, queue } = await import('../../internal/api/dashboard/core.js');
const { view } = await import('../../internal/api/dashboard/screens/routing.js');

const DAY = 864e5;
// soon resets first, so soonest-reset puts it first. The scorer ranks late first.
const week = (days) => ({ signals: { 'Anthropic-Ratelimit-Unified-7d-Utilization': '0.4', 'Anthropic-Ratelimit-Unified-7d-Reset': String(Math.floor((Date.now() + days * DAY) / 1000)) } });
const ACCOUNTS = [
  { id: 'soon', provider: 'claude', email: 'soon@x.com', quota: week(1) },
  { id: 'late', provider: 'claude', email: 'late@x.com', quota: week(5) },
  { id: 'cool', provider: 'claude', email: 'cool@x.com', quota: week(3) },
];
const RANKINGS = [{
  provider: 'claude',
  model: 'claude-opus-5-5',
  candidates: [
    { auth_id: 'late', account: 'late@x.com', summary: '60% of week left' },
    { auth_id: 'soon', account: 'soon@x.com', problems: ['already serving 14 sessions'], summary: '' },
    { auth_id: 'cool', account: 'cool@x.com', excluded: true, summary: 'Cooling down until Thu 21:00' },
  ],
}];
const load = (mode) => {
  S.data = {
    accounts: ACCOUNTS,
    routing: { strategy: 'soonest-reset', strategies: ['soonest-reset', 'round-robin'], session_affinity: true },
    router: { mode, rankings: RANKINGS, shadow: { choices: 4, agreed: 1 }, accounts: {} },
  };
};

// The queue's rows in order: the account each opens, its place, whether it
// says Next, and its words with their tooltips.
function queueRows(html) {
  const q = html.split('Queue right now')[1].split('</section>')[0];
  return q.split('<div class="brow ').slice(1).map((c) => ({
    id: decodeURIComponent(/data-href="#\/accounts\/([^"]+)"/.exec(c)[1]),
    rank: (/<span class="rt-rank">(\d*)<\/span>/.exec(c) || [])[1] || '',
    next: c.includes('>Next</span>'),
    text: c.replace(/<[^>]+>/g, ' '),
  }));
}

test('live: the queue and its Next badge follow the scorer, not soonest reset', () => {
  load('live');
  const q = queue('claude');
  assert.equal(q.scored, true);
  assert.deepEqual(q.order.map((a) => a.id), ['late', 'soon']);
  assert.equal(q.next.id, 'late');

  const { html } = view();
  const rows = queueRows(html);
  assert.deepEqual(rows.map((r) => [r.id, r.rank, r.next]), [['late', '1', true], ['soon', '2', false], ['cool', '', false]]);
  // The scorer's reason shows for a ready account it leaves out.
  assert.match(rows[2].text, /Cooling down until Thu 21:00/);
  // The order control names the scorer and offers no strategy menu.
  assert.doesNotMatch(html, /data-strategy/);
  assert.doesNotMatch(html, /Soonest reset first/);
  assert.match(html, /<span class="shn">Order<\/span><span class="shv "><span class="kfg">Scorer<\/span>/);
  assert.match(html, /Queue right now<\/b><span class="pgsub">Scorer ranking</);
  assert.match(html, /The queue follows this ranking/);
});

test('shadow: the queue follows the live strategy, and both sections say which is which', () => {
  load('shadow');
  const q = queue('claude');
  assert.equal(q.scored, false);
  assert.equal(q.next.id, 'soon');

  const { html } = view();
  const rows = queueRows(html);
  assert.deepEqual(rows.filter((r) => r.next).map((r) => r.id), ['soon']);
  assert.match(html, /data-strategy[^>]*>Soonest reset first/);
  assert.match(html, /Queue right now<\/b><span class="pgsub">Live order, soonest reset first</);
  assert.match(html, /What the scorer weighs, shadow test/);
  assert.match(html, /Agreed with the live pick<\/span><span class="shv fg">1 of 4</);
  // The scorer's own ranking is listed under the queue, by lane, never by model id.
  assert.match(html, /If a new session started now/);
  assert.doesNotMatch(html, /claude-opus-5-5/);
});

test('off: no scorer, no queue note, the strategy picker stays', () => {
  load('off');
  const { html } = view();
  assert.equal(queue('claude').next.id, 'soon');
  assert.match(html, /data-strategy[^>]*>Soonest reset first/);
  assert.match(html, /Queue right now<\/b><span class="pgend">/);
  assert.doesNotMatch(html, /Scorer/);
});

test('resets: one band per account with its standing, and the ones expiring within a week', async () => {
  const { resetTable, expiringSoon, view: resetsView } = await import('../../internal/api/dashboard/screens/resets.js');
  load('off');
  const grant = (id, days, action = 'hold') => ({ id, label: id, title: id === 'f' ? 'Fable reset' : 'Full reset', left: 1, total: 1, usable_now: true,
    ends_at: new Date(Date.now() + days * DAY).toISOString(), clears_titles: ['week'], advice: { action, reason: action === 'use' ? 'The week is used up.' : 'Plenty left.' } });
  S.data.router.accounts = { soon: { resets: [grant('f', 30), grant('w', 2)] }, late: { resets: [grant('x', 3, 'use')] } };
  const t = resetTable(S.data.accounts);
  assert.equal(t.count, 3);
  // The account with a reset worth using now comes first, each in its own band.
  assert.deepEqual([...t.html.matchAll(/class="band" data-group="([^"]+)"/g)].map((m) => m[1]), ['late', 'soon']);
  assert.match(t.html, /<a class="rt-stand" href="#\/accounts\/soon"[^>]*>60% of week left<\/a>/);
  assert.equal((t.html.match(/data-reset-use=/g) || []).length, 3);
  // One account's page lists its resets under a single band.
  const one = resetTable([S.data.accounts[0]], { flat: true });
  assert.equal((one.html.match(/class="band"/g) || []).length, 1);
  assert.doesNotMatch(one.html, /rt-stand/);
  assert.deepEqual(expiringSoon(S.data.accounts).map((x) => x.g.id), ['w', 'x']);
  const { html } = resetsView();
  assert.doesNotMatch(html, /ready to use<\/span>/);
  assert.match(html, /3 resets on 2 accounts/);
});

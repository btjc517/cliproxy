// The sidebar's collapse and resize rules, copied from the isomerra admin
// shell: 232 by default, 200 to 320 by drag, a 56 rail below 144, "[" to toggle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SIDEBAR, clampSidebarWidth, parseSidebarPref, dragTarget, ignoreToggleKey, toggleButton, handleHtml } from '../../internal/api/dashboard/sidebar.js';
import { icon, strokeFor } from '../../internal/api/dashboard/core.js';

test('the sidebar has the widths the reference has', () => {
  assert.deepEqual({ ...SIDEBAR }, { default: 232, min: 200, max: 320, rail: 56, collapseAt: 144, dragSlop: 4, keyStep: 16, keyStepShifted: 48 });
});

test('a width is always a whole number inside the bounds', () => {
  assert.equal(clampSidebarWidth(250.4), 250);
  assert.equal(clampSidebarWidth(10), 200);
  assert.equal(clampSidebarWidth(5000), 320);
  for (const bad of [undefined, null, NaN, 'wide', -4, 0]) assert.equal(clampSidebarWidth(bad), 232, String(bad));
});

test('whatever is in storage gives a usable sidebar', () => {
  assert.deepEqual(parseSidebarPref(null), { open: true, width: 232 });
  assert.deepEqual(parseSidebarPref('not json'), { open: true, width: 232 });
  assert.deepEqual(parseSidebarPref('"text"'), { open: true, width: 232 });
  assert.deepEqual(parseSidebarPref('{"open":false,"width":280}'), { open: false, width: 280 });
  assert.deepEqual(parseSidebarPref('{"width":9999}'), { open: true, width: 320 });
});

test('the edge follows the pointer and snaps to the rail below the line', () => {
  assert.deepEqual(dragTarget(232, 30), { rail: false, width: 262 });
  assert.deepEqual(dragTarget(232, 500), { rail: false, width: 320 }, 'never past the widest');
  assert.deepEqual(dragTarget(232, -60), { rail: false, width: 200 }, 'between the line and the narrowest it holds the narrowest');
  assert.deepEqual(dragTarget(232, -88), { rail: false, width: 200 }, 'at the line it is still open');
  assert.deepEqual(dragTarget(232, -89), { rail: true, width: 56 }, 'below the line it is the rail');
  assert.deepEqual(dragTarget(56, 80), { rail: true, width: 56 }, 'dragging out of the rail stays the rail until the line');
  assert.deepEqual(dragTarget(56, 90), { rail: false, width: 200 });
});

test('"[" toggles unless the viewer is typing or it means something else', () => {
  const doc = (open) => ({ querySelector: () => (open ? {} : null) });
  const key = (over = {}) => ({ key: '[', target: { tagName: 'DIV' }, ...over });
  assert.equal(ignoreToggleKey(key(), doc(false)), false);
  assert.equal(ignoreToggleKey(key({ key: ']' }), doc(false)), true);
  assert.equal(ignoreToggleKey(key({ metaKey: true }), doc(false)), true, 'Cmd+[ is Back');
  assert.equal(ignoreToggleKey(key({ ctrlKey: true }), doc(false)), true);
  assert.equal(ignoreToggleKey(key({ altKey: true }), doc(false)), true);
  assert.equal(ignoreToggleKey(key({ defaultPrevented: true }), doc(false)), true);
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(ignoreToggleKey(key({ target: { tagName } }), doc(false)), true, tagName);
  assert.equal(ignoreToggleKey(key({ target: { tagName: 'DIV', isContentEditable: true } }), doc(false)), true);
  assert.equal(ignoreToggleKey(key(), doc(true)), true, 'not while a dialog is open');
});

test('the toggle and the edge are named for a screen reader and the keyboard', () => {
  assert.match(toggleButton(), /<button class="sidetoggle" data-side-toggle aria-label="Collapse sidebar" aria-keyshortcuts="\["/);
  assert.match(handleHtml(), /role="separator" tabindex="0" aria-orientation="vertical"/);
  assert.match(handleHtml(), /aria-valuemin="200" aria-valuemax="320"/);
});

test('a line icon draws 1.25px on screen at every size', () => {
  for (const size of [12, 14, 16, 18, 24]) {
    assert.ok(Math.abs(strokeFor(size) * size / 24 - 1.25) < 0.001, `at ${size}px`);
    assert.match(icon('plus', size), new RegExp(`stroke-width="${String(strokeFor(size)).replace('.', '\\.')}"`));
  }
  assert.match(toggleButton(), /stroke-width="1\.875"/, 'the 16px toggle too');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dismiss } from '../src/page/x-app-dialog.mjs';

// A dialog that closes after `closesAfter` presses, and a hand-run clock.
function setup(closesAfter) {
  const style = {};
  const dialog = {
    isConnected: true,
    dataset: { state: 'open' },
    style: { setProperty: (k, v) => { style[k] = v; }, removeProperty: (k) => { delete style[k]; } },
    querySelector: () => button,
  };
  const button = { presses: 0, click() { this.presses += 1; if (this.presses >= closesAfter) dialog.isConnected = false; } };
  const queue = [];
  const run = () => { while (queue.length) queue.shift()(); };
  return { dialog, button, style, run, later: (fn) => queue.push(fn) };
}

test('the dialog is dismissed through its own button, out of sight', () => {
  const t = setup(1);
  dismiss(t.dialog, t.later);
  assert.equal(t.button.presses, 1);
  assert.equal(t.style.opacity, '0');
});

test('a press before X is ready is tried again', () => {
  const t = setup(4);
  dismiss(t.dialog, t.later);
  t.run();
  assert.equal(t.button.presses, 4);
  assert.equal(t.dialog.isConnected, false);
});

test('a dialog that will not close comes back into view, never left invisible', () => {
  const t = setup(Infinity);
  dismiss(t.dialog, t.later);
  t.run();
  assert.equal(t.style.opacity, undefined);
  assert.ok(t.button.presses > 1);
});

test('a wall with no Dismiss button is left alone and in view', () => {
  const t = setup(1);
  t.dialog.querySelector = () => null;
  dismiss(t.dialog, t.later);
  t.run();
  assert.equal(t.style.opacity, undefined);
  assert.equal(t.dialog.dataset.tsAppDialog, undefined);
});

test('no rule hides the dialog: hidden, it keeps the page from scrolling', () => {
  const rules = readFileSync(new URL('../../../rules/x.txt', import.meta.url), 'utf8')
    .split(/\r?\n/).filter((l) => l && !l.startsWith('!'));
  assert.ok(rules.length > 0);
  assert.deepEqual(rules.filter((l) => l.includes('launch_app_store') || /##\[role="?dialog"?\]/.test(l)), []);
});

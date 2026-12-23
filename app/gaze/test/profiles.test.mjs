// Setup levels (issue #116): every switch a rules file offers must have a
// kind in app/src/profiles.json, or a new site would silently ignore the
// level a person picked. Focused must also stay the shipped defaults, so
// Skip and a first Continue change nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const profiles = JSON.parse(readFileSync(join(root, 'app', 'src', 'profiles.json'), 'utf8'));
const rulesDir = join(root, 'rules');

function surfaceIds() {
  const out = [];
  for (const f of readdirSync(rulesDir).filter((n) => n.endsWith('.txt'))) {
    for (const line of readFileSync(join(rulesDir, f), 'utf8').split(/\r?\n/)) {
      const m = line.trim().match(/^!surface:\s*(\S+)/);
      if (m) out.push(`${f}:${m[1]}`);
    }
  }
  return out;
}

test('every switch in rules/*.txt has a kind', () => {
  const ids = surfaceIds();
  assert.ok(ids.length > 40, `read too few switches (${ids.length}): the parser is blind`);
  const missing = ids.filter((x) => !(x.split(':')[1] in profiles.kinds));
  assert.deepEqual(missing, []);
});

test('every kind a level shows is a kind some switch has', () => {
  const kinds = new Set(Object.values(profiles.kinds));
  for (const [level, shown] of Object.entries(profiles.shown)) {
    for (const k of shown) assert.ok(kinds.has(k), `${level} shows unknown kind ${k}`);
  }
});

test('Focused shows exactly the shipped defaults', () => {
  const focused = new Set(profiles.shown.focused);
  const shownIds = Object.entries(profiles.kinds).filter(([, k]) => focused.has(k)).map(([id]) => id).sort();
  // rules.rs is_default_shown: watch_recs and home_chips.
  assert.deepEqual(shownIds, ['home_chips', 'watch_recs']);
});

test('no level ever shows short videos, previews, NSFW or ads', () => {
  for (const [level, shown] of Object.entries(profiles.shown)) {
    for (const k of ['short', 'preview', 'safety', 'always']) assert.ok(!shown.includes(k), `${level} shows ${k}`);
  }
});

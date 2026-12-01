import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { appendPortalHealth, loadPortalHealth, PORTAL_HEALTH_HEADER, trimPortalHealth } from '../scan.mjs';

function tmpFile() {
  const dir = mkdtempSync(path.join(tmpdir(), 'portal-health-'));
  return path.join(dir, 'portal-health.tsv');
}

test('trimPortalHealth drops rows older than the retention window, keeps the header and recent rows', () => {
  const file = tmpFile();
  const now = Date.now();
  const old = new Date(now - 40 * 86400000).toISOString(); // 40 days ago
  const recent = new Date(now - 2 * 86400000).toISOString(); // 2 days ago
  writeFileSync(
    file,
    PORTAL_HEALTH_HEADER
      + [old, 'OldCo', 'reachable'].join('\t') + '\n'
      + [recent, 'NewCo', 'reachable'].join('\t') + '\n',
    'utf-8',
  );
  trimPortalHealth(file, { maxAgeDays: 14, now });
  const records = loadPortalHealth(file);
  assert.equal(records.length, 1);
  assert.equal(records[0].company, 'NewCo');
});

test('trimPortalHealth is a no-op when every row is already within the window', () => {
  const file = tmpFile();
  const now = Date.now();
  const recent = new Date(now - 1 * 86400000).toISOString();
  writeFileSync(file, PORTAL_HEALTH_HEADER + [recent, 'Co', 'reachable'].join('\t') + '\n', 'utf-8');
  trimPortalHealth(file, { maxAgeDays: 14, now });
  assert.equal(loadPortalHealth(file).length, 1);
});

test('trimPortalHealth on a missing file is a no-op (nothing to trim)', () => {
  const file = tmpFile();
  assert.doesNotThrow(() => trimPortalHealth(file, { maxAgeDays: 14 }));
  assert.equal(existsSync(file), false);
});

test('appendPortalHealth self-trims old rows on every append, so the file never grows unbounded', async () => {
  const file = tmpFile();
  const now = Date.now();
  const old = new Date(now - 40 * 86400000).toISOString();
  writeFileSync(file, PORTAL_HEALTH_HEADER + [old, 'OldCo', 'reachable'].join('\t') + '\n', 'utf-8');
  await appendPortalHealth([{ timestamp: new Date(now).toISOString(), company: 'NewCo', status: 'reachable' }], file);
  const records = loadPortalHealth(file);
  assert.equal(records.length, 1, 'the 40-day-old row should have been trimmed away by the append itself');
  assert.equal(records[0].company, 'NewCo');
});

test('appendPortalHealth keeps rows within the retention window', async () => {
  const file = tmpFile();
  const now = Date.now();
  const recent = new Date(now - 1 * 86400000).toISOString();
  writeFileSync(file, PORTAL_HEALTH_HEADER + [recent, 'ExistingCo', 'reachable'].join('\t') + '\n', 'utf-8');
  await appendPortalHealth([{ timestamp: new Date(now).toISOString(), company: 'NewCo', status: 'reachable' }], file);
  const records = loadPortalHealth(file);
  assert.equal(records.length, 2);
  assert.deepEqual(records.map((r) => r.company).sort(), ['ExistingCo', 'NewCo']);
});

test('trimPortalHealth keeps malformed/header-only rows untouched by the age filter (never crashes on bad timestamps)', () => {
  const file = tmpFile();
  const now = Date.now();
  const recent = new Date(now - 1 * 86400000).toISOString();
  writeFileSync(
    file,
    PORTAL_HEALTH_HEADER
      + ['not-a-date', 'WeirdCo', 'reachable'].join('\t') + '\n'
      + [recent, 'NewCo', 'reachable'].join('\t') + '\n',
    'utf-8',
  );
  assert.doesNotThrow(() => trimPortalHealth(file, { maxAgeDays: 14, now }));
  const records = loadPortalHealth(file);
  // An unparseable timestamp is kept (fails safe: never silently discard data
  // we can't confidently date), not treated as "infinitely old".
  assert.ok(records.some((r) => r.company === 'WeirdCo'));
  assert.ok(records.some((r) => r.company === 'NewCo'));
});

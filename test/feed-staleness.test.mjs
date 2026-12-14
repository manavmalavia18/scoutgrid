import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStale, ageMinutesOf, fetchedAtFromFeedJson, WATCHED_FEEDS, isGenuinelyActive } from '../lib/feed-staleness.mjs';

test('isStale is false for a feed well within its threshold', () => {
  const now = Date.parse('2026-10-30T14:00:00Z');
  const fetchedAt = '2026-10-30T13:50:00Z'; // 10 min ago
  assert.equal(isStale(fetchedAt, 60, now), false);
});

test('isStale is true once age exceeds the threshold', () => {
  const now = Date.parse('2026-10-30T14:00:00Z');
  const fetchedAt = '2026-10-30T12:00:00Z'; // 120 min ago
  assert.equal(isStale(fetchedAt, 60, now), true);
});

test('isStale is false exactly AT the threshold boundary (strictly greater-than, not >=)', () => {
  const now = Date.parse('2026-10-30T14:00:00Z');
  const fetchedAt = '2026-10-30T13:00:00Z'; // exactly 60 min ago
  assert.equal(isStale(fetchedAt, 60, now), false);
});

test('isStale treats a missing/unparseable fetchedAt as stale (fail safe, not fail silent)', () => {
  assert.equal(isStale(null, 60), true);
  assert.equal(isStale(undefined, 60), true);
  assert.equal(isStale('not a date', 60), true);
  assert.equal(isStale('', 60), true);
});

test('ageMinutesOf computes the correct rounded age', () => {
  const now = Date.parse('2026-10-30T14:00:00Z');
  assert.equal(ageMinutesOf('2026-10-30T13:30:00Z', now), 30);
});

test('ageMinutesOf returns Infinity for an unparseable timestamp (never looks accidentally fresh)', () => {
  assert.equal(ageMinutesOf('garbage'), Infinity);
  assert.equal(ageMinutesOf(null), Infinity);
});

test('fetchedAtFromFeedJson extracts the standard fetchedAt field', () => {
  assert.equal(fetchedAtFromFeedJson({ fetchedAt: '2026-10-30T00:00:00Z', jobs: [] }), '2026-10-30T00:00:00Z');
});

test('fetchedAtFromFeedJson handles missing/malformed input safely', () => {
  assert.equal(fetchedAtFromFeedJson(null), null);
  assert.equal(fetchedAtFromFeedJson(undefined), null);
  assert.equal(fetchedAtFromFeedJson({}), null);
  assert.equal(fetchedAtFromFeedJson('not an object'), null);
});

test('WATCHED_FEEDS covers every originally-Tailscale-dependent workflow, no duplicates', () => {
  const workflows = WATCHED_FEEDS.map((f) => f.workflow);
  assert.equal(new Set(workflows).size, workflows.length, 'no workflow should be watched twice');
  for (const expected of ['hc.yml', 'hc-data.yml', 'jobright.yml', 'nextplay.yml', 'linkedin.yml']) {
    assert.ok(workflows.includes(expected), `${expected} must be watched`);
  }
});

test('WATCHED_FEEDS thresholds are all meaningfully larger than a single missed cron cycle', () => {
  // hc/hc-data/jobright/nextplay run every 15min, linkedin every 2h (120min)
  // -- every threshold here should be at least 2x its own cadence so one
  // slow/contended cycle never false-triggers a retry storm.
  for (const f of WATCHED_FEEDS) {
    assert.ok(f.thresholdMinutes >= 30, `${f.workflow}'s threshold (${f.thresholdMinutes}min) looks too tight`);
  }
  const linkedin = WATCHED_FEEDS.find((f) => f.workflow === 'linkedin.yml');
  assert.ok(linkedin.thresholdMinutes >= 120, 'linkedin threshold must be well above its 2h cadence');
});

// Confirmed live 2026-12-14: scan.yml/workday.yml/tracked.yml heartbeats
// are shaped `{"at": "<iso>", ...}`, NOT `{"fetchedAt": ...}` -- the
// watchdog needs to recognize both shapes so these workflows can be
// watched without a separate parsing path.
test('fetchedAtFromFeedJson falls back to the "at" field (scan/workday/tracked heartbeat shape)', () => {
  assert.equal(fetchedAtFromFeedJson({ at: '2026-12-14T10:00:00Z', exitCode: 0 }), '2026-12-14T10:00:00Z');
});

test('fetchedAtFromFeedJson prefers fetchedAt over at when both are somehow present', () => {
  assert.equal(fetchedAtFromFeedJson({ fetchedAt: '2026-12-14T10:00:00Z', at: '2026-12-14T09:00:00Z' }), '2026-12-14T10:00:00Z');
});

// Confirmed live 2026-12-14: GitHub's native schedule trigger went ~9-14
// hours between firings for scan.yml/workday.yml/tracked.yml despite a
// */5- or /15-minute cron spec -- the EXACT SAME "native cron is
// unreliable on this repo" pattern already documented above for
// hc/hc-data (only 3 of the last 30 hc.yml runs were genuinely
// cron-triggered). Those three just hadn't been added to WATCHED_FEEDS
// yet because they don't depend on Tailscale, the watchdog's original
// motivating cause -- but the underlying problem (GitHub's own scheduler,
// not the self-hosted runner or Tailscale) affects them identically.
test('WATCHED_FEEDS also covers the non-Tailscale self-hosted-runner workflows hit by the same native-cron unreliability', () => {
  const byWorkflow = Object.fromEntries(WATCHED_FEEDS.map((f) => [f.workflow, f]));
  assert.ok(byWorkflow['scan.yml'], 'scan.yml (GHAL, */5min cron) must be watched');
  assert.equal(byWorkflow['scan.yml'].file, 'data/scan-ghal-heartbeat.json');
  assert.ok(byWorkflow['workday.yml'], 'workday.yml (*/15min cron) must be watched');
  assert.equal(byWorkflow['workday.yml'].file, 'data/scan-workday-heartbeat.json');
  assert.ok(byWorkflow['tracked.yml'], 'tracked.yml (*/15min cron) must be watched');
  assert.equal(byWorkflow['tracked.yml'].file, 'data/scan-tracked-heartbeat.json');
  for (const wf of ['scan.yml', 'workday.yml', 'tracked.yml']) {
    assert.ok(byWorkflow[wf].thresholdMinutes >= 20 && byWorkflow[wf].thresholdMinutes <= 90,
      `${wf} threshold ${byWorkflow[wf].thresholdMinutes}min should be in a sane 20-90min range`);
  }
});

// Confirmed live 2026-12-14: 6 workflow runs from 2026-12-07 (a full week
// earlier) are permanently stuck in GitHub's "queued" state -- the
// cancel-run and delete-run REST endpoints both reject them with
// confusing/contradictory errors ("not been queued yet" / 403), a known
// GitHub platform bug with no API-side remedy. check-feed-staleness.mjs's
// hasActiveRun() treated ANY queued/in_progress run as proof a workflow
// was "already running," so these zombies PERMANENTLY blocked the
// watchdog from ever retriggering jobright.yml/nextplay.yml/scan.yml/
// workday.yml/tracked.yml -- the watchdog looked like it was working
// (logged "already-running", no error) but silently never actually healed
// anything for these 5 workflows, the entire time it's existed for them.
// No real run legitimately stays queued/in_progress for anywhere near this
// long (every workflow here has a timeout-minutes well under 60), so an
// age ceiling distinguishes a genuine in-flight run from a GitHub-side
// ghost.
test('isGenuinelyActive treats a recent queued/in_progress run as active', () => {
  const now = Date.parse('2026-12-14T20:00:00Z');
  assert.equal(isGenuinelyActive({ created_at: '2026-12-14T19:50:00Z' }, now), true);
});

test('isGenuinelyActive treats a run queued for days as a GitHub-side zombie, not active', () => {
  const now = Date.parse('2026-12-14T20:00:00Z');
  assert.equal(isGenuinelyActive({ created_at: '2026-12-07T19:29:15Z' }, now), false);
});

test('isGenuinelyActive fails safe (treats as active) when created_at is missing/unparseable', () => {
  const now = Date.parse('2026-12-14T20:00:00Z');
  assert.equal(isGenuinelyActive({ created_at: 'garbage' }, now), true);
  assert.equal(isGenuinelyActive({}, now), true);
  assert.equal(isGenuinelyActive(null, now), false, 'no run at all means nothing is active');
});

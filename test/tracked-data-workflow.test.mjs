import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

test('tracked board workflow can backfill seven posted days manually without changing hourly one-day scans', () => {
  const text = readFileSync(new URL('../.github/workflows/tracked.yml', import.meta.url), 'utf8');
  const doc = yaml.load(text);
  const dispatch = doc.on?.workflow_dispatch || doc.true?.workflow_dispatch;
  assert.ok(dispatch?.inputs?.days);
  assert.equal(dispatch.inputs.days.default, '1');
  assert.equal(dispatch.inputs.days.type, 'choice');
  assert.ok(dispatch.inputs.days.options.includes('7'));
  const run = doc.jobs.scan.steps.find(x => x.name === 'Run tracked-boards scan');
  assert.match(run.env.TRACKED_SINCE, /inputs\.days/);
  // A healthy production run has taken 770.1 seconds. The prior 13-minute
  // ceiling (780 seconds) left under 10 seconds for checkout/npm startup and
  // caused repeated job-level timeout cancellations before publication.
  //
  // Confirmed live 2026-12-01: even after raising this to 20 minutes, two
  // separate real runs had "Run tracked-boards scan" step SUCCEED (one
  // took ~1113s = 18.55min) only for the following "Commit results" step
  // to be cancelled mid-retry by the same job-level timeout -- the scan's
  // real completed results were discarded. "Commit results" retries the
  // push up to 8 times with real exponential backoff (8+16+...+64 = 288s
  // worst case) on top of checkout/npm/push time, so a scan alone taking
  // ~18.5 minutes leaves nowhere near enough of a 20-minute budget for
  // that. Needs enough margin for scan (worst case observed ~19min) +
  // commit retry overhead (worst case ~5-6min) + checkout/npm (~1-2min).
  assert.match(String(doc.jobs.scan['timeout-minutes']), /inputs\.days.*40.*30/);
});

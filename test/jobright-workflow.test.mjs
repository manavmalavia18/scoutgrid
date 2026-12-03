import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

// Confirmed live 2026-12-03: the "Connect to Tailscale exit node" step
// repeatedly hung for its whole remaining job budget (20min total, this
// step alone consumed well over 15 of those minutes multiple times) when
// the shared residential exit node had a flaky moment, cascading into
// 3+ consecutive cancelled runs in under 16 hours even with Tailscale
// confirmed healthy moments later. A hung connect attempt should fail
// fast instead of silently eating the whole job timeout, so a bad
// attempt costs minutes, not the entire 20-minute budget, and the next
// scheduled trigger isn't stuck queued behind it as long. Same exit
// node, same risk, in nextplay.yml and linkedin.yml.
for (const path of ['../.github/workflows/jobright.yml', '../.github/workflows/nextplay.yml', '../.github/workflows/linkedin.yml']) {
  test(`${path}: the Tailscale connect step has its own short step-level timeout, well under the job timeout`, () => {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8');
    const doc = yaml.load(text);
    const job = doc.jobs.scan;
    const connectStep = job.steps.find((s) => s.name === 'Connect to Tailscale exit node');
    assert.ok(connectStep, 'expected a "Connect to Tailscale exit node" step');
    assert.ok(
      Number.isFinite(connectStep['timeout-minutes']) && connectStep['timeout-minutes'] > 0,
      'the connect step must set its own timeout-minutes',
    );
    assert.ok(
      connectStep['timeout-minutes'] < job['timeout-minutes'],
      'the connect step timeout must be meaningfully shorter than the whole job timeout, so a hang here cannot consume the entire job budget',
    );
  });
}


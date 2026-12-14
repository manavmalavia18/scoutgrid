// Pure, testable logic for check-feed-staleness.mjs — given a feed's
// fetchedAt timestamp and its expected refresh cadence, decide whether it's
// stale enough to warrant an automatic retrigger. The actual file reading
// and GitHub API calls stay in the thin orchestration script so this can
// be unit tested without touching the filesystem or network.

/**
 * A feed counts as stale once it's past `thresholdMinutes` — deliberately
 * more than the feed's own cron cadence (not exactly equal to it), so a
 * single missed/slow cycle doesn't trigger a retry storm; only a feed
 * that's genuinely stuck (the Tailscale-exit-node-drops-mid-run pattern
 * this was built for) crosses the line.
 */
export function isStale(fetchedAtIso, thresholdMinutes, now = Date.now()) {
  const ms = Date.parse(fetchedAtIso);
  if (!Number.isFinite(ms)) return true; // missing/unparseable fetchedAt is itself a staleness signal
  const ageMinutes = (now - ms) / 60000;
  return ageMinutes > thresholdMinutes;
}

export function ageMinutesOf(fetchedAtIso, now = Date.now()) {
  const ms = Date.parse(fetchedAtIso);
  if (!Number.isFinite(ms)) return Infinity;
  return Math.round((now - ms) / 60000);
}

/**
 * The feeds this watchdog covers. Originally every workflow that routes
 * through the user's own Tailscale exit node (the ones vulnerable to the
 * Mac-sleeps-mid-run connectivity drop this watchdog was built for) —
 * since extended (2026-12-14) to also cover self-hosted-runner workflows
 * hit by the SAME root cause (GitHub's own scheduler not firing the cron
 * trigger at all) even without any Tailscale dependency. Threshold is
 * roughly 3x the feed's own cron cadence: generous enough
 * that normal GH Actions scheduling jitter/contention never false-fires,
 * tight enough to catch a feed that's been stuck for multiple missed
 * cycles, not just one slow one.
 */
export const WATCHED_FEEDS = [
  // 60 -> 30 on 2026-11-16: hc.yml/hc-data.yml's own cron went 45min ->
  // 15min at the user's explicit request ("rate limit wont be a thing"),
  // but GitHub's native schedule trigger is unreliable at frequent
  // intervals on this repo (confirmed: only 3 of the last 30 hc.yml runs
  // were genuinely cron-triggered — everything else, including every run
  // in the preceding hour, came from THIS watchdog instead). Leaving the
  // threshold at 60 would have silently reverted the effective cadence
  // back to ~60min whenever the native cron got dropped, defeating the
  // whole point of asking for 15min. 30 is exactly 2x the new 15min
  // cadence -- the existing test below (retry-storm guard) requires at
  // least that, so one slow/contended cycle still can't false-trigger.
  { file: 'data/hiringcafe-feed.json', workflow: 'hc.yml', thresholdMinutes: 30 },
  { file: 'data/hiringcafe-feed-data.json', workflow: 'hc-data.yml', thresholdMinutes: 30 },
  { file: 'data/jr-board-fresh.json', workflow: 'jobright.yml', thresholdMinutes: 60 },
  { file: 'data/nextplay-feed.json', workflow: 'nextplay.yml', thresholdMinutes: 60 },
  { file: 'data/linkedin-feed.json', workflow: 'linkedin.yml', thresholdMinutes: 240 },
  // Added 2026-12-14: the SAME native-cron-unreliability problem this
  // watchdog exists for (GitHub's own scheduler, not the self-hosted
  // runner or Tailscale) was confirmed live for these three too --
  // scan.yml/workday.yml/tracked.yml went ~9-14 hours between genuinely
  // "schedule"-triggered runs despite a */5- or /15-minute cron spec, with
  // the runner sitting healthy and idle the whole time (it was never sent
  // a job to pick up). They don't depend on Tailscale (the watchdog's
  // original motivating cause), which is why they weren't here already --
  // but the underlying fix (an independent GitHub-hosted check that can
  // retrigger via workflow_dispatch) is identical. Thresholds use 30min for
  // all three -- comfortably above 2x even the slowest (15min) cadence,
  // matching the existing retry-storm-guard convention above, while
  // avoiding extra dispatch noise on scan.yml's much faster 5min cadence.
  { file: 'data/scan-ghal-heartbeat.json', workflow: 'scan.yml', thresholdMinutes: 30 },
  { file: 'data/scan-workday-heartbeat.json', workflow: 'workday.yml', thresholdMinutes: 30 },
  { file: 'data/scan-tracked-heartbeat.json', workflow: 'tracked.yml', thresholdMinutes: 30 },
];

/** Extracts fetchedAt from the two known feed-JSON shapes used in this repo. */
export function fetchedAtFromFeedJson(parsed) {
  if (!parsed || typeof parsed !== 'object') return null;
  // `fetchedAt` is the original shape (hc/hc-data/jobright/nextplay/
  // linkedin feed JSON). `at` is the shape scan.yml/workday.yml/tracked.yml
  // write to their own scan-*-heartbeat.json files -- a different writer,
  // same meaning (ISO timestamp of the last fetch attempt). Checking
  // `fetchedAt` first keeps the original shape's behavior byte-identical
  // when both happen to be present.
  return parsed.fetchedAt || parsed.at || null;
}

/**
 * True if a queued/in_progress GitHub Actions run should count as
 * genuinely blocking a retrigger -- vs. a GitHub-side "ghost" run stuck
 * forever in a non-terminal state that neither the cancel-run nor
 * delete-run REST endpoint will touch (confirmed live 2026-12-14: 6 runs
 * from a full week earlier, rejected by both endpoints with contradictory
 * errors). No legitimate run here stays queued/in_progress anywhere near
 * `maxAgeMinutes` (every watched workflow's own timeout-minutes is well
 * under 60), so an age ceiling is a safe way to stop tolerating exactly
 * the zombies this watchdog otherwise can never clear on its own --
 * without it, a single stuck ghost run permanently disables retriggering
 * for that workflow, silently, for as long as the ghost exists.
 *
 * Fails SAFE toward "still active" (not toward "go ahead and retrigger")
 * when age can't be determined, since the cost of a missing age is a
 * skipped retrigger cycle (retried again next tick) vs. the cost of
 * assuming absent is a possible duplicate run.
 */
export function isGenuinelyActive(run, now = Date.now(), maxAgeMinutes = 120) {
  if (!run) return false;
  const created = Date.parse(run.created_at);
  if (!Number.isFinite(created)) return true;
  const ageMinutes = (now - created) / 60000;
  return ageMinutes <= maxAgeMinutes;
}

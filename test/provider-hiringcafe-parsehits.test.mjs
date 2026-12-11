import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHits } from '../providers/hiringcafe.mjs';

// Confirmed live 2026-12-11: HiringCafe's search-hits payload started
// returning apply_url as a RELATIVE path ("/applyclick/0/<token>") instead
// of an absolute https:// URL. parseHits()'s /^https?:\/\// validity check
// silently rejected every single hit as a result -- real job counts (14,
// 370, 135...) per query collapsed to 0 parsed jobs, which then tripped
// the zero_jobs_after_successful_page safety check and aborted the whole
// scan, discarding genuinely-collected data and stalling the feed for
// hours even though HiringCafe itself was serving real results.
test('parseHits resolves a relative apply_url against the HiringCafe origin instead of discarding the hit', () => {
  const hits = [{
    is_expired: false,
    job_information: { title: 'Backend Engineer' },
    apply_url: '/applyclick/0/9y53dtlk2u3bv8w1',
    board_token: 'acme',
    v5_processed_job_data: { company_name: 'Acme Corp', formatted_workplace_location: 'Remote' },
  }];
  const out = parseHits(hits);
  assert.equal(out.length, 1, 'a relative apply_url should still produce a usable job, not be silently dropped');
  assert.match(out[0].url, /^https:\/\/hiringcafe\.com\/applyclick\/0\/9y53dtlk2u3bv8w1$/);
});

test('parseHits still accepts an absolute apply_url unchanged (no behavior change for the normal case)', () => {
  const hits = [{
    is_expired: false,
    job_information: { title: 'Frontend Engineer' },
    apply_url: 'https://boards.greenhouse.io/acme/jobs/123',
    board_token: 'acme',
    v5_processed_job_data: { company_name: 'Acme Corp', formatted_workplace_location: 'Remote' },
  }];
  const out = parseHits(hits);
  assert.equal(out.length, 1);
  assert.equal(out[0].url, 'https://boards.greenhouse.io/acme/jobs/123');
});

test('parseHits still rejects a genuinely malformed apply_url (not just any relative-looking string)', () => {
  const hits = [{
    is_expired: false,
    job_information: { title: 'Nope' },
    apply_url: 'not a url at all',
    board_token: 'acme',
  }];
  const out = parseHits(hits);
  assert.equal(out.length, 0);
});

// Protocol-relative URLs ("//host/path") also start with "/" but resolve
// against the HOST embedded in the string, not against ORIGIN -- if the
// relative-path fix didn't exclude this shape, a malicious or corrupted
// apply_url could point jobs at an arbitrary external host while looking
// like a harmless site-relative path.
test('parseHits rejects a protocol-relative apply_url instead of resolving it to an arbitrary external host', () => {
  const hits = [{
    is_expired: false,
    job_information: { title: 'Suspicious' },
    apply_url: '//evil.example.com/steal',
    board_token: 'acme',
  }];
  const out = parseHits(hits);
  assert.equal(out.length, 0, 'a protocol-relative apply_url must not resolve to evil.example.com');
});

import { describe, expect, it } from 'vitest';
import { flakyTests } from '../src/notify.ts';

// Real Playwright 1.65 output (forced flake, retries: 1), as streamed by Nx in CI.
const real = [
  '2026-12-01T04:11:02.1Z 01O @acme/checkout-e2e:   1 flaky',
  '2026-12-01T04:11:02.1Z 01O @acme/checkout-e2e:     [chromium] › tests/checkout.spec.ts:10:1 › checkout journey 1 @flaky-demo ──────────────────────',
  '2026-12-01T04:11:02.1Z 01O @acme/checkout-e2e:   7 passed (1.5s)',
];

describe('SPEC-009 flake detection (REQ-B09)', () => {
  it('SPEC-009/AC-2: a test that failed then passed on retry is reported as a flake', () => {
    expect(flakyTests(real)).toEqual(['[chromium] › tests/checkout.spec.ts:10:1 › checkout journey 1 @flaky-demo']);
  });
  it('no flake line → nothing reported', () => {
    expect(flakyTests(['  8 passed (1.2s)'])).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import { testDurationMs } from '../../src/github.js';

const job = (name, startedAt, completedAt) => ({ name, startedAt, completedAt });

describe('Test selection: how long the Test check took', () => {
  it('is the one Test job\'s own time where it ran as a single job', () => {
    expect(testDurationMs([job('Test', '2026-12-08T10:00:00Z', '2026-12-08T10:12:00Z'), job('Checks', '2026-12-08T10:00:00Z', '2026-12-08T10:30:00Z')])).toBe(12 * 60_000);
  });

  it('is the span of the runners where it ran as runners, not the fan-in\'s own few seconds', () => {
    const jobs = [
      job('Test (1)', '2026-12-08T10:00:00Z', '2026-12-08T10:09:00Z'),
      job('Test (2)', '2026-12-08T10:00:05Z', '2026-12-08T10:08:00Z'),
      job('Test (3)', '2026-12-08T10:00:10Z', '2026-12-08T10:11:00Z'),
      job('Test (4)', '2026-12-08T10:00:03Z', '2026-12-08T10:06:00Z'),
      job('Test', '2026-12-08T10:11:05Z', '2026-12-08T10:11:15Z'),
    ];
    expect(testDurationMs(jobs)).toBe(11 * 60_000);
  });

  it('is unknown where a runner never started and finished, and where no Test job is listed', () => {
    expect(testDurationMs([job('Test (1)', '2026-12-08T10:00:00Z', '2026-12-08T10:09:00Z'), job('Test (2)', null, null)])).toBeNull();
    expect(testDurationMs([job('Checks', '2026-12-08T10:00:00Z', '2026-12-08T10:09:00Z')])).toBeNull();
  });
});

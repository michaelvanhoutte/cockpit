import { describe, expect, it } from 'vitest';

import { collect, GitHubError, listRuns } from '../../src/github.js';

const SINCE = new Date('2026-08-08T00:00:00Z');

const ok = (body) => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => body,
});

const notOk = (status, headers = {}) => ({
  ok: false,
  status,
  headers: { get: (name) => headers[name] ?? null },
  json: async () => ({}),
});

let nextId = 1;
const rawRun = (overrides = {}) => ({
  id: nextId++,
  name: 'CI',
  path: '.github/workflows/ci.yml',
  event: 'push',
  conclusion: 'success',
  status: 'completed',
  head_sha: 'aaaaaaa',
  created_at: '2026-09-01T12:00:00Z',
  run_attempt: 1,
  html_url: 'https://github.com/o/r/actions/runs/1',
  ...overrides,
});

/** A fetch that answers run pages from `pages` and every job request with `jobs`. */
function stubFetch({ pages = [[]], jobs = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/jobs')) return ok({ jobs });
    const page = Number(url.match(/[?&]page=(\d+)/)?.[1] ?? 1);
    return ok({ workflow_runs: pages[page - 1] ?? [] });
  };
  return { fetchImpl, calls };
}

describe('listRuns', () => {
  it('stops at the edge of the window rather than reading the whole history, and says it got there', async () => {
    const { fetchImpl } = stubFetch({
      pages: [
        [
          rawRun({ created_at: '2026-09-01T12:00:00Z' }),
          rawRun({ created_at: '2026-07-01T12:00:00Z' }),
        ],
      ],
    });
    const { runs, truncated, reachedWindowEdge } = await listRuns({
      repo: 'o/r',
      since: SINCE,
      maxRuns: 100,
      fetchImpl,
    });
    expect(runs).toHaveLength(1);
    expect(truncated).toBe(false);
    // The returned runs are all inside the window whatever the history is, so
    // this flag is the only thing that can tell the model the difference.
    expect(reachedWindowEdge).toBe(true);
  });

  it('reads an older window by asking for its range, and leaves out the runs from its end on', async () => {
    const { fetchImpl, calls } = stubFetch({
      pages: [
        [
          rawRun({ id: 101, created_at: '2026-09-01T00:00:00Z' }),
          rawRun({ id: 102, created_at: '2026-08-31T23:59:59Z' }),
          rawRun({ id: 103, created_at: '2026-08-08T00:00:00Z' }),
          rawRun({ id: 104, created_at: '2026-08-07T23:59:59Z' }),
        ],
      ],
    });
    const { runs } = await listRuns({
      repo: 'o/r',
      since: SINCE,
      until: new Date('2026-09-01T00:00:00Z'),
      maxRuns: 100,
      fetchImpl,
    });
    expect(runs.map((run) => run.id)).toEqual([102, 103]);
    expect(decodeURIComponent(calls[0])).toContain('&created=2026-08-08T00:00:00Z..2026-09-01T00:00:00Z&');
  });

  it('says it never reached the edge when the branch simply has no more history', async () => {
    const { fetchImpl } = stubFetch({ pages: [[rawRun()]] });
    const { reachedWindowEdge } = await listRuns({
      repo: 'o/r',
      since: SINCE,
      maxRuns: 100,
      fetchImpl,
    });
    expect(reachedWindowEdge).toBe(false);
  });

  it('stops at its budget and says so, so the window it reports is the one it read', async () => {
    const { fetchImpl } = stubFetch({
      pages: [[rawRun(), rawRun(), rawRun()]],
    });
    const { runs, truncated } = await listRuns({ repo: 'o/r', since: SINCE, maxRuns: 2, fetchImpl });
    expect(runs).toHaveLength(2);
    expect(truncated).toBe(true);
  });

  it('leaves out a run belonging to no workflow file, and counts what it left out', async () => {
    const { fetchImpl } = stubFetch({
      pages: [
        [
          rawRun(),
          rawRun({
            name: 'npm_and_yarn in /. for esbuild - Update #1547810405',
            path: 'dynamic/dependabot/dependabot-updates',
            conclusion: 'failure',
          }),
        ],
      ],
    });
    const { runs, ignored } = await listRuns({ repo: 'o/r', since: SINCE, maxRuns: 100, fetchImpl });
    expect(runs.map((run) => run.workflow)).toEqual(['CI']);
    expect(ignored).toBe(1);
  });

  it("leaves out a run another run's completion started, which reports on a pull request, without spending the budget on it", async () => {
    const { fetchImpl } = stubFetch({
      pages: [[rawRun(), rawRun({ name: 'Pull request tests', path: '.github/workflows/pr-tests.yml', event: 'workflow_run', conclusion: 'failure' })]],
    });
    const { runs, ignored, truncated } = await listRuns({ repo: 'o/r', since: SINCE, maxRuns: 1, fetchImpl });
    expect(runs.map((run) => run.workflow)).toEqual(['CI']);
    expect({ ignored, truncated }).toEqual({ ignored: 0, truncated: false });
  });

  it("keeps staging's deploy, which the end of main's CI run starts", async () => {
    const { fetchImpl } = stubFetch({
      pages: [[rawRun({ name: 'Deploy staging', path: '.github/workflows/deploy-staging.yml', event: 'workflow_run', conclusion: 'failure' })]],
    });
    const { runs } = await listRuns({ repo: 'o/r', since: SINCE, maxRuns: 5, fetchImpl });
    expect(runs.map((run) => run.workflow)).toEqual(['Deploy staging']);
  });

  it('reads the next page while a full one keeps arriving', async () => {
    const full = Array.from({ length: 100 }, () => rawRun());
    const { fetchImpl, calls } = stubFetch({ pages: [full, [rawRun()]] });
    const { runs } = await listRuns({ repo: 'o/r', since: SINCE, maxRuns: 500, fetchImpl });
    expect(runs).toHaveLength(101);
    expect(calls.filter((url) => url.includes('page=2'))).toHaveLength(1);
  });

  it('says it stopped short at the 1,000 runs a filtered list ends at, which arrives as an empty page', async () => {
    const pages = Array.from({ length: 10 }, () => Array.from({ length: 100 }, () => rawRun()));
    const { fetchImpl, calls } = stubFetch({ pages });
    const { runs, truncated } = await listRuns({ repo: 'o/r', since: SINCE, maxRuns: 5_000, fetchImpl });
    expect(runs).toHaveLength(1_000);
    expect(truncated).toBe(true);
    expect(calls).toHaveLength(10);
  });
});

describe('collect', () => {
  it('fails loudly on a refusal, so no page is built from half a picture', async () => {
    const fetchImpl = async () => notOk(500);
    await expect(
      collect({ repo: 'o/r', since: SINCE, fetchImpl, retries: 0 }),
    ).rejects.toThrow(GitHubError);
  });

  it('rides out one transient failure, rather than discarding four hundred good requests', async () => {
    let calls = 0;
    const fetchImpl = async (url) => {
      calls += 1;
      if (calls === 1) return notOk(502);
      if (url.includes('/jobs')) return ok({ jobs: [] });
      return ok({ workflow_runs: [rawRun()] });
    };
    const { runs } = await collect({ repo: 'o/r', since: SINCE, fetchImpl, retryDelayMs: 0 });
    expect(runs).toHaveLength(1);
  });

  it('rides out a connection that never answered, the same way', async () => {
    let calls = 0;
    const fetchImpl = async (url) => {
      calls += 1;
      if (calls === 1) throw new Error('socket hang up');
      if (url.includes('/jobs')) return ok({ jobs: [] });
      return ok({ workflow_runs: [rawRun()] });
    };
    const { runs } = await collect({ repo: 'o/r', since: SINCE, fetchImpl, retryDelayMs: 0 });
    expect(runs).toHaveLength(1);
  });

  it('does not retry a refusal that would say the same thing again', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return notOk(404);
    };
    await expect(collect({ repo: 'o/r', since: SINCE, fetchImpl, retryDelayMs: 0 })).rejects.toThrow(
      GitHubError,
    );
    expect(calls).toBe(1);
  });

  it('never retries a spent rate limit, because asking again is what spent it', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return notOk(403, { 'x-ratelimit-remaining': '0' });
    };
    await expect(
      collect({ repo: 'o/r', since: SINCE, fetchImpl, retryDelayMs: 0 }),
    ).rejects.toMatchObject({ reason: 'rate-limit' });
    expect(calls).toBe(1);
  });

  it('names a spent rate limit as itself, because the fix for it is a different one', async () => {
    const fetchImpl = async () =>
      notOk(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1789000000' });
    await expect(collect({ repo: 'o/r', since: SINCE, fetchImpl })).rejects.toMatchObject({
      reason: 'rate-limit',
    });
  });

  it('does not ask a skipped run for its jobs, because it ran none', async () => {
    const { fetchImpl, calls } = stubFetch({
      pages: [[rawRun({ conclusion: 'skipped' }), rawRun()]],
    });
    const { runs, requests } = await collect({ repo: 'o/r', since: SINCE, fetchImpl });
    expect(runs).toHaveLength(2);
    expect(requests).toBe(1);
    expect(calls.filter((url) => url.includes('/jobs'))).toHaveLength(1);
  });

  it('carries the failing step of a job through, and leaves it empty when none is recorded', async () => {
    const { fetchImpl } = stubFetch({
      pages: [[rawRun({ conclusion: 'failure' })]],
      jobs: [
        {
          run_id: 1,
          name: 'E2E (F3)',
          conclusion: 'failure',
          status: 'completed',
          started_at: '2026-09-01T12:00:00Z',
          completed_at: '2026-09-01T12:05:00Z',
          html_url: 'https://github.com/o/r/actions/runs/1/job/9',
          steps: [
            {
              number: 1,
              name: 'Checkout',
              conclusion: 'success',
              started_at: '2026-09-01T12:00:00Z',
              completed_at: '2026-09-01T12:00:05Z',
            },
            { name: 'Run pnpm test:e2e', conclusion: 'failure' },
          ],
        },
        {
          run_id: 1,
          name: 'Build',
          conclusion: 'cancelled',
          status: 'completed',
          started_at: '2026-09-01T12:00:00Z',
          completed_at: '2026-09-01T12:00:30Z',
          html_url: 'https://github.com/o/r/actions/runs/1/job/8',
          steps: [],
        },
      ],
    });
    const { jobs } = await collect({ repo: 'o/r', since: SINCE, fetchImpl });
    expect(jobs[0].failedStep).toBe('Run pnpm test:e2e');
    expect(jobs[1].failedStep).toBeNull();
  });

  it('carries each step with its timings through, empty where the API gave none', async () => {
    const { fetchImpl } = stubFetch({
      pages: [[rawRun()]],
      jobs: [
        {
          run_id: 1,
          name: 'Test',
          conclusion: 'success',
          status: 'completed',
          html_url: 'https://github.com/o/r/actions/runs/1/job/9',
          steps: [
            {
              number: 1,
              name: 'Checkout',
              conclusion: 'success',
              started_at: '2026-09-01T12:00:00Z',
              completed_at: '2026-09-01T12:00:05Z',
            },
            { number: 2, name: 'Deploy', conclusion: 'skipped' },
          ],
        },
      ],
    });
    const { jobs } = await collect({ repo: 'o/r', since: SINCE, fetchImpl });
    expect(jobs[0].steps).toEqual([
      { number: 1, name: 'Checkout', conclusion: 'success', startedAt: '2026-09-01T12:00:00Z', completedAt: '2026-09-01T12:00:05Z' },
      { number: 2, name: 'Deploy', conclusion: 'skipped', startedAt: null, completedAt: null },
    ]);
  });
});

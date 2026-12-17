//
// What the Test job runs and how it is dealt across its runners
// (.github/workflows/ci.yml, the matrix job named `Test` and the fan-in named
// `Test`): the one place that says how many runners there are and which of them
// runs what. The workflow's matrix lists the same runners, which a test holds
// together, as it does for the E2E shards (scripts/lib/e2e-record.mjs).
//
// **Every run runs every test; none is picked by what changed.** What differs is
// where the API's tests run:
//
// - **On a pull request** they run on Node, and the ones that lean on Cloudflare
//   itself (apps/api/tests/on-cloudflare.ts) run on its simulation as well.
// - **On a push to `main`** they all run on the simulation, except one that starts
//   it itself, instrumented for coverage, the one place its report is published.
//
// Pure: no git, no filesystem, no process.env, so each rule is asserted by
// `node --test`.
//

/** How many runners the Test job runs as. */
export const TEST_RUNNERS = 4;

/** The API's package, and what its run on the simulation is called beside its run on Node. */
export const API_PACKAGE = '@cockpit/api';
export const API_ON_CLOUDFLARE = `${API_PACKAGE} on Cloudflare`;

/**
 * The runners each suite goes to. A suite with several is cut into that many
 * parts by Vitest's own `--shard`, one a runner. A package not named here, one
 * added to the workspace included, runs whole on the runner `others` names, so
 * none lands on no runner.
 *
 * Dealt by how long each takes there: move a suite, or cut it once more, when
 * one runner's step keeps finishing well after the rest.
 */
const DEALS = {
  main: { suites: { [API_PACKAGE]: [1, 2, 3] }, others: 4 },
  beforeMerge: {
    suites: { [API_PACKAGE]: [1, 2], [API_ON_CLOUDFLARE]: [1], '@cockpit/web': [3, 4], '@harness-monitor/worker': [3, 4] },
    others: 2,
  },
};

const isPush = (event) => event === 'push';

/** The runners that run `suite` on a run for `event`. */
const runnersOfSuite = (suite, event) => {
  const deal = isPush(event) ? DEALS.main : DEALS.beforeMerge;
  return deal.suites[suite] ?? [deal.others];
};

/** The runner `TEST_RUNNER` names (`2`): its index, or `null` where the variable is unset and everything runs in one process. */
export function parseRunner(value) {
  if (value === undefined || value === '') return null;
  const index = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(index >= 1 && index <= TEST_RUNNERS)) throw new Error(`TEST_RUNNER is a runner from 1 to ${TEST_RUNNERS}, not "${value}"`);
  return index;
}

/** The runners that run any of `packageName`'s tests on a run for `event`, on Node or on the simulation. */
export function runnersOf(packageName, event) {
  const suites = packageName === API_PACKAGE && !isPush(event) ? [API_PACKAGE, API_ON_CLOUDFLARE] : [packageName];
  return [...new Set(suites.flatMap((suite) => runnersOfSuite(suite, event)))].sort();
}

/**
 * Every suite a run for `event` runs: each of `packages` (`{ name, dir }[]`,
 * what scripts/lib/workspace.mjs's testablePackages discovers) once, and before
 * a merge the API's tests on the simulation beside its run on Node. `suite`
 * tells those two apart where the package's name cannot.
 *
 * `mode` and `reason` are what the record of the run carries
 * (scripts/lib/test-record.mjs) and the reports read: always `full`, and no
 * reason on a pull request, where nothing forced it.
 */
export function planTests({ event, packages }) {
  if (!packages) throw new Error('planTests needs the workspace package list (scripts/lib/workspace.mjs).');
  const base = { mode: 'full', reason: isPush(event) ? { rule: 'push to main', path: null } : null };
  const suites = packages.map((pkg) => ({ ...pkg, ...base, suite: pkg.name, script: isPush(event) ? 'test:coverage' : 'test' }));
  const api = packages.find((pkg) => pkg.name === API_PACKAGE);
  if (api && !isPush(event)) suites.push({ ...api, ...base, suite: API_ON_CLOUDFLARE, script: 'test:before-merge' });
  return { event, packages: suites };
}

/**
 * The plan `runner` runs: its share of `plan`, each suite that is cut carrying
 * the `{ index, count }` part that is this runner's. A runner dealt nothing gets
 * an empty list, which passes. With no runner (`null`) the plan is returned as
 * it is.
 */
export function dealPlan(plan, runner) {
  if (runner === null) return plan;
  return {
    ...plan,
    packages: plan.packages.flatMap((pkg) => {
      const runners = runnersOfSuite(pkg.suite, plan.event);
      const at = runners.indexOf(runner);
      if (at === -1) return [];
      return [runners.length === 1 ? pkg : { ...pkg, shard: { index: at + 1, count: runners.length } }];
    }),
  };
}

/** Vitest's own `--shard` argument for a suite's part, or none where it runs whole. */
export function shardArgs(pkg) {
  return pkg.shard ? [`--shard=${pkg.shard.index}/${pkg.shard.count}`] : [];
}

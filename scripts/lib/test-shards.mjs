//
// How the Test job's work is dealt across its runners (.github/workflows/ci.yml,
// the matrix job named `Test` and the fan-in named `Test`): the one place that
// says how many runners there are and how many parts the API suite is cut into.
// The workflow's matrix lists the same runners, which a test holds together,
// as it does for the E2E shards (scripts/lib/e2e-record.mjs).
//
// Every runner works out the same plan scripts/lib/test-selection.mjs always
// made, then takes only its share of it: the API's suite is the one package big
// enough to be cut, so runners 1 to API_SHARDS each run one part of it, dealt by
// Vitest's own `--shard`, and the last runner runs every other package whole.
// A package added to the workspace therefore lands on the last runner and never
// on none.
//
// Pure: no git, no filesystem, no process.env, so each rule is asserted by
// `node --test`.
//

/** The package whose suite is cut into parts. */
export const API_PACKAGE = '@cockpit/api';

/** How many parts the API's suite is cut into, one runner each. */
export const API_SHARDS = 3;

/** How many runners the Test job runs as: one per API part and one for every other package. */
export const TEST_RUNNERS = API_SHARDS + 1;

/** The runner `TEST_RUNNER` names (`2`): its index, or `null` where the variable is unset and the whole plan runs in one process. */
export function parseRunner(value) {
  if (value === undefined || value === '') return null;
  const index = /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(index >= 1 && index <= TEST_RUNNERS)) throw new Error(`TEST_RUNNER is a runner from 1 to ${TEST_RUNNERS}, not "${value}"`);
  return index;
}

/** The runners that run `packageName`'s tests: the parts of the API's suite, or the last runner for any other package. */
export function runnersOf(packageName) {
  return packageName === API_PACKAGE ? Array.from({ length: API_SHARDS }, (_, at) => at + 1) : [TEST_RUNNERS];
}

/**
 * The plan `runner` runs: planTestRun's own answer narrowed to its share. Runner
 * 1 to API_SHARDS keeps the API package alone, carrying the `{ index, count }`
 * part of it for Vitest's `--shard`; the last runner keeps every other package
 * whole. A runner dealt nothing (the API absent from the workspace) gets an
 * empty list, which passes. With no runner (`null`) the plan is returned as it
 * is, so a local run does everything.
 */
export function dealPlan(plan, runner) {
  if (runner === null) return plan;
  if (runner <= API_SHARDS) {
    return { ...plan, packages: plan.packages.filter((pkg) => pkg.name === API_PACKAGE).map((pkg) => ({ ...pkg, shard: { index: runner, count: API_SHARDS } })) };
  }
  return { ...plan, packages: plan.packages.filter((pkg) => pkg.name !== API_PACKAGE) };
}

/** Vitest's own `--shard` argument for a package's part, or none where the package runs whole. */
export function shardArgs(pkg) {
  return pkg.shard ? [`--shard=${pkg.shard.index}/${pkg.shard.count}`] : [];
}

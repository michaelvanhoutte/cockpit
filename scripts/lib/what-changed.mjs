//
// Whether a diff touches anything the mechanical checks cover.
//
// Typecheck, Lint, Test, E2E (F3) and Build read product sources; a diff
// confined to `docs/`, `.claude/` or a root-level `*.md` cannot make any of them
// say anything new. "Document that claude-review passes on any finding, not just
// a clean one" (pull request 341) paid the full suite - 7.7 minutes of browser
// tier alone - to establish that about a CLAUDE.md edit, which is what "Skip the
// mechanical checks on a pull request that touches nothing they cover" (issue
// 345) is about.
//
// CodeQL was not gated on this, though the issue listed its two legs: it no
// longer runs on a pull request at all ("Decide whether CodeQL earns its run
// on every pull request push, or moves to main and a schedule", issue 379),
// so this classifier has nothing to do with it any more.
//
// **An allowlist, so anything unrecognised runs everything.** A path counts as
// non-product only by matching one of the three rules below, which is what keeps
// `.github/workflows/**`, `package.json`, `pnpm-lock.yaml`, `tsconfig*.json`,
// `playwright.config.ts`, `wrangler.jsonc` and every file under `apps/`,
// `packages/`, `scripts/` and `tools/` gating without an entry of their own. A
// denylist gets the opposite failure - the path nobody thought of ships
// untested - and it is silent.
//
// Everything here reads nothing of its own: no filesystem, no environment, no
// subprocess. `classify` takes the two pieces of I/O it needs as functions, so
// every way this can fail is a case in what-changed.test.mjs rather than a path
// only a runner ever walks; `scripts/what-changed.mjs` is the dozen lines that
// supply them.
//
// `changeClass`, below, answers a second, related question this same
// allowlist already had half the answer to: not just "does the mechanical
// suite need to run", but which of the three classes CLAUDE.md's Tests section
// and `reviewsFor` scale a session's own checks to. `scripts/local-changes.mjs` asks it of a
// working tree the same way `scripts/what-changed.mjs` asks `classify` of a
// CI diff, so a session reads the answer instead of judging it by eye
// ("Scale a session's own checks to what the change touches, as CI already
// does", issue 372).
//

/** Directory prefixes whose files no mechanical check reads. */
const NON_PRODUCT_DIRS = ['docs/', '.claude/'];

/** Files under those directories that CI still reads: the rules file holds the import and paid-call rules. */
const READ_BY_CI = ['docs/architecture.yml'];

/**
 * A root-level Markdown file - `CLAUDE.md`, `readme.md`. No slash and no
 * control character, so a `.md` anywhere else is matched by its directory or
 * not at all: `apps/web/` holds no prose worth an exception, one nested under
 * `tools/` is a package's own readme sitting beside code the checks do read,
 * and `\nCLAUDE.md` - a legal filename without trimming ever entering it - is
 * neither, whatever the anchors either side of it decide it starts and ends
 * with.
 */
const ROOT_MARKDOWN = /^[^/\x00-\x1f\x7f]+\.md$/;

/**
 * Whether one changed path is one the mechanical checks have no opinion about.
 *
 * Exact, case-sensitive prefixes. GitHub's filesystem is case-sensitive and
 * `Docs/` is not a directory here, so an unexpected case falls through to
 * "product" - the direction that costs a CI run rather than a merge.
 */
export function isNonProduct(path) {
  const file = String(path ?? '');
  // Blank, not trimmed: a real path is classified by its own untouched bytes,
  // never by a version whitespace was stripped from first. `git diff -z` hands
  // a filename over exactly as it is, and a path beginning with a control
  // character it is legal to carry could otherwise be trimmed into looking
  // like it starts with `docs/` when it does not.
  if (file.trim() === '') return false;
  if (READ_BY_CI.includes(file)) return false;
  if (NON_PRODUCT_DIRS.some((dir) => file.startsWith(dir))) return true;
  return ROOT_MARKDOWN.test(file);
}

/**
 * A path list coerced to strings, and nothing dropped - a blank or
 * whitespace-only entry is a real path exactly as much as any other, and
 * `isNonProduct` already answers "product" for one (see there). Filtering it
 * out here, ahead of that answer, used to make it vanish from classification
 * instead: `productChanged(['docs/a.md', '  '])` read as documentation-only,
 * because the second path was gone before `productPaths` ever looked at it -
 * a denylist-shaped failure in a module whose whole design is the allowlist
 * that was supposed to rule it out.
 */
function normalize(paths) {
  return (paths ?? []).map((path) => String(path ?? ''));
}

/**
 * The product-affecting paths in a diff, for a run log that has to say why the
 * suite ran.
 */
export function productPaths(paths) {
  return normalize(paths).filter((path) => !isNonProduct(path));
}

/**
 * Whether this diff needs the mechanical jobs to run.
 *
 * One product-affecting path is enough: a mixed diff runs everything, because
 * the docs half says nothing about the code half. Asked of `productPaths` rather
 * than deciding a second time, so the answer and the reasons the job prints
 * beside it cannot disagree.
 *
 * An empty list is `true`, not `false`. A diff that changed nothing is possible
 * - an empty commit on `main` - and so is a range this could not read, and the
 * two are indistinguishable from here. Skipping the suite on "no paths" would
 * make every failure to compute one look like a documentation change.
 */
export function productChanged(paths) {
  const files = normalize(paths);
  return files.length === 0 || productPaths(files).length > 0;
}

/** Anything at or below this is a control character, and never part of a path. */
const FIRST_PRINTABLE = 0x20;
const DELETE = 0x7f;

/**
 * One line of text with nothing in it a runner would read as an instruction.
 *
 * Everything logged below is a path out of `git diff` or a message out of git,
 * so a branch may choose it: `apps/x.ts` followed by a newline and
 * `::stop-commands::` is a legal filename, and printed raw it turns the rest of
 * the job's log into whatever its author wanted. Flattening the control
 * characters closes that route; it does not close `::stop-commands::4f1a` as a
 * *path itself*, since every printed line already carries a two-space indent
 * ahead of it and a runner that strips leading whitespace before matching a
 * command would still read it there — so this breaks every `::` up as well, and `##[`, the older form of a command.
 */
export function printable(text) {
  return [...String(text ?? '')]
    .map((character) => {
      const code = character.codePointAt(0);
      return code < FIRST_PRINTABLE || code === DELETE ? '?' : character;
    })
    .join('')
    .replace(/::/g, ': :')
    .replace(/##\[/g, '# #[');
}

/**
 * `git diff --name-only -z` output, which is NUL-separated and never quoted -
 * so a path is split out exactly as it is, not trimmed: `-z` exists precisely
 * so a path is handed over intact rather than in git's quoted form, and
 * trimming it back here would partly defeat that. The one thing dropped is the
 * empty string the final NUL leaves behind.
 */
export function pathsFromDiff(stdout) {
  return String(stdout ?? '')
    .split('\0')
    .filter((path) => path !== '');
}

/** A commit GitHub will name in an event payload. */
const SHA = /^[0-9a-f]{40}$/i;

/**
 * What to hand `git diff`, or null where this run cannot work one out - which
 * the caller reads as "run everything".
 *
 * `event` is the payload at `GITHUB_EVENT_PATH`, parsed. Reading the payload
 * rather than taking the shas as interpolated `${{ }}` values keeps an
 * attacker-controllable string out of a `run:` block, which is one of the things
 * CodeQL's `actions` leg is here to find.
 *
 * - **A pull request** diffs `base...head`, so the range holds what the branch
 *   added rather than what `main` has moved on by since. Both commits are
 *   parents of the merge commit the runner checked out, so a full-history
 *   checkout has them.
 * - **A push**, which ci.yml only ever takes on `main`, is null: its run also
 *   carries the merges of the waiting runs it replaced, which the event does not
 *   name, so a documentation merge would otherwise pass them untested.
 *
 * Anything else - a re-run dispatched by hand, a schedule - is null as well. A
 * range that is not a pair of real commits is not one to guess at.
 */
export function diffRange({ eventName, event } = {}) {
  const payload = event ?? {};
  if (eventName === 'pull_request') {
    const base = payload.pull_request?.base?.sha;
    const head = payload.pull_request?.head?.sha;
    return SHA.test(String(base ?? '')) && SHA.test(String(head ?? '')) ? `${base}...${head}` : null;
  }
  return null;
}

/** The event payload, or `{}` where there is none to read or none to parse. */
function parseEvent(readFile, eventPath) {
  try {
    return JSON.parse(readFile(eventPath ?? ''));
  } catch {
    return {};
  }
}

/**
 * Whether `path` sits under `pkg`'s own `tests/` - never the repo root's
 * `tests/e2e/`, which belongs to no package (testing skill, "Where the test
 * goes") and so is never attributed to one here.
 */
function isPackageTestPath(path, pkg) {
  return path.startsWith(`${pkg.dir}/tests/`);
}

/**
 * The packages whose own `tests/` covers every path in `paths`, sorted so two
 * diffs touching the same packages in a different order read the same
 * answer - or `null` where at least one path is not a package's own test: a
 * root `tests/e2e/` change among them, or any product source path.
 *
 * `packages` is `{ name, dir }[]`, what scripts/lib/workspace.mjs's
 * testablePackages discovers - the same list scripts/lib/local-tests.mjs
 * already takes, so a package renamed or moved cannot make the two
 * classifiers disagree about where it lives.
 */
function testOnlyPackages(paths, packages) {
  const names = new Set();
  for (const path of paths) {
    const pkg = (packages ?? []).find((candidate) => isPackageTestPath(path, candidate));
    if (!pkg) return null;
    names.add(pkg.name);
  }
  return [...names].sort();
}

/**
 * Whether `path` sits under a directory prefix (ending in `/`) or is one
 * exact file named in `patterns` - the shape `NON_PRODUCT_DIRS` and
 * `ROOT_MARKDOWN` answer separately above, folded into one helper here
 * because the security and stored-data allowlists below mix both freely.
 */
function matchesAny(path, patterns) {
  return patterns.some((pattern) => (pattern.endsWith('/') ? path.startsWith(pattern) : path === pattern));
}

/**
 * Backup, restore and the shared guest account's nightly reset - named on
 * both allowlists below ("Review a change as much as what it touches needs,
 * and recheck only what a fix changed", issue 423), since each can hand one
 * account another's rows, or put the guest account back wrong, whether or
 * not the same change also touches a migration or `auth/`.
 */
const BACKUP_RESTORE_GUEST_RESET = [
  'apps/api/src/accounts/backup.ts',
  'apps/api/src/accounts/restore.ts',
  'apps/api/src/accounts/guest-seed-data.ts',
  'scripts/backup-export.mjs',
  'scripts/backup-restore.mjs',
  'scripts/guest-reset.mjs',
  'scripts/lib/backup.mjs',
  'scripts/lib/restore.mjs',
  'scripts/lib/guest-reset.mjs',
];

/**
 * Paths a change to which needs a security review: sign-in and the register
 * (`auth/`), the Android widget (it keeps a sign-in token on a phone), the web session, a connector, what a connected app may do (`mcp/oauth.ts`, `mcp/grant.ts`), the gate composition and the
 * Google OIDC and ingress-webhook routes it mounts (`http/app.ts` - there is
 * no perimeter to fall back on for this app's auth model), the CI workflows,
 * the composite action they share, and the branch protection payload they
 * feed, Wrangler's configuration, and the classifier itself - each a way a
 * change could grant, keep or check access wrongly without touching a
 * migration or a schema.
 *
 * The classifier is on its own list because a change that weakens it -
 * deleting an entry here - would otherwise classify itself as harmless and
 * skip the one review that would have caught it. Since "Remove the remote
 * code and security reviews" that review is the local `/security-review`
 * `reviewsFor` asks for, so every file between a path and that
 * answer is named: `scripts/what-changed.mjs` (the CI wrapper),
 * `scripts/local-changes.mjs` (which is what asks this of a working tree,
 * and so is now the only reader of the security answer), and
 * `.github/actions/setup/action.yml` (a sibling of `.github/workflows/`, not
 * a path under it, so the directory-prefix entry above does not already
 * cover it). So are the `Reviews` and `Engineer approval` checks, the session
 * record and every file they load: a weaker one lets a pull request through
 * unreviewed or unseen.
 */
const SECURITY_PATHS = [
  'apps/api/src/auth/',
  'apps/android-widget/',
  'apps/web/src/session/',
  'apps/api/src/connectors/',
  'apps/api/src/accounts/register.ts',
  'apps/api/src/mcp/oauth.ts',
  'apps/api/src/mcp/grant.ts',
  'apps/api/src/http/app.ts',
  '.github/workflows/',
  '.github/actions/setup/action.yml',
  '.github/branch-protection.json',
  'apps/api/wrangler.jsonc',
  'scripts/lib/what-changed.mjs',
  'scripts/what-changed.mjs',
  'scripts/local-changes.mjs',
  'scripts/lib/review-check.mjs',
  'scripts/review-check.mjs',
  'scripts/lib/engineer-approval.mjs',
  'scripts/engineer-approval.mjs',
  'scripts/lib/additive-change.mjs',
  'scripts/session-record.mjs',
  'scripts/lib/session-record.mjs',
  'scripts/lib/gh.mjs',
  'scripts/lib/test-run-record.mjs',
  'scripts/lib/workspace.mjs',
  ...BACKUP_RESTORE_GUEST_RESET,
];

/**
 * Paths a change to which counts as stored data: the migrations, both
 * schema files (`accounts/schema.ts` for the account's own tables,
 * `db/schema.ts` for the Durable Object's), the account store's change list,
 * and the account store itself (`accounts/store.ts` - the Durable Object
 * every read and write against a production or staging account's rows
 * actually runs through) - each a way a change could read or write those
 * rows wrongly, per "Deployed data is real".
 */
const STORED_DATA_PATHS = [
  'apps/api/migrations/',
  'apps/api/src/accounts/schema.ts',
  'apps/api/src/db/schema.ts',
  'apps/api/src/accounts/changes.ts',
  'apps/api/src/accounts/store.ts',
  // Rebuilding a table copies every row of it, and of every table pointing at it, out and back.
  'apps/api/src/accounts/rebuild.ts',
  'apps/api/src/accounts/up-to-date.ts',
  ...BACKUP_RESTORE_GUEST_RESET,
];

/**
 * Paths a change to which waits for the engineer's own approval on GitHub (the
 * `Engineer approval` check): what is hard to undo, and what decides whether
 * anything may merge. **Kept short on purpose**, since a request for every
 * change is one nobody reads: the tests on aged, backed-up and restored
 * accounts are left out, because nearly every new table changes them. A
 * change that only adds to Cockpit's own stored data does not ask either
 * (scripts/lib/additive-change.mjs); one to the Harness Monitor's does. Code that deletes or restructures stored data
 * anywhere else fails a test, unless APPROVAL_EXCEPTIONS names it.
 */
const APPROVAL_PATHS = [
  // Stored data.
  'apps/api/migrations/',
  'apps/api/src/accounts/changes.ts',
  'apps/api/src/accounts/rebuild.ts',
  'apps/api/src/accounts/up-to-date.ts',
  'apps/api/src/accounts/retire-agents.ts',
  'apps/api/src/accounts/restore.ts',
  'apps/harness-monitor/migrations/',
  // Sign-in and access: people, their accounts, and what a connected app may do.
  'apps/api/src/auth/',
  'apps/web/src/session/',
  'apps/api/src/accounts/register.ts',
  'apps/api/src/mcp/oauth.ts',
  'apps/api/src/mcp/grant.ts',
  // What runs on GitHub, branch protection included.
  '.github/',
  // Claude's guidance.
  'CLAUDE.md',
  'REVIEW.md',
  '.claude/',
  // What decides a merge: the classifier, the record, the waiter, the recheck, the scripts that run CI's tests, and the two checks.
  'scripts/lib/what-changed.mjs',
  'scripts/what-changed.mjs',
  'scripts/local-changes.mjs',
  'scripts/lib/session-record.mjs',
  'scripts/session-record.mjs',
  'scripts/lib/ci-wait.mjs',
  'scripts/ci-wait.mjs',
  'scripts/lib/merge-recheck.mjs',
  'scripts/merge-recheck.mjs',
  'scripts/ci-test.mjs',
  'scripts/ci-test-fan-in.mjs',
  'scripts/ci-e2e.mjs',
  'scripts/ci-e2e-fan-in.mjs',
  'scripts/lib/test-verdict.mjs',
  'scripts/lib/review-check.mjs',
  'scripts/review-check.mjs',
  'scripts/lib/engineer-approval.mjs',
  'scripts/engineer-approval.mjs',
  'scripts/lib/additive-change.mjs',
  'scripts/lib/gh.mjs',
  'scripts/lib/test-run-record.mjs',
  'scripts/lib/workspace.mjs',
  // What decides whether a commit may be deployed.
  'scripts/deployable.mjs',
  'scripts/lib/deployable.mjs',
  // What finds code that should be on this list.
  'scripts/lib/risky-code.mjs',
  // The tests that hold those rules in place.
  'apps/api/tests/integration/accounts/separate-accounts.test.ts',
  'apps/api/tests/integration/db/migration.test.ts',
  'apps/api/tests/integration/http/sign-in.test.ts',
  'apps/api/tests/unit/auth/gate.test.ts',
  'apps/api/tests/unit/auth/session.test.ts',
  'tests/e2e/sign-in.test.ts',
  'scripts/lib/what-changed.test.mjs',
  'scripts/lib/session-record.test.mjs',
  'scripts/lib/review-check.test.mjs',
  'scripts/lib/engineer-approval.test.mjs',
  'scripts/lib/additive-change.test.mjs',
  'scripts/lib/risky-code.test.mjs',
  'scripts/lib/deployable.test.mjs',
];

/**
 * Files that hold code which deletes or restructures stored data and still do
 * not ask, each with how many such statements it holds and why. One more or
 * fewer fails the test (scripts/lib/risky-code.mjs), and mending that changes
 * this file, so the engineer sees it.
 */
export const APPROVAL_EXCEPTIONS = [
  { path: 'apps/api/src/accounts/store.ts', statements: 4, why: 'Changes in most features, so listing it would ask nearly every time.' },
  { path: 'apps/api/src/accounts/index.ts', statements: 2, why: 'Changes in most features, so listing it would ask nearly every time.' },
  { path: 'apps/api/src/gateway/record.ts', statements: 1, why: 'Only removes records of paid calls older than 12 months.' },
  { path: 'apps/harness-monitor/src/store.ts', statements: 4, why: 'Clears what the nightly rebuild works out again from the stored requests, in the same batch.' },
  { path: 'apps/harness-monitor/src/claude-calls.ts', statements: 2, why: 'Clears totals worked out again in the same batch, and copies older than 12 months.' },
  { path: 'apps/harness-monitor/src/ci-attempts-store.ts', statements: 4, why: 'Replaces the rows of what is sent again, in the same batch.' },
  { path: 'apps/harness-monitor/src/cycle-time-store.ts', statements: 4, why: 'Replaces the rows of what is sent again, in the same batch.' },
  { path: 'apps/harness-monitor/src/selection-store.ts', statements: 4, why: 'Replaces the rows of what is sent again, in the same batch.' },
  { path: 'apps/harness-monitor/src/stability-store.ts', statements: 2, why: 'Replaces the rows of what is sent again, in the same batch.' },
  { path: 'apps/harness-monitor/src/tests-store.ts', statements: 5, why: 'Keeps only the latest list of tests, which CI sends again after every run.' },
];

/** Whether a change to `path` waits for the engineer. */
export function isApprovalPath(path) {
  return matchesAny(String(path ?? ''), APPROVAL_PATHS);
}

/** Whether `path` is a security path. */
export function isSecurityPath(path) {
  return matchesAny(String(path ?? ''), SECURITY_PATHS);
}

/** Whether `path` is a stored-data path. */
export function isStoredDataPath(path) {
  return matchesAny(String(path ?? ''), STORED_DATA_PATHS);
}

/**
 * What the Android widget's build and tests read: the app itself, the sample
 * answers its tests are held to (`packages/shared/samples/`, which the server's
 * own tests check against its real answers), and the workflow that runs them.
 * Nothing else can change what the widget's Gradle tests say.
 */
const WIDGET_PATHS = ['apps/android-widget/', 'packages/shared/samples/', '.github/workflows/ci.yml'];

/**
 * Whether the Android widget's build and tests need to run for this diff. Fails
 * open as `productChanged` does: an empty list is a range this could not read,
 * and answers true.
 */
export function widgetChanged(paths) {
  const files = normalize(paths);
  return files.length === 0 || files.some((path) => matchesAny(path, WIDGET_PATHS));
}

/**
 * The class of a change - what CLAUDE.md's Tests section names, in code: `'docs'` (only
 * `docs/`, `.claude/` or root Markdown), `'tests'` (every product path is a
 * package's own test, `packages` naming which), or `'product'` (anything
 * else, including nothing this could classify at all), carrying `security`
 * and `storedData` - which `reviewsFor` reads to answer the
 * `/code-review` level and whether `/security-review` runs at all.
 *
 * `paths` is every path a change touches, gathered however the caller found
 * them - a CI diff range and a working tree's own uncommitted and committed
 * changes both reduce to a path list before reaching here, so both ask the
 * same question of the same allowlist rather than keeping their own.
 *
 * An empty list is `'product'`, not `'docs'`, for the reason `productChanged`
 * gives for the same case: indistinguishable from a range this could not
 * read, and the safe direction on a failure is the one that costs a run
 * rather than a merge - both flags true here for the same reason, since a
 * change nothing could classify is exactly "a path it cannot read", which
 * `reviewsFor` answers with both reviews.
 */
export function changeClass({ paths, packages } = {}) {
  const files = normalize(paths);
  if (files.length === 0) return { class: 'product', security: true, storedData: true };
  const product = productPaths(files);
  if (product.length === 0) return { class: 'docs' };
  const testPackages = testOnlyPackages(product, packages);
  if (testPackages !== null) return { class: 'tests', packages: testPackages };
  return { class: 'product', security: product.some(isSecurityPath), storedData: product.some(isStoredDataPath) };
}

/**
 * The reviews a change needs before it is pushed, and at what level, from what
 * `changeClass` answers: `{ codeReview, securityReview }`, the second `null`
 * where the change needs none. The only place the levels are written: the
 * pull-request skill points here.
 */
export function reviewsFor({ class: kind, security, storedData }) {
  if (kind === 'docs') return { codeReview: 'low', securityReview: null };
  if (kind === 'tests') return { codeReview: 'medium', securityReview: null };
  const level = storedData ? 'xhigh' : 'high';
  return { codeReview: level, securityReview: security ? level : null };
}

/** The reviews as the line a session reads and runs. */
function reviewsLine({ codeReview, securityReview }) {
  return `Reviews: /code-review ${codeReview}${securityReview === null ? '' : `, and /security-review recorded as ${securityReview}`}`;
}

/**
 * What scripts/local-changes.mjs prints, from a working tree's own changed
 * paths (already merged with whatever untracked files count, by the caller)
 * and `packages`, a zero-argument function returning the workspace's own
 * `{ name, dir }[]` - the same shape `readFile`/`gitDiff` are for `classify`,
 * below, so every way *this* I/O can fail is a case here rather than a path
 * only a runner ever walks.
 *
 * `packages` is called at all only where `changeClass` would actually need
 * it: never for a non-empty, docs-only `paths`, which `productPaths` alone
 * already answers - so a docs-only push, the cheapest class in CLAUDE.md's
 * Tests section, never pays for what discovering the workspace costs. An empty
 * `paths` still calls it, since `changeClass` answers that 'product', not
 * 'docs' (its own doc comment gives the reason), and this has to agree.
 * Thrown or not, `packages()` is asked the same question `changeClass`
 * already answers 'product', security and stored data for a workspace it
 * can't place: the safe direction on a failure is the one that costs a
 * review rather than a merge.
 *
 * The first line is always the class, the second the reviews it needs; a
 * third, ARCHITECTURE_NOTE, follows only where `docs/architecture.md` is among
 * `paths`.
 */
export function localChangeAnswer(paths, packages) {
  const change = localChangeClass(paths, packages);
  const lines = [classLine(change), reviewsLine(reviewsFor(change))];
  if (normalize(paths).includes(ARCHITECTURE_DOC)) lines.push(ARCHITECTURE_NOTE);
  return lines.join('\n');
}

/** The document whose rules a build may not relax without the engineer agreeing. */
const ARCHITECTURE_DOC = 'docs/architecture.md';

/**
 * The last line of the answer where `docs/architecture.md` changed - added,
 * modified, deleted or renamed, since the diff is taken without rename
 * detection. This line is what `/build` stops on.
 */
const ARCHITECTURE_NOTE = `${ARCHITECTURE_DOC} changed: the issue's Technical design must have decided it, or the engineer agrees it before the push.`;

/** `changeClass` for a working tree, asking for the workspace only where the answer needs it. */
function localChangeClass(paths, packages) {
  const files = normalize(paths);
  if (files.length > 0 && productPaths(files).length === 0) return { class: 'docs' };
  try {
    return changeClass({ paths: files, packages: packages() });
  } catch {
    return { class: 'product', security: true, storedData: true };
  }
}

/** The first line: the class of the change, in words. */
function classLine(result) {
  if (result.class === 'docs') return 'documentation only';
  if (result.class === 'tests') return `tests only (${result.packages.join(', ')})`;
  const tags = [];
  if (result.security) tags.push('security');
  if (result.storedData) tags.push('stored data');
  return tags.length === 0 ? 'product changed' : `product changed (${tags.join(', ')})`;
}

/** How many product paths a run log names before it starts counting instead. */
const NAMED = 20;

/**
 * The whole decision, and the lines the job should print beside it.
 *
 * `readFile` is handed `GITHUB_EVENT_PATH` and returns its text; `gitDiff` is
 * handed a range and returns `git diff --name-only -z` output. Either may throw,
 * and the reason both are arguments is that **every way this can fail has to say
 * "product changed" and "security"**: a skipped job satisfies a required status
 * check (docs/deployment.md, "Bootstrap runbook"), so a crash that read as
 * "documentation only" or "not security" would wave an untested or unreviewed
 * change through green ticks.
 *
 * `security` is what scripts/local-changes.mjs reads to decide whether Review
 * findings' table asks for a `/security-review` at all - the same shape
 * `product_changed` already is for ci.yml's mechanical jobs.
 */
export function classify({ eventName, eventPath, readFile, gitDiff } = {}) {
  const range = diffRange({ eventName, event: parseEvent(readFile, eventPath) });
  if (range === null) {
    return { changed: true, security: true, widget: true, lines: [`No diff range for a ${printable(eventName ?? 'nameless')} event, so every check runs.`] };
  }

  let paths;
  try {
    paths = pathsFromDiff(gitDiff(range));
  } catch (error) {
    const why = printable(String(error?.message ?? error).replace(/\s+/g, ' ').trim());
    return { changed: true, security: true, widget: true, lines: [`::warning::Could not diff ${range}, so every check runs: ${why}`] };
  }

  if (paths.length === 0) {
    // Not the same as "0 of them product": that line would say the classifier
    // found nothing product-affecting, when what it actually found is nothing
    // to classify - a range git resolved to no files, which is answered
    // "product changed" for the reason productChanged's own comment gives.
    return { changed: true, security: true, widget: true, lines: [`${range}: no paths in this diff, so every check runs rather than reading that as documentation.`] };
  }

  const forcing = productPaths(paths);
  const security = forcing.some(isSecurityPath);
  const lines = [`${range}: ${paths.length} path(s) changed, ${forcing.length} of them product.`];
  // Named, because "why did this run" is the only question anybody asks of this
  // job, and the answer is usually one path. Capped, so a large diff does not
  // print itself into the log for an answer nobody is in doubt about.
  for (const path of forcing.slice(0, NAMED)) lines.push(`  ${printable(path)}`);
  if (forcing.length > NAMED) lines.push(`  ... and ${forcing.length - NAMED} more`);
  return { changed: productChanged(paths), security, widget: widgetChanged(paths), lines };
}

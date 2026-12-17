//
// The one issue the nightly dependency fixes keep, and the pull request's text
// ("Open one pull request a night with every fix that can be applied, and list
// the rest", issue 2420). The issue lists each package left out and why, and
// says when a night failed. The repository is public, so it names the package
// and the reason and never the alert: no advisory, no severity. Found again by
// the marker line in its body, as the selection alarm is (tools/selection).
// Pure: what exists and what happened in, what to write out; the writes are
// scripts/dependency-fixes.mjs's.
//

export const ISSUE_LABEL = 'dependency-fixes';
export const ISSUE_TITLE = 'Security fixes the nightly job could not apply';

const MARKER = '<!-- dependency-fixes -->';
const LIST_OPEN = '<!-- list -->';
const LIST_CLOSE = '<!-- /list -->';

const code = (text) => `\`${text}\``;

/** The reason a package is listed, in a sentence that says nothing about the alert behind it. */
export function reasonText(reason) {
  switch (reason.kind) {
    case 'patched': return `${code(reason.detail)} is patched at one exact version, so it cannot move.`;
    case 'major': return 'only a new major version has the fix.';
    case 'no-fix': return 'no fixed version has been released.';
    case 'companion': return `${code(reason.detail)}, which has to share its version, has no version that goes with it.`;
    case 'parent': return reason.detail ? `its parent ${code(reason.detail)} does not allow the fixed version.` : 'its parent does not allow the fixed version.';
    default: return 'the fix could not be applied.';
  }
}

/** One line of the list. */
export const stuckLine = ({ package: name, line, reason, partly }) => `- ${code(name)} ${line}${partly ? ' (partly stuck)' : ''}: ${reasonText(reason)}`;

const INTRO = 'The nightly job could not apply the security fix for these packages, so each stays as it is. Kept by `.github/workflows/dependency-fixes.yml`; it closes when this list is empty.';

function listBlock(stuck) {
  return `${LIST_OPEN}\n${stuck.map(stuckLine).join('\n')}\n${LIST_CLOSE}`;
}

/** The body for a night that worked. The same list gives the same text, which is how an unchanged night writes nothing. */
export function renderIssue(stuck) {
  return `${MARKER}\n${INTRO}\n\n${listBlock(stuck)}\n`;
}

/** The list a body holds, or `null` where it holds none (an issue that carries no marker, or an empty list). */
function listOf(body) {
  const from = String(body ?? '').indexOf(LIST_OPEN);
  const to = String(body ?? '').indexOf(LIST_CLOSE);
  return from === -1 || to === -1 ? null : body.slice(from, to + LIST_CLOSE.length);
}

/**
 * Where a night stopped, as the only words about it that reach the public issue. The error's own text can hold
 * a response body, a command's output or an @mention, and log masking does not apply to an issue; it stays in the run log.
 */
export const FAILED_STEPS = {
  alerts: 'the open alerts could not be read.',
  registry: 'the npm registry did not answer.',
  resolve: 'the versions could not be resolved into the lockfile.',
  publish: 'the branch could not be pushed or the pull request opened.',
  issue: 'this issue could not be written.',
  token: "the GitHub App's token could not be created.",
  setup: 'the GitHub App is not set up. See docs/deployment.md, "Security fixes for dependencies".',
  other: 'the job stopped for another reason.',
};

/** A failure that knows which step of the night it came from; `message` is for the run log only. */
export class NightError extends Error {
  constructor(step, message, options) {
    super(message, options);
    this.step = step;
  }
}

/** The step a failed night is reported as: the one the job wrote down, else what the workflow's own steps say, else `other`. */
export function failedStep({ recorded, setup, token } = {}) {
  const wanted = String(recorded ?? '').trim();
  if (Object.hasOwn(FAILED_STEPS, wanted)) return wanted;
  if (setup === 'failure') return 'setup';
  if (token === 'failure') return 'token';
  return 'other';
}

/** The body for a night that failed: which step, then the list as the last good night left it. */
export function renderFailure(previous, { step, runUrl }) {
  const list = listOf(previous);
  const about = `**The last night failed**, and no fixes were proposed: ${FAILED_STEPS[failedStep({ recorded: step })]}${runUrl ? ` Run: ${runUrl}` : ''}`;
  return `${MARKER}\n${about}\n\n${INTRO}${list ? `\n\n${list}` : ''}\n`;
}

/** Whether an issue is this job's own, by its marker line. */
export const isOwn = (issue) => String(issue?.body ?? '').includes(MARKER);

/**
 * What to do with the issue after a night.
 *
 * @param {{ number: number, state: 'open'|'closed', body: string } | null} existing the newest issue carrying the marker
 * @param {{ stuck: { package: string, line: string, reason: { kind: string, detail?: string }, partly: boolean }[] } | { failed: { step?: string, runUrl?: string } }} night
 * @returns {{ kind: 'none' } | { kind: 'create', title: string, body: string } | { kind: 'edit', number: number, body: string, reopen: boolean } | { kind: 'close', number: number, body: string }}
 */
export function decideIssue(existing, night) {
  if ('failed' in night) {
    const body = renderFailure(existing?.body, night.failed);
    if (!existing) return { kind: 'create', title: ISSUE_TITLE, body };
    return { kind: 'edit', number: existing.number, body, reopen: existing.state === 'closed' };
  }
  if (night.stuck.length === 0) {
    if (!existing || existing.state === 'closed') return { kind: 'none' };
    return { kind: 'close', number: existing.number, body: renderIssue([]) };
  }
  const body = renderIssue(night.stuck);
  if (!existing) return { kind: 'create', title: ISSUE_TITLE, body };
  if (existing.state === 'open' && String(existing.body).trim() === body.trim()) return { kind: 'none' };
  return { kind: 'edit', number: existing.number, body, reopen: existing.state === 'closed' };
}

/** The head of every branch the job opens a pull request from; the next night finds last night's by it. */
export const BRANCH_PREFIX = 'dependency-fixes/';

/** Whether a pull request is one this job opened: from a branch of this repository with its prefix, and carrying its marker. */
export const isOwnPull = (pull, repo) => Boolean(pull?.head?.ref?.startsWith(BRANCH_PREFIX) && pull.head.repo?.full_name === repo && String(pull.body ?? '').includes(MARKER));

/** A pull request's text: what moved, and where the rest is listed. No alert is named. */
export function renderPull(moves, { date }) {
  const rows = moves.map((move) => `| ${code(move.name)} ${move.line} | ${move.from.join(', ') || '-'} | ${move.to.join(', ') || '-'} |`);
  return [
    MARKER,
    `The security fixes that could be applied on ${date}. Only the lockfile and the ranges in the \`package.json\` files below changed; nothing was installed or run to make it.`,
    '',
    '| Package | From | To |',
    '|---|---|---|',
    ...rows,
    '',
    `What could not be applied is in the open issue labelled \`${ISSUE_LABEL}\`.`,
    '',
  ].join('\n');
}

/** What to set up by hand before the first real run, said when the App's id or key is missing. */
export function setupProblem({ appId, appKey }) {
  const missing = [!appId && 'the variable DEPENDENCY_FIXES_APP_ID', !appKey && 'the secret DEPENDENCY_FIXES_APP_KEY'].filter(Boolean);
  if (missing.length === 0) return null;
  return `The GitHub App that opens the pull request is not set up: ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing from the environment \`dependency-fixes\`. See docs/deployment.md, "Security fixes for dependencies".`;
}

//
// The one issue the nightly dependency fixes keep, and the pull request's text
// ("Open one pull request a night with every fix that can be applied, and list
// the rest", issue 2420; "Find the package that breaks CI, leave it out and list
// it", issue 2421). The issue lists each package left out and why, and says when
// a night failed. The repository is public, so it names the package and the
// reason and never the alert: no advisory, no severity. Found again by the
// marker line in its body, as the selection alarm is (tools/selection).
//
// **The issue is also the only memory.** A package whose fix failed CI is listed
// with the version tried, the day and a link to the run that failed; the next
// night reads those lines back (`readMemory`), checking each field, since the
// issue can be edited by hand. Pure: what exists and what happened in, what to
// write out; the writes are scripts/dependency-fixes.mjs's.
//

import { MOST_ROUNDS } from './dependency-search.mjs';
import { compareVersions, parseVersion } from './semver.mjs';

export const ISSUE_LABEL = 'dependency-fixes';
export const ISSUE_TITLE = 'Security fixes the nightly job could not apply';

const MARKER = '<!-- dependency-fixes -->';
const LIST_OPEN = '<!-- list -->';
const LIST_CLOSE = '<!-- /list -->';

const code = (text) => `\`${text}\``;

/** The address of a run of this repository, from its number alone. */
export const runLink = (repo, runId) => `https://github.com/${repo}/actions/runs/${runId}`;

/** The reason a package is listed, in a sentence that says nothing about the alert behind it. */
export function reasonText(reason) {
  switch (reason.kind) {
    case 'patched': return `${code(reason.detail)} is patched at one exact version, so it cannot move.`;
    case 'major': return 'only a new major version has the fix.';
    case 'no-fix': return 'no fixed version has been released.';
    case 'companion': return `${code(reason.detail)}, which has to share its version, has no version that goes with it.`;
    case 'at-fault': return `CI failed with ${reason.version} on ${reason.date}. Run: ${reason.url}`;
    case 'unsettled': return 'not settled tonight, so it is tried again tomorrow.';
    case 'parent': return reason.detail ? `its parent ${code(reason.detail)} does not allow the fixed version.` : 'its parent does not allow the fixed version.';
    default: return 'the fix could not be applied.';
  }
}

/** One line of the list. */
export const stuckLine = ({ package: name, line, reason, partly }) => `- ${code(name)} ${line}${partly ? ' (partly stuck)' : ''}: ${reasonText(reason)}`;

const INTRO = 'The nightly job could not apply the security fix for these packages, so each stays as it is. Kept by `.github/workflows/dependency-fixes.yml`; it closes when this list is empty. A package whose fix broke CI is tried again after 7 days, or when a newer fixing version is out.';

function listBlock(stuck) {
  return `${LIST_OPEN}\n${stuck.map(stuckLine).join('\n')}\n${LIST_CLOSE}`;
}

/** What a night says above the list where something other than a package needs saying. Fixed sentences: the issue is public. */
export const NOTES = {
  rounds: (url) => `The night stopped after ${MOST_ROUNDS} rounds of CI. What it had not settled is listed below, and is tried again tomorrow.${url ? ` Last run: ${url}` : ''}`,
  'clean-red': (url) => `The pull request without the packages at fault is still red, so it was not made ready.${url ? ` Run: ${url}` : ''}`,
  'not-ready': (url) => `The pull request without the packages at fault is green, but GitHub would not make it ready.${url ? ` Pull request: ${url}` : ''} Mark it ready by hand; tomorrow's run closes it.`,
  'no-answer': () => 'CI gave no answer in time on one round, so no package was blamed for it.',
  'check-not-passed': (url, name) => `${code(name)} did not pass on tonight's pull request, so it was not merged and stays open.${url ? ` Pull request: ${url}` : ''} Tomorrow's run closes it and starts over.`,
  // Said once the merge was tried and GitHub would not have it; every other reason for leaving the pull request is visible on the pull request itself.
  'merge-refused': (url) => `GitHub would not merge tonight's pull request, which is green, so it stays open.${url ? ` Pull request: ${url}` : ''} Merge it by hand; tomorrow's run closes it and starts over.`,
};

/** The body for a night that worked. The same list and notes give the same text, which is how an unchanged night writes nothing. */
export function renderIssue(stuck, notes = []) {
  const said = notes.filter((note) => Object.hasOwn(NOTES, note.kind)).map((note) => NOTES[note.kind](note.url, note.name));
  const above = said.length > 0 ? `\n${said.join('\n')}\n` : '';
  return `${MARKER}\n${INTRO}\n${above}\n${listBlock(stuck)}\n`;
}

/** The list a body holds, or `null` where it holds none (an issue that carries no marker, or an empty list). */
function listOf(body) {
  const from = String(body ?? '').indexOf(LIST_OPEN);
  const to = String(body ?? '').indexOf(LIST_CLOSE);
  return from === -1 || to === -1 ? null : body.slice(from, to + LIST_CLOSE.length);
}

const PACKAGE_NAME = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/;
const MEMORY_LINE = /^- `([^`]{1,214})` (\d+(?:\.\d+)?)(?: \(partly stuck\))?: CI failed with (\S{1,64}) on (\d{4}-\d{2}-\d{2})\. Run: https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d{1,15})$/;

/**
 * What an earlier night found at fault, read back from the issue: for each package line, the version
 * that was tried, the day, and the run that failed. The issue is public and can be edited by hand, so
 * every field is checked: the name, the line and the version must be what they claim, the day a real
 * one that is not in the future, and the link this repository's own. A line that says CI failed and
 * cannot be read, or a package listed twice, makes the whole memory unreadable, and then every package
 * is tried again.
 *
 * @returns {Map<string, { version: string, date: string, runId: number }>} by `name@line`
 */
export function readMemory(body, { repo, today }) {
  const list = listOf(body);
  const memory = new Map();
  if (list === null) return memory;
  for (const raw of list.split('\n')) {
    const text = raw.replace(/\r$/, '');
    if (!text.includes('CI failed with')) continue;
    const match = MEMORY_LINE.exec(text);
    if (!match) return new Map();
    const [, name, line, version, date, runRepo, runId] = match;
    const day = Date.parse(`${date}T00:00:00Z`);
    const key = `${name}@${line}`;
    const real = Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === date && date <= today;
    if (!PACKAGE_NAME.test(name) || !parseVersion(version) || !real || runRepo !== repo || memory.has(key)) return new Map();
    memory.set(key, { version, date, runId: Number(runId) });
  }
  return memory;
}

/** Days a package at fault is left alone before it is tried again with the same version. */
export const RETRY_AFTER_DAYS = 7;

/**
 * Whether a package line is left out tonight without a round of CI: it failed before, the version
 * now chosen is not newer than the one that failed, and it has been under `RETRY_AFTER_DAYS` days.
 * The answer is the reason to list, carrying the memory unchanged so the text does not move.
 */
export function heldFrom(memory, { repo, today }) {
  return ({ group, version }) => {
    const found = memory.get(group);
    if (!found) return null;
    const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${found.date}T00:00:00Z`)) / 86_400_000;
    if (compareVersions(version, found.version) > 0 || days >= RETRY_AFTER_DAYS) return null;
    return { kind: 'at-fault', version: found.version, date: found.date, url: runLink(repo, found.runId) };
  };
}

/**
 * Where a night stopped, as the only words about it that reach the public issue. The error's own text can hold
 * a response body, a command's output or an @mention, and log masking does not apply to an issue; it stays in the run log.
 */
export const FAILED_STEPS = {
  alerts: 'the open alerts could not be read.',
  main: 'main is red, so no pull request was opened. It starts again when main is green.',
  registry: 'the npm registry did not answer.',
  resolve: 'the versions could not be resolved into the lockfile.',
  publish: 'the branch could not be pushed or the pull request opened.',
  ci: 'the result of CI could not be read.',
  merge: 'the pull request could not be read or brought up to date with main, so it was not merged.',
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

/** The step a failed night is reported as: the one the job wrote down, else what the workflow's own step says, else `other`. */
export function failedStep({ recorded, setup } = {}) {
  const wanted = String(recorded ?? '').trim();
  if (Object.hasOwn(FAILED_STEPS, wanted)) return wanted;
  if (setup === 'failure') return 'setup';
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
 * @param {{ stuck: { package: string, line: string, reason: { kind: string, detail?: string }, partly: boolean }[], notes?: { kind: string, url?: string, name?: string }[] } | { failed: { step?: string, runUrl?: string } }} night
 * @returns {{ kind: 'none' } | { kind: 'create', title: string, body: string } | { kind: 'edit', number: number, body: string, reopen: boolean } | { kind: 'close', number: number, body: string }}
 */
export function decideIssue(existing, night) {
  if ('failed' in night) {
    const body = renderFailure(existing?.body, night.failed);
    if (!existing) return { kind: 'create', title: ISSUE_TITLE, body };
    return { kind: 'edit', number: existing.number, body, reopen: existing.state === 'closed' };
  }
  // Nothing stuck closes the issue, unless it has to say that the pull request was not merged: then it stays, with that and an empty list.
  const unmerged = (night.notes ?? []).some((note) => ['merge-refused', 'check-not-passed'].includes(note.kind));
  if (night.stuck.length === 0 && !unmerged) {
    if (!existing || existing.state === 'closed') return { kind: 'none' };
    return { kind: 'close', number: existing.number, body: renderIssue([]) };
  }
  const body = renderIssue(night.stuck, night.notes);
  if (!existing) return { kind: 'create', title: ISSUE_TITLE, body };
  if (existing.state === 'open' && String(existing.body).trim() === body.trim()) return { kind: 'none' };
  return { kind: 'edit', number: existing.number, body, reopen: existing.state === 'closed' };
}

/** The head of every branch the job opens a pull request from; the next night finds last night's by it. */
export const BRANCH_PREFIX = 'dependency-fixes/';

/** The branch of the draft pull request smaller sets are tried on; it never merges. */
export const TRIAL_BRANCH = `${BRANCH_PREFIX}trial`;

/** Whether a pull request is one this job opened: from a branch of this repository with its prefix, and carrying its marker. */
export const isOwnPull = (pull, repo) => Boolean(pull?.head?.ref?.startsWith(BRANCH_PREFIX) && pull.head.repo?.full_name === repo && String(pull.body ?? '').includes(MARKER));

/** Whether an own pull request is the trial one. */
export const isTrialPull = (pull) => pull?.head?.ref === TRIAL_BRANCH;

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

/** The text of the draft pull request smaller sets are tried on. It says it never merges. */
export const renderTrial = ({ date }) => [MARKER, `Smaller sets of the security fixes of ${date}, tried one after another to find what breaks CI. This pull request never merges; the job closes it when the night ends.`, ''].join('\n');

/** What to set up by hand before the first real run, said when the App's id or key is missing. */
export function setupProblem({ appId, appKey }) {
  const missing = [!appId && 'the variable DEPENDENCY_FIXES_APP_ID', !appKey && 'the secret DEPENDENCY_FIXES_APP_KEY'].filter(Boolean);
  if (missing.length === 0) return null;
  return `The GitHub App that opens the pull request is not set up: ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing from the environment \`dependency-fixes\`. See docs/deployment.md, "Security fixes for dependencies".`;
}

//
// The `gh` calls the pull request scripts share, all over REST so they work
// in a cloud session as on desktop ("Run every GitHub call over REST", issue
// 2056). `{owner}` and `{repo}` in an endpoint are filled by gh from the
// working directory, as scripts/merge-recheck.mjs relies on.
//

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

import { applyBlock, parseRecord, renderBlock } from './session-record.mjs';
import { locateSessionRecord } from './test-run-record.mjs';

/** Runs `gh` and returns stdout. A failure throws an error whose message and `stderr` carry gh's own, `(HTTP 404)` included. */
export function gh(args, { input, cwd } = {}) {
  const result = spawnSync('gh', args, { cwd, input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim();
    throw Object.assign(new Error(`gh ${args.slice(0, 3).join(' ')} failed: ${stderr || `exit ${result.status}`}`), { stderr });
  }
  return result.stdout;
}

/** A pull request over REST. */
export const readPull = (number, cwd) => JSON.parse(gh(['api', `repos/{owner}/{repo}/pulls/${number}`], { cwd }));

/**
 * Writes this branch's session-record block into the pull request's body over REST, replacing the block already there and leaving the text around it. Reads the body, then writes it: an edit landing in between is overwritten. Returns when GitHub took the write, by its own clock, or `null` where the body already held the block.
 */
export function writeRecordToBody(number, cwd = process.cwd()) {
  const where = locateSessionRecord(cwd);
  if (where === null) throw new Error('Not inside a git repository, so there is no session record to write.');
  const entries = existsSync(where.file) ? parseRecord(readFileSync(where.file, 'utf8')) : [];
  const body = readPull(number, cwd).body ?? '';
  const next = applyBlock(body, renderBlock(entries));
  if (next === body) return null;
  return JSON.parse(gh(['api', '-X', 'PATCH', `repos/{owner}/{repo}/pulls/${number}`, '--input', '-'], { input: JSON.stringify({ body: next }), cwd })).updated_at;
}

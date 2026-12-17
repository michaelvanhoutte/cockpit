//
// The git side of the nightly dependency fixes ("Open one pull request a night
// with every fix that can be applied, and list the rest", issue 2420): one
// commit holding exactly the named files, pushed to a branch of the job's own.
// Run on a fresh runner, which has no identity, so the commit brings its own.
//

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { pushEnvironment, redact, secretsOf, withoutSecrets } from './dependency-log.mjs';

/** Runs git in `dir` with none of the job's tokens in its environment; where `token` is given it goes in a header, and no error text carries it. */
export function git(dir, args, { token, env } = {}) {
  const base = withoutSecrets(env ?? process.env);
  const result = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: token ? pushEnvironment(base, token) : base });
  if (result.status !== 0) throw new Error(redact(`git ${args[0]} failed: ${(result.stderr || '').trim()}`, secretsOf(token)));
  return result.stdout;
}

/**
 * Commits `files` (and nothing else in the tree) on `branch` and pushes it. The branch is named for the day
 * and belongs to this job, so a rerun after a push that never became a pull request replaces it.
 *
 * @param {{ dir: string, branch: string, files: { path: string, text: string }[], message: string, token?: string, remote?: string, env?: NodeJS.ProcessEnv, base?: string }} options `base` is the commit to build on and to go back to; the answer is the pushed commit
 */
export function publishBranch({ dir, branch, files, message, token, remote = 'origin', env, base }) {
  // Always from the commit the night started on, so a set tried after another holds none of that one's files.
  git(dir, ['switch', '-C', branch, ...(base ? [base] : [])], { env });
  for (const file of files) writeFileSync(join(dir, file.path), file.text);
  git(dir, ['add', '--', ...files.map((file) => file.path)], { env });
  git(dir, ['-c', 'user.name=Cockpit dependency fixes', '-c', 'user.email=dependency-fixes@users.noreply.github.com', 'commit', '--no-verify', '-m', message], { env });
  git(dir, ['push', '--force', remote, `HEAD:refs/heads/${branch}`], { token, env });
  const sha = git(dir, ['rev-parse', 'HEAD'], { env }).trim();
  // Back to the base, so the next set is resolved from the original lockfile and not from the files just written.
  if (base) git(dir, ['switch', '--detach', base], { env });
  return sha;
}

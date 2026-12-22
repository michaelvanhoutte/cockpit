//
// Unit test over scripts/lib/dependency-git.mjs: what the nightly dependency
// fixes commit and push ("Open one pull request a night with every fix that can
// be applied, and list the rest", issue 2420), run against real git on a
// temporary checkout and a bare repository standing for GitHub, with no git
// identity configured, as on a fresh runner.
//

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { git, publishBranch } from './dependency-git.mjs';

describe('Harness Monitor', () => {
  describe('the dependency fixes push a commit of the named files only, from a runner with no git identity', () => {
    let root;
    let env;
    const run = (cwd, ...args) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8', env });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'dependency-git-'));
      env = { ...process.env, HOME: root, USERPROFILE: root, GIT_CONFIG_GLOBAL: join(root, 'none'), GIT_CONFIG_NOSYSTEM: '1' };
      delete env.GIT_AUTHOR_NAME;
      delete env.GIT_COMMITTER_NAME;
      delete env.GIT_CONFIG_COUNT; // A cloud session sets git configuration here; a fresh runner has none.
      run(root, 'init', '--bare', '-b', 'main', 'remote.git');
      run(root, 'clone', join(root, 'remote.git'), 'work');
      writeFileSync(join(root, 'work', 'pnpm-lock.yaml'), 'one\n');
      writeFileSync(join(root, 'work', 'other.txt'), 'kept\n');
      run(join(root, 'work'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.');
      run(join(root, 'work'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'base');
      run(join(root, 'work'), 'push', 'origin', 'HEAD:refs/heads/main');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const publish = (text) => publishBranch({ dir: join(root, 'work'), branch: 'dependency-fixes/2026-12-17', files: [{ path: 'pnpm-lock.yaml', text }], message: 'Security fixes', env });

    it('commits the named files and nothing else lying in the tree, with an identity of its own', () => {
      writeFileSync(join(root, 'work', 'stray.txt'), 'not mine\n');
      publish('two\n');
      const remote = join(root, 'remote.git');
      assert.equal(run(remote, 'diff', '--name-only', 'main', 'dependency-fixes/2026-12-17'), 'pnpm-lock.yaml');
      assert.equal(run(remote, 'log', '-1', '--format=%an', 'dependency-fixes/2026-12-17'), 'Cockpit dependency fixes');
    });

    it('replaces the branch where a rerun the same day builds a different commit on it', () => {
      publish('two\n');
      run(join(root, 'work'), 'switch', 'main');
      writeFileSync(join(root, 'work', 'other.txt'), 'changed on main\n');
      run(join(root, 'work'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-am', 'main moved');
      publish('three\n');
      assert.equal(run(join(root, 'remote.git'), 'show', 'dependency-fixes/2026-12-17:pnpm-lock.yaml'), 'three');
    });

    it('builds each set on the base, holds none of an earlier set’s files, and leaves the tree on the base', () => {
      const dir = join(root, 'work');
      const base = run(dir, 'rev-parse', 'HEAD');
      const files = (...paths) => paths.map((path) => ({ path, text: `${path} of this set\n` }));
      const first = publishBranch({ dir, branch: 'dependency-fixes/trial', files: files('pnpm-lock.yaml', 'package.json'), message: 'one', env, base });
      const second = publishBranch({ dir, branch: 'dependency-fixes/trial', files: files('pnpm-lock.yaml'), message: 'two', env, base });
      assert.notEqual(first, second);
      assert.equal(run(join(root, 'remote.git'), 'rev-parse', 'dependency-fixes/trial'), second);
      assert.equal(run(join(root, 'remote.git'), 'diff', '--name-only', 'main', 'dependency-fixes/trial'), 'pnpm-lock.yaml');
      assert.equal(run(dir, 'rev-parse', 'HEAD'), base);
      assert.equal(run(dir, 'status', '--porcelain'), '');
    });

    it('hands none of the job’s tokens to any git command, and the push header to the push only', () => {
      const dir = join(root, 'work');
      const seen = { ...env, GITHUB_TOKEN: 'ghs_issue1234', APP_TOKEN: 'ghs_app12345', GH_TOKEN: 'ghs_other123' };
      const dump = (options) => git(dir, ['-c', 'alias.dump=!env', 'dump'], options);
      const plain = dump({ env: seen });
      assert.doesNotMatch(plain, /ghs_/);
      assert.match(plain, /PATH=|Path=/i);
      const pushing = dump({ env: seen, token: 'ghs_app12345' });
      assert.doesNotMatch(pushing, /GITHUB_TOKEN|APP_TOKEN|GH_TOKEN|ghs_issue|ghs_other/);
      assert.match(pushing, /GIT_CONFIG_VALUE_0=AUTHORIZATION/);
    });
  });
});

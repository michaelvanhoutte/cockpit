//
// Unit test over scripts/lib/semver.mjs: the version rules the nightly dependency
// fixes compare with, since it installs nothing and has no `semver` package to
// ask ("Open one pull request a night with every fix that can be applied, and
// list the rest", issue 2420).
//

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compareVersions, inAdvisoryRange, lineOf, raiseRange, satisfiesRange } from './semver.mjs';

describe('Harness Monitor', () => {
  describe('the dependency fixes compare versions the way npm does', () => {
    const rows = [
      ['a version inside an advisory range', () => inAdvisoryRange('7.0.6', '>= 7.0.0, < 7.1.1'), true],
      ['a version at the fixed one is outside it', () => inAdvisoryRange('7.1.1', '>= 7.0.0, < 7.1.1'), false],
      ['a bare "or less" range', () => inAdvisoryRange('14.0.5', '<= 14.0.5'), true],
      ['a beta is below its release', () => compareVersions('2.1.0-beta.7', '2.1.0'), -1],
      ['a caret range allows a newer minor version', () => satisfiesRange('4.1.11', '^4.1.10'), true],
      ['a caret range on 0.x stays on the second number', () => satisfiesRange('0.25.0', '^0.24.2'), false],
      ['a tilde range stays on the minor version', () => satisfiesRange('7.1.5', '~7.1.0') && !satisfiesRange('7.2.0', '~7.1.0'), true],
      ['an exact pin allows only itself', () => satisfiesRange('7.29.1', '7.29.0'), false],
      ['an "or" of ranges allows either', () => satisfiesRange('4.2.0', '^3.0.0 || ^4.0.0'), true],
      ['a prerelease is not allowed by a plain range', () => satisfiesRange('1.5.0-beta', '^1.0.0'), false],
      ['a range it cannot read allows nothing', () => satisfiesRange('1.0.0', 'workspace:*'), false],
      ['the line of a normal package is its first number', () => lineOf('4.13.16'), '4'],
      ['the line of a 0.x package includes the second number', () => lineOf('0.24.2'), '0.24'],
      ['a range is raised keeping its mark', () => [raiseRange('^4.1.10', '4.1.12'), raiseRange('4.1.10', '4.1.12'), raiseRange('^4 || ^5', '4.1.12')], ['^4.1.12', '4.1.12', null]],
    ];
    for (const [situation, run, expected] of rows) {
      it(situation, () => assert.deepEqual(run(), expected));
    }
  });
});

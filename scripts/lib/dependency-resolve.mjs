//
// Writes the night's versions into a checkout and resolves the lockfile ("Open
// one pull request a night with every fix that can be applied, and list the
// rest", issue 2420). The resolver is handed in, so what is written, restored
// and read back can be asserted without pnpm; scripts/dependency-fixes.mjs
// supplies the real one. Whatever the resolver does, a failure leaves the
// workspace settings and every edited `package.json` and the lockfile as they were,
// and so does one that works: the result is returned and the checkout is left alone,
// so each set tried is resolved from the original lockfile and settings.
//

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { editRange, overridesBlock, releaseAgeBlock } from './dependency-lockfile.mjs';

/**
 * Forces the versions, resolves, takes the force away and resolves again, in `dir`.
 * The force is only a way to write the versions into the lockfile: what the parents do not
 * allow on their own does not survive the second resolve, and is then listed as stuck.
 *
 * @param {string} dir
 * @param {{ forced: object[], edits: object[], exempt: string[] }} plan
 * @param {{ run: (dir: string) => void, minimumReleaseAgeMinutes: number }} options `run` throws where it cannot resolve
 */
export function resolveIn(dir, { forced, edits, exempt }, { run, minimumReleaseAgeMinutes }) {
  const edited = new Map();
  const originals = new Map();
  for (const edit of edits) {
    const path = `${edit.importer === '.' ? '' : `${edit.importer}/`}package.json`;
    if (!originals.has(path)) originals.set(path, readFileSync(join(dir, path), 'utf8'));
    edited.set(path, editRange(edited.get(path) ?? originals.get(path), edit.name, edit.from, edit.to));
  }

  const settings = join(dir, 'pnpm-workspace.yaml');
  const original = readFileSync(settings, 'utf8');
  const lockfilePath = join(dir, 'pnpm-lock.yaml');
  const lockfileBefore = readFileSync(lockfilePath, 'utf8');
  try {
    for (const [path, text] of edited) writeFileSync(join(dir, path), text);
    // Ages are checked by the job first; pnpm's own check is the net for what the new versions bring with them, and is told which fixes may be younger.
    // It stays for the second resolve, which picks a version afresh wherever the force no longer holds one.
    const ages = releaseAgeBlock(minimumReleaseAgeMinutes, exempt);
    writeFileSync(settings, `${original}${overridesBlock(forced)}${ages}`);
    run(dir);
    writeFileSync(settings, `${original}${ages}`);
    run(dir);
    return { lockfile: readFileSync(lockfilePath, 'utf8'), files: [...edited].map(([path, text]) => ({ path, text })) };
  } finally {
    // Whatever happened, the checkout is as it was found: the next set is resolved from the original lockfile and settings, never from what this one left.
    for (const [path, text] of originals) writeFileSync(join(dir, path), text);
    writeFileSync(lockfilePath, lockfileBefore);
    writeFileSync(settings, original);
  }
}

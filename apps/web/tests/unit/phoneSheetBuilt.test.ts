import { optimize } from '@tailwindcss/node';
import { describe, expect, it } from 'vitest';
import styles from '../../src/styles.css?raw';

/**
 * Every declaration the phone rules put on a sheet itself, as the production
 * build writes them. The build minifies with this same optimizer and the dev
 * server does not, so no browser walk sees what the minifier does to them.
 */
function builtSheetDeclarations(source: string): string[] {
  const start = source.indexOf('@media (max-width: 767px) {\n  [data-sheet] {');
  if (start < 0) throw new Error('the phone sheet rules are not in styles.css');
  const block = source.slice(start, source.indexOf('\n}\n', start) + 2);
  // The rules on the sheet alone, not on what is inside it.
  const own = [...block.matchAll(/\[data-sheet\](?:\[data-sheet\])* \{[^}]*\}/g)].map((m) => m[0]).join('\n');
  const built = optimize(`@media (max-width: 767px) { ${own} }`, { minify: true }).code;
  return [...built.matchAll(/\[data-sheet\](?:\[data-sheet\])*\{([^}]*)\}/g)].flatMap((m) => m[1]!.split(';'));
}

describe('Phone shell', () => {
  describe('a form that opens full screen sits at the screen’s corner in the stylesheet as built', () => {
    it('takes every transform off the sheet, so the desk centring shift is gone and its top bar stays put', () => {
      const moves = builtSheetDeclarations(styles).filter((d) => /^(transform|translate):/.test(d));
      // Both turned off, and nothing else: the desk shift reaches a form through `translate`, and any transform,
      // `translate(0)` included, makes the sheet the box its fixed top bar scrolls with.
      expect(moves.sort()).toEqual(['transform:none!important', 'translate:none!important']);
    });
  });
});

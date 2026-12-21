import { optimize } from '@tailwindcss/node';
import { describe, expect, it } from 'vitest';
import styles from '../../src/styles.css?raw';

/**
 * The phone sheet rule as the production build writes it. The build minifies
 * with this same optimizer, and the dev server does not, so no browser walk
 * sees what the minifier does to the rule.
 */
function builtPhoneSheetRule(source: string): string {
  const media = /@media \(max-width: 767px\) \{\s*(\[data-sheet\] \{[^}]*\})/.exec(source)?.[1];
  if (!media) throw new Error('the phone sheet rule is not in styles.css');
  const built = optimize(`@media (max-width: 767px) { ${media} }`, { minify: true }).code;
  return /\[data-sheet\]\{([^}]*)\}/.exec(built)?.[1] ?? '';
}

describe('Phone shell', () => {
  describe('a form that opens full screen sits at the screen’s corner in the stylesheet as built', () => {
    it('cancels the desk centring shift, which the minifier would otherwise leave half off the screen', () => {
      const rule = builtPhoneSheetRule(styles);
      // The desk shift reaches a form through `translate` (Tailwind's
      // `-translate-x-1/2`), which the minifier folds into `transform` and
      // forgets; the two variables it reads are what cannot be folded away.
      const cancelsTranslate = /(^|;)translate:none!important/.test(rule);
      const cancelsVariables =
        /(^|;)--tw-translate-x:0!important/.test(rule) && /(^|;)--tw-translate-y:0!important/.test(rule);
      expect(cancelsTranslate || cancelsVariables).toBe(true);
    });
  });
});

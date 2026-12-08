import { describe, expect, it } from 'vitest';
import { DARK_GROUND, NEUTRAL_GROUND, WORKSPACE_THEMES, paintedWorkspace, shellColours } from '@cockpit/shared';
import { SWATCHES } from '@cockpit/shared/board';
import styles from '../../src/styles.css?raw';
import { manifest } from '../../manifest';

/** WCAG contrast ratio of two `#rrggbb`. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, b2] = [1, 3, 5].map((i) => {
      const channel = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `#rrggbb` of `colour` mixed towards black by `share` percent, as the stylesheet's wells are. */
function towardsBlack(hex: string, share: number): string {
  return (
    '#' +
    [1, 3, 5]
      .map((i) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * (share / 100)).toString(16).padStart(2, '0'))
      .join('')
  );
}

const darkBlock = /html\[data-app-dark\]\s*\{([^}]*)\}/.exec(styles)?.[1] ?? '';
/** A colour the dark appearance gives a name, or the light one's where the dark one does not change it. */
function dark(name: string): string {
  const own = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6});`).exec(darkBlock)?.[1];
  const light = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6});`).exec(styles)?.[1];
  const found = own ?? light;
  if (!found) throw new Error(`no --color-${name} in styles.css`);
  return found;
}
/** A colour as the light appearance has it: the stylesheet's own value, which the dark block overrides. */
function light(name: string): string {
  const found = new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6});`).exec(styles)?.[1];
  if (!found) throw new Error(`no --color-${name} in styles.css`);
  return found;
}
/** `#rrggbb` of `colour` mixed with white, `share` percent of it being the colour, as the stylesheet's light wells are. */
function towardsWhite(hex: string, share: number): string {
  return (
    '#' +
    [1, 3, 5]
      .map((i) => Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * (share / 100) + 255 * (1 - share / 100)).toString(16).padStart(2, '0'))
      .join('')
  );
}
/** How much of the page the light well of a given class is, the rest being white. */
function lightWellShare(utility: string): number {
  const share = new RegExp(`@utility ${utility} \\{\\s*background-color: color-mix\\(in srgb, var\\(--ground, var\\(--color-ground\\)\\) (\\d+)%, white\\)`).exec(styles)?.[1];
  if (!share) throw new Error(`no light @utility ${utility} in styles.css`);
  return Number(share);
}
/** How far the dark well of a given class is mixed towards black. */
function wellShare(selector: string): number {
  const share = new RegExp(`html\\[data-app-dark\\] \\.${selector} \\{\\s*background-color: color-mix\\(in srgb, var\\(--ground, var\\(--color-ground\\)\\) (\\d+)%, black\\)`).exec(styles)?.[1];
  if (!share) throw new Error(`no dark .${selector} in styles.css`);
  return Number(share);
}

describe('Appearance', () => {
  describe('in dark, every text is at least 4.5:1 on what it is drawn on', () => {
    const page = dark('ground');
    const surface = dark('surface');
    const well = towardsBlack(page, wellShare('well'));
    const inboxWell = towardsBlack(page, wellShare('well-inbox'));

    it('draws the dark page in the one ground the shell is computed against', () => {
      expect(page).toBe(DARK_GROUND);
    });

    it.each([
      { situation: 'the page', behind: page },
      { situation: 'a dialog', behind: surface },
      { situation: 'a list’s well', behind: well },
      { situation: 'the Inbox’s well', behind: inboxWell },
      { situation: 'a text field', behind: dark('field') },
    ])('body, heading, secondary and faint ink on $situation', ({ behind }) => {
      for (const ink of ['ink-strong', 'ink', 'ink-soft', 'ink-faint']) {
        expect(contrast(dark(ink), behind), ink).toBeGreaterThanOrEqual(4.5);
      }
    });

    it.each([
      { pill: 'a deadline within a week', text: 'due-ink', on: page },
      { pill: 'a deadline within two days', text: 'due-ink', on: dark('due-soft') },
      { pill: 'a deadline today', text: 'due-deep', on: dark('due') },
      { pill: 'a deadline passed', text: 'on-accent', on: dark('over-deep') },
      { pill: 'an error line on the page', text: 'over-ink', on: page },
      { pill: 'an error line on a dialog', text: 'over-ink', on: surface },
      { pill: 'an error line in a well', text: 'over-ink', on: well },
      { pill: 'a failed chip', text: 'over-deep-ink', on: page },
    ])('$pill', ({ text, on }) => {
      // `over-deep` carries white (`on-accent` is white in either appearance); the rest carry their ink.
      expect(contrast(text === 'on-accent' ? '#ffffff' : dark(text), on)).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps `over` as a fill under white, as light has it', () => {
      const light = /--color-over:\s*(#[0-9a-f]{6});/.exec(styles)![1]!;
      expect(dark('over')).toBe(light);
      expect(contrast('#ffffff', dark('over'))).toBeGreaterThanOrEqual(contrast('#ffffff', light));
    });

    it('draws white on a toast', () => {
      expect(contrast('#ffffff', dark('toast'))).toBeGreaterThanOrEqual(4.5);
    });

    it('gives the default theme’s accent outside the shell the values the shell gives it inside', () => {
      const violet = shellColours(paintedWorkspace({ color: WORKSPACE_THEMES[0].tint }), 'dark');

      expect({ deep: dark('accent-deep'), tint: dark('accent-tint') }).toEqual({ deep: violet.accentDeep, tint: violet.accentTint });
    });
  });
  describe('in dark, the list well and the Inbox well are both darker than the page, and not the same', () => {
    it('mixes each from the page towards black by a different share', () => {
      const page = contrast(dark('ground'), '#000000');
      const list = contrast(towardsBlack(dark('ground'), wellShare('well')), '#000000');
      const inbox = contrast(towardsBlack(dark('ground'), wellShare('well-inbox')), '#000000');

      expect(list).toBeLessThan(page);
      expect(inbox).toBeLessThan(page);
      expect(list).not.toBe(inbox);
    });
    it('parts a list at least 1.09:1 and the Inbox at least 1.06:1 below the page, the Inbox lighter than the list', () => {
      const ground = dark('ground');
      const list = towardsBlack(ground, wellShare('well'));
      const inbox = towardsBlack(ground, wellShare('well-inbox'));

      expect(contrast(ground, list)).toBeGreaterThanOrEqual(1.09);
      expect(contrast(ground, inbox)).toBeGreaterThanOrEqual(1.06);
      expect(contrast(inbox, '#000000')).toBeGreaterThan(contrast(list, '#000000'));
    });
  });

  describe('in light, a Panel’s list and the Inbox stand out from the page by tone alone', () => {
    const page = light('ground');
    const list = towardsWhite(page, lightWellShare('well'));
    const inbox = towardsWhite(page, lightWellShare('well-inbox'));

    it('parts a list at least 1.05:1 and the Inbox at least 1.02:1 above the page, the Inbox darker than the list', () => {
      expect(contrast(list, page)).toBeGreaterThanOrEqual(1.05);
      expect(contrast(inbox, page)).toBeGreaterThanOrEqual(1.02);
      expect(contrast(inbox, '#000000')).toBeLessThan(contrast(list, '#000000'));
    });

    it('draws a pinned heading in the same fill as its list', () => {
      expect(lightWellShare('well-fill')).toBe(lightWellShare('well'));
    });

    it.each([
      { situation: 'the page', behind: page },
      { situation: 'a list’s well', behind: list },
      { situation: 'the Inbox’s well', behind: inbox },
    ])('every text is at least 4.5:1 on $situation', ({ behind }) => {
      for (const ink of ['ink-strong', 'ink', 'ink-soft', 'ink-faint', 'accent-deep', 'due-ink', 'over-ink', 'over-deep-ink']) {
        expect(contrast(light(ink), behind), ink).toBeGreaterThanOrEqual(4.5);
      }
    });
  });

  /**
   * A Panel and the header are cards, lighter than the page they stand on, and
   * the open tab is accent text on the accent's tint: each is held to 4.5:1 for
   * the ink it carries, in both appearances.
   */
  describe('a card, and the open tab on its tint, read at least 4.5:1 in light and in dark', () => {
    it.each([
      { appearance: 'light', colour: light },
      { appearance: 'dark', colour: dark },
    ])('every text is at least 4.5:1 on a card in $appearance', ({ colour }) => {
      for (const ink of ['ink-strong', 'ink', 'ink-soft', 'ink-faint', 'accent-deep', 'due-ink', 'over-ink', 'over-deep-ink']) {
        expect(contrast(colour(ink), colour('card')), ink).toBeGreaterThanOrEqual(4.5);
      }
    });

    it.each([
      { appearance: 'light', colour: light },
      { appearance: 'dark', colour: dark },
    ])('the accent’s deep ink is at least 4.5:1 on its tint in $appearance', ({ colour }) => {
      expect(contrast(colour('accent-deep'), colour('accent-tint'))).toBeGreaterThanOrEqual(4.5);
    });

    it('stands a card off the page by tone: lighter in light, a notch above it in dark', () => {
      expect(contrast(light('card'), light('ground'))).toBeGreaterThan(1);
      expect(light('card')).toBe('#ffffff');
      expect(contrast(dark('card'), dark('ground'))).toBeGreaterThan(1);
    });
  });

  describe('every category colour, the eight a box can take, reads at least 4.5:1, in light and in dark', () => {
    const lightWell = towardsWhite(light('ground'), lightWellShare('well'));
    const darkWell = towardsBlack(dark('ground'), wellShare('well'));

    it.each(SWATCHES.map((swatch) => ({ swatch })))('$swatch, on its tint, a dialog and a list’s well in light', ({ swatch }) => {
      for (const behind of [light(`cat-${swatch}-tint`), light('surface'), lightWell]) {
        expect(contrast(light(`cat-${swatch}`), behind), behind).toBeGreaterThanOrEqual(4.5);
      }
    });

    it.each(SWATCHES.map((swatch) => ({ swatch })))('$swatch, on its tint, the page and a list’s well in dark', ({ swatch }) => {
      for (const behind of [dark(`cat-${swatch}-tint`), dark('ground'), darkWell]) {
        expect(contrast(dark(`cat-${swatch}`), behind), behind).toBeGreaterThanOrEqual(4.5);
      }
    });

    it('gives each its light value for the chrome, as the six have', () => {
      for (const swatch of SWATCHES) expect(light(`cat-${swatch}-light`)).toMatch(/^#[0-9a-f]{6}$/);
    });
  });

  describe('in light, the page is one grey wherever it is drawn', () => {
    const PAGE = '#f4f4f2';

    it('is the same on the shell, the logon page and the installed app’s splash', () => {
      expect(light('ground')).toBe(PAGE);
      expect(NEUTRAL_GROUND).toBe(PAGE);
      expect(shellColours(paintedWorkspace(undefined), 'light').ground).toBe(PAGE);
      expect(manifest.background_color).toBe(PAGE);
    });
  });
});

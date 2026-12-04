import { describe, expect, it } from 'vitest';
import {
  CLAUDE_START_LIMIT,
  isAskLabel,
  promptFor,
  promptPartsOf,
  startIn,
  startLineChange,
  startRefusal,
  startWanted,
  startsOffered,
  withStart,
  type ClaudeStart,
} from '../../../src/index.js';

/**
 * L1: a start is a saved first line, and the prompt is the start, the Item
 * restated and the closing ("Send to Claude: a way of starting used on every send
 * has to be typed every time…", issue 2144). Assembling the prompt, swapping a start
 * into text that was edited, and choosing which starts the window shows are all
 * pure; that the window draws them and sends what it drew is
 * apps/web/tests/unit/components/SendToClaudeWindow.test.tsx's.
 */

const RUN = '018f0000-0000-7000-8000-000000000001';
const item = { words: 'Let a Filter panel show what is due next week.', title: 'Filter panel', description: null, attachments: [], runId: RUN };
const SCOPE = 'run scoping on';

const start = (id: string, label: string, destination: 'code' | 'cowork', uses: number): ClaudeStart => ({
  id: `018f0000-0000-7000-8000-00000000000${id}`,
  label,
  line: `${label} this:`,
  destination,
  uses,
});

describe('Agents', () => {
  describe('the prompt opens with the start that is on, and only that', () => {
    it('puts the start, then the words, then the closing', () => {
      const text = promptFor({ ...item, start: SCOPE });

      expect(text.split('\n\n')).toEqual([SCOPE, item.words, expect.stringMatching(/^Stop before anything that sends/)]);
      expect(text.endsWith(RUN)).toBe(true);
    });

    it.each([
      { situation: 'no start', start: undefined },
      { situation: 'a start of none', start: null },
      { situation: 'a blank start', start: '  ' },
    ])('puts the words, then the closing, with $situation', ({ start: given }) => {
      const text = promptFor({ ...item, start: given });

      expect(text.split('\n\n')).toEqual([item.words, expect.stringMatching(/^Stop before/)]);
    });

    it('puts where an Item someone else sent came from after the start, and before its words', () => {
      const text = promptFor({ ...item, start: SCOPE, from: { source: 'Gmail', sender: 'Els Maes' } });

      expect(text.split('\n\n')).toEqual([SCOPE, expect.stringMatching(/^Prepared by Cockpit from a Gmail message by “Els Maes”/), item.words, expect.stringMatching(/^Stop before/)]);
    });
  });

  describe('a start swapped, or taken out, of text the person has edited keeps what they edited', () => {
    const parts = promptPartsOf(item);
    const withScope = promptFor({ ...item, start: SCOPE });

    it('puts the new start in place of the old line and keeps the edits made below it', () => {
      const edited = withScope.replace(item.words, `${item.words} Keep the board view as it is.`);

      const swapped = withStart(edited, parts, SCOPE, 'investigate why');

      expect(swapped.startsWith('investigate why\n\nLet a Filter panel')).toBe(true);
      expect(swapped).not.toContain(SCOPE);
      expect(swapped).toContain('Keep the board view as it is.');
    });

    it('takes the line out and keeps the rest where the start is turned off', () => {
      const edited = withScope.replace('Stop before', 'Please stop before');

      const taken = withStart(edited, parts, SCOPE, null);

      expect(taken).toBe(edited.slice(SCOPE.length).trimStart());
      expect(taken).toContain('Please stop before');
    });

    it('puts a start above text that had none', () => {
      const plain = promptFor(item);

      expect(withStart(plain, parts, null, SCOPE)).toBe(promptFor({ ...item, start: SCOPE }));
    });

    it('replaces a line the person typed above the words, where no start was on', () => {
      const typed = `scope this feature:\n\n${promptFor(item)}`;

      expect(startIn(typed, parts, null)).toBe('scope this feature:');
      expect(withStart(typed, parts, null, SCOPE)).toBe(promptFor({ ...item, start: SCOPE }));
    });

    it('reads no line out of words that were themselves reworded, unless the start that is on still opens the text', () => {
      const reworded = `${SCOPE}\n\nSomething else entirely.`;

      expect(startIn(reworded, parts, SCOPE)).toBe(SCOPE);
      expect(startIn(reworded, parts, null)).toBe('');
      expect(startIn('Something else entirely.', parts, SCOPE)).toBe('');
    });

    it('keeps a note the person wrote under the start when the start is swapped or taken out', () => {
      const noted = withScope.replace(item.words, `Keep it to the board view.\n\n${item.words}`);

      expect(withStart(noted, parts, SCOPE, 'investigate why').split('\n\n').slice(0, 3)).toEqual(['investigate why', 'Keep it to the board view.', item.words]);
      expect(withStart(noted, parts, SCOPE, null).startsWith('Keep it to the board view.\n\nLet a Filter')).toBe(true);
    });

    it('finds the line typed above words that the line itself repeats', () => {
      const titled = { ...item, words: null, title: 'bug', description: null };
      const typed = `fix this bug:\n\n${promptFor(titled)}`;

      expect(startIn(typed, promptPartsOf(titled), null)).toBe('fix this bug:');
      expect(withStart(typed, promptPartsOf(titled), null, SCOPE)).toBe(promptFor({ ...titled, start: SCOPE }));
    });

    it('reads no typed line where the line saying whom the Item came from is all that precedes the words', () => {
      const from = { source: 'Gmail', sender: null };
      const text = promptFor({ ...item, from });

      expect(startIn(text, promptPartsOf({ ...item, from }), null)).toBe('');
    });
  });

  describe('the window offers the starts saved for the chosen destination, the most used first', () => {
    const starts = [start('1', 'Scope', 'code', 2), start('2', 'Write mail', 'cowork', 9), start('3', 'Fix', 'code', 7), start('4', 'Plan', 'code', 2)];

    it('shows only the chosen destination’s starts', () => {
      expect(startsOffered(starts, 'code').map((one) => one.label)).toEqual(['Fix', 'Scope', 'Plan']);
      expect(startsOffered(starts, 'cowork').map((one) => one.label)).toEqual(['Write mail']);
    });

    it('keeps the order the account gave them where two were used as often', () => {
      expect(startsOffered([start('1', 'Plan', 'code', 1), start('2', 'Scope', 'code', 1)], 'code').map((one) => one.label)).toEqual(['Plan', 'Scope']);
    });

    it('shows none where there are none', () => {
      expect(startsOffered([], 'code')).toEqual([]);
      expect(startsOffered([start('1', 'Scope', 'code', 1)], 'cowork')).toEqual([]);
    });
  });

  describe('Cockpit’s pick is first among the starts, then the most used', () => {
    const starts = [start('1', 'Scope', 'code', 2), start('2', 'Write mail', 'cowork', 9), start('3', 'Fix', 'code', 7), start('4', 'Plan', 'code', 2)];

    it('puts the picked start first, whatever it was used', () => {
      expect(startsOffered(starts, 'code', starts[3]!.id).map((one) => one.label)).toEqual(['Plan', 'Fix', 'Scope']);
    });

    it('puts a pick that opens in the other destination nowhere', () => {
      expect(startsOffered(starts, 'code', starts[1]!.id).map((one) => one.label)).toEqual(['Fix', 'Scope', 'Plan']);
    });

    it('keeps the order of the most used where nothing was picked', () => {
      expect(startsOffered(starts, 'code', null).map((one) => one.label)).toEqual(['Fix', 'Scope', 'Plan']);
    });
  });

  describe('what the Item was last sent with outranks Cockpit’s pick', () => {
    const pick = { startId: '018f0000-0000-7000-8000-000000000001', why: 'Same sort of item.' };

    it.each([
      { situation: 'an Item never sent, with a pick', plan: { lastSend: null, pick }, wanted: pick.startId },
      { situation: 'an Item never sent, with no pick', plan: { lastSend: null, pick: null }, wanted: '' },
      { situation: 'an Item last sent with another start', plan: { lastSend: { startId: '018f0000-0000-7000-8000-000000000002' }, pick }, wanted: '018f0000-0000-7000-8000-000000000002' },
      { situation: 'an Item last sent with none', plan: { lastSend: { startId: null }, pick }, wanted: '' },
    ])('$situation', ({ plan, wanted }) => {
      expect(startWanted(plan)).toBe(wanted);
    });
  });

  describe('changing a start’s line asks only where its own line was reworded', () => {
    it.each([
      { situation: 'the line as it was', now: 'run scoping on', change: 'same' },
      { situation: 'the line with other case and spacing', now: '  Run  scoping ON ', change: 'same' },
      { situation: 'the line reworded', now: 'run scoping on, properly', change: 'changed' },
      { situation: 'the line replaced by another', now: 'fix this:', change: 'changed' },
      { situation: 'the line taken out entirely', now: '', change: 'removed' },
      { situation: 'the line taken out, a blank left', now: ' \n ', change: 'removed' },
    ])('$situation', ({ now, change }) => {
      expect(startLineChange(now, 'run scoping on')).toBe(change);
    });
  });

  describe('a label is one to three plain words', () => {
    it.each([
      { label: 'Scope', fine: true },
      { label: 'Write mail', fine: true },
      { label: 'https://x.example/a', fine: false },
      { label: 'C:\\x', fine: false },
      { label: '/scoping', fine: false },
      { label: 'one two three four', fine: false },
      { label: '', fine: false },
    ])('$label', ({ label, fine }) => {
      expect(isAskLabel(label)).toBe(fine);
    });
  });

  describe('a line is a start only in plain words', () => {
    it.each([
      { situation: 'a line of plain words', line: 'run scoping on', refused: false },
      { situation: 'a line with spaces around it', line: '  run scoping on  ', refused: false },
      { situation: 'a line that begins with a slash', line: '/scoping', refused: true },
      { situation: 'a line that begins with a slash after spaces', line: '  /scoping', refused: true },
      { situation: 'a blank line', line: '   ', refused: true },
      { situation: 'a line longer than a start may be', line: 'x'.repeat(CLAUDE_START_LIMIT + 1), refused: true },
    ])('$situation', ({ line, refused }) => {
      expect(startRefusal(line) !== null).toBe(refused);
    });

    it('says why a slash is refused', () => {
      expect(startRefusal('/scoping')).toMatch(/Claude’s app would change it/);
    });
  });
});

import { describe, expect, it } from 'vitest';
import { endingPick, type StageGroup } from '@cockpit/shared';
import { pickName, statusLines, tickedPick } from '../../src/statusChoices';

/**
 * "Endings: closing an Item records nothing about how it ended" (issue 1956) and "Item status: let endings replace Done
 * in Status and the close question" (issue 2138): Status lists a Panel's endings in place of Done, each list under its
 * Panel's name where the Item's Panels have two. The picks are what the menus compare and send.
 */

const one: StageGroup[] = [{ panel: null, stages: [{ id: 'r', name: 'Rejected' }, { id: 'w', name: 'Withdrew' }] }];
const two: StageGroup[] = [
  { panel: 'Interviews', stages: [{ id: 'r', name: 'Rejected' }] },
  { panel: 'Projects', stages: [{ id: 's', name: 'Shipped' }] },
];

const words = (lines: ReturnType<typeof statusLines>) => lines.map((line) => ('heading' in line ? `# ${line.heading}` : line.name));

describe('Triage', () => {
  describe('Status offers a list’s endings in place of plain Done', () => {
    const cancelledAndDone: StageGroup[] = [{ panel: null, stages: [{ id: 'c', name: 'Cancelled' }, { id: 'd', name: 'Done' }] }];
    it.each([
      { situation: 'no endings is To do, In progress and Done as before', endings: [], says: ['To do', 'In progress', 'Done'] },
      { situation: 'an ending named Done stands beside Cancelled, with no plain Done', endings: cancelledAndDone, says: ['To do', 'In progress', 'Cancelled', 'Done'] },
      { situation: 'one list stands where Done does', endings: one, says: ['To do', 'In progress', 'Rejected', 'Withdrew'] },
      {
        situation: 'two lists each sit under their Panel’s name, with no plain Done',
        endings: two,
        says: ['To do', 'In progress', '# Interviews', 'Rejected', '# Projects', 'Shipped'],
      },
    ])('$situation', ({ endings, says }) => {
      expect(words(statusLines([], endings))).toEqual(says);
    });

    it('an Item inside another, which has no stage and no endings to choose, is offered Done', () => {
      expect(words(statusLines([], []))).toEqual(['To do', 'In progress', 'Done']);
    });

    it('an ending is picked as itself, told from a stage and a status', () => {
      const picks = statusLines([], one).flatMap((line) => ('pick' in line ? [line.pick] : []));

      expect(picks).toEqual(['to_do', 'in_progress', endingPick('r'), endingPick('w')]);
    });

    it('an Item closed plain ticks none of the endings', () => {
      expect(tickedPick('done', statusLines([], one))).toBe('done');
      expect(statusLines([], one).some((line) => 'pick' in line && line.pick === 'done')).toBe(false);
    });

    it('a closed Item ticks Done where the menu does not offer its ending, and reads Done where no list holds it', () => {
      const lines = statusLines([], []);

      expect(tickedPick(endingPick('gone'), lines)).toBe('done');
      expect(pickName(endingPick('gone'), [])).toBe('Done');
    });

    it('names an ending, a stage and a status as the shared label does, a deleted ending marked', () => {
      const lists = [{ id: 'l', stages: [{ id: 's', name: 'Interview', deleted: false }], endings: [{ id: 'c', name: 'Cancelled', deleted: false }, { id: 'o', name: 'Old', deleted: true }] }];

      expect([endingPick('c'), endingPick('o'), 's', 'to_do', 'done'].map((pick) => pickName(pick, lists))).toEqual(['Cancelled', 'Old (deleted)', 'Interview', 'To do', 'Done']);
    });
  });
});

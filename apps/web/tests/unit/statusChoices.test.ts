import { describe, expect, it } from 'vitest';
import { endingPick, type StageGroup } from '@cockpit/shared';
import { pickName, statusLines, tickedPick } from '../../src/statusChoices';

/**
 * "Endings: closing an Item records nothing about how it ended" (issue 1956):
 * Status lists a Panel's endings under Done, each list under its Panel's name
 * where the Item's Panels have two. The picks are what the menus compare and send.
 */

const one: StageGroup[] = [{ panel: null, stages: [{ id: 'r', name: 'Rejected' }, { id: 'w', name: 'Withdrew' }] }];
const two: StageGroup[] = [
  { panel: 'Interviews', stages: [{ id: 'r', name: 'Rejected' }] },
  { panel: 'Projects', stages: [{ id: 's', name: 'Shipped' }] },
];

const words = (lines: ReturnType<typeof statusLines>) => lines.map((line) => ('heading' in line ? `# ${line.heading}` : line.name));

describe('Triage', () => {
  describe('Status lists the endings under Done', () => {
    it.each([
      { situation: 'no endings is To do, In progress and Done as before', endings: [], says: ['To do', 'In progress', 'Done'] },
      { situation: 'one list follows Done', endings: one, says: ['To do', 'In progress', 'Done', 'Rejected', 'Withdrew'] },
      {
        situation: 'two lists each sit under their Panel’s name',
        endings: two,
        says: ['To do', 'In progress', 'Done', '# Interviews', 'Rejected', '# Projects', 'Shipped'],
      },
    ])('$situation', ({ endings, says }) => {
      expect(words(statusLines([], endings))).toEqual(says);
    });

    it('an ending is picked as itself, told from a stage and a status', () => {
      const picks = statusLines([], one).flatMap((line) => ('pick' in line ? [line.pick] : []));

      expect(picks).toEqual(['to_do', 'in_progress', 'done', endingPick('r'), endingPick('w')]);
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

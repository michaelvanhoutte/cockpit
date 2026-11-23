import { describe, expect, it } from 'vitest';
import { STAGES_AT_MOST, STAGE_NAME_MAX_LENGTH, liveEndings, panelStagesSchema, type StageList } from '../../../src/stages.js';

/**
 * "Endings: a Panel's stages have no endings to choose from" (issue 1955): the
 * list of endings *Its own stages* sends follows the steps' rules, and may be
 * empty or left out.
 */

const uuid = (at: number) => `018f0000-0000-7000-8000-${String(at).padStart(12, '0')}`;
const sent = (...names: string[]) => names.map((name, at) => ({ id: uuid(at + 1), name }));
const own = (endings?: { id: string; name: string }[]) =>
  panelStagesSchema.safeParse({ use: 'own', listId: uuid(99), stages: sent('Applied'), ...(endings === undefined ? {} : { endings }) });

describe('Panels', () => {
  describe('the endings of a stage list follow the steps’ limits', () => {
    it.each([
      { situation: 'none sent', endings: undefined },
      { situation: 'an empty list', endings: [] },
      { situation: 'the most a list holds', endings: sent(...Array.from({ length: STAGES_AT_MOST }, (_, at) => `Ending ${at}`)) },
      { situation: 'the longest name', endings: sent('x'.repeat(STAGE_NAME_MAX_LENGTH)) },
    ])('takes $situation', ({ endings }) => {
      expect(own(endings).success).toBe(true);
    });

    it.each([
      { situation: 'one more than the most a list holds', endings: sent(...Array.from({ length: STAGES_AT_MOST + 1 }, (_, at) => `Ending ${at}`)) },
      { situation: 'a name one character too long', endings: sent('x'.repeat(STAGE_NAME_MAX_LENGTH + 1)) },
      { situation: 'a name of only spaces', endings: sent('   ') },
      { situation: 'two endings of one name, whatever their capitals', endings: sent('Rejected', 'rejected ') },
      { situation: 'one ending twice', endings: [sent('Rejected')[0]!, sent('Rejected')[0]!] },
    ])('refuses $situation', ({ endings }) => {
      expect(own(endings).success).toBe(false);
    });
  });

  describe('a list’s live endings', () => {
    it('are those not marked deleted, and none for a list saved before endings existed', () => {
      const list: StageList = {
        id: 'l',
        stages: [],
        endings: [
          { id: 'a', name: 'Rejected', deleted: false },
          { id: 'b', name: 'Withdrew', deleted: true },
        ],
      };

      expect(liveEndings(list).map((ending) => ending.name)).toEqual(['Rejected']);
      expect(liveEndings({ id: 'l', stages: [] })).toEqual([]);
    });
  });
});

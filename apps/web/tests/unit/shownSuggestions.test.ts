import { describe, expect, it } from 'vitest';
import type { FilingSuggestion } from '@cockpit/shared';
import { shownSuggestions } from '../../src/shownSuggestions';

type Sureness = FilingSuggestion['sureness'];

const parent = (itemId: string, sureness: Sureness): FilingSuggestion => ({ kind: 'parent', itemId, reason: 'because', sureness });
const merge = (itemId: string, sureness: Sureness): FilingSuggestion => ({ kind: 'merge', itemId, reason: 'because', sureness });
const panel = (panelId: string, sureness: Sureness): FilingSuggestion => ({ kind: 'panel', panelId, category: null, reason: 'because', sureness });

const ids = (list: FilingSuggestion[]) => list.map((one) => (one.kind === 'panel' ? one.panelId : one.itemId));
const everythingIsThere = () => true;

describe('Triage', () => {
  describe('File… suggests at most three of the stored list, in its order', () => {
    it.each<{ situation: string; stored: FilingSuggestion[] | null; gone: string[]; shown: string[] }>([
      {
        situation: 'a list of nine shows its first three',
        stored: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((id) => parent(id, 'likely')),
        gone: [],
        shown: ['a', 'b', 'c'],
      },
      {
        situation: 'a guess among the next is left out when the first is sure',
        stored: [parent('a', 'sure'), parent('b', 'maybe'), parent('c', 'likely'), parent('d', 'maybe')],
        gone: [] as string[],
        shown: ['a', 'c'],
      },
      {
        situation: 'a guess is shown when the first is only likely',
        stored: [parent('a', 'likely'), parent('b', 'maybe')],
        gone: [],
        shown: ['a', 'b'],
      },
      {
        situation: 'a target that finished or was merged away is left out and the next one shown',
        stored: [parent('a', 'likely'), parent('b', 'likely'), parent('c', 'likely'), parent('d', 'likely')],
        gone: ['a'],
        shown: ['b', 'c', 'd'],
      },
      {
        situation: 'the sure first one gone, a guess now first among the rest is no longer hidden by it',
        stored: [parent('a', 'sure'), parent('b', 'maybe'), parent('c', 'likely')],
        gone: ['a'],
        shown: ['b', 'c'],
      },
      {
        situation: 'the same Item as a sub-task and as extra info shows both',
        stored: [parent('a', 'sure'), merge('a', 'likely'), panel('p', 'likely')],
        gone: [],
        shown: ['a', 'a', 'p'],
      },
      {
        situation: 'a list never worked out shows nothing',
        stored: null,
        gone: [],
        shown: [],
      },
    ])('$situation', ({ stored, gone, shown }) => {
      const open = (one: FilingSuggestion) => !gone.includes(one.kind === 'panel' ? one.panelId : one.itemId);

      expect(ids(shownSuggestions(stored, open))).toEqual(shown);
      expect(shownSuggestions(stored, everythingIsThere).length).toBeLessThanOrEqual(3);
    });
  });
});

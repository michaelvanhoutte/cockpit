import { describe, expect, it } from 'vitest';
import { readFilingSuggestions } from '../../../src/ai/filing-suggestions.js';

/**
 * L1: reading Claude's answer to "where could this waiting note be filed" is a
 * pure decision over a string, so every way an answer can be unusable is
 * provable here with no model in the room. The rules that then make it the
 * note's list are `tests/unit/domain/filing-suggestions.test.ts`; what the store
 * drops as undoable is `apps/api/tests/integration/http/filing-suggestions.test.ts`.
 */

const panelIds = Array.from({ length: 6 }, (_, at) => `018f0000-0000-7000-8000-0000000000${String(10 + at)}`);
const itemIds = Array.from({ length: 6 }, (_, at) => `018f0000-0000-7000-8000-0000000001${String(10 + at)}`);
const offered = {
  panels: new Map(panelIds.map((id, at) => [`P${at + 1}`, id])),
  items: new Map(itemIds.map((id, at) => [`I${at + 1}`, id])),
};

const aPanel = (at: number, sureness = 'likely') => ({ target: `P${at + 1}`, category: '', reason: `panel ${at}`, sureness });
const anItem = (kind: 'parent' | 'merge', at: number, sureness = 'likely') => ({ kind, target: `I${at + 1}`, reason: `${kind} ${at}`, sureness });
const answer = (panels: unknown[], items: unknown[] = []) => JSON.stringify({ panels, items });
const read = (panels: unknown[], items: unknown[] = []) => {
  const result = readFilingSuggestions(answer(panels, items), offered);
  if (!('suggestions' in result)) throw new Error(result.discarded);
  return result.suggestions;
};

describe('Triage', () => {
  describe("Claude's answer is read as its Panels, best first, then the open Items it named, each saying how sure", () => {
    it('keeps the Panels in the order ranked, by the ids their keys stand for, then the Items', () => {
      const list = read([aPanel(1, 'sure'), aPanel(0, 'maybe')], [anItem('parent', 2, 'sure')]);

      expect(list).toEqual([
        { kind: 'panel', panelId: panelIds[1], category: null, reason: 'panel 1', sureness: 'sure' },
        { kind: 'panel', panelId: panelIds[0], category: null, reason: 'panel 0', sureness: 'maybe' },
        { kind: 'parent', itemId: itemIds[2], reason: 'parent 2', sureness: 'sure' },
      ]);
    });

    it('keeps at most three Panels and three Items', () => {
      const list = read([0, 1, 2, 3, 4].map((at) => aPanel(at)), [0, 1, 2, 3].map((at) => anItem('merge', at)));

      expect(list.filter((one) => one.kind === 'panel')).toHaveLength(3);
      expect(list.filter((one) => one.kind === 'merge')).toHaveLength(3);
    });

    it.each([
      { situation: 'a sureness it does not have', bad: { ...aPanel(1), sureness: 'certain' } },
      { situation: 'a key it was never offered', bad: { ...aPanel(1), target: 'P99' } },
      { situation: 'an Item named as if it were a Panel', bad: { ...aPanel(1), target: 'I1' } },
      { situation: 'no reason', bad: { ...aPanel(1), reason: ' ' } },
      { situation: 'something that is not an entry', bad: 'a panel' },
    ])('drops the Panel with $situation and keeps the rest', ({ bad }) => {
      expect(read([aPanel(0), bad, aPanel(2)]).map((one) => one.kind === 'panel' && one.panelId)).toEqual([panelIds[0], panelIds[2]]);
    });

    it('drops an Item named by a Panel key or with a kind it does not have', () => {
      const list = read([], [{ ...anItem('parent', 0), target: 'P1' }, { ...anItem('parent', 1), kind: 'file-away' }, anItem('merge', 2)]);

      expect(list).toEqual([{ kind: 'merge', itemId: itemIds[2], reason: 'merge 2', sureness: 'likely' }]);
    });

    it('keeps the same Item as a parent and as a merge, and the same Panel or Item of one kind only once', () => {
      const list = read([aPanel(0), aPanel(0)], [anItem('parent', 0), anItem('merge', 0), anItem('parent', 0)]);

      expect(list.map((one) => one.kind)).toEqual(['panel', 'parent', 'merge']);
    });

    it('reads a category the Panel was not listed with as none, and one it was listed with in the heading spelling', () => {
      const withHeadings = { ...offered, headings: new Map([[panelIds[0]!, ['Invoices', 'Taxes']]]) };
      const list = readFilingSuggestions(answer([{ ...aPanel(0), category: ' invoices ' }, { ...aPanel(1), category: 'Misc' }]), withHeadings);

      expect(list).toMatchObject({ suggestions: [{ category: 'Invoices' }, { category: null }] });
    });

    it('reads an empty answer as an empty list', () => {
      expect(readFilingSuggestions(answer([]), offered)).toEqual({ suggestions: [] });
    });

    it.each([
      { situation: 'no text at all', raw: undefined },
      { situation: 'prose', raw: 'Put it on the Errands panel.' },
      { situation: 'JSON without the two lists', raw: '{"panel":"Errands"}' },
      { situation: 'v1\'s single list', raw: '{"suggestions":[]}' },
      { situation: 'panels that are not a list', raw: '{"panels":"none","items":[]}' },
    ])('discards $situation, which the job treats as a failed call', ({ raw }) => {
      expect(readFilingSuggestions(raw, offered)).toHaveProperty('discarded');
    });
  });
});

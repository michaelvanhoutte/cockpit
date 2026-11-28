import { describe, expect, it } from 'vitest';
import { readFilingSuggestions } from '../../../src/ai/filing-suggestions.js';

/**
 * L1: reading Claude's answer to "where could this waiting note be filed" is a
 * pure decision over a string, so every way an answer can be unusable is
 * provable here with no model in the room. What the store then drops as
 * undoable is `apps/api/tests/integration/http/filing-suggestions.test.ts`.
 */

const panelIds = Array.from({ length: 6 }, (_, at) => `018f0000-0000-7000-8000-0000000000${String(10 + at)}`);
const itemIds = Array.from({ length: 12 }, (_, at) => `018f0000-0000-7000-8000-0000000001${String(10 + at)}`);
const offered = { panelIds: new Set(panelIds), itemIds: new Set(itemIds) };

const aPanel = (at: number, sureness = 'likely') => ({ kind: 'panel', target: panelIds[at]!, category: '', reason: `panel ${at}`, sureness });
const anItem = (kind: 'parent' | 'merge', at: number, sureness = 'likely') => ({ kind, target: itemIds[at]!, category: '', reason: `${kind} ${at}`, sureness });
const answer = (suggestions: unknown[]) => JSON.stringify({ suggestions });
const read = (suggestions: unknown[]) => {
  const result = readFilingSuggestions(answer(suggestions), offered);
  if (!('suggestions' in result)) throw new Error(result.discarded);
  return result.suggestions;
};

describe('Triage', () => {
  describe('a waiting note carries a ranked list of at most nine ways to file it, at most three of a kind, each saying how sure', () => {
    it('keeps the answer in the order it was ranked, whichever way each files the note', () => {
      const list = read([anItem('parent', 0, 'sure'), aPanel(0, 'likely'), anItem('merge', 1, 'maybe')]);

      expect(list.map((one) => one.kind)).toEqual(['parent', 'panel', 'merge']);
      expect(list.map((one) => one.sureness)).toEqual(['sure', 'likely', 'maybe']);
    });

    it('cuts twelve suggestions, five of them Panels, to nine in order with only the first three Panels', () => {
      const twelve = [aPanel(0), aPanel(1), aPanel(2), aPanel(3), aPanel(4), ...Array.from({ length: 7 }, (_, at) => anItem(at % 2 === 0 ? 'parent' : 'merge', at))];
      const list = read(twelve);

      expect(list).toHaveLength(9);
      expect(list.filter((one) => one.kind === 'panel').map((one) => one.kind === 'panel' && one.panelId)).toEqual(panelIds.slice(0, 3));
      expect(list.filter((one) => one.kind === 'parent')).toHaveLength(3);
      expect(list.filter((one) => one.kind === 'merge')).toHaveLength(3);
    });

    it.each([
      { situation: 'a kind it does not have', bad: { kind: 'file-away', target: panelIds[0], category: '', reason: 'x', sureness: 'sure' } },
      { situation: 'a sureness it does not have', bad: { ...aPanel(1), sureness: 'certain' } },
      { situation: 'a target it was never offered', bad: { ...aPanel(1), target: '018f0000-0000-7000-8000-00000000ffff' } },
      { situation: 'a Panel named as if it were an Item', bad: { kind: 'merge', target: panelIds[1], category: '', reason: 'x', sureness: 'sure' } },
      { situation: 'no reason', bad: { ...aPanel(1), reason: ' ' } },
      { situation: 'something that is not an entry', bad: 'a panel' },
    ])('drops the suggestion with $situation and keeps the rest', ({ bad }) => {
      const list = read([aPanel(0), bad, anItem('parent', 0)]);

      expect(list.map((one) => one.kind)).toEqual(['panel', 'parent']);
    });

    it('keeps the same Item as a parent and as a merge, and the same target of one kind only once', () => {
      const list = read([anItem('parent', 0), anItem('merge', 0), anItem('parent', 0)]);

      expect(list.map((one) => one.kind)).toEqual(['parent', 'merge']);
    });

    it('keeps a category a Panel is given and reads none as none', () => {
      const list = read([{ ...aPanel(0), category: 'Invoices' }, aPanel(1)]);

      expect(list.map((one) => one.kind === 'panel' && one.category)).toEqual(['Invoices', null]);
    });

    it('reads a category the Panel was not listed with as none, and one it was listed with in the heading spelling', () => {
      const withHeadings = { ...offered, headings: new Map([[panelIds[0]!, ['Invoices', 'Taxes']]]) };
      const list = readFilingSuggestions(answer([{ ...aPanel(0), category: ' invoices ' }, { ...aPanel(1), category: 'Misc' }]), withHeadings);

      expect(list).toMatchObject({ suggestions: [{ category: 'Invoices' }, { category: null }] });
    });

    it('reads an empty answer as an empty list, which replaces the one the note had', () => {
      expect(readFilingSuggestions(answer([]), offered)).toEqual({ suggestions: [] });
    });

    it.each([
      { situation: 'no text at all', raw: undefined },
      { situation: 'prose', raw: 'Put it on the Errands panel.' },
      { situation: 'JSON that is not a list of suggestions', raw: '{"panel":"Errands"}' },
      { situation: 'suggestions that are not a list', raw: '{"suggestions":"none"}' },
    ])('discards $situation rather than reading it as nowhere to file, so the previous list stays', ({ raw }) => {
      expect(readFilingSuggestions(raw, offered)).toHaveProperty('discarded');
    });
  });
});

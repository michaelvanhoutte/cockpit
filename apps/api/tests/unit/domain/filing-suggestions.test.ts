import { describe, expect, it } from 'vitest';
import type { FilingSuggestion } from '@cockpit/shared';
import {
  guessFromLookup,
  LOOKUP,
  LOOKUP_REASON,
  lookupRanking,
  mostAlike,
  nearestOpenItems,
  OPEN_ITEMS_READ,
  settleFilings,
  TWIN_REASON,
} from '../../../src/domain/filing-suggestions.js';

/**
 * L1: which open Items a suggestion call reads beside a waiting note is a
 * pure choice over meanings (vectors) and times. That the store reads only
 * those, from a real query, is `filing-suggestions.test.ts` in the integration
 * tier.
 */

const NOTE = [1, 0, 0];
const at = (minute: number) => `2026-10-01T10:${String(minute).padStart(2, '0')}:00.000Z`;
/** An Item whose meaning is `degrees` away from the note's, changed at `minute`. */
const item = (id: string, degrees: number | null, minute = 0) => ({
  id,
  updatedAt: at(minute),
  reading: degrees === null ? null : [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0],
});
const degreesOf = (one: { reading: number[] | null }) => Math.round((Math.acos(one.reading![0]!) * 180) / Math.PI);

describe('Triage', () => {
  describe('a waiting note is compared with the open Items nearest it in meaning, and with the newest where meanings are missing', () => {
    it('sends the forty nearest of three hundred, nearest first', () => {
      const three = Array.from({ length: 300 }, (_, n) => item(`item-${String(n).padStart(3, '0')}`, (n * 7) % 180, n % 60));
      const nearest = nearestOpenItems(NOTE, three);

      expect(OPEN_ITEMS_READ).toBe(40);
      expect(nearest).toHaveLength(40);
      const degrees = nearest.map(degreesOf);
      expect(degrees).toEqual([...degrees].sort((a, b) => a - b));
      // Nothing left out is nearer than the farthest sent.
      const sent = new Set(nearest.map((one) => one.id));
      for (const one of three) if (!sent.has(one.id)) expect(degreesOf(one)).toBeGreaterThanOrEqual(Math.max(...degrees));
    });

    it('sends all of them where there are fewer than forty', () => {
      expect(nearestOpenItems(NOTE, [item('a', 90), item('b', 10), item('c', 45)]).map((one) => one.id)).toEqual(['b', 'c', 'a']);
    });

    it.each([
      { situation: 'the note has no meaning yet', note: null, items: [item('old', 5, 1), item('new', 80, 9), item('mid', 40, 5)] },
      { situation: 'none of the Items has one', note: NOTE, items: [item('old', null, 1), item('new', null, 9), item('mid', null, 5)] },
    ])('sends the most recently changed, newest first, when $situation', ({ note, items }) => {
      expect(nearestOpenItems(note, items).map((one) => one.id)).toEqual(['new', 'mid', 'old']);
    });

    it('ranks an Item with no meaning after every one that has, however new it is', () => {
      const nearest = nearestOpenItems(NOTE, [item('fresh', null, 59), item('far', 170, 0), item('near', 5, 0)]);

      expect(nearest.map((one) => one.id)).toEqual(['near', 'far', 'fresh']);
    });

    it('answers the same for the same Workspace when two are equally near and equally new', () => {
      expect(nearestOpenItems(NOTE, [item('b', 30), item('a', 30)]).map((one) => one.id)).toEqual(['a', 'b']);
    });
  });

  describe('the lookup ranks Panels by where the notes most like this one sit, the nearer and the more recently placed weighing more', () => {
    const NOW = '2026-10-31T10:00:00.000Z';
    const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * 86_400_000).toISOString();
    const reading = (degrees: number) => [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0];
    /** A note `degrees` from the waiting one, sitting on `panels`, each placed `days` ago. */
    const placed = (id: string, degrees: number, panels: string[], days = 0) => ({ id, reading: reading(degrees), sitsOn: panels.map((panelId) => ({ panelId, since: daysAgo(days) })) });
    const rank = (notes: ReturnType<typeof placed>[]) => lookupRanking(mostAlike(NOTE, notes), NOW).map((vote) => vote.panelId);

    it.each([
      { situation: 'three near notes on A, one nearer on B', notes: [placed('a1', 12, ['A']), placed('a2', 12, ['A']), placed('a3', 12, ['A']), placed('b', 5, ['B'])], expected: ['A', 'B'] },
      { situation: 'an equally near note placed today and one placed a month ago, on different Panels', notes: [placed('old', 10, ['Old'], 30), placed('new', 10, ['New'], 0)], expected: ['New', 'Old'] },
      { situation: 'a note on two Panels', notes: [placed('both', 10, ['A', 'B']), placed('c', 30, ['C'])], expected: ['A', 'B', 'C'] },
      { situation: 'no near notes', notes: [], expected: [] },
    ])('$situation: $expected', ({ notes, expected }) => {
      expect(rank(notes)).toEqual(expected);
    });

    it('lets only the twenty most alike vote, and gives each Panel its share of the vote', () => {
      const twenty = Array.from({ length: LOOKUP.nearest }, (_, n) => placed(`near-${n}`, 20, ['Near']));
      const votes = lookupRanking(mostAlike(NOTE, [...twenty, placed('far', 60, ['Far'])]), NOW);

      expect(votes).toEqual([{ panelId: 'Near', share: 1 }]);
    });
  });

  describe('a Panel always comes first, Items only when Claude is Sure, and Sure only where the lookup agrees on a Panel of a name of its own', () => {
    const panel = (panelId: string, sureness: 'sure' | 'likely' | 'maybe' = 'likely'): FilingSuggestion => ({ kind: 'panel', panelId, category: null, reason: `on ${panelId}`, sureness });
    const parent = (itemId: string, sureness: 'sure' | 'likely' | 'maybe'): FilingSuggestion => ({ kind: 'parent', itemId, reason: `in ${itemId}`, sureness });
    const merge = (itemId: string, sureness: 'sure' | 'likely' | 'maybe'): FilingSuggestion => ({ kind: 'merge', itemId, reason: `into ${itemId}`, sureness });
    const lookup = (...panelIds: string[]) => panelIds.map((panelId, at) => ({ panelId, share: at === 0 ? 0.6 : 0.4 / (panelIds.length - 1) }));
    const guess = (panelId: string): FilingSuggestion => ({ kind: 'panel', panelId, category: null, reason: LOOKUP_REASON, sureness: 'maybe' });
    const shape = (list: FilingSuggestion[]) => list.map((one) => `${one.kind}:${one.kind === 'panel' ? one.panelId : one.itemId}:${one.sureness}`);
    /** The Workspace's Panels: two share the name Tasks, on different Dashboards. */
    const PANELS = [...['A', 'B', 'C', 'D'].map((id) => ({ id, name: `Panel ${id}` })), { id: 'T1', name: 'Tasks' }, { id: 'T2', name: ' tasks' }];

    it.each([
      { situation: 'Claude puts a Child of first, Sure, a Panel second', answer: [parent('X', 'sure'), panel('A')], votes: lookup('A', 'B'), expected: ['panel:A:likely', 'parent:X:sure', 'panel:B:maybe'] },
      { situation: 'Claude puts a Merge into first, Likely', answer: [merge('X', 'likely'), panel('A'), panel('B')], votes: lookup('A', 'B'), expected: ['panel:A:likely', 'panel:B:likely'] },
      { situation: 'Claude names no Panel', answer: [parent('X', 'likely')], votes: lookup('C', 'D'), expected: ['panel:C:maybe', 'panel:D:maybe'] },
      { situation: 'Claude names no Panel, only a Sure Child of, and the lookup has none', answer: [parent('X', 'sure')], votes: [], expected: [] },
      { situation: 'more than three ways', answer: [panel('A'), parent('X', 'sure'), merge('Y', 'sure'), panel('B')], votes: lookup('A'), expected: ['panel:A:likely', 'parent:X:sure', 'merge:Y:sure'] },
      { situation: 'Claude names fewer than three Panels', answer: [panel('A')], votes: lookup('A', 'B', 'C', 'D'), expected: ['panel:A:likely', 'panel:B:maybe', 'panel:C:maybe'] },
      { situation: "Claude leaves out the lookup's first", answer: [panel('A'), panel('B'), panel('C')], votes: lookup('D', 'A'), expected: ['panel:A:likely', 'panel:D:maybe', 'panel:B:likely'] },
      { situation: 'the first Panel shares its name with another', answer: [panel('T1'), panel('B'), panel('C')], votes: lookup('B'), expected: ['panel:T1:likely', 'panel:T2:maybe', 'panel:B:likely'] },
    ])('$situation: $expected', ({ answer, votes, expected }) => {
      expect(shape(settleFilings(answer, votes, PANELS))).toEqual(expected);
    });

    it('fills the other ways with the lookup as Guesses, saying why, and names the other Panel of the first one’s name as that', () => {
      expect(settleFilings([panel('A')], lookup('A', 'B'), PANELS)[1]).toEqual(guess('B'));
      expect(settleFilings([panel('T2')], [], PANELS)[1]).toEqual({ kind: 'panel', panelId: 'T1', category: null, reason: TWIN_REASON, sureness: 'maybe' });
    });

    it.each([
      { situation: "Claude Sure, the lookup's first the same Panel", answer: [panel('A', 'sure')], votes: lookup('A', 'B'), expected: 'sure' },
      { situation: "Claude Sure, the lookup's first another Panel", answer: [panel('A', 'sure')], votes: lookup('B', 'A'), expected: 'likely' },
      { situation: 'Claude Likely, the lookup agrees', answer: [panel('A', 'likely')], votes: lookup('A', 'B'), expected: 'likely' },
      { situation: 'no lookup ranking', answer: [panel('A', 'sure')], votes: [], expected: 'likely' },
      { situation: 'Claude Sure and the lookup agrees, but Claude is also sure of a Child of', answer: [panel('A', 'sure'), parent('X', 'sure')], votes: lookup('A', 'B'), expected: 'likely' },
      { situation: 'Claude Sure and the lookup agrees, on a Panel whose name another shares', answer: [panel('T1', 'sure')], votes: lookup('T1', 'B'), expected: 'likely' },
    ])('$situation: the first Panel is $expected', ({ answer, votes, expected }) => {
      expect(settleFilings(answer, votes, PANELS)[0]?.sureness).toBe(expected);
    });

    it('stores the lookup ranking as Guesses where Claude could not answer, and nothing where there is none', () => {
      expect(guessFromLookup(lookup('A', 'B', 'C', 'D'))).toEqual([guess('A'), guess('B'), guess('C')]);
      expect(guessFromLookup([])).toEqual([]);
    });
  });
});

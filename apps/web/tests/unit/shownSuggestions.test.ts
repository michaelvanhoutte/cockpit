import { describe, expect, it } from 'vitest';
import type { ChildRow, FilingSuggestion, Item, Panel } from '@cockpit/shared';
import { shownSuggestions, suggestionGroupKey, suggestionWorld, topPanelSuggestion, topSuggestion } from '../../src/shownSuggestions';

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

/** The Items and Panels a suggestion can name, as the held copy has them: only what the reading looks at. */
const anItem = (id: string, more: Record<string, unknown> = {}) =>
  ({ id, workspaceDecided: true, completedAt: null, deletedAt: null, source: 'internal', ...more }) as unknown as Item;
const aPanel = (id: string, more: Record<string, unknown> = {}) =>
  ({ id, dashboardId: 'd', kind: 'items', neverPropose: false, ...more }) as unknown as Panel;
const worldOf = (snapshot: { items?: Item[]; panels?: Panel[]; children?: ChildRow[] }) =>
  suggestionWorld({ items: snapshot.items ?? [], panels: snapshot.panels ?? [], dashboards: [{ id: 'd' }], children: snapshot.children ?? [] });
const NOTE = anItem('note');

describe('Triage', () => {
  describe('the chip names the top suggestion still possible', () => {
    const world = worldOf({ items: [anItem('company'), anItem('done', { completedAt: '2026-01-01T00:00:00Z' })], panels: [aPanel('falcon')] });
    const top = (stored: FilingSuggestion[] | null, at = world) => {
      const found = topSuggestion({ ...NOTE, filingSuggestions: stored } as Item, { ...at, note: NOTE });
      return found && `${found.kind}:${found.kind === 'panel' ? found.panelId : found.itemId}`;
    };

    it.each<{ situation: string; stored: FilingSuggestion[] | null; top: string | undefined }>([
      { situation: 'a sub-task first', stored: [parent('company', 'sure'), panel('falcon', 'likely')], top: 'parent:company' },
      { situation: 'extra info first', stored: [merge('company', 'likely')], top: 'merge:company' },
      { situation: 'its Item finished since, the next one', stored: [parent('done', 'sure'), panel('falcon', 'likely')], top: 'panel:falcon' },
      { situation: 'its Item gone, the next one', stored: [merge('gone', 'sure'), merge('company', 'maybe')], top: 'merge:company' },
      { situation: 'a Panel that was deleted, the next one', stored: [panel('gone', 'sure'), parent('company', 'maybe')], top: 'parent:company' },
      { situation: 'an empty list, none', stored: [], top: undefined },
      { situation: 'a list never worked out, none', stored: null, top: undefined },
    ])('$situation', ({ stored, top: expected }) => {
      expect(top(stored)).toBe(expected);
    });

    it('leaves out a Panel flagged Never propose, as the chip has always done', () => {
      const flagged = worldOf({ panels: [aPanel('falcon', { neverPropose: true }), aPanel('anna')] });

      expect(top([panel('falcon', 'sure'), panel('anna', 'likely')], flagged)).toBe('panel:anna');
    });

    it('leaves out a Panel whose Dashboard is not there, and a Panel that does not hold tasks', () => {
      const odd = worldOf({ panels: [aPanel('lost', { dashboardId: 'elsewhere' }), aPanel('filter', { kind: 'filter' })] });

      expect(top([panel('lost', 'sure'), panel('filter', 'sure')], odd)).toBeUndefined();
    });

    it('leaves out an Item that belongs to no Workspace, which holds nothing', () => {
      const undecided = worldOf({ items: [anItem('company', { workspaceDecided: false })] });

      expect(top([parent('company', 'sure')], undecided)).toBeUndefined();
    });

    it('leaves out a sub-task of what is inside the note itself, and the note itself', () => {
      const inside = worldOf({ items: [anItem('child'), NOTE], children: [{ parentId: 'note', childId: 'child' }] as ChildRow[] });

      expect(top([parent('child', 'sure'), parent('note', 'sure'), merge('child', 'likely')], inside)).toBe('merge:child');
    });

    it('leaves out extra info for an Item that finishes from a source, or from a note that does', () => {
      const sourced = worldOf({ items: [anItem('mail', { source: 'gmail' }), anItem('company')] });
      const fromASource = { ...NOTE, source: 'gmail' } as Item;

      expect(top([merge('mail', 'sure'), merge('company', 'likely')], sourced)).toBe('merge:company');
      expect(topSuggestion({ ...fromASource, filingSuggestions: [merge('company', 'sure'), parent('company', 'likely')] } as Item, { ...sourced, note: fromASource })).toEqual(
        parent('company', 'likely'),
      );
    });
  });

  describe('rows are grouped by what their top suggestion names', () => {
    it.each<{ situation: string; one: FilingSuggestion; other: FilingSuggestion; same: boolean }>([
      { situation: 'the same Item as extra info, twice', one: merge('company', 'sure'), other: merge('company', 'maybe'), same: true },
      { situation: 'the same Item as a sub-task and as extra info', one: parent('company', 'sure'), other: merge('company', 'sure'), same: false },
      { situation: 'two Items', one: merge('company', 'sure'), other: merge('other', 'sure'), same: false },
      { situation: 'a Panel and an Item with one id', one: panel('x', 'sure'), other: parent('x', 'sure'), same: false },
    ])('$situation', ({ one, other, same }) => {
      expect(suggestionGroupKey(one) === suggestionGroupKey(other)).toBe(same);
    });
  });

  describe('Move to… marks the top Panel suggestion', () => {
    it('reads past a sub-task first to the Panel second', () => {
      const world = worldOf({ items: [anItem('company')], panels: [aPanel('falcon')] });

      expect(topPanelSuggestion({ ...NOTE, filingSuggestions: [parent('company', 'sure'), panel('falcon', 'likely')] } as Item, world)).toBe('falcon');
    });

    it.each<{ situation: string; stored: FilingSuggestion[] | null }>([
      { situation: 'no Panel in the list', stored: [parent('company', 'sure')] },
      { situation: 'a Panel gone', stored: [panel('gone', 'sure')] },
      { situation: 'no list', stored: null },
    ])('marks none for $situation', ({ stored }) => {
      const world = worldOf({ items: [anItem('company')], panels: [aPanel('falcon')] });

      expect(topPanelSuggestion({ ...NOTE, filingSuggestions: stored } as Item, world)).toBeUndefined();
    });
  });
});

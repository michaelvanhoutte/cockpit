import { describe, expect, it } from 'vitest';
import type { ChildRow, Item } from '@cockpit/shared';
import { dropEntries, dropMenuFor } from '../../src/rowDropMenu';

/**
 * F1: which of Child of and Merge into a drop on an Item may take ("Drag to nest: dropping a row on an Item always
 * makes it a child, with no way to merge it instead", issue 2113), decided from the held copy and pure. That the menu
 * is drawn at the drop and sends only once one is picked is components/ItemList.test.tsx's and StageBoard.test.tsx's.
 */

const item = (id: string, over: Partial<Item> = {}): Item => ({ id, source: 'internal', workspaceDecided: true, completedAt: null, title: id, ...over }) as Item;
const BART = item('bart');
const LISA = item('lisa');
const MAGGIE = item('maggie');
const HOMER = item('homer');
const mail = (id: string) => item(id, { source: 'gmail' } as Partial<Item>);
const rows = (...pairs: [string, string][]): ChildRow[] => pairs.map(([parentId, childId], position) => ({ parentId, childId, position }));

describe('Panels', () => {
  describe('the drop menu offers only what this drop may take, by the rules Move to… has', () => {
    it.each([
      { situation: 'an open Item onto another, neither from a source', carried: [BART], target: LISA, held: [], offers: ['inside', 'merge'] },
      { situation: 'an Item onto its own parent', carried: [BART], target: LISA, held: rows(['lisa', 'bart']), offers: ['merge'] },
      { situation: 'an Item onto one it holds', carried: [LISA], target: BART, held: rows(['lisa', 'bart']), offers: ['merge'] },
      { situation: 'an Item onto one it holds, at any depth', carried: [LISA], target: HOMER, held: rows(['lisa', 'bart'], ['bart', 'homer']), offers: ['merge'] },
      { situation: 'an Item onto an Item from a source', carried: [BART], target: mail('lisa'), held: [], offers: ['inside'] },
      { situation: 'an Item from a source onto an Item', carried: [mail('bart')], target: LISA, held: [], offers: ['inside'] },
      { situation: 'a selection holding one Item from a source', carried: [BART, mail('maggie')], target: LISA, held: [], offers: ['inside'] },
      { situation: 'an Item onto a note waiting in every Inbox', carried: [BART], target: item('lisa', { workspaceDecided: false } as Partial<Item>), held: [], offers: [] },
      { situation: 'a carried note waiting in every Inbox onto an Item', carried: [item('bart', { workspaceDecided: false } as Partial<Item>)], target: LISA, held: [], offers: ['inside', 'merge'] },
      { situation: 'a selection where one is already inside the target', carried: [BART, MAGGIE], target: LISA, held: rows(['lisa', 'bart']), offers: ['merge'] },
      { situation: 'a selection where one holds the target', carried: [BART, LISA], target: HOMER, held: rows(['lisa', 'homer']), offers: ['merge'] },
      { situation: 'an Item onto itself', carried: [BART], target: BART, held: [], offers: [] },
    ])('offers $offers for $situation', ({ carried, target, held, offers }) => {
      expect(dropEntries({ carried, target, rows: held })).toEqual(offers);
    });
  });

  describe('what the held copy says of a drop right now', () => {
    const data = (items: Item[], children: ChildRow[] = []) => ({ items, children, filings: [], panels: [], stageLists: [] });

    it('names the Items still open that are carried, leaving out one finished since', () => {
      const finished = item('maggie', { completedAt: '2026-08-31T09:30:00.000Z' } as Partial<Item>);

      const menu = dropMenuFor(data([BART, finished, LISA]), { carried: ['bart', 'maggie'], target: 'lisa' });

      expect(menu?.carried.map((one) => one.id)).toEqual(['bart']);
      expect(menu?.entries).toEqual(['inside', 'merge']);
    });

    it.each([
      { situation: 'the Item let go on is gone from the copy', items: [BART], carried: ['bart'], target: 'lisa' },
      { situation: 'the Item let go on is finished', items: [BART, item('lisa', { completedAt: '2026-08-31T09:30:00.000Z' } as Partial<Item>)], carried: ['bart'], target: 'lisa' },
      { situation: 'every Item carried is finished', items: [item('bart', { completedAt: '2026-08-31T09:30:00.000Z' } as Partial<Item>), LISA], carried: ['bart'], target: 'lisa' },
      { situation: 'every Item carried is gone from the copy', items: [LISA], carried: ['bart'], target: 'lisa' },
    ])('is no menu where $situation', ({ items, carried, target }) => {
      expect(dropMenuFor(data(items), { carried, target })).toBeNull();
    });

    it('is no menu before the copy has been read', () => {
      expect(dropMenuFor(undefined, { carried: ['bart'], target: 'lisa' })).toBeNull();
    });

    it('says no stage line for Items with no stage', () => {
      expect(dropMenuFor(data([BART, LISA]), { carried: ['bart'], target: 'lisa' })?.stageLine).toBeNull();
    });
  });
});

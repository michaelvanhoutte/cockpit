import { describe, expect, it } from 'vitest';
import type { Item } from '@cockpit/shared';
import { captureItem } from '../../../src/domain/items.js';
import { applySetDueDate } from '../../../src/domain/items.js';
import { applySetRepeat, dayOn, followingId, isClosed, nextItemAfter } from '../../../src/domain/repeat.js';

/**
 * L1: what an Item's own schedule comes to ("Recurring items: there is no way to
 * make an Item repeat from the Item itself", issue 2234): the day it counts from,
 * the Item that follows it and which day "today" is. Pure: the instants and zones
 * are given; nothing reads the clock. That the next Item is written with the
 * finish, once, is the store's: apps/api/tests/integration/http/item-repeats.test.ts.
 */

const request = { commandId: '018f0000-0000-7000-8000-000000000001', workspaceId: 'ws-work' };

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    ...captureItem(
      { ...request, issuedAt: '2026-12-01T09:00:00.000Z', itemId: '018f0000-0000-7000-8000-000000000002', message: 'Pay the rent' },
      'tenant-default',
    ),
    ...overrides,
  };
}

const repeats = (item: Item, frequency: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly', at: string, timeZone = 'UTC') =>
  applySetRepeat(item, { ...request, issuedAt: at, itemId: item.id, repeat: { frequency, timeZone } }, dayOn(at, timeZone))!;

describe('Item editing', () => {
  describe('an Item’s schedule counts from its due date, or the day it was made to repeat', () => {
    it.each([
      { situation: 'with a due date', due: '2026-12-24', at: '2026-12-21T10:00:00.000Z', zone: 'UTC', from: '2026-12-24' },
      { situation: 'with no due date', due: null, at: '2026-12-21T10:00:00.000Z', zone: 'UTC', from: '2026-12-21' },
      { situation: 'with no due date, late in the evening in Brussels', due: null, at: '2026-12-21T23:30:00.000Z', zone: 'Europe/Brussels', from: '2026-12-22' },
    ])('$situation', ({ due, at, zone, from }) => {
      const set = repeats(anItem({ dueDate: due }), 'weekly', at, zone);

      expect(set).toMatchObject({ repeatFrequency: 'weekly', repeatAnchorOn: from, repeatTimeZone: zone });
    });

    it('changing how often keeps the day it counts from, even once the due date has moved on', () => {
      const first = repeats(anItem({ dueDate: '2026-12-24' }), 'weekly', '2026-12-21T10:00:00.000Z');
      const moved = { ...first, dueDate: '2027-01-05' };

      expect(repeats(moved, 'monthly', '2026-12-21T10:01:00.000Z')).toMatchObject({ repeatFrequency: 'monthly', repeatAnchorOn: '2026-12-24' });
    });

    it('stopping clears the three, and a change older than the Item is ignored', () => {
      const first = repeats(anItem({ dueDate: '2026-12-24' }), 'weekly', '2026-12-21T10:00:00.000Z');

      const stopped = applySetRepeat(first, { ...request, issuedAt: '2026-12-21T10:01:00.000Z', itemId: first.id, repeat: null }, '2026-12-21');
      expect(stopped).toMatchObject({ repeatFrequency: null, repeatAnchorOn: null, repeatTimeZone: null });
      expect(applySetRepeat(first, { ...request, issuedAt: '2026-12-20T10:00:00.000Z', itemId: first.id, repeat: null }, '2026-12-20')).toBeNull();
    });

    it('moving the due date moves the day it counts from, and clearing it leaves it', () => {
      const first = repeats(anItem({ dueDate: '2026-12-24' }), 'weekly', '2026-12-21T10:00:00.000Z');

      const moved = applySetDueDate(first, { ...request, issuedAt: '2026-12-21T10:01:00.000Z', itemId: first.id, dueDate: '2026-12-30' })!;
      expect(moved.repeatAnchorOn).toBe('2026-12-30');
      const cleared = applySetDueDate(moved, { ...request, issuedAt: '2026-12-21T10:02:00.000Z', itemId: first.id, dueDate: null })!;
      expect(cleared.repeatAnchorOn).toBe('2026-12-30');
    });

    it('an Item that does not repeat takes no schedule from a due date', () => {
      const plain = anItem({ dueDate: '2026-12-24' });

      expect(applySetDueDate(plain, { ...request, issuedAt: '2026-12-21T10:01:00.000Z', itemId: plain.id, dueDate: '2026-12-30' })!.repeatAnchorOn).toBeUndefined();
    });
  });

  describe('the Item that follows is a copy of what the person wrote, due one period on and never before today', () => {
    const finished = (overrides: Partial<Item> = {}) =>
      anItem({
        nextAction: 'Transfer it',
        description: 'The flat on Main Street',
        priority: 'high',
        category: 'Home',
        colour: 'green',
        dueDate: '2026-12-21',
        startedAt: '2026-12-20T09:00:00.000Z',
        waitingSince: '2026-12-20T09:00:00.000Z',
        stageId: 'a-stage',
        completedAt: '2026-12-21T10:00:00.000Z',
        thumbnailAttachmentId: '018f0000-0000-7000-8000-0000000000aa',
        repeatFrequency: 'weekly',
        repeatAnchorOn: '2026-12-21',
        repeatTimeZone: 'UTC',
        ...overrides,
      });

    it('carries the words, priority, category and colour, and not the status, stage, wait or files', () => {
      const next = nextItemAfter(finished(), { at: '2026-12-21T10:00:00.000Z' })!;

      expect(next).toMatchObject({
        title: 'Pay the rent',
        nextAction: 'Transfer it',
        description: 'The flat on Main Street',
        priority: 'high',
        category: 'Home',
        colour: 'green',
        dueDate: '2026-12-28',
        repeatFrequency: 'weekly',
        repeatAnchorOn: '2026-12-21',
        repeatTimeZone: 'UTC',
        startedAt: null,
        waitingSince: null,
        stageId: null,
        completedAt: null,
        deletedAt: null,
        thumbnailAttachmentId: null,
      });
      expect(next.id).not.toBe(finished().id);
    });

    it.each([
      { situation: 'late on the 22nd in UTC, still the 22nd in Lisbon', zone: 'Europe/Lisbon', at: '2026-12-22T23:30:00.000Z', due: '2026-12-22' },
      { situation: 'late on the 22nd in UTC, already the 23rd in Brussels', zone: 'Europe/Brussels', at: '2026-12-22T23:30:00.000Z', due: '2026-12-23' },
    ])('judges today on the schedule’s own calendar: $situation', ({ zone, at, due }) => {
      const next = nextItemAfter(finished({ dueDate: '2026-12-21', repeatFrequency: 'daily', repeatAnchorOn: '2026-12-21', repeatTimeZone: zone }), { at })!;

      expect(next.dueDate).toBe(due);
    });

    it('makes nothing for an Item that does not repeat', () => {
      expect(nextItemAfter(finished({ repeatFrequency: null, repeatAnchorOn: null }), { at: '2026-12-21T10:00:00.000Z' })).toBeNull();
    });
  });

  describe('the Item that follows is named by the Item it follows, so it is only ever one', () => {
    it('is the same id every time, and a different one for every Item and for every step along', () => {
      const first = '018f0000-0000-7000-8000-000000000002';
      const second = followingId(first);
      const third = followingId(second);

      expect(followingId(first)).toBe(second);
      expect(new Set([first, second, third, followingId('018f0000-0000-7000-8000-000000000003')]).size).toBe(4);
    });

    it('is a uuid', () => {
      expect(followingId('018f0000-0000-7000-8000-000000000002')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });

    it('does not repeat itself over a long run of Items', () => {
      const seen = new Set<string>();
      let id = '018f0000-0000-7000-8000-000000000002';
      for (let step = 0; step < 5000; step++) {
        id = followingId(id);
        seen.add(id);
      }
      expect(seen.size).toBe(5000);
    });
  });

  describe('an Item is closed when it is finished or dismissed', () => {
    it.each([
      { situation: 'open', item: { completedAt: null, deletedAt: null }, closed: false },
      { situation: 'finished', item: { completedAt: '2026-12-21T10:00:00.000Z', deletedAt: null }, closed: true },
      { situation: 'dismissed', item: { completedAt: null, deletedAt: '2026-12-21T10:00:00.000Z' }, closed: true },
    ])('$situation', ({ item, closed }) => {
      expect(isClosed(item)).toBe(closed);
    });
  });
});

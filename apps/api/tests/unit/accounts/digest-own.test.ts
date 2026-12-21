import { describe, expect, it } from 'vitest';
import { itemsAMoveNames } from '../../../src/accounts/digest-own.js';

/**
 * Unit level: which Items a change names, for the ones that can take a story out of the digest's hold, so each is read for what it means
 * once it is moved ("Reading digest: unread stories pile up and disturb filing suggestions…", issue 2448). What the store then does with
 * them is proved with the real store, in tests/integration/digest.
 */

const story = '018f0000-0000-7000-8000-000000000001';
const other = '018f0000-0000-7000-8000-000000000002';

describe('Reading digest', () => {
  describe('A story is read for what it means once any way of moving it has moved it', () => {
    it.each([
      { situation: 'filed on another Panel', name: 'move_item_to_panel', payload: { itemId: story, panelId: 'p' }, named: [story] },
      { situation: 'also put on another Panel', name: 'add_item_to_panel', payload: { itemId: story, panelId: 'p' }, named: [story] },
      { situation: 'taken off its Panel', name: 'remove_item_from_panel', payload: { itemId: story, panelId: 'p' }, named: [story] },
      { situation: 'dropped onto a row to go inside it', name: 'put_inside', payload: { parentId: other, childIds: [story] }, named: [story] },
      { situation: 'put inside an Item with others', name: 'add_children', payload: { parentId: other, childIds: [story, 'x'] }, named: [story, 'x'] },
      { situation: 'placed on a whiteboard', name: 'place_card', payload: { itemId: story, panelId: 'p' }, named: [story] },
      { situation: 'combined under a new Item', name: 'combine_under_new_parent', payload: { parentId: other, childIds: [story, 'x'] }, named: [story, 'x'] },
    ])('names the Items of a story $situation', ({ name, payload, named }) => {
      expect(itemsAMoveNames(name, payload)).toEqual(named);
    });

    it('names nothing for a change that moves no Item', () => {
      expect(itemsAMoveNames('set_title', { itemId: story, title: 'New' })).toEqual([]);
    });
  });
});

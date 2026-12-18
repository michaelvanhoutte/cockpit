import { describe, expect, it } from 'vitest';
import { asksFirst, fieldsAsked, fieldsChanged, textsReplaced, type AskedChange, type ItemFacts } from '../../../src/domain/assistant-changes.js';

/**
 * L0: which of the assistant's changes ask first ("Assistant: it can talk about
 * your Items but not change them: let it add, change and delete them, asking
 * first before a delete or more than five", issue 2409), and what the chat
 * lists of one. That a card holds them and Yes makes them is
 * tests/integration/http/assistant-changes.test.ts.
 */

const change = (itemId: string): AskedChange => ({ kind: 'change', itemId, removesFiles: false });
const add: AskedChange = { kind: 'add' };
const changes = (count: number) => Array.from({ length: count }, (_, at) => change(`i${at + 1}`));

/** Asks one change at a time, as a reply that changes Items one by one does, and says which asked first. */
function oneByOne(asked: readonly AskedChange[]): boolean[] {
  const touched = new Set<string>();
  return asked.map((one) => {
    const asks = asksFirst([one], touched);
    if (!asks && one.kind !== 'add' && one.kind !== 'delete' && one.kind !== 'layout') touched.add(one.itemId);
    if (!asks && one.kind === 'add') touched.add(`added-${touched.size}`);
    return asks;
  });
}

describe('Assistant', () => {
  describe('a change asks first exactly when it deletes, removes a file, or is past the fifth Item', () => {
    it.each([
      { situation: "one Item's due date", asked: [change('i1')], asks: false },
      { situation: '5 Items at once', asked: changes(5), asks: false },
      { situation: '6 Items at once', asked: changes(6), asks: true },
      { situation: 'the same Item changed 6 times', asked: Array.from({ length: 6 }, () => change('i1')), asks: false },
      { situation: '4 Items changed and 2 added at once', asked: [...changes(4), add, add], asks: true },
      { situation: 'one Item deleted', asked: [{ kind: 'delete', itemId: 'i1' } as const], asks: true },
      { situation: 'a file removed', asked: [{ kind: 'change', itemId: 'i1', removesFiles: true } as const], asks: true },
      { situation: 'one Item put back', asked: [{ kind: 'restore', itemId: 'i1' } as const], asks: false },
      { situation: 'a list of changes to the layout, alone', asked: [{ kind: 'layout', early: false } as const], asks: true },
      { situation: 'a list of changes to the layout with one Item changed', asked: [{ kind: 'layout', early: false } as const, change('i1')], asks: true },
    ])('$situation: asks first: $asks', ({ asked, asks }) => {
      expect(asksFirst(asked, new Set())).toBe(asks);
    });

    it('5 Items one by one, then another: 5 made, and a card for the sixth', () => {
      expect(oneByOne(changes(6))).toEqual([false, false, false, false, false, true]);
    });

    it('4 Items changed one by one and then 2 added: a card from the sixth', () => {
      expect(oneByOne([...changes(4), add, add])).toEqual([false, false, false, false, false, true]);
    });

    it('an Item changed earlier in the reply is not counted again', () => {
      expect(asksFirst([change('i1')], new Set(['i1', 'i2', 'i3', 'i4', 'i5']))).toBe(false);
    });

    it('the next reply counts from zero', () => {
      const lastReply = new Set(['i1', 'i2', 'i3', 'i4', 'i5']);
      expect(asksFirst([change('i6')], lastReply)).toBe(true);
      expect(asksFirst([change('i6')], new Set())).toBe(false);
    });
  });

  describe('the chat lists each field a change moved, old and new', () => {
    const before: ItemFacts = {
      workspaceId: 'w1',
      title: 'Pay rent',
      dueDate: '2026-12-17',
      status: 'To do',
      priority: null,
      places: ['Home ▸ Bills'],
      nextAction: null,
      description: 'Transfer to the landlord',
      category: null,
      colour: null,
      waiting: false,
      files: ['lease.pdf'],
      dismissed: false,
    };

    it('a due date, status, priority, title, Panel and description each with what it was', () => {
      const after: ItemFacts = {
        ...before,
        title: 'Pay the rent',
        dueDate: '2026-12-19',
        status: 'Done',
        priority: 'high',
        places: ['Home ▸ Paid'],
        description: `Transfer to the landlord before the 20th. ${'More words. '.repeat(20)}`,
      };
      const fields = fieldsChanged(before, after);
      expect(fields.map((field) => field.field)).toEqual(['title', 'dueDate', 'status', 'priority', 'panels', 'description']);
      expect(fields.slice(0, 5)).toEqual([
        { field: 'title', from: 'Pay rent', to: 'Pay the rent' },
        { field: 'dueDate', from: '2026-12-17', to: '2026-12-19' },
        { field: 'status', from: 'To do', to: 'Done' },
        { field: 'priority', from: null, to: 'high' },
        { field: 'panels', from: 'Home ▸ Bills', to: 'Home ▸ Paid' },
      ]);
      expect(fields[5]!.to!.length).toBeLessThanOrEqual(80);
    });

    it('nothing where nothing moved', () => {
      expect(fieldsChanged(before, { ...before })).toEqual([]);
    });

    it('on a card, what was asked, before it is made', () => {
      expect(fieldsAsked(before, { dueDate: '2026-12-19', files: { remove: ['LEASE.pdf'], add: [] } })).toEqual([
        { field: 'dueDate', from: '2026-12-17', to: '2026-12-19' },
        { field: 'files', from: 'lease.pdf', to: null },
      ]);
    });

    it('on a card, a category, a colour, a wait and a file added too', () => {
      expect(fieldsAsked(before, { category: 'Home', colour: 'red', wait: 3, files: { remove: [], add: [{ name: 'receipt.png' }] } })).toEqual([
        { field: 'category', from: null, to: 'Home' },
        { field: 'colour', from: null, to: 'red' },
        { field: 'waiting', from: null, to: '3 days' },
        { field: 'files', from: 'lease.pdf', to: 'lease.pdf, receipt.png' },
      ]);
      expect(fieldsAsked({ ...before, waiting: true }, { stopWaiting: true })).toEqual([{ field: 'waiting', from: 'yes', to: null }]);
    });

    it('a description replaced or cleared is told to Claude whole, though the chat shows its start, so it can be put back', () => {
      const long = `Transfer to the landlord. ${'Account and reference details. '.repeat(10)}End.`;
      const told = textsReplaced({ ...before, description: long, nextAction: 'Call the bank' }, { ...before, description: null, nextAction: 'Call the bank' });
      expect(told).toBe(`The description it had before, whole, to put back if asked:\n${long}`);
      expect(textsReplaced(before, { ...before, nextAction: 'Ring' })).toBe('');
      expect(textsReplaced({ ...before, nextAction: 'Call the bank' }, { ...before, nextAction: 'Ring' })).toContain('next action it had before, whole, to put back if asked:\nCall the bank');
    });

    it('a description longer than 3,000 characters is told by its start, and says the rest is not kept', () => {
      const mail = 'x'.repeat(5_000);
      expect(textsReplaced({ ...before, description: mail }, { ...before, description: null })).toBe(
        `The description it had before, its first 3,000 characters of 5,000, to put back if asked; the rest is not kept:\n${'x'.repeat(3_000)}`,
      );
    });

    it('on a card, a Panel taken off by its name alone leaves a Panel whose name only ends the same', () => {
      const filed = { ...before, places: ['Home ▸ Homework', 'Office ▸ Work'] };
      expect(fieldsAsked(filed, { panels: { add: [], remove: ['work'] } })).toEqual([{ field: 'panels', from: 'Home ▸ Homework, Office ▸ Work', to: 'Home ▸ Homework' }]);
    });
  });
});

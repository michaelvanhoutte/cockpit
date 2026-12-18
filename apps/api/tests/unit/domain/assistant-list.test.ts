import { describe, expect, it } from 'vitest';
import type { AssistantKeptItem, AssistantProposal } from '@cockpit/shared/assistant';
import { addedOpening, listResult, readKept, type ListedItem } from '../../../src/domain/assistant-list.js';

/**
 * L0: what Add is allowed to take from the person's side of a list of new Items
 * ("Assistant: turning a page of pasted notes into Items means adding them one by
 * one: propose a list you edit before any is added", issue 2410), and what Claude
 * is told of how it went. That Add then adds exactly these, once each, is
 * tests/integration/http/assistant-list.test.ts.
 */

const proposal: AssistantProposal = { description: null, nextAction: null, priority: null, dueDate: null, workspaceId: 'w1', panelId: null };
const listed = (id: string, title: string): ListedItem => ({ id, title, proposal });
const kept = (id: string, over: Partial<AssistantKeptItem> = {}): AssistantKeptItem => ({ id, title: `Title of ${id}`, description: null, nextAction: null, priority: null, dueDate: null, panelId: null, ...over });

const waiting = [listed('a~1', 'One'), listed('a~2', 'Two'), listed('a~3', 'Three')];
const everyId = new Set(['a~1', 'a~2', 'a~3', 'a~4']);

describe('Assistant', () => {
  describe('Add takes only what the list proposed, as the person left it', () => {
    it('keeps the Items sent in the list\'s own order, with the title and fields as left, and leaves out the rest', () => {
      const read = readKept(waiting, everyId, [kept('a~3', { title: '  Three, edited  ', dueDate: '2026-12-20', priority: 'high', panelId: 'p1' }), kept('a~1')]);

      expect(read).toEqual({
        ok: true,
        kept: [
          { id: 'a~1', title: 'Title of a~1', proposal },
          { id: 'a~3', title: 'Three, edited', proposal: { ...proposal, dueDate: '2026-12-20', priority: 'high', panelId: 'p1' } },
        ],
        left: ['a~2'],
      });
    });

    it('never changes the Workspace the Item was proposed in, whatever is sent', () => {
      const read = readKept(waiting, everyId, [{ ...kept('a~1'), workspaceId: 'w2' } as AssistantKeptItem]);

      expect(read).toMatchObject({ ok: true, kept: [{ proposal: { workspaceId: 'w1' } }] });
    });

    it('skips an Item that is no longer waiting, so Add again cannot add one twice', () => {
      // `a~4` was added by the first Add; only a~1 is still waiting.
      const read = readKept([listed('a~1', 'One')], everyId, [kept('a~1'), kept('a~4')]);

      expect(read).toMatchObject({ ok: true, kept: [{ id: 'a~1' }], left: [] });
    });

    it('treats none sent as none kept', () => {
      expect(readKept(waiting, everyId, [])).toEqual({ ok: true, kept: [], left: ['a~1', 'a~2', 'a~3'] });
    });

    it.each([
      { situation: 'a row the list never held', sent: [kept('a~99')], why: /holds no such Item/ },
      { situation: 'an empty title', sent: [kept('a~1', { title: '' })], why: /needs a title/ },
      { situation: 'a title of blanks', sent: [kept('a~1', { title: '   ' })], why: /needs a title/ },
      { situation: 'a title of two lines', sent: [kept('a~1', { title: 'One\nTwo' })], why: /one line of at most/ },
      { situation: 'a priority there is none of', sent: [kept('a~1', { priority: 'urgent' as never })], why: /priority/ },
      { situation: 'a date that is not one', sent: [kept('a~1', { dueDate: '2026-02-30' })], why: /not a date/ },
      { situation: 'a next action of two lines', sent: [kept('a~1', { nextAction: 'One\nTwo' })], why: /one short line/ },
    ])('$situation refuses the whole Add', ({ sent, why }) => {
      expect(readKept(waiting, everyId, sent)).toEqual({ ok: false, why: expect.stringMatching(why) });
    });
  });

  describe('Claude is told how each Item went, in Cockpit\'s words', () => {
    it('what was added and where, what was left out, and what was not', () => {
      const rows = [
        { status: 'done' as const, shown: { title: 'Pay the rent', why: null, fields: [{ field: 'panels', from: null, to: 'Bills' }] } },
        { status: 'done' as const, shown: { title: 'Call Ada', why: 'Its Panel was deleted, so it went to the Inbox.', fields: [] } },
        { status: 'declined' as const, shown: { title: 'Book the dentist', why: null, fields: [] } },
        { status: 'refused' as const, shown: { title: 'Mail Bo', why: 'Its Workspace was deleted, so it was not added.', fields: [] } },
      ];

      expect(listResult(rows, addedOpening(rows)).split('\n')).toEqual([
        'The user pressed Add on the list: 2 of 4 Items were added, as the user left them.',
        '- "Pay the rent": added to Bills',
        '- "Call Ada": added to the Inbox (Its Panel was deleted, so it went to the Inbox.)',
        '- "Book the dentist": not added: the user left it out',
        '- "Mail Bo": not added (Its Workspace was deleted, so it was not added.)',
      ]);
    });
  });
});

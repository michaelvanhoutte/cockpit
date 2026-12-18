import { describe, expect, it } from 'vitest';
import type { ReadableWorkspace } from '@cockpit/shared';
import { PANEL_GONE, PANEL_NO_LONGER_TAKES_ITEMS, WORKSPACE_GONE, addedWith, readProposal, reviewNewItemsTool } from '../../../src/assistant/new-items.js';

/**
 * L1: how Claude's draft of new Items is read against the account, and the
 * arguments a kept Item is added with ("Assistant: turning a page of pasted
 * notes into Items means adding them one by one: propose a list you edit before
 * any is added", issue 2410). What Add then makes of them is
 * tests/integration/http/assistant-list.test.ts.
 */

const catalogue = [
  {
    workspace: { id: 'home', name: 'Home' },
    dashboards: [
      { id: 'd1', workspaceId: 'home', name: 'Day to day' },
      { id: 'd2', workspaceId: 'home', name: 'Planning' },
    ],
    panels: [
      { id: 'p1', dashboardId: 'd1', name: 'Today', kind: 'items' },
      { id: 'p2', dashboardId: 'd2', name: 'Today', kind: 'items' },
      { id: 'p3', dashboardId: 'd1', name: 'Overdue', kind: 'filter' },
    ],
    layouts: [],
  },
  { workspace: { id: 'work', name: 'Work' }, dashboards: [{ id: 'd3', workspaceId: 'work', name: 'Projects' }], panels: [{ id: 'p4', dashboardId: 'd3', name: 'Launch', kind: 'items' }], layouts: [] },
] as unknown as ReadableWorkspace[];

describe('Assistant', () => {
  describe('Claude\'s draft is read against the account as it is now', () => {
    it('gives each Item a place in the list, in the Workspace named or else the open one, and keeps what the text gave', () => {
      const read = readProposal('toolu_1', { items: [{ title: ' Pay   the rent ', due_date: '2026-12-20', priority: 'High', next_action: 'Open the bank app' }, { title: 'Ship it', workspace: 'work', panel: 'Launch' }] }, catalogue, 'Home');

      expect(read).toMatchObject({
        ok: true,
        items: [
          { toolUseId: 'toolu_1~1', status: 'waiting', shown: { what: 'add', title: 'Pay the rent', proposal: { dueDate: '2026-12-20', priority: 'high', nextAction: 'Open the bank app', workspaceId: 'home', panelId: null } } },
          { toolUseId: 'toolu_1~2', shown: { title: 'Ship it', proposal: { workspaceId: 'work', panelId: 'p4' } } },
        ],
      });
    });

    it('invents nothing: a date or priority not given stays empty', () => {
      const read = readProposal('toolu_1', { items: [{ title: 'Call Ada' }] }, catalogue, 'Home');

      expect(read).toMatchObject({ ok: true, items: [{ shown: { proposal: { dueDate: null, priority: null, description: null, nextAction: null, panelId: null } } }] });
    });

    it('with no Workspace open and none named, the Item waits in every Inbox as a capture with none does', () => {
      expect(readProposal('t', { items: [{ title: 'Call Ada' }] }, catalogue, null)).toMatchObject({ ok: true, items: [{ shown: { proposal: { workspaceId: null } } }] });
    });

    it.each([
      { situation: 'no Items', input: { items: [] }, why: /at least one/ },
      { situation: 'more than a list holds', input: { items: Array.from({ length: 41 }, () => ({ title: 'x' })) }, why: /at most 40/ },
      { situation: 'an Item with no title', input: { items: [{ title: ' ' }] }, why: /Item 1: it needs a title/ },
      { situation: 'a field Items do not have', input: { items: [{ title: 'x', approved: true }] }, why: /approved is not a field/ },
      { situation: 'an argument the tool does not have', input: { items: [{ title: 'x' }], approved: true }, why: /approved is not an argument/ },
      { situation: 'a priority that is none of the three', input: { items: [{ title: 'x', priority: 'urgent' }] }, why: /priority has to be low, normal or high/ },
      { situation: 'a date that is not one', input: { items: [{ title: 'x', due_date: 'tomorrow' }] }, why: /YYYY-MM-DD/ },
      { situation: 'a Workspace there is not', input: { items: [{ title: 'x', workspace: 'Nowhere' }] }, why: /No workspace is called "Nowhere"/ },
      { situation: 'a Panel there is not, naming those there are', input: { items: [{ title: 'x', panel: 'Nowhere' }] }, why: /No Panel is called "Nowhere"/ },
      { situation: 'a Panel that takes no Items', input: { items: [{ title: 'x', panel: 'Overdue' }] }, why: /takes no items/ },
      { situation: 'a Panel whose name is shared, until it says which', input: { items: [{ title: 'x', panel: 'Today' }] }, why: /Several Panels are called "Today"/ },
    ])('$situation is refused whole, with why', ({ input, why }) => {
      expect(readProposal('t', input, catalogue, 'Home')).toEqual({ ok: false, refusal: expect.stringMatching(why) });
    });

    it('a Panel named with its Dashboard is the one', () => {
      expect(readProposal('t', { items: [{ title: 'x', panel: 'Planning ▸ Today' }] }, catalogue, 'Home')).toMatchObject({ ok: true, items: [{ shown: { proposal: { panelId: 'p2' } } }] });
    });

    it('names the Workspaces and the Panels that take Items, and asks for nothing invented', () => {
      const tool = reviewNewItemsTool(catalogue);

      expect(tool.name).toBe('review_new_items');
      expect(tool.description).toMatch(/Home/);
      expect(tool.description).toMatch(/Launch/);
      expect(tool.description).not.toMatch(/Overdue/);
      expect(tool.description).toMatch(/never invent/);
    });
  });

  describe('a kept Item is added with exactly what the person left', () => {
    const proposal = { description: null, nextAction: null, priority: null, dueDate: null, workspaceId: 'home', panelId: null };

    it('a title that is given is given whole, with the Panel by its Dashboard, and the fields set', () => {
      const added = addedWith('mail Ada re: Q3', { ...proposal, dueDate: '2026-12-20', priority: 'high', nextAction: 'Mail her', description: 'About the numbers', panelId: 'p2' }, catalogue);

      expect(added).toEqual({
        ok: true,
        note: null,
        args: { message: 'About the numbers', title: 'mail Ada re: Q3', workspace: 'Home', panels: ['Planning ▸ Today'], next_action: 'Mail her', priority: 'high', due_date: '2026-12-20' },
      });
    });

    it('with no Panel it is the Inbox of its Workspace, and with no description the title is the message', () => {
      expect(addedWith('Call Ada', proposal, catalogue)).toEqual({ ok: true, note: null, args: { message: 'Call Ada', workspace: 'Home' } });
    });

    it('a title capture would change (Markdown in it) is still given, so it is kept as given', () => {
      expect(addedWith('**Call** Ada', proposal, catalogue)).toMatchObject({ ok: true, args: { message: '**Call** Ada', title: '**Call** Ada' } });
    });

    it('with no Workspace at all it names none, so the capture lands as one with none does', () => {
      expect(addedWith('Call Ada', { ...proposal, workspaceId: null }, catalogue)).toEqual({ ok: true, note: null, args: { message: 'Call Ada' } });
    });

    it('a Panel deleted since goes to the Inbox, and says so', () => {
      expect(addedWith('x', { ...proposal, panelId: 'gone' }, catalogue)).toMatchObject({ ok: true, note: PANEL_GONE, args: { workspace: 'Home' } });
      expect(addedWith('x', { ...proposal, panelId: 'gone' }, catalogue)).not.toHaveProperty('args.panels');
    });

    it('a Panel of another Workspace than the Item\'s is not found there, so it goes to the Inbox', () => {
      expect(addedWith('x', { ...proposal, panelId: 'p4' }, catalogue)).toMatchObject({ ok: true, note: PANEL_GONE });
    });

    it('a Panel that no longer takes Items goes to the Inbox, and says so', () => {
      expect(addedWith('x', { ...proposal, panelId: 'p3' }, catalogue)).toMatchObject({ ok: true, note: PANEL_NO_LONGER_TAKES_ITEMS });
    });

    it('a Workspace deleted since is not added to', () => {
      expect(addedWith('x', { ...proposal, workspaceId: 'gone' }, catalogue)).toEqual({ ok: false, refusal: WORKSPACE_GONE });
    });
  });
});

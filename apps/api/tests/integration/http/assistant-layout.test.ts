import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { AssistantChange, AssistantPart, AssistantReply } from '@cockpit/shared/assistant';
import { NOT_MADE } from '../../../src/domain/assistant.js';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inStoreAsItIs,
  seedRegister,
  signInAs,
  startFromEmpty,
  withoutTheGuide,
} from '../seed.js';
import { aWait, answerCard, askedOfClaude, claudeAnswers, conversation, holdingTheStore, putBackTheStore, replyIn, sendMessage, stopped, type Answer } from '../claude-chat.js';
import { connected, mcp } from './connected-apps.support.js';

/**
 * Integration level, through the whole Worker, Claude faked at the network
 * ("Assistant: setting up a Workspace takes a form per Dashboard and Panel:
 * describe it, and make it all from one card", issue 2412): that every change to
 * the layout waits for Yes and is the command the app sends, that a delete is
 * never made, and that a card made against something that has changed says so.
 * How each change is put in words is proved at L0
 * (tests/unit/assistant/layout-words.test.ts).
 */

const ORIGIN = 'http://cockpit.test';

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
  for (const userId of [USER_ID, OTHER_USER_ID]) await signInAs(userId);
});

afterEach(() => {
  putBackTheStore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  env.ANTHROPIC_API_KEY = '';
});

let seq = 0;
const nextId = () => `018f0000-0000-7000-8000-c${String((seq += 1)).padStart(11, '0')}`;

async function send(command: string, body: Record<string, unknown>): Promise<void> {
  const answered = await asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: '2026-01-01T00:00:00.000Z', workspaceId: WORKSPACE_ID, ...body }),
  });
  expect(answered.status, `${command}: ${await answered.clone().text()}`).toBe(200);
}

interface Workspace {
  id: string;
  name: string;
  color: string;
  position: number;
}
interface Snapshot {
  dashboards: { id: string; name: string }[];
  panels: { id: string; name: string; dashboardId: string; kind: string; view?: string | null }[];
}

const workspaces = async (): Promise<Workspace[]> => ((await (await asUser(`${ORIGIN}/v1/workspaces`)).json()) as { workspaces: Workspace[] }).workspaces;
const snapshotOf = async (workspaceId: string): Promise<Snapshot> => (await (await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`)).json()) as Snapshot;
const panelsOn = async (workspaceId: string, dashboard: string): Promise<string[]> => {
  const held = await snapshotOf(workspaceId);
  const there = held.dashboards.find((one) => one.name === dashboard);
  return held.panels.filter((panel) => panel.dashboardId === there?.id).map((panel) => panel.name);
};

/** How many times the app's command was logged in this account. */
const logged = (name: string) => inStoreAsItIs(ACCOUNT_NAME, (sql) => Number(sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands WHERE name = ?', name).one().n));

/** A Panel on the seeded Dashboard, which arrives with none. */
const aPanel = (name = 'Panel 1') => send('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name, kind: 'items' });

const calling = (...calls: { name: string; input: object }[]): Answer => ({ looksUp: calls });
const edit = (tool: 'edit_workspaces' | 'edit_dashboards' | 'edit_panels', changes: object[]) => ({ name: tool, input: { changes } });

const cardOf = (reply: AssistantReply) => reply.parts.find((part) => part.kind === 'card') as Extract<AssistantPart, { kind: 'card' }> | undefined;
const changesIn = (reply: AssistantReply): AssistantChange[] =>
  reply.parts.flatMap((part: AssistantPart) => (part.kind === 'change' ? [{ ...part, kind: undefined } as unknown as AssistantChange] : part.kind === 'card' ? part.changes : []));
const toldToClaude = () => askedOfClaude.flatMap((sent) => sent.messages.flatMap((message) => message.content.filter((block) => block.type === 'tool_result').map((block) => block.content!)));

/** A Workspace of two Dashboards and six Panels, as three lists on one card. */
const SET_UP = [
  edit('edit_workspaces', [{ kind: 'create_workspace', name: 'Rent' }]),
  edit('edit_dashboards', [
    { kind: 'add_dashboard', workspace: 'Rent', name: 'Plan' },
    { kind: 'add_dashboard', workspace: 'Rent', name: 'Costs' },
  ]),
  edit('edit_panels', [
    ...['Ideas', 'Quotes', 'Decide'].map((name) => ({ kind: 'add_panel', dashboard: 'Plan', name })),
    ...['Deposit', 'Monthly', 'Fees'].map((name) => ({ kind: 'add_panel', dashboard: 'Costs', name })),
  ]),
];

describe('Assistant', () => {
  describe('every change to the layout waits for Yes, and none is a delete', () => {
    it('a new Workspace with 2 Dashboards and 6 Panels is one card of 3 lists, and nothing is made before Yes', async () => {
      claudeAnswers(calling(...SET_UP), { says: ['Rent is set up.'] });

      const asked = await replyIn(await sendMessage('Set up a Workspace called Rent with two Dashboards and six Panels'));

      expect(asked.status).toBe('waiting');
      expect(cardOf(asked)).toMatchObject({ answer: 'waiting' });
      // The card says what the new Workspace ends up holding, in the words of the whole card.
      expect(cardOf(asked)!.changes.map((change) => [change.what, change.title, change.lines])).toEqual([
        ['layout', 'Workspaces', ['Make the Workspace “Rent”']],
        ['layout', 'Dashboards', ['In “Rent”, the Dashboards “Dashboard 1”, “Plan” and “Costs”, with a Panel on “Dashboard 1”']],
        ['layout', 'Panels', ['On “Plan”, the Panels “Panel 1”, “Ideas”, “Quotes” and “Decide”', 'On “Costs”, the Panels “Panel 1”, “Deposit”, “Monthly” and “Fees”']],
      ]);
      // Nothing is made until Yes.
      expect(await logged('create_workspace')).toBe(0);
      expect((await workspaces()).map((one) => one.name)).not.toContain('Rent');
    });

    it('Yes on that card makes all of it, keeps its words, and tells Claude with the tools it was first offered', async () => {
      claudeAnswers(calling(...SET_UP), { says: ['Rent is set up.'] });
      const asked = await replyIn(await sendMessage('Set up a Workspace called Rent with two Dashboards and six Panels'));

      const made = await replyIn(await answerCard(asked.id, true));

      expect(cardOf(made)!.changes.map((change) => change.state)).toEqual(['done', 'done', 'done']);
      // Yes keeps the words the card showed.
      expect(cardOf(made)!.changes.map((change) => change.lines)).toEqual(cardOf(asked)!.changes.map((change) => change.lines));
      const rent = (await workspaces()).find((one) => one.name === 'Rent')!;
      const held = await snapshotOf(rent.id);
      expect(held.dashboards.map((one) => one.name).toSorted()).toEqual(['Costs', 'Dashboard 1', 'Plan']);
      expect(await panelsOn(rent.id, 'Plan')).toEqual(['Panel 1', 'Ideas', 'Quotes', 'Decide']);
      expect(await panelsOn(rent.id, 'Costs')).toEqual(['Panel 1', 'Deposit', 'Monthly', 'Fees']);
      expect(toldToClaude().filter((text) => text.includes('The user pressed Yes on the card.'))).toHaveLength(3);
      expect(made.status).toBe('done');
      // The call that says what happened is offered the tools it was first offered: its reasoning is bound to that list, which a new Workspace would change.
      expect(askedOfClaude.length).toBeGreaterThan(1);
      expect(askedOfClaude.at(-1)!.tools).toEqual(askedOfClaude[0]!.tools);
    });

    it('No makes none of it, and Claude is told', async () => {
      claudeAnswers(calling(...SET_UP), { says: ['Fine.'] });
      const asked = await replyIn(await sendMessage('Set up Rent'));

      const declined = await replyIn(await answerCard(asked.id, false));
      await replyIn(await sendMessage('Thanks'));

      expect(cardOf(declined)).toMatchObject({ answer: 'no', changes: [{ state: 'declined' }, { state: 'declined' }, { state: 'declined' }] });
      expect((await workspaces()).map((one) => one.name)).not.toContain('Rent');
      expect(toldToClaude()).toContain(NOT_MADE.no);
    });

    it.each([
      {
        change: 'a rename',
        call: edit('edit_dashboards', [{ kind: 'rename_dashboard', dashboard: 'Dashboard 1', workspace: 'Personal', name: 'Overview' }]),
        line: 'Rename the Dashboard “Dashboard 1” of the Workspace “Personal” to “Overview”',
        made: async () => expect((await snapshotOf('ws-personal')).dashboards.map((one) => one.name)).toContain('Overview'),
      },
      {
        change: 'a colour',
        call: edit('edit_workspaces', [{ kind: 'set_workspace_colour', workspace: 'Personal', colour: 'Teal' }]),
        line: 'Give the Workspace “Personal” the colour Teal',
        made: async () => expect((await workspaces()).find((one) => one.name === 'Personal')!.color).not.toBe('#c06a45'),
      },
      {
        change: 'a move',
        call: edit('edit_workspaces', [{ kind: 'move_workspace', workspace: 'Personal', to: 1 }]),
        line: 'Move the Workspace “Personal” to place 1 in the tabs',
        made: async () => expect((await workspaces()).toSorted((one, other) => one.position - other.position)[0]!.name).toBe('Personal'),
      },
      {
        change: 'a setting',
        call: edit('edit_panels', [{ kind: 'set_panel_settings', panel: 'Panel 1', dashboard: 'Dashboard 1', workspace: 'Personal', view: 'board' }]),
        line: 'Set the Panel “Panel 1” on the Dashboard “Dashboard 1”: shown as a board by step',
        made: async () => expect((await snapshotOf('ws-personal')).panels.find((panel) => panel.id === 'ws-personal-panel-1')!.view).toBe('board'),
      },
    ])('$change waits on a card with its words, and Yes makes it', async ({ call, line, made }) => {
      await alsoWorkspaces();
      claudeAnswers(calling(call), { says: ['Done.'] });

      const asked = await replyIn(await sendMessage('Change it'));

      expect(asked.status).toBe('waiting');
      expect(cardOf(asked)!.changes).toEqual([expect.objectContaining({ what: 'layout', state: 'asked', lines: [line] })]);
      await replyIn(await answerCard(asked.id, true));
      await made();
    });

    describe('a list that would clear Items\' stages says so on the card, in the words Save says it in', () => {
      /** A Panel "Hiring" with the stage Applied, and an Item on it in that stage. */
      const hiring = async () => {
        const panelId = nextId();
        const stageId = nextId();
        const itemId = nextId();
        await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: 'Hiring', kind: 'items' });
        await send('set_panel_stages', { panelId, stages: { use: 'own', listId: nextId(), stages: [{ id: stageId, name: 'Applied' }] } });
        await send('capture_item', { itemId, message: 'Call Ada', panelIds: [panelId] });
        await send('set_started', { itemId, started: true, stageId });
      };

      it('stages taken off the Panel: the Item that loses its stage is named', async () => {
        await hiring();
        claudeAnswers(calling(edit('edit_panels', [{ kind: 'set_panel_stages', panel: 'Hiring', dashboard: 'Dashboard 1', use: 'none' }])), { says: ['Done.'] });

        const asked = await replyIn(await sendMessage('Take the steps off Hiring'));

        expect(cardOf(asked)!.changes[0]!.lines).toEqual(['Give the Panel “Hiring” on the Dashboard “Dashboard 1” one In progress column. Saving these Stages clears the stage Applied of Call Ada on Hiring.']);
      });

      it('a stage left out of the Panel\'s own list is deleted the app\'s way and clears nothing, so nothing is said', async () => {
        await hiring();
        claudeAnswers(calling(edit('edit_panels', [{ kind: 'set_panel_stages', panel: 'Hiring', dashboard: 'Dashboard 1', use: 'own', stages: ['Interview'] }])), { says: ['Done.'] });

        const asked = await replyIn(await sendMessage('Replace Applied by Interview'));

        expect(cardOf(asked)!.changes[0]!.lines).toEqual(['Give the Panel “Hiring” on the Dashboard “Dashboard 1” the steps “Interview”']);
      });
    });

    it('adding a box and a card to a whiteboard waits on a card, and Yes draws them', async () => {
      const boardId = nextId();
      await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: boardId, name: 'Ideas board', kind: 'whiteboard' });
      claudeAnswers(
        calling({ name: 'edit_whiteboard', input: { whiteboard: 'Ideas board', changes: [{ kind: 'draw_box', label: 'Now', x: 0, y: 0 }, { kind: 'rename_whiteboard', name: 'Plan board' }] } }),
        { says: ['Drawn.'] },
      );

      const asked = await replyIn(await sendMessage('Draw a box called Now'));

      expect(cardOf(asked)!.changes).toEqual([expect.objectContaining({ title: 'Whiteboard “Ideas board”', lines: ['Draw the box “Now”', 'Rename the whiteboard to “Plan board”'] })]);
      expect(await logged('draw_box')).toBe(0);
      await replyIn(await answerCard(asked.id, true));
      expect(await logged('draw_box')).toBe(1);
      expect((await snapshotOf(WORKSPACE_ID)).panels.map((panel) => panel.name)).toContain('Plan board');
    });

    it('a new whiteboard waits on a card too', async () => {
      claudeAnswers(calling({ name: 'create_whiteboard', input: { dashboard: 'Dashboard 1', name: 'Sketch' } }), { says: ['Added.'] });

      const asked = await replyIn(await sendMessage('Add a whiteboard'));

      expect(cardOf(asked)!.changes[0]!.lines).toEqual(['Add the whiteboard “Sketch” to the Dashboard “Dashboard 1”']);
      expect(await panelsOn(WORKSPACE_ID, 'Dashboard 1')).not.toContain('Sketch');
      await replyIn(await answerCard(asked.id, true));
      expect(await panelsOn(WORKSPACE_ID, 'Dashboard 1')).toContain('Sketch');
    });

    it('a list that names what an earlier one renames goes on the same card, and Yes makes both', async () => {
      await alsoWorkspaces();
      claudeAnswers(
        calling(edit('edit_workspaces', [{ kind: 'rename_workspace', workspace: 'Personal', name: 'House' }]), edit('edit_dashboards', [{ kind: 'add_dashboard', workspace: 'House', name: 'Plan' }])),
        { says: ['Done.'] },
      );

      const asked = await replyIn(await sendMessage('Call Personal House and give it a Dashboard Plan'));

      expect(cardOf(asked)!.changes.map((change) => change.state)).toEqual(['asked', 'asked']);
      await replyIn(await answerCard(asked.id, true));
      expect((await snapshotOf('ws-personal')).dashboards.map((one) => one.name)).toContain('Plan');
    });

    it('once a list is refused before the card, the lists after it are refused too, so nothing goes into what is there already', async () => {
      await send('create_workspace', { workspaceId: nextId(), panelId: nextId(), name: 'Rent' });
      // The Workspace's list cannot be read, so it is refused before the card; the Dashboards' list names a Rent that is there.
      claudeAnswers(calling(edit('edit_workspaces', [{ kind: 'create_workspace', name: 'Rent', colour: 'Teal' }]), ...SET_UP.slice(1)), { says: ['It was refused.'] });

      const reply = await replyIn(await sendMessage('Set up Rent'));

      expect(cardOf(reply)).toBeUndefined();
      expect(changesIn(reply).map((change) => [change.title, change.state])).toEqual([
        ['Workspaces', 'refused'],
        ['Dashboards', 'refused'],
        ['Panels', 'refused'],
      ]);
      expect(changesIn(reply)[1]!.why).toMatch(/earlier list of changes in this answer was refused/);
      const rent = (await workspaces()).find((one) => one.name === 'Rent')!;
      expect((await snapshotOf(rent.id)).dashboards.map((one) => one.name)).toEqual(['Dashboard 1']);
    });

    it('an Item change refused before anything is made still names an Item, not the layout', async () => {
      claudeAnswers(calling({ name: 'update_item', input: { id: '018f0000-0000-7000-8000-0000000000ff', title: 'X' } }), { says: ['No such Item.'] });

      const reply = await replyIn(await sendMessage('Rename it'));

      expect(changesIn(reply)).toEqual([expect.objectContaining({ what: 'change', state: 'refused', title: '' })]);
    });

    it('a list Cockpit would refuse is refused before any card, with the tool\'s own words', async () => {
      claudeAnswers(calling(edit('edit_panels', [{ kind: 'rename_panel', panel: 'No such panel', dashboard: 'Dashboard 1', name: 'X' }])), { says: ['It refused.'] });

      const reply = await replyIn(await sendMessage('Rename it'));

      expect(cardOf(reply)).toBeUndefined();
      expect(changesIn(reply)).toEqual([expect.objectContaining({ what: 'layout', state: 'refused', why: expect.stringMatching(/No such panel/) })]);
      expect(reply.status).toBe('done');
    });

    it.each([
      { what: 'a Workspace', call: edit('edit_workspaces', [{ kind: 'delete_workspace', workspace: 'Personal' }]), where: /Workspace's tab menu/ },
      { what: 'a Dashboard', call: edit('edit_dashboards', [{ kind: 'delete_dashboard', dashboard: 'Dashboard 1' }]), where: /Dashboard's tab menu/ },
      { what: 'a Section', call: edit('edit_dashboards', [{ kind: 'delete_section', dashboard: 'Dashboard 1', section: 'Later' }]), where: /Actions for the Section/ },
      { what: 'a Panel', call: edit('edit_panels', [{ kind: 'delete_panel', panel: 'Panel 1', dashboard: 'Dashboard 1' }]), where: /Actions for the Panel/ },
      { what: 'a box on a whiteboard', call: { name: 'edit_whiteboard', input: { whiteboard: 'Board', changes: [{ kind: 'delete_box', box: 'Now' }] } }, where: /Right-click the box/ },
    ])('deleting $what is refused, says where to do it, and deletes nothing', async ({ call, where }) => {
      await alsoWorkspaces();
      await aPanel();
      claudeAnswers(calling(call), { says: ['I cannot delete it, but you can.'] });

      const reply = await replyIn(await sendMessage('Delete it'));

      expect(cardOf(reply)).toBeUndefined();
      expect(changesIn(reply)).toEqual([expect.objectContaining({ what: 'layout', state: 'refused', why: expect.stringMatching(where) })]);
      expect(toldToClaude().some((text) => /The assistant never deletes/.test(text) && where.test(text))).toBe(true);
      for (const command of ['delete_workspace', 'delete_dashboard', 'delete_panel', 'delete_box']) expect(await logged(command)).toBe(0);
      expect((await workspaces()).length).toBe(3);
      expect(await panelsOn(WORKSPACE_ID, 'Dashboard 1')).toContain('Panel 1');
    });

    it('a list that both adds and deletes is refused whole, so the add is not made either', async () => {
      await aPanel();
      claudeAnswers(
        calling(edit('edit_panels', [{ kind: 'add_panel', dashboard: 'Dashboard 1', name: 'Fresh' }, { kind: 'delete_panel', panel: 'Panel 1', dashboard: 'Dashboard 1' }])),
        { says: ['Neither was made.'] },
      );

      const reply = await replyIn(await sendMessage('Swap Panel 1 for Fresh'));

      expect(cardOf(reply)).toBeUndefined();
      expect(changesIn(reply)).toEqual([expect.objectContaining({ state: 'refused', why: expect.stringMatching(/its other changes included/) })]);
      expect(await panelsOn(WORKSPACE_ID, 'Dashboard 1')).toEqual(['Panel 1']);
      expect(toldToClaude().some((text) => /without the delete/.test(text))).toBe(true);
    });

    it('the same delete over MCP still works', async () => {
      await aPanel();
      const { token } = await connected();
      const answered = await mcp(token, 'tools/call', { name: 'edit_panels', arguments: { changes: [{ kind: 'delete_panel', panel: 'Panel 1', dashboard: 'Dashboard 1' }] } });
      expect(answered.status).toBe(200);
      const result = ((await answered.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;

      expect(result.isError, result.content[0]!.text).toBeFalsy();
      expect(await panelsOn(WORKSPACE_ID, 'Dashboard 1')).toEqual([]);
    });

    it('reads how Cockpit is arranged before changing it, with the tool /mcp has', async () => {
      claudeAnswers(calling({ name: 'read_structure', input: {} }), { says: ['You have one Workspace.'] });

      const reply = await replyIn(await sendMessage('What do I have?'));

      expect(reply.parts).toContainEqual(expect.objectContaining({ kind: 'lookup', tool: 'read_structure', state: 'done' }));
      expect(askedOfClaude[0]!.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['read_structure', 'read_whiteboard', 'edit_workspaces', 'edit_dashboards', 'edit_panels', 'create_whiteboard', 'edit_whiteboard']));
      expect(toldToClaude().some((text) => text.includes('Dashboard 1'))).toBe(true);
    });
  });

  describe('a card made against something that has changed says so', () => {
    it('the Dashboard deleted meanwhile: nothing of that list is made, and it says why', async () => {
      const planId = nextId();
      await send('add_dashboard', { dashboardId: planId, name: 'Plan', panelId: nextId() });
      claudeAnswers(calling(edit('edit_panels', [{ kind: 'add_panel', dashboard: 'Plan', name: 'Ideas' }])), { says: ['It was gone.'] });
      const asked = await replyIn(await sendMessage('Add Ideas to Plan'));
      await send('delete_dashboard', { dashboardId: planId });

      const made = await replyIn(await answerCard(asked.id, true));

      expect(cardOf(made)!.changes).toEqual([expect.objectContaining({ state: 'refused', why: expect.stringMatching(/^Something changed after the card was shown, so none of this was made\..*Plan/) })]);
      expect((await snapshotOf(WORKSPACE_ID)).panels.map((panel) => panel.name)).not.toContain('Ideas');
      expect(toldToClaude().some((text) => /pressed Yes on the card.*Plan/s.test(text))).toBe(true);
    });

    it('a name taken meanwhile is refused as in the app, and the lists written to follow it are not made', async () => {
      claudeAnswers(calling(...SET_UP), { says: ['Rent was taken.'] });
      const asked = await replyIn(await sendMessage('Set up Rent'));
      await send('create_workspace', { workspaceId: nextId(), panelId: nextId(), name: 'Rent' });

      const made = await replyIn(await answerCard(asked.id, true));

      const [workspace, dashboards, panels] = cardOf(made)!.changes;
      expect(workspace).toMatchObject({ state: 'refused', why: expect.stringMatching(/^Something changed after the card was shown.*Rent/) });
      expect(dashboards).toMatchObject({ state: 'refused', why: 'An earlier list on this card was not made, so this one was not made either.' });
      expect(panels).toMatchObject({ state: 'refused', why: 'An earlier list on this card was not made, so this one was not made either.' });
      // The Workspace someone made meanwhile is the only one called Rent, and nothing went into it.
      const rents = (await workspaces()).filter((one) => one.name === 'Rent');
      expect(rents).toHaveLength(1);
      expect((await snapshotOf(rents[0]!.id)).dashboards.map((one) => one.name)).toEqual(['Dashboard 1']);
    });

    it('a list after another, which could only be checked at Yes, is not said to be refused for what changed', async () => {
      claudeAnswers(calling(edit('edit_workspaces', [{ kind: 'create_workspace', name: 'Rent' }]), edit('edit_panels', [{ kind: 'add_panel', dashboard: 'Rent ▸ Plann', name: 'Ideas' }])), { says: ['The second was refused.'] });
      const asked = await replyIn(await sendMessage('Set up Rent'));

      const made = await replyIn(await answerCard(asked.id, true));

      const [workspace, panels] = cardOf(made)!.changes;
      expect(workspace).toMatchObject({ state: 'done' });
      expect(panels).toMatchObject({ state: 'refused', why: expect.stringMatching(/^None of this was made: Cockpit could check it only once the lists above it were made\..*Plann/) });
      expect(panels!.why).not.toMatch(/Something changed/);
    });

    it('stopped between two lists, the card shows which were made, and a second Yes makes nothing twice', async () => {
      claudeAnswers(calling(...SET_UP), { says: ['Stopped.'] });
      const asked = await replyIn(await sendMessage('Set up Rent'));
      const held = aWait();
      // The Dashboards' list is read once the Workspace is made: the third read of the Workspaces' names after Yes.
      const { reached } = await holdingTheStore('panelCatalogue', 3, held.until);

      const making = await answerCard(asked.id, true);
      await reached;
      const stopping = stopped(asked.id);
      await stopping.pressed;
      held.letGo();

      expect(await replyIn(making)).toMatchObject({ status: 'stopped' });
      const kept = (await conversation()).replies[0]!;
      expect(cardOf(kept)!.changes.map((change) => change.state)).toEqual(['done', 'declined', 'declined']);
      expect(await logged('create_workspace')).toBe(1);
      expect((await workspaces()).filter((one) => one.name === 'Rent')).toHaveLength(1);

      await replyIn(await answerCard(asked.id, true));

      expect(await logged('create_workspace')).toBe(1);
      expect((await workspaces()).filter((one) => one.name === 'Rent')).toHaveLength(1);
    });
  });
});

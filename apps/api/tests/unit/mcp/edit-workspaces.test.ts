import { describe, expect, it } from 'vitest';
import { WORKSPACE_THEMES } from '@cockpit/shared';
import { acceptedInAllOrNone, CHANGES_THE_ALARM, PERSON_OPENS_OR_CLOSES } from '../../../src/accounts/change-kinds.js';
import { MOST_CHANGES } from '../../../src/mcp/edit-whiteboard.js';
import { describeEdited, describeRefused, editWorkspacesTool, planEdit, readEdit, type Change } from '../../../src/mcp/edit-workspaces.js';

/**
 * L1: how a connected app's list of Workspace changes is read, matched against
 * the Workspaces and turned into what the Workspace menu sends ("MCP structure
 * tools: a connected app can't make, rename, recolour or reorder a Workspace",
 * issue 2313). What the account's store does with it, whole or not at all, is
 * tests/integration/http/mcp-edit-workspaces.test.ts.
 */

const [VIOLET, BLUE, TERRACOTTA] = WORKSPACE_THEMES;
const held = [
  { id: 'ws-a', name: 'Home', colour: VIOLET.tint },
  { id: 'ws-b', name: 'Work', colour: BLUE.tint },
  { id: 'ws-c', name: 'Side', colour: TERRACOTTA.tint },
];
let seq = 0;
const context = () => ({ newId: () => `new-${(seq += 1)}`, at: '2026-12-01T10:00:00.000Z' });

function read(changes: unknown[]): Change[] {
  const answer = readEdit({ changes });
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.changes;
}
const planned = (changes: unknown[]) => planEdit(read(changes), held, context());
const stepsOf = (changes: unknown[]) => {
  const answer = planned(changes);
  if (!answer.ok) throw new Error(answer.refusal);
  return answer.plan.steps.map((step) => ({ name: step.command.name, payload: step.command.payload as Record<string, unknown> }));
};
const refusalOf = (changes: unknown[]) => {
  const answer = planned(changes);
  if (answer.ok) throw new Error('planned');
  return answer.refusal;
};

describe('MCP connections', () => {
  describe('an app changing Workspaces sends a list that is read whole before anything is planned', () => {
    it.each([
      { situation: 'an empty list', args: { changes: [] }, refusal: /at least one change/ },
      { situation: 'no list', args: {}, refusal: /at least one change/ },
      { situation: 'an argument the tool does not have', args: { changes: [{ kind: 'create_workspace', name: 'X' }], workspace: 'Home' }, refusal: /workspace is not an argument/ },
      { situation: 'a kind the tool does not have', args: { changes: [{ kind: 'archive_workspace', workspace: 'Home' }] }, refusal: /Change 1: kind must be one of/ },
      { situation: 'a field the kind does not take', args: { changes: [{ kind: 'rename_workspace', workspace: 'Home', name: 'X', colour: 'Blue' }] }, refusal: /rename_workspace does not take colour/ },
      { situation: 'a rename to nothing', args: { changes: [{ kind: 'rename_workspace', workspace: 'Home', name: '   ' }] }, refusal: /Change 1: rename_workspace: name must be a name of 1 to 60 characters/ },
      { situation: 'a name of 61 characters', args: { changes: [{ kind: 'create_workspace', name: 'x'.repeat(61) }] }, refusal: /name must be a name of 1 to 60/ },
      { situation: 'a name over two lines', args: { changes: [{ kind: 'create_workspace', name: 'a\nb' }] }, refusal: /single line/ },
      { situation: 'a move to place 0', args: { changes: [{ kind: 'move_workspace', workspace: 'Home', to: 0 }] }, refusal: /to must be a whole place of 1 or more/ },
      { situation: 'a move to place 1.5', args: { changes: [{ kind: 'move_workspace', workspace: 'Home', to: 1.5 }] }, refusal: /to must be a whole place/ },
      { situation: 'a delete', args: { changes: [{ kind: 'delete_workspace', workspace: 'Home' }] }, refusal: /A Workspace is never deleted over MCP/ },
      { situation: '201 changes', args: { changes: Array.from({ length: MOST_CHANGES + 1 }, () => ({ kind: 'create_workspace', name: 'X' })) }, refusal: /at most 200 changes and this one has 201/ },
    ])('refuses $situation', ({ args, refusal }) => {
      const answer = readEdit(args);

      expect(answer.ok).toBe(false);
      expect(answer.ok === false && answer.refusal).toMatch(refusal);
    });

    it('accepts 200 changes', () => {
      expect(readEdit({ changes: Array.from({ length: MOST_CHANGES }, () => ({ kind: 'create_workspace', name: 'X' })) }).ok).toBe(true);
    });

    it('names no Workspace in its description, and offers no delete', () => {
      const tool = editWorkspacesTool();

      expect(tool.description).not.toContain('Home');
      const kinds = (tool.inputSchema as unknown as { properties: { changes: { items: { properties: { kind: { enum: string[] } } } } } }).properties.changes.items.properties.kind.enum;
      expect(kinds).toEqual(['create_workspace', 'rename_workspace', 'set_workspace_colour', 'move_workspace']);
    });
  });

  describe('each Workspace change becomes what the Workspace menu sends for it', () => {
    it('makes a Workspace with its first Panel and a name for the changes after it, renames it and gives it a colour', () => {
      const steps = stepsOf([
        { kind: 'create_workspace', name: 'Plan', as: 'plan' },
        { kind: 'rename_workspace', workspace: 'plan', name: 'Roadmap' },
        { kind: 'set_workspace_colour', workspace: 'Roadmap', colour: 'teal' },
      ]);

      expect(steps.map((step) => step.name)).toEqual(['create_workspace', 'rename_workspace', 'set_workspace_theme']);
      const [create, rename, theme] = steps;
      expect(create!.payload).toMatchObject({ name: 'Plan', workspaceId: expect.any(String), panelId: expect.any(String) });
      expect(rename!.payload).toMatchObject({ workspaceId: create!.payload.workspaceId, name: 'Roadmap' });
      const teal = WORKSPACE_THEMES.find((one) => one.name === 'Teal')!;
      expect(theme!.payload).toMatchObject({ workspaceId: create!.payload.workspaceId, color: teal.tint, bar: teal.bar, ground: teal.ground, header: teal.header });
    });

    it('finds a Workspace by its id or its name in any capitalisation', () => {
      const steps = stepsOf([
        { kind: 'rename_workspace', workspace: 'ws-a', name: 'One' },
        { kind: 'rename_workspace', workspace: 'WORK', name: 'Two' },
      ]);

      expect(steps.map((step) => step.payload.workspaceId)).toEqual(['ws-a', 'ws-b']);
    });

    it.each([
      { situation: 'to first place', moved: 'Side', to: 1, order: ['ws-c', 'ws-a', 'ws-b'] },
      { situation: 'to the last place', moved: 'Home', to: 3, order: ['ws-b', 'ws-c', 'ws-a'] },
      { situation: 'to the place it holds', moved: 'Work', to: 2, order: ['ws-a', 'ws-b', 'ws-c'] },
    ])('moves a Workspace $situation, the others in order behind it', ({ moved, to, order }) => {
      const [step] = stepsOf([{ kind: 'move_workspace', workspace: moved, to }]);

      expect(step!.name).toBe('reorder_workspaces');
      expect(step!.payload.workspaceIds).toEqual(order);
      expect(order).toContain(step!.payload.workspaceId);
    });

    it('orders a Workspace made earlier in the same list among the others, last until it is moved', () => {
      const steps = stepsOf([
        { kind: 'create_workspace', name: 'New', as: 'n' },
        { kind: 'move_workspace', workspace: 'n', to: 2 },
      ]);

      const created = steps[0]!.payload.workspaceId;
      expect(steps[1]!.payload.workspaceIds).toEqual(['ws-a', created, 'ws-b', 'ws-c']);
    });
  });

  describe('a list that names what is not there is refused whole, naming the change', () => {
    it('refuses a Workspace nobody has, listing the ones there are', () => {
      expect(refusalOf([{ kind: 'rename_workspace', workspace: 'Nowhere', name: 'X' }])).toMatch(
        /^Change 1 \(rename_workspace\) was refused: no Workspace is called "Nowhere".*The Workspaces are "Home", "Work", "Side".*Nothing was changed\.$/,
      );
    });

    it('refuses a Workspace by the name it had before an earlier change renamed it', () => {
      expect(
        refusalOf([
          { kind: 'rename_workspace', workspace: 'Home', name: 'Base' },
          { kind: 'set_workspace_colour', workspace: 'Home', colour: 'Blue' },
        ]),
      ).toMatch(/^Change 2 \(set_workspace_colour\) was refused: no Workspace is called "Home"/);
    });

    it('refuses a colour not in the palette, listing the palette\'s names', () => {
      const said = refusalOf([{ kind: 'set_workspace_colour', workspace: 'Home', colour: 'Chartreuse' }]);

      expect(said).toMatch(/^Change 1 \(set_workspace_colour\) was refused: "Chartreuse" is not a colour of the palette\./);
      for (const theme of WORKSPACE_THEMES) expect(said).toContain(theme.name);
    });

    it('refuses a place past the last, saying how many Workspaces there are', () => {
      expect(refusalOf([{ kind: 'move_workspace', workspace: 'Home', to: 4 }])).toMatch(/there are 3 Workspaces/);
      expect(refusalOf([{ kind: 'create_workspace', name: 'N' }, { kind: 'move_workspace', workspace: 'Home', to: 5 }])).toMatch(/there are 4 Workspaces/);
    });

    it('refuses a name used before the change that gives it, and one given twice', () => {
      expect(refusalOf([{ kind: 'rename_workspace', workspace: 'later', name: 'X' }, { kind: 'create_workspace', name: 'Later', as: 'later' }])).toMatch(
        /later is used before change 2, which gives it/,
      );
      expect(refusalOf([{ kind: 'create_workspace', name: 'A', as: 'x' }, { kind: 'create_workspace', name: 'B', as: 'x' }])).toMatch(/x is already given by change 1/);
    });

    it('refuses a given name that is also the name of a Workspace the call reads or gives, in any capitalisation', () => {
      expect(refusalOf([{ kind: 'create_workspace', name: 'Plan', as: 'home' }])).toMatch(/home is also the name of a Workspace/);
      expect(refusalOf([{ kind: 'rename_workspace', workspace: 'Home', name: 'Work2' }, { kind: 'create_workspace', name: 'Projects', as: 'work2' }])).toMatch(/work2 is also the name/);
    });

    it('finds a Workspace the call made by its given name in any capitalisation', () => {
      const steps = stepsOf([{ kind: 'create_workspace', name: 'Plan', as: 'plan2' }, { kind: 'rename_workspace', workspace: 'PLAN2', name: 'X' }]);
      expect(steps[1]!.payload.workspaceId).toBe(steps[0]!.payload.workspaceId);
    });

    it('lists at most 100 names in a refusal and says how many more there are', () => {
      const many = Array.from({ length: 101 }, (_, i) => ({ id: `w${i}`, name: `Space ${i}`, colour: VIOLET.tint }));
      const said = (list: typeof many) => {
        const answer = planEdit(read([{ kind: 'rename_workspace', workspace: 'Nowhere', name: 'X' }]), list, context());
        if (answer.ok) throw new Error('planned');
        return answer.refusal;
      };
      expect(said(many)).toMatch(/"Space 99" and 1 more\./);
      expect(said(many.slice(0, 100))).not.toMatch(/more/);
    });
  });

  describe('an app is told what each change did, and which one was refused', () => {
    it('tells each change in order with the id of each Workspace it made, and the colour a new one wears', () => {
      const answer = planned([
        { kind: 'create_workspace', name: 'Plan', as: 'plan' },
        { kind: 'set_workspace_colour', workspace: 'plan', colour: 'Amber' },
        { kind: 'move_workspace', workspace: 'plan', to: 1 },
      ]);
      if (!answer.ok) throw new Error(answer.refusal);

      const lines = describeEdited(answer.plan).split('\n');

      expect(lines[0]).toBe('Applied 3 changes to the Workspaces, all together:');
      expect(lines[1]).toMatch(/^1\. Created the Workspace "Plan" \(id new-\d+\), last in the tab order, in Teal, with Dashboard 1 and Panel 1\.$/);
      expect(lines[2]).toBe('2. Gave the Workspace "Plan" the colour Amber.');
      expect(lines[3]).toBe('3. Moved the Workspace "Plan" to place 1 of 4.');
      expect(lines[4]).toMatch(/^Names: plan = Workspace new-\d+\.$/);
    });

    it('tells the store\'s refusal with the number and kind of the change it came of', () => {
      const changes = read([{ kind: 'rename_workspace', workspace: 'Home', name: 'Work' }, { kind: 'rename_workspace', workspace: 'Work', name: 'Home' }]);
      const answer = planEdit(changes, held, context());
      if (!answer.ok) throw new Error(answer.refusal);

      expect(describeRefused(answer.plan, { at: 1, what: 'a workspace called Home already exists' }, changes)).toBe(
        'Change 2 (rename_workspace) was refused: a workspace called Home already exists. Nothing was changed.',
      );
    });
  });

  describe('a list that applies all or none holds the Workspace structure changes and still none that arms the alarm or reaches a pulled source', () => {
    it.each(['create_workspace', 'rename_workspace', 'set_workspace_theme', 'reorder_workspaces'])('accepts %s', (name) => {
      expect(acceptedInAllOrNone(name), name).toBe(true);
    });

    it('accepts no command that arms the alarm or opens and closes an Item, and not delete_workspace', () => {
      for (const name of [...CHANGES_THE_ALARM, ...PERSON_OPENS_OR_CLOSES, 'delete_workspace']) expect(acceptedInAllOrNone(name), name).toBe(false);
    });

    it('turns every change kind into a command the list accepts', () => {
      const names = new Set(
        stepsOf([
          { kind: 'create_workspace', name: 'N' },
          { kind: 'rename_workspace', workspace: 'Home', name: 'H' },
          { kind: 'set_workspace_colour', workspace: 'Work', colour: 'Olive' },
          { kind: 'move_workspace', workspace: 'Side', to: 1 },
        ]).map((step) => step.name),
      );

      expect(names.size).toBe(4);
      for (const name of names) expect(acceptedInAllOrNone(name), name).toBe(true);
    });
  });
});

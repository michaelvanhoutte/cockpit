import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { WORKSPACE_THEMES, type ServerEvent } from '@cockpit/shared';
import type { CommandToRun } from '../../../src/accounts/answer.js';
import {
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  USER_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  accountOf,
  inStoreAsItIs,
  seedRegister,
  startFromEmpty,
  storeNamed,
  withoutTheGuide,
} from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

interface Listed {
  id: string;
  name: string;
  color: string;
}

/**
 * Integration level, through the whole Worker: a connected app making, renaming,
 * recolouring and ordering Workspaces with `edit_workspaces` ("MCP structure
 * tools: a connected app can't make, rename, recolour or reorder a Workspace",
 * issue 2313). Every case enters the way an app does, through `/mcp`, because the
 * whole list applying or none of it is the account store's one transaction, the
 * Workspace rules are the commands' own, and whose Workspaces an app may name is
 * the Worker's. How a list is read and planned is proved at L1
 * (tests/unit/mcp/edit-workspaces.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
});

afterEach(() => {
  vi.useRealTimers();
});

const AT = '2026-11-30T10:00:00.000Z';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** The Workspaces as the tabs list them, in tab order. */
async function listed(userId: string = USER_ID): Promise<Listed[]> {
  const answer = await asUser(`${ORIGIN}/v1/workspaces`, {}, userId);
  return ((await answer.json()) as { workspaces: Listed[] }).workspaces;
}

async function snapshotOf(workspaceId: string): Promise<{ dashboards: { name: string }[]; panels: { name: string }[] }> {
  return (await (await asUser(`${ORIGIN}/v1/workspaces/${workspaceId}/snapshot`)).json()) as { dashboards: { name: string }[]; panels: { name: string }[] };
}

async function call(token: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: 'edit_workspaces', arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const edit = (token: string, changes: unknown[]) => call(token, { changes });
const textOf = (answer: ToolAnswer) => answer.content[0]!.text;
const names = async () => (await listed()).map((one) => one.name);

/** How many commands were logged, whatever their name. */
const logged = () => inStoreAsItIs(accountOf(USER_ID), (sql) => sql.exec('SELECT count(*) AS n FROM commands').one().n);

/** The newest change the account has taken, or the beginning of time while it has taken none. */
async function newestChange(): Promise<string> {
  const answer = await storeNamed(accountOf(USER_ID)).newestChange(accountOf(USER_ID));
  expect(answer).toMatchObject({ status: 'ok' });
  return (answer as { value: string | undefined }).value ?? '1970-01-01T00:00:00.000Z';
}

async function heardSince(since: string): Promise<ServerEvent[]> {
  const answer = await storeNamed(accountOf(USER_ID)).changesSince(accountOf(USER_ID), since);
  expect(answer).toMatchObject({ status: 'ok' });
  return (answer as { value: { events: ServerEvent[] } }).value.events;
}

describe('MCP connections', () => {
  describe('a list of Workspace changes applies whole, or none of it applies', () => {
    it('makes a Workspace, renames it and colours it in one call, arriving with Dashboard 1 and Panel 1 last among the tabs', async () => {
      await alsoWorkspaces();
      const { token } = await connected();
      const before = await newestChange();

      const said = await edit(token, [
        { kind: 'create_workspace', name: 'Plan', as: 'plan' },
        { kind: 'rename_workspace', workspace: 'plan', name: 'Roadmap' },
        { kind: 'set_workspace_colour', workspace: 'Roadmap', colour: 'Teal' },
      ]);

      expect(said.isError, textOf(said)).toBeFalsy();
      const now = await listed();
      expect(now.map((one) => one.name)).toEqual(['Workspace 1', 'Atlas Copco', 'Personal', 'Roadmap']);
      const made = now.at(-1)!;
      expect(made.color).toBe(WORKSPACE_THEMES.find((one) => one.name === 'Teal')!.tint);
      expect(textOf(said)).toContain(`plan = Workspace ${made.id}`);
      const held = await snapshotOf(made.id);
      expect(held.dashboards.map((one) => one.name)).toEqual(['Dashboard 1']);
      expect(held.panels.map((one) => one.name)).toEqual(['Panel 1']);
      expect((await heardSince(before)).length).toBeGreaterThan(0);
    });

    it('applies none of a list whose second change renames a Workspace to a name another has, saying which change and why', async () => {
      await alsoWorkspaces();
      const { token } = await connected();
      const logBefore = await logged();
      const heardBefore = await newestChange();

      const said = await edit(token, [
        { kind: 'rename_workspace', workspace: 'Personal', name: 'Private' },
        { kind: 'rename_workspace', workspace: 'Atlas Copco', name: 'workspace 1' },
      ]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toMatch(/^Change 2 \(rename_workspace\) was refused: a workspace called Workspace 1 already exists\. Nothing was changed\.$/);
      expect(await names()).toEqual(['Workspace 1', 'Atlas Copco', 'Personal']);
      expect(await logged()).toBe(logBefore);
      expect(await heardSince(heardBefore)).toEqual([]);
    });

    it('applies none of a list whose last change names a Workspace a person deleted after the names were read', async () => {
      await alsoWorkspaces();
      await connected();
      const account = accountOf(USER_ID);
      const envelope = (workspaceId: string) => ({ commandId: nextId(), issuedAt: AT, workspaceId });
      await asUser(`${ORIGIN}/v1/commands/delete_workspace`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(envelope('ws-personal')),
      });

      // What the Worker sends after a read made before the delete.
      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [
          { name: 'rename_workspace', payload: { ...envelope('ws-atlas'), name: 'Atlas' } },
          { name: 'rename_workspace', payload: { ...envelope('ws-personal'), name: 'Home' } },
        ],
        [],
      );

      expect(answer).toMatchObject({ status: 'ok', value: { applied: false, stopped: { at: 1, because: 'missing' } } });
      expect(await names()).toEqual(['Workspace 1', 'Atlas Copco']);
    });
  });

  describe('each Workspace change does what the Workspace menu does', () => {
    it('puts a Workspace in first place, the others in their order behind it', async () => {
      await alsoWorkspaces();
      const { token } = await connected();

      const said = await edit(token, [{ kind: 'move_workspace', workspace: 'Personal', to: 1 }]);

      expect(said.isError, textOf(said)).toBeFalsy();
      expect(await names()).toEqual(['Personal', 'Workspace 1', 'Atlas Copco']);
    });

    it('gives a Workspace the colour the palette names, as choosing it in the Workspace form does', async () => {
      const { token } = await connected();

      await edit(token, [{ kind: 'set_workspace_colour', workspace: WORKSPACE_ID, colour: 'olive' }]);

      expect((await listed())[0]!.color).toBe(WORKSPACE_THEMES.find((one) => one.name === 'Olive')!.tint);
    });

    it('keeps the Dashboards and Panels a renamed Workspace holds', async () => {
      const { token } = await connected();

      await edit(token, [{ kind: 'rename_workspace', workspace: 'Workspace 1', name: 'Home' }]);

      const held = await snapshotOf(WORKSPACE_ID);
      expect(held.dashboards.length).toBeGreaterThan(0);
      expect((await listed())[0]!.name).toBe('Home');
    });
  });

  describe('a connected app cannot delete a Workspace', () => {
    it('refuses a delete in a call, writing nothing', async () => {
      await alsoWorkspaces();
      const { token } = await connected();

      const said = await edit(token, [{ kind: 'rename_workspace', workspace: 'Personal', name: 'Gone' }, { kind: 'delete_workspace', workspace: 'Personal' }]);

      expect(said.isError).toBe(true);
      expect(textOf(said)).toContain('A Workspace is never deleted over MCP');
      expect(await names()).toEqual(['Workspace 1', 'Atlas Copco', 'Personal']);
    });

    it('has the account store refuse delete_workspace in a list that applies all or none, and delete nothing', async () => {
      await alsoWorkspaces();
      await connected();
      const account = accountOf(USER_ID);

      const answer = await storeNamed(account).applyAllOrNone(
        account,
        [
          { name: 'rename_workspace', payload: { commandId: nextId(), issuedAt: AT, workspaceId: 'ws-personal', name: 'Gone' } },
          { name: 'delete_workspace', payload: { commandId: nextId(), issuedAt: AT, workspaceId: 'ws-personal' } },
        ],
        [],
      );

      expect(answer).toMatchObject({ status: 'refused', what: expect.stringContaining('delete_workspace') });
      expect(await names()).toEqual(['Workspace 1', 'Atlas Copco', 'Personal']);
    });
  });

  describe('a change made over MCP reaches open tabs as any change does', () => {
    it('is announced after the list that applied, once for each Workspace it touched, and not at all for one that was refused', async () => {
      await alsoWorkspaces();
      const { token } = await connected();
      const before = await newestChange();

      await edit(token, [{ kind: 'rename_workspace', workspace: 'Personal', name: 'Private' }, { kind: 'move_workspace', workspace: 'Private', to: 1 }]);

      const heard = await heardSince(before);
      expect(heard.map((one) => one.type)).toEqual(['snapshot_invalidated']);
      const second = await newestChange();
      await edit(token, [{ kind: 'rename_workspace', workspace: 'Private', name: 'Mine' }, { kind: 'set_workspace_colour', workspace: 'Atlas Copco', colour: 'Blue' }]);
      expect((await heardSince(second)).map((one) => one.type)).toEqual(['snapshot_invalidated', 'snapshot_invalidated']);
      const after = await newestChange();
      await edit(token, [{ kind: 'rename_workspace', workspace: 'Private', name: 'Home' }, { kind: 'rename_workspace', workspace: 'Atlas Copco', name: 'Home' }]);
      expect(await heardSince(after)).toEqual([]);
    });
  });

  describe('the same list sent twice applies once', () => {
    it('makes one Workspace when a create is replayed with the same ids', async () => {
      await connected();
      const account = accountOf(USER_ID);
      const workspaceId = nextId();
      const list: CommandToRun[] = [
        { name: 'create_workspace', payload: { commandId: nextId(), issuedAt: AT, workspaceId, panelId: nextId(), name: 'Plan' } },
        { name: 'set_workspace_theme', payload: { commandId: nextId(), issuedAt: AT, workspaceId, ...pick('Teal') } },
      ];

      const first = await storeNamed(account).applyAllOrNone(account, list, []);
      const second = await storeNamed(account).applyAllOrNone(account, list, []);

      expect(first).toMatchObject({ status: 'ok', value: { applied: true } });
      expect(second).toMatchObject({ status: 'ok', value: { applied: true } });
      expect((await names()).filter((name) => name === 'Plan')).toHaveLength(1);
      expect((await snapshotOf(workspaceId)).panels).toHaveLength(1);
    });
  });

  describe('a Workspace is matched among the account\'s own only', () => {
    it('refuses the name and the id of another account\'s Workspace as matching nothing, and changes nothing of theirs', async () => {
      const { token } = await connected();
      const theirs = nextId();
      await asUser(
        `${ORIGIN}/v1/commands/create_workspace`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ commandId: nextId(), issuedAt: AT, workspaceId: theirs, panelId: nextId(), name: 'Their secret' }),
        },
        OTHER_USER_ID,
      );

      const byName = await edit(token, [{ kind: 'rename_workspace', workspace: 'Their secret', name: 'Mine' }]);
      const byId = await edit(token, [{ kind: 'rename_workspace', workspace: theirs, name: 'Mine' }]);

      for (const said of [byName, byId]) {
        expect(said.isError).toBe(true);
        expect(textOf(said)).toMatch(/^Change 1 \(rename_workspace\) was refused: no Workspace is called/);
        expect(textOf(said)).toContain('The Workspaces are "Workspace 1".');
      }
      expect((await listed(OTHER_USER_ID)).map((one) => one.name)).toContain('Their secret');
      expect(await names()).toEqual(['Workspace 1']);
    });
  });
});

/** The four colours a theme is sent with. */
function pick(name: string) {
  const theme = WORKSPACE_THEMES.find((one) => one.name === name)!;
  return { color: theme.tint, bar: theme.bar, ground: theme.ground, header: theme.header };
}

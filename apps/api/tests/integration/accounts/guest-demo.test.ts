import { beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { FIRST_WORKSPACE_NAME, isWaiting } from '@cockpit/shared';
import type { SourceAccount, Workspace, WorkspaceSnapshot } from '@cockpit/shared';
import { accountChanges } from '../../../src/accounts/changes.js';
import { runStep } from '../../../src/accounts/rebuild.js';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { inStoreAsItIs, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { handleScheduled } from '../../../src/jobs/index.js';

/**
 * Integration level, and it could be nothing else: what is claimed is what a
 * guest finds in the account when they open it, which is a whole store's worth
 * of rows put there by statements and read back by queries. The list of
 * statements is a value and is asked about at L1
 * (tests/unit/accounts/guest-demo-seed.test.ts); nothing below re-proves it.
 *
 * **Entered the way a guest enters**, through the guest route and then the
 * ordinary reads the app makes, rather than by reaching into the store: the
 * account is created by that press, brought up to date by the first read, and
 * both halves are on the path being claimed.
 *
 * The seed never running twice is not asked here. That is the ledger's own
 * guarantee for every change there has ever been (up-to-date.ts, and
 * tests/unit/accounts/up-to-date.test.ts), and re-proving it per change is the
 * duplication the testing skill refuses.
 */

/** Pressing "Continue as guest", and the cookie it hands back. */
async function continueAsGuest(): Promise<string> {
  const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
  expect(back.headers.get('location')).toBe('/');
  const cookie = back.headers
    .getSetCookie()
    .map((one) => one.split(';')[0]!)
    .find((one) => one.startsWith('cockpit_session='));
  expect(cookie, 'continuing as a guest set no session cookie').toBeDefined();
  return cookie!;
}

/** The body of a read that has to have worked, with what it said where it did not. */
async function read<T>(url: string, cookie: string): Promise<T> {
  const res = await SELF.fetch(url, { headers: { cookie } });
  const said = await res.text();
  expect(res.status, said).toBe(200);
  return JSON.parse(said) as T;
}

async function workspacesOf(cookie: string): Promise<Workspace[]> {
  return (await read<{ workspaces: Workspace[] }>('http://cockpit.test/v1/workspaces', cookie))
    .workspaces;
}

function snapshotOf(cookie: string, workspaceId: string): Promise<WorkspaceSnapshot> {
  return read<WorkspaceSnapshot>(
    `http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`,
    cookie,
  );
}

/** A command issued the way the app issues one, as the guest who is holding this cookie. */
async function send(command: string, cookie: string, body: Record<string, unknown>) {
  return SELF.fetch(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      commandId: '018f0000-0000-7000-8000-000000000001',
      issuedAt: '2026-09-11T10:00:00.000Z',
      ...body,
    }),
  });
}

const named = (workspaces: readonly Workspace[], name: string): Workspace => {
  const found = workspaces.find((one) => one.name === name);
  expect(found, `no workspace called ${name}: ${workspaces.map((w) => w.name).join(', ')}`).toBeDefined();
  return found!;
};

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Accounts', () => {
  describe('a guest opens on work somebody has already done, not on an empty starter', () => {
    it('holds two workspaces, and gives the one a guest lands on more than one dashboard', async () => {
      const cookie = await continueAsGuest();

      const workspaces = await workspacesOf(cookie);

      expect(workspaces.map((one) => one.name)).toEqual(expect.arrayContaining(['Halcyon Health', 'Personal']));
      const personal = await snapshotOf(cookie, named(workspaces, 'Personal').id);
      const halcyon = await snapshotOf(cookie, named(workspaces, 'Halcyon Health').id);
      expect(personal.dashboards.map((one) => one.name)).toEqual(['Day to day']);
      expect(halcyon.dashboards.map((one) => one.name)).toEqual(['Platform migration', 'ISO 27001 certification']);
    });

    it('arranges a dashboard with its panels across more than one row', async () => {
      const cookie = await continueAsGuest();
      const halcyon = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Halcyon Health').id);

      const migration = halcyon.dashboards.find((one) => one.name === 'Platform migration')!;
      const layout = halcyon.layouts.find((one) => one.dashboardId === migration.id);

      expect(layout, 'the dashboard was seeded with no arrangement at all').toBeDefined();
      expect(layout!.rows).toHaveLength(4);
      expect(
        layout!.rows.map((row) =>
          row.cells.map((cell) => halcyon.panels.find((panel) => panel.id === cell.panelId)?.name),
        ),
      ).toEqual([
        ['Cutover storyline'],
        ["This week's priorities"],
        ['Infrastructure & cloud', 'Data migration'],
        ['API & service cutover', 'Rollout & communications'],
      ]);
    });

    /**
     * An Item the data lists on a second Panel is one Item filed twice: only the
     * written rows show that no second Item was made. A reset run twice is not
     * asked here, since the unit test of the statements holds each filing to
     * one guarded insert and the ledger never applies the seed twice.
     */
    it.each([
      { title: 'Map the legacy patient identifiers onto the new schema', workstream: 'Data migration', stage: 'Building', run: undefined },
      { title: 'Rollback plan for the first cutover window', workstream: 'API & service cutover', stage: 'In review', run: 'needs_you' },
    ])('files "$title" once, on the priorities board in $stage and on $workstream, with its card on the storyline', async ({ title, workstream, stage, run }) => {
      const cookie = await continueAsGuest();
      const halcyon = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Halcyon Health').id);

      const same = halcyon.items.filter((item) => item.title === title);
      expect(same).toHaveLength(1);
      const item = same[0]!;
      const panelOf = (name: string) => halcyon.panels.find((panel) => panel.name === name)!;
      const filedOn = halcyon.filings.filter((filing) => filing.itemId === item.id).map((filing) => filing.panelId);
      expect(filedOn.sort()).toEqual([panelOf("This week's priorities").id, panelOf(workstream).id].sort());
      const stages = halcyon.stageLists!.find((list) => list.id === panelOf("This week's priorities").stageListId)!.stages;
      expect(stages.find((one) => one.id === item.stageId)?.name).toBe(stage);
      const card = halcyon.whiteboards!.cards.find((one) => one.itemId === item.id);
      expect(card?.panelId).toBe(panelOf('Cutover storyline').id);
      if (run !== undefined) {
        expect(halcyon.agentRuns.filter((one) => one.itemId === item.id).map((one) => one.stage)).toEqual([run]);
      }
    });

    it('arranges every dashboard it seeds with one layout, and keeps no list of screen sizes', async () => {
      const cookie = await continueAsGuest();
      const seeded = (await workspacesOf(cookie)).filter((one) => one.name !== FIRST_WORKSPACE_NAME);

      for (const workspace of seeded) {
        const snapshot = await snapshotOf(cookie, workspace.id);
        expect(snapshot).not.toHaveProperty('screenSizes');
        for (const dashboard of snapshot.dashboards) {
          expect(
            snapshot.layouts.filter((one) => one.dashboardId === dashboard.id),
            `${workspace.name} / ${dashboard.name}`,
          ).toHaveLength(1);
          // Only the storyline's row has a height of its own; every other row is as tall as what is in it.
          const rows = snapshot.layouts.find((one) => one.dashboardId === dashboard.id)!.rows;
          expect(
            rows.map((row) => row.height),
            `${workspace.name} / ${dashboard.name} row heights`,
          ).toEqual(rows.map((_, at) => (dashboard.name === 'Platform migration' && at === 0 ? 380 : null)));
        }
      }
      const tables = await inStoreAsItIs(GUEST_ACCOUNT_NAME, (sql) =>
        sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'screen_sizes'").toArray(),
      );
      expect(tables).toEqual([]);
    });

    /**
     * The point of the whole change, and the one claim a list of statements
     * cannot make: the app opens on the first workspace it is handed
     * (`somewhereThatWorks`, apps/web/src/router.tsx), so what is being asked
     * here is what the ordinary read puts first.
     */
    it('hands the demonstration back with Halcyon Health first and no empty starter, so that is where a guest lands', async () => {
      const cookie = await continueAsGuest();

      const workspaces = await workspacesOf(cookie);

      expect(workspaces.map((one) => one.name)).toEqual(['Halcyon Health', 'Personal']);
    });

    /**
     * A seeded arrangement a guest cannot touch is a demonstration of a
     * read-only Cockpit. `save_layout` takes its `layoutId` as a uuid, so this
     * is what a readable one would have cost: a 400 before the handler ran,
     * on every drag of every seeded dashboard.
     */
    it('lets a guest rearrange a dashboard it seeded', async () => {
      const cookie = await continueAsGuest();
      const halcyon = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Halcyon Health').id);
      const migration = halcyon.dashboards.find((one) => one.name === 'Platform migration')!;
      const layout = halcyon.layouts.find((one) => one.dashboardId === migration.id)!;
      // The last row's panels, the first two of them swapped - a drag, said
      // the way the client says it.
      const swapped = layout.rows.map((row, at) => ({
        height: row.height,
        cells: at === layout.rows.length - 1 ? [row.cells[1]!, row.cells[0]!, ...row.cells.slice(2)] : row.cells,
      }));
      const last = swapped.length - 1;

      const saved = await send('save_layout', cookie, {
        workspaceId: halcyon.workspace.id,
        dashboardId: migration.id,
        layoutId: layout.id,
        rows: swapped,
      });

      expect(saved.status, await saved.clone().text()).toBe(200);
      const now = await snapshotOf(cookie, halcyon.workspace.id);
      const again = now.layouts.find((one) => one.dashboardId === migration.id)!;
      expect(again.rows[last]!.cells.map((cell) => cell.panelId)).toEqual(
        swapped[last]!.cells.map((cell) => cell.panelId),
      );
    });

    it('files items onto those panels, some due on a date at a priority, some started and some tied to a person or a project', async () => {
      // The day the account is written on, read either side of it so a run
      // straddling midnight still knows which day that was.
      const before = new Date().toISOString().slice(0, 10);
      const cookie = await continueAsGuest();
      const halcyon = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Halcyon Health').id);

      const filed = new Set(halcyon.filings.map((one) => one.itemId));
      expect(halcyon.items.filter((item) => filed.has(item.id)).length).toBeGreaterThan(10);
      expect(halcyon.items.some((item) => item.dueDate !== null && item.priority !== null)).toBe(
        true,
      );
      expect(halcyon.items.some((item) => item.startedAt !== null)).toBe(true);
      expect(new Set(halcyon.associations.map((one) => one.kind))).toEqual(
        new Set(['person', 'project', 'topic']),
      );
      // What the dates are there to show, on whichever day it is opened:
      // something already overdue, something due today, and something to come.
      const dated = halcyon.items.flatMap((item) => (item.dueDate ? [item.dueDate] : []));
      const today = dated.includes(before) ? before : new Date().toISOString().slice(0, 10);
      expect(dated.some((date) => date < today)).toBe(true);
      expect(dated).toContain(today);
      expect(dated.some((date) => date > today)).toBe(true);
    });

    it('leaves items in each inbox, some suggesting a panel of their own workspace and one shown in every workspace', async () => {
      const cookie = await continueAsGuest();
      const workspaces = await workspacesOf(cookie);

      for (const name of ['Halcyon Health', 'Personal']) {
        const snapshot = await snapshotOf(cookie, named(workspaces, name).id);
        const filed = new Set(snapshot.filings.map((one) => one.itemId));
        const inside = new Set((snapshot.children ?? []).map((row) => row.childId));
        const inbox = snapshot.items.filter((item) => !filed.has(item.id) && !inside.has(item.id));

        expect(inbox.length, `${name}'s inbox`).toBeGreaterThanOrEqual(2);
        expect(inbox.length, `${name}'s inbox`).toBeLessThanOrEqual(3);
        const suggested = inbox.flatMap((item) => (item.filingSuggestions ?? []).flatMap((one) => (one.kind === 'panel' ? [one.panelId] : [])));
        expect(suggested.length, `${name}'s suggestions`).toBeGreaterThan(0);
        for (const panelId of suggested) {
          expect(snapshot.panels.map((panel) => panel.id), `${name} suggests a panel it lacks`).toContain(
            panelId,
          );
        }
        expect(inbox.map((item) => item.title)).toContain(
          'Call the accountant back about the invoice numbering',
        );
      }
    });

    /**
     * Filing an Item re-asks the model about every Inbox Item with a captured
     * message, including a seeded one a visitor moved back - on a shared
     * account, a model call per Item for every filing anybody makes.
     */
    it('holds no item that filing another would send to the model', async () => {
      const cookie = await continueAsGuest();

      for (const workspace of await workspacesOf(cookie)) {
        const snapshot = await snapshotOf(cookie, workspace.id);
        expect(
          snapshot.items.filter((item) => item.capturedMessage !== null).map((item) => item.title),
          workspace.name,
        ).toEqual([]);
      }
    });

    it('gathers filed items onto filters that come back with what they ask for', async () => {
      const cookie = await continueAsGuest();
      const halcyon = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Halcyon Health').id);

      const personal = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Personal').id);
      const filters = personal.panels.filter((panel) => panel.kind === 'filter');

      expect(halcyon.panels.filter((panel) => panel.kind === 'filter')).toEqual([]);
      expect(filters.map((panel) => panel.name)).toEqual(['Due this week']);
      expect(filters[0]!.filter).toEqual({
        groupBy: 'none',
        sets: [[[{ field: 'dueDate', window: 'week', orOverdue: true }]]],
      });
      expect(personal.filings.some((one) => filters.some((panel) => panel.id === one.panelId))).toBe(false);
    });
  });

  /**
   * "Seed Gmail and Teams in the guest demo" (issue 773). Teams is stored
   * differently from Gmail (its source lives beside the column, which cannot
   * hold it), so what is claimed is what the ordinary read hands back, which
   * a list of statements cannot say.
   */
  describe('a guest finds Gmail and Teams at work', () => {
    it('hands back a seeded Gmail item and a seeded Teams item with their source and sender', async () => {
      const cookie = await continueAsGuest();
      const halcyon = await snapshotOf(cookie, named(await workspacesOf(cookie), 'Halcyon Health').id);

      const reply = halcyon.items.find((item) => item.title === 'Tell the clinics two weeks before the switch')!;
      const sara = halcyon.items.find((item) => item.title === 'Contract tests against the new booking API')!;

      expect([reply.source, reply.sender, reply.sourceLink]).toEqual([
        'gmail',
        'Els Maes',
        'https://demo.cockpit.invalid/gmail',
      ]);
      expect([sara.source, sara.sender, sara.sourceLink]).toEqual([
        'teams',
        'Tom Delrue',
        'https://demo.cockpit.invalid/teams',
      ]);
    });

    it('lists Gmail and Teams as connected in every workspace, no Claude Code routine, and none failing', async () => {
      const cookie = await continueAsGuest();
      const seeded = (await workspacesOf(cookie)).filter((one) => one.name !== FIRST_WORKSPACE_NAME);
      expect(seeded.length).toBe(2);

      for (const workspace of seeded) {
        const { sourceAccounts } = await read<{ sourceAccounts: SourceAccount[] }>(
          `http://cockpit.test/v1/workspaces/${workspace.id}/connections`,
          cookie,
        );
        expect(sourceAccounts.map((one) => one.connectorId).sort(), workspace.name).toEqual(['gmail', 'teams']);
        for (const account of sourceAccounts) {
          expect(account.failingBecause ?? null, `${workspace.name} ${account.connectorId}`).toBeNull();
        }
      }
    });

    /**
     * The nightly job re-arms the check of every account holding a pulled
     * connection, and the guest holds two Gmail ones. Checked, each would
     * ask Google about a mailbox that does not exist and mark the row failing -
     * so what is asked is that the night arms no alarm on the guest, leaves the
     * rows as they were, and that an alarm fired on the guest anyway queues no
     * check and arms none after it.
     */
    it('never checks the guest’s seeded connections, so its rows never fail', async () => {
      await continueAsGuest();
      const queued: unknown[] = [];
      const realQueue = env.ENRICHMENT;
      env.ENRICHMENT = {
        send: async (body: unknown) => void queued.push(body),
        sendBatch: async () => {},
      } as unknown as typeof env.ENRICHMENT;
      const alarmOf = () =>
        runInDurableObject(storeNamed(GUEST_ACCOUNT_NAME), (_instance, state) => state.storage.getAlarm());

      try {
        await handleScheduled({} as never, env);
        expect(await alarmOf()).toBeNull();

        // An alarm that fires anyway, with the account named.
        await runInDurableObject(storeNamed(GUEST_ACCOUNT_NAME), async (_instance, state) => {
          state.storage.kv.put('gmail-check-account', GUEST_ACCOUNT_NAME);
          await state.storage.setAlarm(Date.now());
        });
        await runDurableObjectAlarm(storeNamed(GUEST_ACCOUNT_NAME));
      } finally {
        env.ENRICHMENT = realQueue;
      }

      expect(queued.filter((job) => (job as { kind: string }).kind === 'check-a-pulled-connection')).toEqual([]);
      expect(await alarmOf()).toBeNull();
      const failing = await inStoreAsItIs(
        GUEST_ACCOUNT_NAME,
        (sql) => sql.exec('SELECT COUNT(*) AS n FROM connection_failures').one().n,
      );
      expect(failing).toBe(0);
    });
  });

  /**
   * The one way this can go wrong, and the reason every insert is guarded on
   * its parent as well as on itself. The guest account is shared and was live
   * before this change existed, so a visitor may have made a Workspace of their
   * own called `Personal` - and `workspaces` is unique on the live folded name.
   * An unguarded seed would fail that insert, take the whole change down with
   * it, and leave guest sign-in broken for everybody rather than for that one
   * name.
   *
   * Arranged by applying every change but this one by hand, which is the only
   * way to be in the state this is about: an account already opened, already
   * used, and not yet seeded.
   */
  describe('a workspace name a guest has already taken costs that workspace and nothing else', () => {
    it('still opens the account, and still lands everything the taken name does not hold', async () => {
      const changes = accountChanges(GUEST_ACCOUNT_NAME);
      // Named rather than counted, so a change appended after this one does
      // not quietly turn the arrangement into "already seeded".
      const seedAt = changes.findIndex((one) => one.name === '0026-guest-demo-seed');
      expect(seedAt, 'the seed is not in the change list').toBeGreaterThan(-1);
      await inStoreAsItIs(GUEST_ACCOUNT_NAME, (sql) => {
        sql.exec(
          `CREATE TABLE IF NOT EXISTS account_changes (
             name text PRIMARY KEY NOT NULL,
             applied_at text NOT NULL
           ) STRICT`,
        );
        for (const change of changes.slice(0, seedAt)) {
          for (const statement of change.statements) runStep(sql, statement);
          sql.exec(
            'INSERT INTO account_changes (name, applied_at) VALUES (?, ?)',
            change.name,
            '2026-09-09T00:00:00.000Z',
          );
        }
        // What the guest before this one made for themselves.
        sql.exec(
          `INSERT INTO workspaces (id, tenant_id, name, folded_name, color, position, created_at)
           VALUES ('ws-theirs', ?, 'Personal', 'personal', '#3a72c8', 1, '2026-09-09T00:00:00.000Z')`,
          GUEST_ACCOUNT_NAME,
        );
      });

      const cookie = await continueAsGuest();
      const workspaces = await workspacesOf(cookie);

      // Theirs, kept, and not a second one beside it.
      expect(workspaces.filter((one) => one.name === 'Personal').map((one) => one.id)).toEqual([
        'ws-theirs',
      ]);
      // Everything that does not hang off the taken name is still there.
      expect(workspaces.map((one) => one.name)).toEqual(expect.arrayContaining(['Halcyon Health']));
      const halcyon = await snapshotOf(cookie, named(workspaces, 'Halcyon Health').id);
      expect(halcyon.dashboards).toHaveLength(2);
      expect(halcyon.items.length).toBeGreaterThan(10);
      // And the workspace that was skipped took its whole subtree with it
      // rather than leaving dashboards nothing owns.
      const theirs = await snapshotOf(cookie, 'ws-theirs');
      expect(theirs.dashboards).toEqual([]);
      expect(theirs.items).toEqual([]);
    });
  });

  /**
   * "Guest demo: 94 Items over three Workspaces land on a list of errands: cut
   * to 40 over two and land on the cutover storyline" (issue 1974): every
   * capability the demonstration promises is reachable from it once it has
   * been reset, which is a read of the reset's result.
   */
  describe('after a reset the demo holds one of each capability it promises', () => {
    it('holds a whiteboard, a staged board, a parent with children, a waiting Item, a finished Item, a repeating Item, an attachment, a sectioned description, a Gmail row, a Teams row and a Claude run', async () => {
      const cookie = await continueAsGuest();
      const reset = await SELF.fetch('http://cockpit.test/v1/operator/guest/reset', {
        method: 'POST',
        headers: { authorization: 'Bearer test-operator-secret' },
      });
      expect(reset.status, await reset.clone().text()).toBe(200);
      const workspaces = (await workspacesOf(cookie)).filter((one) => one.name !== FIRST_WORKSPACE_NAME);
      const snapshots = await Promise.all(workspaces.map((one) => snapshotOf(cookie, one.id)));
      const finished = (
        await Promise.all(
          workspaces.map((one) => read<{ items: WorkspaceSnapshot['items'] }>(`http://cockpit.test/v1/workspaces/${one.id}/finished-items`, cookie)),
        )
      ).flatMap((one) => one.items);
      const items = snapshots.flatMap((one) => one.items);

      expect(snapshots.flatMap((one) => one.panels).some((panel) => panel.kind === 'whiteboard')).toBe(true);
      expect(snapshots.flatMap((one) => one.panels).some((panel) => panel.view === 'board' && panel.stageListId)).toBe(true);
      expect(snapshots.flatMap((one) => one.children ?? []).length).toBeGreaterThan(0);
      expect(items.some((item) => isWaiting(item))).toBe(true);
      expect(finished.length).toBeGreaterThan(0);
      expect(items.some((item) => item.repeatFrequency)).toBe(true);
      expect(snapshots.flatMap((one) => one.attachments).length).toBeGreaterThan(0);
      expect(items.some((item) => item.description?.includes('\n## '))).toBe(true);
      expect(items.some((item) => item.source === 'gmail')).toBe(true);
      expect(items.some((item) => item.source === 'teams')).toBe(true);
      expect(snapshots.flatMap((one) => one.agentRuns).length).toBeGreaterThan(0);
    });
  });
});

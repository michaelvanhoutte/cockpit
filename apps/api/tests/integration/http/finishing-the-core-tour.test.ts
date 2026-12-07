import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { ACCOUNT_WIDE, CORE_GUIDE, type WorkspaceSnapshot } from '@cockpit/shared';
import { DASHBOARD_ID, WORKSPACE_ID, asUser, inTheStore, seedRegister, signInAs, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: that the `core` guide is still accepted, as the driven tour once sent it,
 * and what the Workspace reads back afterwards, since deployed accounts hold such rows and a browser left open on an
 * older release may still send one ("Getting started: a new account on a computer is left to read the written
 * guide…", issue 2192; the tour itself was removed in issue 2240). The guide's own rules (the first settle stands, a
 * guest keeps none) are settled-guides.test.ts's.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const AT = '2026-12-06T10:00:00.000Z';
const LATER = '2026-12-06T10:05:00.000Z';

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID, issuedAt = AT) {
  const answer = await asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt, workspaceId, ...body }),
  });
  expect(answer.status, `${command}: ${await answer.clone().text()}`).toBe(200);
  return (await answer.json()) as { applied?: boolean };
}

async function snapshot(): Promise<WorkspaceSnapshot> {
  const response = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(response.status).toBe(200);
  return (await response.json()) as WorkspaceSnapshot;
}

/** A Panel, and an Item filed on it by capturing it there. */
async function aPanelWith(...messages: string[]) {
  const panelId = nextId();
  await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: 'Home', kind: 'items' });
  const ids: string[] = [];
  for (const message of messages) {
    const itemId = nextId();
    await send('capture_item', { itemId, message, panelIds: [panelId] });
    ids.push(itemId);
  }
  return { panelId, ids };
}

/** What the tour sends to leave: the guide settled, then a dismissal for each practice note. */
async function leave(how: 'finished' | 'skipped', notes: string[]) {
  await send('settle_guide', { workspaceId: ACCOUNT_WIDE, name: CORE_GUIDE, how });
  for (const itemId of notes) await send('set_dismissed', { itemId, dismissed: true });
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await signInAs();
  seq = 0;
});

describe('Onboarding', () => {
  describe('finishing or skipping the core tour settles the guide, takes the practice notes away and leaves what was filed', () => {
    it('settles finished, drops both practice notes, and keeps the filed Item on its Panel', async () => {
      const { panelId, ids } = await aPanelWith('Practice note', 'Practice note for Home', 'A mail I filed');
      const [first, second, filed] = ids as [string, string, string];
      await inTheStore((sql) => sql.exec("UPDATE items SET source = 'mail' WHERE id = ?", filed));

      await leave('finished', [first, second]);

      const read = await snapshot();
      expect(read.guides).toEqual([{ name: CORE_GUIDE, how: 'finished', settledAt: AT }]);
      expect(read.items.map((item) => item.id)).not.toContain(first);
      expect(read.items.map((item) => item.id)).not.toContain(second);
      expect(read.items.map((item) => item.id)).toContain(filed);
      expect(read.filings.some((filing) => filing.itemId === filed && filing.panelId === panelId)).toBe(true);
    });

    it('settles skipped after the first note, and drops only that note', async () => {
      const { ids } = await aPanelWith('Practice note', 'Something else');
      const [first, other] = ids as [string, string];

      await leave('skipped', [first]);

      const read = await snapshot();
      expect(read.guides).toEqual([{ name: CORE_GUIDE, how: 'skipped', settledAt: AT }]);
      expect(read.items.map((item) => item.id)).not.toContain(first);
      expect(read.items.map((item) => item.id)).toContain(other);
    });

    it('leaves the row as it was when the tour is replayed from the ? button and finished again', async () => {
      const { ids } = await aPanelWith('Practice note');
      await leave('finished', ids);

      const again = await send('settle_guide', { workspaceId: ACCOUNT_WIDE, name: CORE_GUIDE, how: 'finished' }, WORKSPACE_ID, LATER);
      await send('set_dismissed', { itemId: ids[0]!, dismissed: true }, WORKSPACE_ID, LATER);

      expect(again.applied).toBe(false);
      expect((await snapshot()).guides).toEqual([{ name: CORE_GUIDE, how: 'finished', settledAt: AT }]);
    });
  });
});

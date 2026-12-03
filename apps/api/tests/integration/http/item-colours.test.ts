import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: "Item colour: an Item can't carry
 * a mark of your own" (issue 2152). Which names are taken is the contract's
 * (packages/shared/tests/unit/commands.test.ts); what holds only against a real
 * store is that a colour set is written and read back by the Workspace's next
 * read, kept by a finished Item and when it is reopened, the same on every Panel
 * the Item is filed on, and that a name the contract refuses or an Item of
 * another Workspace writes nothing.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before, so none is stale by the clock. */
let tick = 0;
const nextAt = () => new Date(Date.UTC(2026, 11, 3, 10, 0, tick++)).toISOString();

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId, ...body }),
  });
}

async function anItem(workspaceId = WORKSPACE_ID): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message: 'Skyscrapers partnership' }, workspaceId)).status).toBe(200);
  return itemId;
}

async function storedColour(itemId: string): Promise<string | null> {
  return inTheStore((sql) => sql.exec<{ colour: string | null }>('SELECT colour FROM items WHERE id = ?', itemId).one().colour);
}

async function read(workspaceId = WORKSPACE_ID): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

const colourIn = (snapshot: { items: { id: string; colour: string | null }[] }, itemId: string) =>
  snapshot.items.find((item) => item.id === itemId)?.colour;

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
  tick = 0;
});

describe('Item editing', () => {
  describe('an Item’s colour is one of the eight or none, kept on the Item whichever Panel it is on', () => {
    it('set to green, the Workspace’s next read says green; a new Item has none', async () => {
      const itemId = await anItem();
      expect(colourIn(await read(), itemId)).toBeNull();

      expect((await send('set_item_colour', { itemId, colour: 'green' })).status).toBe(200);

      expect(colourIn(await read(), itemId)).toBe('green');
      expect(await storedColour(itemId)).toBe('green');
    });

    it('cleared, the next read says none', async () => {
      const itemId = await anItem();
      await send('set_item_colour', { itemId, colour: 'green' });

      expect((await send('set_item_colour', { itemId, colour: null })).status).toBe(200);

      expect(colourIn(await read(), itemId)).toBeNull();
      expect(await storedColour(itemId)).toBeNull();
    });

    it('a name that is not one of the eight is refused, and nothing is written', async () => {
      const itemId = await anItem();
      await send('set_item_colour', { itemId, colour: 'amber' });

      const refused = await send('set_item_colour', { itemId, colour: 'orange' });

      expect(refused.status).toBe(400);
      expect(await storedColour(itemId)).toBe('amber');
    });

    it('an Item of another Workspace is refused, and nothing is written', async () => {
      await alsoWorkspaces();
      const theirs = await anItem('ws-atlas');

      expect((await send('set_item_colour', { itemId: theirs, colour: 'green' })).status).toBe(404);

      expect(await storedColour(theirs)).toBeNull();
    });

    it('a finished Item keeps it, the finished-Items read returns it, and it is still there reopened', async () => {
      const itemId = await anItem();
      await send('set_item_colour', { itemId, colour: 'violet' });

      expect((await send('set_done', { itemId, done: true })).status).toBe(200);
      const finished = (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/finished-items`)).json()) as {
        items: { id: string; colour: string | null }[];
      };
      expect(colourIn(finished, itemId)).toBe('violet');

      expect((await send('set_done', { itemId, done: false })).status).toBe(200);
      expect(colourIn(await read(), itemId)).toBe('violet');
    });

    it('an Item filed on two Panels has one colour, shown on both', async () => {
      const first = nextId();
      const second = nextId();
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: first, name: 'First', kind: 'items' })).status).toBe(200);
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: second, name: 'Second', kind: 'items' })).status).toBe(200);
      const itemId = nextId();
      expect((await send('capture_item', { itemId, message: 'Skyscrapers partnership', panelIds: [first] })).status).toBe(200);
      expect((await send('add_item_to_panel', { itemId, panelId: second, order: [itemId] })).status).toBe(200);

      await send('set_item_colour', { itemId, colour: 'sky' });

      const snapshot = await read();
      expect(snapshot.items.filter((item) => item.id === itemId)).toHaveLength(1);
      expect(colourIn(snapshot, itemId)).toBe('sky');
      expect(snapshot.filings.filter((filing) => filing.itemId === itemId).map((filing) => filing.panelId).sort()).toEqual([first, second].sort());
    });
  });
});

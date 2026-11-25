import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: "Item categories: an Item can't be
 * given a category" (issue 1997). Which categories are taken, trimmed and how
 * long, is L1 (packages/shared/tests/unit/commands.test.ts); what holds only
 * against a real store is that a category set is written and read back by the
 * Workspace's next read, that clearing it reads as none, and that an Item of
 * another Workspace is refused with nothing written.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before, so none is stale by the clock. */
let tick = 0;
const nextAt = () => new Date(Date.UTC(2026, 10, 25, 10, 0, tick++)).toISOString();

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId, ...body }),
  });
}

async function anItem(workspaceId = WORKSPACE_ID): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message: 'Waarom hagel vooral in de zomer valt' }, workspaceId)).status).toBe(200);
  return itemId;
}

async function storedCategory(itemId: string): Promise<string | null> {
  return inTheStore((sql) => sql.exec<{ category: string | null }>('SELECT category FROM items WHERE id = ?', itemId).one().category);
}

async function read(workspaceId = WORKSPACE_ID): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
  tick = 0;
});

describe('Item editing', () => {
  describe('an Item’s category is what was last set, or none', () => {
    it('set to Natuur, the Workspace’s next read says Natuur', async () => {
      const itemId = await anItem();

      expect((await send('set_item_category', { itemId, category: 'Natuur' })).status).toBe(200);

      expect((await read()).items.find((item) => item.id === itemId)?.category).toBe('Natuur');
    });

    it('cleared, the Workspace’s next read says none', async () => {
      const itemId = await anItem();
      await send('set_item_category', { itemId, category: 'Natuur' });
      expect(await storedCategory(itemId)).toBe('Natuur');

      expect((await send('set_item_category', { itemId, category: null })).status).toBe(200);

      expect((await read()).items.find((item) => item.id === itemId)?.category).toBeNull();
    });

    it('an Item of another Workspace is refused, and nothing is written', async () => {
      await alsoWorkspaces();
      const theirs = await anItem('ws-atlas');

      expect((await send('set_item_category', { itemId: theirs, category: 'Natuur' })).status).toBe(404);

      expect(await storedCategory(theirs)).toBeNull();
    });
  });
});

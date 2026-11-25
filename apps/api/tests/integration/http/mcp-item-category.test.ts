import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { Item } from '@cockpit/shared';
import { WORKSPACE_ID, asUser, seedRegister, startFromEmpty, withoutTheGuide } from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

/**
 * Integration level, through the whole Worker: a connected app sees and sets an
 * Item's category ("Item categories: connected apps can't see or set an Item's
 * category", issue 1999). Only the real tool path shows that `find_items` reads
 * the stored column and that `create_item` and `update_item` reach the store
 * through the form's own `set_item_category`. How the argument is read against
 * the category's limits is the contract's own (`itemCategorySchema`), proved in
 * packages/shared.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
});

afterEach(() => {
  vi.useRealTimers();
});

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function anItem(message: string): Promise<string> {
  const itemId = nextId();
  const sent = await asUser(`${ORIGIN}/v1/commands/capture_item`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: '2026-01-01T00:00:00.000Z', workspaceId: WORKSPACE_ID, itemId, message }),
  });
  expect(sent.status).toBe(200);
  return itemId;
}

async function items(): Promise<Item[]> {
  const read = await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  return ((await read.json()) as { items: Item[] }).items;
}

async function categoryOf(itemId: string): Promise<string | null> {
  const found = (await items()).find((item) => item.id === itemId);
  if (!found) throw new Error(`item ${itemId} is not in the snapshot`);
  return found.category;
}

async function call(token: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const textOf = (answer: ToolAnswer) => answer.content[0]!.text;

describe('MCP connections', () => {
  describe('finding items reports each one’s category', () => {
    it('says Category: Natuur for an item with Natuur, and Category: none for one with none', async () => {
      const { token } = await connected();
      const withOne = await anItem('Waarom hagel vooral in de zomer valt');
      await anItem('Ring the plumber');
      expect((await call(token, 'update_item', { id: withOne, category: 'Natuur' })).isError).toBeFalsy();

      const found = textOf(await call(token, 'find_items', {}));

      const blocks = found.split('\n\n---\n\n');
      expect(blocks.find((block) => block.includes('Waarom hagel'))).toContain('Category: Natuur');
      expect(blocks.find((block) => block.includes('Ring the plumber'))).toContain('Category: none');
    });
  });

  describe('creating or updating an item sets its category through the form’s command', () => {
    it('creates an item with Natuur, which the Workspace read then says', async () => {
      const { token } = await connected();
      const known = new Set((await items()).map((item) => item.id));

      const made = await call(token, 'create_item', { message: 'Waarom hagel vooral in de zomer valt', category: '  Natuur ' });

      expect(made.isError).toBeFalsy();
      const created = (await items()).filter((item) => !known.has(item.id));
      expect(created.map((item) => item.category)).toEqual(['Natuur']);
    });

    it('updates it to Wiskunde, then to none, which reads Wiskunde and then no category', async () => {
      const { token } = await connected();
      const itemId = await anItem('Breuken oefenen');

      const set = await call(token, 'update_item', { id: itemId, category: 'Wiskunde' });
      expect(set.isError).toBeFalsy();
      expect(textOf(set)).toContain('category Wiskunde');
      expect(await categoryOf(itemId)).toBe('Wiskunde');

      const cleared = await call(token, 'update_item', { id: itemId, category: null });
      expect(cleared.isError).toBeFalsy();
      expect(textOf(cleared)).toContain('category none');
      expect(await categoryOf(itemId)).toBeNull();
    });

    it('keeps the spelling the Item has when an update asks for the same category in other capitals', async () => {
      const { token } = await connected();
      const itemId = await anItem('Breuken oefenen');
      await call(token, 'update_item', { id: itemId, category: 'Natuur' });

      const again = await call(token, 'update_item', { id: itemId, category: 'natuur' });

      expect(again.isError).toBeFalsy();
      expect(await categoryOf(itemId)).toBe('Natuur');
    });

    it('refuses 41 characters naming the limit, and writes nothing', async () => {
      const { token } = await connected();
      const itemId = await anItem('Breuken oefenen');
      await call(token, 'update_item', { id: itemId, category: 'Wiskunde' });
      const tooLong = 'x'.repeat(41);

      const updated = await call(token, 'update_item', { id: itemId, category: tooLong, priority: 'high' });
      const before = (await items()).length;
      const created = await call(token, 'create_item', { message: 'Nog een notitie', category: tooLong });

      expect(updated.isError).toBe(true);
      expect(textOf(updated)).toContain('at most 40 characters');
      expect((await items()).find((item) => item.id === itemId)).toMatchObject({ category: 'Wiskunde', priority: null });
      expect(created.isError).toBe(true);
      expect(textOf(created)).toContain('at most 40 characters');
      expect((await items()).length).toBe(before);
    });

    it('leaves the category as it was when an update does not give the field', async () => {
      const { token } = await connected();
      const itemId = await anItem('Breuken oefenen');
      await call(token, 'update_item', { id: itemId, category: 'Wiskunde' });

      const changed = await call(token, 'update_item', { id: itemId, priority: 'low' });

      expect(changed.isError).toBeFalsy();
      expect(await categoryOf(itemId)).toBe('Wiskunde');
    });
  });
});

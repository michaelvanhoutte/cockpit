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
 * Item's colour ("Item colour: an Item can't carry a mark of your own", issue
 * 2152). Only the real tool path shows that `find_items` reads the stored
 * column and that `create_item` and `update_item` reach the store through the
 * form's own `set_item_colour`.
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

async function colourOf(itemId: string): Promise<string | null> {
  const found = (await items()).find((item) => item.id === itemId);
  if (!found) throw new Error(`item ${itemId} is not in the snapshot`);
  return found.colour;
}

async function call(token: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const textOf = (answer: ToolAnswer) => answer.content[0]!.text;

describe('MCP connections', () => {
  describe('finding items reports each one’s colour', () => {
    it('says Colour: green for a green item, and Colour: none for one with none', async () => {
      const { token } = await connected();
      const green = await anItem('Skyscrapers partnership');
      await anItem('Ring the plumber');
      expect((await call(token, 'update_item', { id: green, colour: 'green' })).isError).toBeFalsy();

      const found = textOf(await call(token, 'find_items', {}));

      const blocks = found.split('\n\n---\n\n');
      expect(blocks.find((block) => block.includes('Skyscrapers'))).toContain('Colour: green');
      expect(blocks.find((block) => block.includes('Ring the plumber'))).toContain('Colour: none');
    });
  });

  describe('creating or updating an item sets its colour through the form’s command', () => {
    it('creates an item with a colour, which the Workspace read then says', async () => {
      const { token } = await connected();
      const known = new Set((await items()).map((item) => item.id));

      const made = await call(token, 'create_item', { message: 'Skyscrapers partnership', colour: 'rose' });

      expect(made.isError).toBeFalsy();
      const created = (await items()).filter((item) => !known.has(item.id));
      expect(created.map((item) => item.colour)).toEqual(['rose']);
    });

    it('updates it to teal, then clears it with an empty string and with null', async () => {
      const { token } = await connected();
      const itemId = await anItem('Skyscrapers partnership');

      const set = await call(token, 'update_item', { id: itemId, colour: 'teal' });
      expect(set.isError).toBeFalsy();
      expect(textOf(set)).toContain('colour teal');
      expect(await colourOf(itemId)).toBe('teal');

      const emptied = await call(token, 'update_item', { id: itemId, colour: '' });
      expect(emptied.isError).toBeFalsy();
      expect(textOf(emptied)).toContain('colour none');
      expect(await colourOf(itemId)).toBeNull();

      await call(token, 'update_item', { id: itemId, colour: 'teal' });
      const cleared = await call(token, 'update_item', { id: itemId, colour: null });
      expect(cleared.isError).toBeFalsy();
      expect(await colourOf(itemId)).toBeNull();
    });

    it('leaves the colour as it was when an update does not give the field', async () => {
      const { token } = await connected();
      const itemId = await anItem('Skyscrapers partnership');
      await call(token, 'update_item', { id: itemId, colour: 'amber' });

      const changed = await call(token, 'update_item', { id: itemId, priority: 'low' });

      expect(changed.isError).toBeFalsy();
      expect(await colourOf(itemId)).toBe('amber');
    });

    it('refuses a name that is not one of the eight, naming the eight, and writes nothing', async () => {
      const { token } = await connected();
      const itemId = await anItem('Skyscrapers partnership');
      await call(token, 'update_item', { id: itemId, colour: 'sky' });
      const before = (await items()).length;

      const updated = await call(token, 'update_item', { id: itemId, colour: 'orange', priority: 'high' });
      const created = await call(token, 'create_item', { message: 'Nog een notitie', colour: 'orange' });

      expect(updated.isError).toBe(true);
      expect(textOf(updated)).toContain('slate, teal, green, amber, rose, violet, sky, grey');
      expect((await items()).find((item) => item.id === itemId)).toMatchObject({ colour: 'sky', priority: null });
      expect(created.isError).toBe(true);
      expect((await items()).length).toBe(before);
    });

    it('says nothing changed when the item already has the colour asked for', async () => {
      const { token } = await connected();
      const itemId = await anItem('Skyscrapers partnership');
      await call(token, 'update_item', { id: itemId, colour: 'grey' });

      const again = await call(token, 'update_item', { id: itemId, colour: 'grey' });

      expect(again.isError).toBeFalsy();
      expect(textOf(again)).toContain('Already so');
      expect(await colourOf(itemId)).toBe('grey');
    });
  });
});

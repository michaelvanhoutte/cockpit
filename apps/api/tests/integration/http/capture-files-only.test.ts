import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { TITLE_LENGTH, type CommandName, type CommandPayload, type PossibleDuplicate } from '@cockpit/shared';
import {
  ACCOUNT_NAME,
  OTHER_USER_ID,
  WORKSPACE_ID,
  asUser,
  inStoreAsItIs,
  seedRegister,
  signInAs,
  startFromEmpty,
} from '../seed.js';

/**
 * Integration level: a real store, a real schema and the real Worker
 * (`SELF.fetch`, via `asUser`), so the route, its validation, the write and the
 * queue this Worker declares all run. **These rules need the real interface**:
 * that a capture with neither words nor files comes back as a refusal and
 * stores nothing, and that the Item is made with the title the first file's name
 * gives it, are only true of what the route and the store do together; whether
 * the title is cut right is the shared package's own unit case. The model and
 * the reader of meaning are the two horizontal dependencies, faked at the
 * binding and the network as the neighbouring files do.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

type Capture = CommandPayload<'capture_item'>;

async function postChange<N extends CommandName>(name: N, payload: CommandPayload<N>) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

const aFile = (name: string, type = 'image/png') => ({ id: nextId(), name, type });

function capture(over: Partial<Capture>): Capture {
  return {
    commandId: nextId(),
    issuedAt: '2026-12-03T14:22:10.000Z',
    workspaceId: WORKSPACE_ID,
    itemId: nextId(),
    message: '',
    ...over,
  };
}

/** What the store holds for an Item: its two texts and the words it kept as said. */
async function storedItem(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ title: string; description: string | null; captured_message: string | null }>(
        'SELECT title, description, captured_message FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  return rows[0] ?? null;
}

async function duplicatesIn(): Promise<PossibleDuplicate[]> {
  const response = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { duplicates: PossibleDuplicate[] }).duplicates;
}

async function theHistoryOf(itemId: string) {
  const response = await asUser(`http://cockpit.test/v1/items/${itemId}/rewrite-history`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { entries: { status: string; message?: string | null }[] }).entries;
}

/** Every text the reader of meaning was handed. */
let read: string[] = [];

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  read = [];
  await signInAs();
  await signInAs(OTHER_USER_ID);
});

afterEach(() => {
  Reflect.deleteProperty(env as unknown as Record<string, unknown>, 'AI');
  env.EMBEDDINGS_STAND_IN = '';
  env.ANTHROPIC_API_KEY = '';
  vi.unstubAllGlobals();
});

describe('Capture', () => {
  describe('a capture holding only files becomes an Item titled with its first file’s name, and keeps no words', () => {
    it.each([
      {
        situation: 'one screenshot',
        files: [aFile('Screenshot_20261203-142210.png')],
        titled: 'Screenshot_20261203-142210.png',
      },
      {
        situation: 'a PDF, then an image',
        files: [aFile('Quote kitchen.pdf', 'application/pdf'), aFile('photo.png')],
        titled: 'Quote kitchen.pdf',
      },
      {
        situation: 'a file name over the title cap',
        files: [aFile(`${'long-name-'.repeat(22)}.png`)],
        titled: `${'long-name-'.repeat(22)}.png`.slice(0, TITLE_LENGTH),
      },
    ])('$situation', async ({ files, titled }) => {
      const itemId = nextId();

      const response = await postChange('capture_item', capture({ itemId, files }));

      expect(response.status).toBe(200);
      expect(await storedItem(itemId)).toEqual({ title: titled, description: null, captured_message: null });
    });

    it('is an Inbox row in the Workspace, as any capture is', async () => {
      const itemId = nextId();
      await postChange('capture_item', capture({ itemId, files: [aFile('Screenshot_20261203-142210.png')] }));

      const response = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);

      const held = (await response.json()) as { items: { id: string; title: string }[] };
      expect(held.items.find((item) => item.id === itemId)?.title).toBe('Screenshot_20261203-142210.png');
    });

    it('still names a capture with words by them, files or not', async () => {
      const itemId = nextId();

      await postChange('capture_item', capture({ itemId, message: 'Ring the plumber', files: [aFile('photo.png')] }));

      expect(await storedItem(itemId)).toEqual({ title: 'Ring the plumber', description: null, captured_message: 'Ring the plumber' });
    });
  });

  describe('a capture with neither words nor files is refused, and nothing is stored', () => {
    it.each([
      { situation: 'no words and no files named', over: { message: '' } },
      { situation: 'blanks and no files named', over: { message: '   ' } },
      { situation: 'no words and an empty list of files', over: { message: '', files: [] } },
    ])('$situation', async ({ over }) => {
      const itemId = nextId();

      const response = await postChange('capture_item', capture({ itemId, ...over }));

      expect(response.status).toBe(400);
      const held = (await (await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { items: { id: string }[] };
      expect(held.items.some((item) => item.id === itemId)).toBe(false);
    });
  });

  describe('with no model key, a capture holding only files keeps its file name as the title and says nothing was enriched', () => {
    it('records that the reading left it as it was', async () => {
      const itemId = nextId();
      await postChange('capture_item', capture({ itemId, files: [aFile('Screenshot_20261203-142210.png')] }));

      await vi.waitFor(async () => expect((await theHistoryOf(itemId))[0]?.status).toBe('left-as-is'), { timeout: 15_000, interval: 50 });

      expect((await storedItem(itemId))?.title).toBe('Screenshot_20261203-142210.png');
    });
  });

  describe('a capture holding only files is not checked for duplicates, since each would be titled by a file name', () => {
    const NOVY = 'part 11 audit trail question for novy';

    it('is never handed to the reader of meaning, and is flagged against nothing', async () => {
      (env as unknown as { AI: unknown }).AI = {
        run: async (_model: string, input: { text: string[] }) => {
          read.push(input.text[0]!);
          return { data: [[1, 0]] };
        },
      };
      await postChange('capture_item', capture({ files: [aFile('Screenshot_20261203-142210.png')] }));
      await postChange('capture_item', capture({ files: [aFile('Screenshot_20261203-142211.png')] }));
      // A capture with words behind them is read, which is what shows the two before it had their turn.
      await postChange('capture_item', capture({ message: NOVY }));
      await vi.waitFor(() => expect(read.length).toBeGreaterThanOrEqual(1), { timeout: 15_000, interval: 50 });
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(read.every((text) => text.includes('novy'))).toBe(true);
      expect(await duplicatesIn()).toEqual([]);
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import type { CommandName, CommandPayload } from '@cockpit/shared';
import { MOST_IMAGE_BYTES } from '../../../src/jobs/capture-images.js';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inStoreAsItIs } from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';
import { aModelThatReads, asked, historyOf, isACleanUp, nextId, postChange, theModelIs, type SentBlock } from './note-cleanup.support.js';

/**
 * Integration level: a chat screenshot in a new capture is read like a note ("Capture: a captured chat screenshot is never
 * seen by the reading", issue 2149). The capture comes in through the real route or the connected-app route, the screenshot
 * is uploaded through the real upload route into a real bucket, the job is the one the queue hands over (handleQueue),
 * and the store is real; what is faked is the model, at the network. The queue is held, so a case hands over what it sent and
 * reads the delay it asked for. Whether the real model reads a screenshot as asked is the contract tier's
 * (apps/api/tests/contract/clean-up-a-note.v25.test.ts).
 */

aModelThatReads();

const DAY = '2026-12-03T14:22:10.000Z';
const FILE_NAME = 'Screenshot_20261203-142210.png';

/** What the model answers about Els Maes's screenshot. */
const ELS = {
  language: 'English',
  chat: { isChat: true, app: 'WhatsApp', sender: 'Els Maes', messages: 'Can you send me the March invoice before Friday?' },
  title: 'Send Els the March invoice',
  message: 'Els Maes asked on WhatsApp: "Can you send me the March invoice before Friday?" Send her the March invoice.',
  readings: [],
  dueDate: '2026-12-04',
  nextAction: 'Send the March invoice to Els',
};

/** What the queue was told to send, with the delay it was told to wait. */
let held: { job: EnrichmentJob; delaySeconds: number | undefined }[] = [];
let realQueue: typeof env.ENRICHMENT;

beforeEach(() => {
  held = [];
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (body: EnrichmentJob, options?: { delaySeconds?: number }) => void held.push({ job: body, delaySeconds: options?.delaySeconds }),
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
  theModelIs({ says: ELS });
});

afterEach(() => {
  env.ENRICHMENT = realQueue;
  Reflect.deleteProperty(env as unknown as Record<string, unknown>, 'AI');
  env.EMBEDDINGS_STAND_IN = '';
});

type CleanUp = Extract<EnrichmentJob, { kind: 'clean-up-a-note' }>;

const cleanUpsOf = (itemId: string) => held.filter((one) => one.job.kind === 'clean-up-a-note' && one.job.itemId === itemId).map((one) => ({ ...one, job: one.job as CleanUp }));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG's opening bytes, then one that says which image it is, so the order the model was sent them in can be read back. */
const image = (which: number, size = 9) => {
  const bytes = new Uint8Array(size).fill(which);
  bytes.set(PNG_SIGNATURE);
  return bytes;
};
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const aFile = (name: string, type = 'image/png') => ({ id: nextId(), name, type });

/** A capture holding the files it names, and no words unless it is given some. */
async function captured(files: { id: string; name: string; type: string }[], message = ''): Promise<string> {
  const itemId = nextId();
  const response = await postChange('capture_item', {
    commandId: nextId(),
    issuedAt: DAY,
    workspaceId: WORKSPACE_ID,
    itemId,
    message,
    files,
    timeZone: 'Europe/Brussels',
  });
  expect(response.status).toBe(200);
  return itemId;
}

/** Uploads one file to an Item through the real route, under the id the capture announced. */
async function upload(itemId: string, file: { id: string; name: string; type: string }, bytes: Uint8Array) {
  const response = await asUser(`http://cockpit.test/v1/items/${itemId}/attachments`, {
    method: 'POST',
    headers: {
      'content-type': file.type,
      'x-attachment-id': file.id,
      'x-command-id': nextId(),
      'x-issued-at': DAY,
      'x-workspace-id': WORKSPACE_ID,
      'x-filename': encodeURIComponent(file.name),
    },
    body: bytes,
  });
  expect(response.status).toBe(201);
}

/** The clean-up the capture queued, waiting for the case to hand it over. */
async function theJobFor(itemId: string): Promise<CleanUp> {
  await vi.waitFor(() => expect(cleanUpsOf(itemId).length).toBeGreaterThan(0), { timeout: 10_000, interval: 25 });
  return cleanUpsOf(itemId)[0]!.job;
}

/** The job handed over as the queue would, on its `attempts`-th delivery; whether it asked to be tried again. */
async function delivered(job: EnrichmentJob, attempts = 1): Promise<{ retried: boolean }> {
  let retried = false;
  await handleQueue(
    {
      queue: 'cockpit-enrichment',
      messages: [
        {
          id: crypto.randomUUID(),
          timestamp: new Date('2026-12-03T14:22:20.000Z'),
          body: job,
          attempts,
          ack: () => {},
          retry: () => void (retried = true),
        },
      ],
      ackAll: () => {},
      retryAll: () => {},
    } as unknown as Parameters<typeof handleQueue>[0],
    env,
  );
  return { retried };
}

/** The Item as the store holds it. */
async function stored(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{
        title: string;
        description: string | null;
        next_action: string | null;
        due_date: string | null;
        captured_message: string | null;
        source_connector: string | null;
        sender: string | null;
        source_id: string | null;
        source_link: string | null;
      }>(
        'SELECT title, description, next_action, due_date, captured_message, source_connector, sender, source_id, source_link FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  const row = rows[0]!;
  return {
    title: row.title,
    description: row.description,
    nextAction: row.next_action,
    dueDate: row.due_date,
    capturedMessage: row.captured_message,
    source: row.source_connector ?? 'internal',
    sender: row.sender,
    sourceId: row.source_id,
    link: row.source_link,
  };
}

const changesTo = (itemId: string) =>
  inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ name: string }>(
        "SELECT name FROM commands WHERE tenant_id = ? AND json_extract(payload, '$.itemId') = ? AND name NOT IN ('capture_item', 'add_attachment') ORDER BY received_at",
        ACCOUNT_NAME,
        itemId,
      )
      .toArray(),
  ).then((rows) => rows.map((row) => row.name));

/** The images the model was sent with its last clean-up call, as the bytes they carried first. */
function imagesSent(): number[] {
  const content = asked.filter(isACleanUp).at(-1)?.content;
  return typeof content === 'string' || content === undefined
    ? []
    : content.filter((block): block is Extract<SentBlock, { type: 'image' }> => block.type === 'image').map((block) => atob(block.source.data).charCodeAt(PNG_SIGNATURE.length));
}

const wordsSent = () => {
  const content = asked.filter(isACleanUp).at(-1)?.content;
  return typeof content === 'string' ? content : content?.filter((block): block is Extract<SentBlock, { type: 'text' }> => block.type === 'text').map((block) => block.text).join('\n');
};

describe('Capture', () => {
  describe('the reading reads the images a capture announced, once they are stored', () => {
    it('reads on the first delivery where the upload landed first, handing the model the image before the words', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(imagesSent()).toEqual([1]);
      expect(wordsSent()).toBe('(The person typed no words with the images.)');
      expect(cleanUpsOf(itemId)).toHaveLength(1);
      expect((await stored(itemId)).title).toBe('Send Els the March invoice');
    });

    it('sends itself again with a delay where the reading runs before the upload, and reads once the image lands', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      const first = await theJobFor(itemId);

      await delivered(first);

      expect(asked.filter(isACleanUp)).toHaveLength(0);
      expect(cleanUpsOf(itemId)).toHaveLength(2);
      expect(cleanUpsOf(itemId)[1]).toMatchObject({ delaySeconds: 5, job: { waited: 1, attemptId: first.attemptId, images: [file.id] } });
      expect((await stored(itemId)).title).toBe(FILE_NAME);
      // Still pending: nothing has settled the attempt it was queued as.
      expect((await historyOf(itemId)).map((entry) => entry.status)).toEqual(['pending']);

      await upload(itemId, file, image(1));
      await delivered(cleanUpsOf(itemId)[1]!.job);

      expect(imagesSent()).toEqual([1]);
      expect((await stored(itemId)).title).toBe('Send Els the March invoice');
    });

    it('waits longer each time, and reads without the image after the last wait, a wordless capture keeping its file name', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      let job = await theJobFor(itemId);

      for (let waited = 0; waited < 6; waited += 1) {
        await delivered(job);
        job = cleanUpsOf(itemId).at(-1)!.job;
      }
      expect(cleanUpsOf(itemId).map((one) => one.delaySeconds).slice(1)).toEqual([5, 15, 40, 100, 200, 240]);

      await delivered(job);

      expect(cleanUpsOf(itemId)).toHaveLength(7);
      expect(asked.filter(isACleanUp)).toHaveLength(0);
      expect((await stored(itemId)).title).toBe(FILE_NAME);
      // Settled, not left at Pending.
      const [last] = await historyOf(itemId);
      expect(last?.status).toBe('left-as-is');
    });

    it('reads a capture with words from the words alone after the last wait', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file], 'Els wants the invoice');
      const job = { ...(await theJobFor(itemId)), waited: 6 };
      theModelIs({ says: { language: 'English', title: 'Send Els the invoice', message: 'Els wants the invoice.', readings: [] } });

      await delivered(job);

      expect(imagesSent()).toEqual([]);
      expect(wordsSent()).toBe('Els wants the invoice');
      expect((await stored(itemId)).title).toBe('Send Els the invoice');
    });

    it('still tries a failed call three more times after waiting, as the queue counts its own deliveries', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));
      const waited = { ...(await theJobFor(itemId)), waited: 2 };
      theModelIs('fails');

      const early = await delivered(waited, 1);
      const last = await delivered(waited, 4);

      expect(early.retried).toBe(true);
      expect(last.retried).toBe(true);
      // The last try reads what it can and still asks to be tried, as a failed call always has.
      expect(cleanUpsOf(itemId)).toHaveLength(1);
    });

    it('sends the first three of five images, in order', async () => {
      const files = [1, 2, 3, 4, 5].map((which) => aFile(`shot-${which}.png`));
      const itemId = await captured(files);
      for (const [at, file] of files.entries()) await upload(itemId, file, image(at + 1));

      const job = await theJobFor(itemId);
      await delivered(job);

      expect(job.images).toEqual(files.slice(0, 3).map((file) => file.id));
      expect(imagesSent()).toEqual([1, 2, 3]);
    });

    it('sends neither an image over 5 MB as it is sent (a file a third smaller) nor a PDF, and one at the limit goes', async () => {
      const big = aFile('big.png');
      const pdf = aFile('quote.pdf', 'application/pdf');
      const small = aFile('small.png');
      const itemId = await captured([pdf, big, small]);
      await upload(itemId, pdf, image(7));
      await upload(itemId, big, image(8, MOST_IMAGE_BYTES + 1));
      await upload(itemId, small, image(9));

      await delivered(await theJobFor(itemId));

      expect(imagesSent()).toEqual([9]);

      const atTheLimit = aFile('limit.png');
      const second = await captured([atTheLimit]);
      await upload(second, atTheLimit, image(6, MOST_IMAGE_BYTES));

      await delivered(await theJobFor(second));

      expect(imagesSent()).toEqual([6]);
      const content = asked.filter(isACleanUp).at(-1)?.content;
      const data = typeof content === 'string' || content === undefined ? '' : content.filter((block): block is Extract<SentBlock, { type: 'image' }> => block.type === 'image')[0]!.source.data;
      expect(data.length).toBeLessThanOrEqual(5 * 1024 * 1024);
    });

    it('sends an image as the type its bytes show and leaves out one whose bytes are no image, so neither fails the call', async () => {
      const jpeg = aFile('really-a-jpeg.png');
      const noImage = aFile('not-an-image.png');
      const itemId = await captured([jpeg, noImage]);
      await upload(itemId, jpeg, Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 3]));
      await upload(itemId, noImage, new Uint8Array(9).fill(7));

      await delivered(await theJobFor(itemId));

      const content = asked.filter(isACleanUp).at(-1)?.content;
      const sent = typeof content === 'string' || content === undefined ? [] : content.filter((block): block is Extract<SentBlock, { type: 'image' }> => block.type === 'image');
      expect(sent.map((block) => block.source.media_type)).toEqual(['image/jpeg']);
    });

    it('reads a screenshot an app attached over MCP on the first delivery, and keeps an app’s own title', async () => {
      const { token } = await connected();
      const said = await mcp(token, 'tools/call', {
        name: 'create_item',
        arguments: { message: 'Forward from Els', workspace: 'Workspace 1', add_files: [{ name: 'els.png', content_type: 'image/png', content_base64: base64(image(4)) }] },
      });
      expect(said.status).toBe(200);
      await vi.waitFor(() => expect(held.some((one) => one.job.kind === 'clean-up-a-note')).toBe(true), { timeout: 10_000, interval: 25 });
      const job = held.find((one) => one.job.kind === 'clean-up-a-note')!.job as CleanUp;
      expect(job.images).toHaveLength(1);

      await delivered(job);

      expect(imagesSent()).toEqual([4]);
      expect(await stored(job.itemId)).toMatchObject({ title: ELS.title, source: 'chat-whatsapp', sender: 'Els Maes' });

      const titled = await mcp(token, 'tools/call', {
        name: 'create_item',
        arguments: { message: 'Forward from Els', title: 'My own title', workspace: 'Workspace 1', add_files: [{ name: 'els.png', content_type: 'image/png', content_base64: base64(image(5)) }] },
      });
      expect(titled.status).toBe(200);
      await vi.waitFor(() => expect(held.filter((one) => one.job.kind === 'clean-up-a-note')).toHaveLength(2), { timeout: 10_000, interval: 25 });
      expect((held.filter((one) => one.job.kind === 'clean-up-a-note')[1]!.job as CleanUp).images).toBeUndefined();
    });

    it('writes nothing once the Item is dismissed while the reading waits', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      const first = await theJobFor(itemId);
      await delivered(first);
      const response = await postChange('set_dismissed', { commandId: nextId(), issuedAt: '2026-12-03T14:22:15.000Z', workspaceId: WORKSPACE_ID, itemId, dismissed: true });
      expect(response.status).toBe(200);

      await delivered(cleanUpsOf(itemId)[1]!.job);

      expect(asked.filter(isACleanUp)).toHaveLength(0);
      expect(await stored(itemId)).toMatchObject({ title: FILE_NAME, source: 'internal', description: null });
      expect(cleanUpsOf(itemId)).toHaveLength(2);
    });
  });

  describe('a chat screenshot’s reading sets the texts, the stated fields and the row’s source', () => {
    it('writes the title, description, Next action and due date, and makes the row WhatsApp from Els Maes with nothing to open', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toEqual({
        title: 'Send Els the March invoice',
        description: ELS.message,
        nextAction: 'Send the March invoice to Els',
        dueDate: '2026-12-04',
        capturedMessage: ELS.chat.messages,
        source: 'chat-whatsapp',
        sender: 'Els Maes',
        sourceId: itemId,
        link: null,
      });
      // The source and both texts are one change, so the device hears of them once; the date is the reading's own after it.
      expect(await changesTo(itemId)).toEqual(['read_pasted_link', 'propose_item_fields']);
      const names = ((await (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { sourceNames: Record<string, string> }).sourceNames;
      expect(names['chat-whatsapp']).toBe('WhatsApp');
      expect(names.chat).toBe('Chat');
    });

    it('keeps the words typed beside the screenshot as the note under her messages', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file], 'no rush, after the holidays');
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect((await stored(itemId)).capturedMessage).toBe(`${ELS.chat.messages}\n\nMy note, typed when saving this message:\nno rush, after the holidays`);
      expect(wordsSent()).toBe('no rush, after the holidays');
    });

    it('reads a chat whose app was not told as Chat from the same sender', async () => {
      theModelIs({ says: { ...ELS, chat: { ...ELS.chat, app: 'Chat' } } });
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toMatchObject({ source: 'chat', sender: 'Els Maes' });
    });

    it('reads an app outside the list as Chat', async () => {
      theModelIs({ says: { ...ELS, chat: { ...ELS.chat, app: 'Viber' } } });
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toMatchObject({ source: 'chat', sender: 'Els Maes' });
    });

    it('leaves a plain note with the texts written where no sender could be read', async () => {
      theModelIs({ says: { ...ELS, chat: { ...ELS.chat, sender: '' } } });
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toMatchObject({ title: ELS.title, description: ELS.message, source: 'internal', sender: null, sourceId: null, link: null });
      expect(await changesTo(itemId)).toEqual(['propose_item_texts', 'propose_item_fields']);
    });

    it('writes the texts from your words alone, with no source, where the image is not a chat', async () => {
      theModelIs({ says: { language: 'English', chat: { isChat: false, app: '', sender: '', messages: '' }, title: 'Add Lisbon to the album', message: 'Add the Lisbon photo to the holiday album.', readings: [] } });
      const file = aFile('beach.png');
      const itemId = await captured([file], 'lisbon photo for the album');
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toMatchObject({ title: 'Add Lisbon to the album', source: 'internal', sender: null });
    });

    it('proposes nothing for an image alone that is not a chat, and keeps its file name', async () => {
      theModelIs({ says: { language: 'English', chat: { isChat: false, app: '', sender: '', messages: '' }, title: 'Image', message: 'Image', readings: [] } });
      const file = aFile('beach.png');
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toMatchObject({ title: 'beach.png', description: null, source: 'internal' });
      expect((await historyOf(itemId))[0]?.status).toBe('left-as-is');
    });

    it('keeps your title where you edited it before the reading landed, and still lands the source and the stated fields', async () => {
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));
      const edited: CommandPayload<'set_title'> = { commandId: nextId(), issuedAt: '2026-12-03T14:22:15.000Z', workspaceId: WORKSPACE_ID, itemId, title: 'Els and the invoice' };
      expect((await postChange('set_title' satisfies CommandName, edited)).status).toBe(200);

      await delivered(await theJobFor(itemId));

      expect(await stored(itemId)).toMatchObject({ title: 'Els and the invoice', source: 'chat-whatsapp', sender: 'Els Maes', dueDate: '2026-12-04' });
    });

    it('is not asked for a duplicate until its texts are proposed, and then is, on those texts and not on its file name', async () => {
      const handedToTheReader: string[] = [];
      (env as unknown as { AI: unknown }).AI = {
        run: async (_model: string, input: { text: string[] }) => {
          handedToTheReader.push(input.text[0]!);
          return { data: [[1, 0]] };
        },
      };
      const file = aFile(FILE_NAME);
      const itemId = await captured([file]);
      await upload(itemId, file, image(1));
      expect(held.some((one) => one.job.kind === 'read-what-a-note-means' && one.job.itemId === itemId)).toBe(false);

      await delivered(await theJobFor(itemId));
      const meaning = held.find((one) => one.job.kind === 'read-what-a-note-means' && one.job.itemId === itemId);
      expect(meaning).toBeDefined();
      await delivered(meaning!.job);

      expect(handedToTheReader).toHaveLength(1);
      expect(handedToTheReader[0]).toContain('Send Els the March invoice');
      expect(handedToTheReader[0]).not.toContain('Screenshot_');
    });
  });
});

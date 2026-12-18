import { Hono } from 'hono';
import {
  ASSISTANT_FILES_BYTES,
  ASSISTANT_FILES_PER_MESSAGE,
  ASSISTANT_MESSAGE_LIMIT,
  assistantCardAnswerSchema,
  assistantContinueSchema,
  assistantMessageSchema,
  assistantMessageWithFilesSchema,
  filesRefusal,
  kindOfFile,
  megabytes,
  pictureSides,
  sidesRefusal,
  type AssistantFileType,
} from '@cockpit/shared/assistant';
import { attachmentFilenameSchema } from '@cockpit/shared';
import { deleteConversationFiles, putConversationFile, serveConversationFile } from '../accounts/index.js';
import { pdfPages } from '../domain/attachments.js';
import type { GatedEnv } from '../auth/gate.js';
import { isTheGuest } from '../auth/guest-connections.js';
import type { Env } from '../env.js';

/**
 * The assistant's chat ("Assistant: Claude's own app can't see where you are in
 * Cockpit: ask from a chat beside the Dashboard and get an answer about your
 * Items", issue 2406): each request goes to the account's own reply runner
 * (`assistant/reply-runner.ts`), and a reply comes back as server-sent events.
 *
 * **Guests are refused here, before anything is read**: the guest account is
 * shared by strangers, who would spend Cockpit's key and read each other's
 * conversation. The missing button is a courtesy; this is the guarantee.
 *
 * Mounted on the app rather than part of its typed chain, since the chat reads
 * these with a client of its own that is fetched only when it is opened.
 */
export const assistantRoutes = new Hono<GatedEnv>()
  .use('*', async (c, next) => {
    if (isTheGuest(c.get('visitor'))) return c.json({ error: 'The assistant is not offered to guests. Sign in with Google to use it.' }, 403);
    if (!c.env.REPLY_RUNNER) return c.json({ error: 'The assistant is not set up here.' }, 503);
    return next();
  })
  .get('/conversation', async (c) => {
    const asked = c.req.query('before');
    const before = asked === undefined ? null : Number(asked);
    if (before !== null && !Number.isSafeInteger(before)) return c.json({ error: 'before has to be a position in the conversation, or left out' }, 400);
    const { accountName } = c.get('visitor');
    return c.json(await runnerOf(c.env, accountName).conversation(accountName, before));
  })
  .delete('/conversation', async (c) => {
    const conversation = c.req.query('conversation');
    if (!conversation) return c.json({ error: 'conversation has to name the one to delete' }, 400);
    const { accountName } = c.get('visitor');
    return c.json({ result: await runnerOf(c.env, accountName).newConversation(accountName, conversation) });
  })
  .post('/messages', async (c) => {
    const { accountName } = c.get('visitor');
    const withFiles = (c.req.header('content-type') ?? '').startsWith('multipart/form-data');
    const read = withFiles ? await messageWithFiles(c.req.raw) : { message: assistantMessageSchema.safeParse(await c.req.json().catch(() => null)), files: [] };
    if ('refused' in read) return c.json({ error: read.refused, refused: true }, read.status);
    const { message, files } = read;
    if (!message.success) return c.json({ error: 'this is not a message the assistant can read', issues: message.error.issues }, 400);
    const { replyId } = message.data;
    const runner = runnerOf(c.env, accountName);
    // A message sent again keeps the files it was first saved with, which this one must neither replace nor delete.
    const putHere = files.length > 0 && !(await runner.knows(accountName, replyId));
    // The files are put before the message is saved, which the store cannot wait on. Refused as busy, they go again.
    if (putHere) for (const [n, file] of files.entries()) await putConversationFile(c.env, { accountName, replyId, n }, file.bytes, file);
    const sent = await runner.send(accountName, { ...message.data, files: files.map(({ name, type, bytes, pages }) => ({ name, type, size: bytes.length, ...(pages ? { pages } : {}) })) });
    if (!sent.busy) return events(sent.stream);
    if (putHere) await deleteConversationFiles(c.env, accountName, [{ replyId, files: files.length }]);
    return c.json({ error: 'another reply is being written', busy: true }, 409);
  })
  .get('/replies/:id/files/:n', async (c) => {
    const n = Number(c.req.param('n'));
    if (!Number.isSafeInteger(n) || n < 0) return c.json({ error: 'no such file' }, 404);
    // Named by the visitor's own account, so another's file is simply not found.
    const served = await serveConversationFile(c.env, { accountName: c.get('visitor').accountName, replyId: c.req.param('id'), n });
    return served ?? c.json({ error: 'no such file' }, 404);
  })
  .post('/replies/:id/stop', async (c) => {
    // Answers once it has stopped, which the tab does not wait for: it has drawn the reply stopped already.
    return c.json({ result: await runnerOf(c.env, c.get('visitor').accountName).stopReply(c.req.param('id')) });
  })
  .post('/replies/:id/continue', async (c) => {
    const body = assistantContinueSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'this is not where the assistant can go on from', issues: body.error.issues }, 400);
    const { accountName } = c.get('visitor');
    const went = await runnerOf(c.env, accountName).continueReply(accountName, c.req.param('id'), body.data.where);
    if (went.stream) return events(went.stream);
    if (went.refused === 'busy') return c.json({ error: 'another reply is being written', busy: true }, 409);
    if (went.refused === 'spent') return c.json({ error: 'the assistant is done for today', spent: true }, 429);
    return c.json({ error: 'only the last reply, while it is interrupted or a failed continuation, can be gone on from', cannot: true }, 409);
  })
  .post('/replies/:id/answer', async (c) => {
    const body = assistantCardAnswerSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'a card is answered with yes: true or false, and a list with the Items kept', issues: body.error.issues }, 400);
    const { accountName } = c.get('visitor');
    const answered = await runnerOf(c.env, accountName).answerCard(accountName, c.req.param('id'), body.data.yes, body.data.items);
    if (answered.stream) return events(answered.stream);
    if (answered.refused === 'busy') return c.json({ error: 'another reply is being written', busy: true }, 409);
    if (answered.refused === 'invalid') return c.json({ error: answered.why, invalid: true }, 422);
    return c.json({ error: 'there is no such card' }, 404);
  })
  .get('/replies/:id/stream', async (c) => {
    const followed = await runnerOf(c.env, c.get('visitor').accountName).follow(c.req.param('id'));
    return followed ? events(followed.stream) : c.json({ error: 'this reply is not being written now' }, 404);
  });

interface FileSent {
  name: string;
  type: AssistantFileType;
  bytes: Uint8Array;
  /** A PDF's pages, where they could be read: what its cost is counted by. */
  pages?: number;
}

/**
 * A message sent as a form, with its files ("Assistant: a photo of a whiteboard
 * or a PDF has to be typed over before it can become Items: let the chat take
 * pictures and PDFs", issue 2411): the files, each of the type its bytes show
 * whatever it is named, or why one is refused, in words the chat shows. The tab
 * asks the same before it sends; this is the guarantee.
 */
async function messageWithFiles(request: Request): Promise<{ message: ReturnType<typeof assistantMessageWithFilesSchema.safeParse>; files: FileSent[] } | { refused: string; status: 400 | 411 | 413 | 415 }> {
  // A form with its boundaries is a little over its files; one far over is not read at all, nor one that does not say its length, as a browser always does.
  const length = request.headers.get('content-length');
  if (length === null) return { refused: 'this is not a message the assistant can read', status: 411 };
  if (Number(length) > ASSISTANT_FILES_BYTES + ASSISTANT_MESSAGE_LIMIT * 4 + 64 * 1024) return { refused: `One message takes at most ${megabytes(ASSISTANT_FILES_BYTES)} of files.`, status: 413 };
  const form = await request.formData().catch(() => null);
  if (!form) return { refused: 'this is not a message the assistant can read', status: 400 };
  const sent = form.getAll('file').filter((entry): entry is File => typeof entry !== 'string');
  if (sent.length > ASSISTANT_FILES_PER_MESSAGE) return { refused: `One message takes at most ${ASSISTANT_FILES_PER_MESSAGE} files.`, status: 400 };
  const files: FileSent[] = [];
  for (const file of sent) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const named = attachmentFilenameSchema.safeParse(file.name);
    const name = named.success ? named.data : 'file';
    const type = kindOfFile(bytes);
    if (type === null) return { refused: `“${name}” is not a picture or a PDF, so it can't be sent.`, status: 415 };
    files.push({ name, type, bytes });
  }
  const refusal = filesRefusal(files.map(({ name, type, bytes }) => ({ name, type, size: bytes.length })));
  if (refusal) return { refused: refusal, status: 413 };
  for (const file of files) {
    if (file.type === 'application/pdf') {
      const pages = await pdfPages(file.bytes);
      if (pages !== null) file.pages = pages;
      continue;
    }
    const sides = pictureSides(file.bytes);
    const tooLarge = sides && sidesRefusal(file.name, sides);
    if (tooLarge) return { refused: tooLarge, status: 413 };
  }
  const json = form.get('message');
  const message = assistantMessageWithFilesSchema.safeParse(typeof json === 'string' ? parsed(json) : null);
  // Without words a message needs a file.
  if (message.success && message.data.text.trim() === '' && files.length === 0) return { refused: 'A message needs words or a file.', status: 400 };
  return { message, files };
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function runnerOf(env: Env, accountName: string) {
  const runners = env.REPLY_RUNNER!;
  return runners.get(runners.idFromName(accountName));
}

/** `stream` is untyped because Cloudflare's types and the browser's, which the web app compiles this against, each declare a `ReadableStream`. */
function events(stream: unknown): Response {
  // `no-transform` keeps anything between here and the tab from holding the words back to compress them.
  return new Response(stream as ReadableStream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' } });
}

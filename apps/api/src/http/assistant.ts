import { Hono } from 'hono';
import { assistantCardAnswerSchema, assistantContinueSchema, assistantMessageSchema } from '@cockpit/shared/assistant';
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
    const message = assistantMessageSchema.safeParse(await c.req.json().catch(() => null));
    if (!message.success) return c.json({ error: 'this is not a message the assistant can read', issues: message.error.issues }, 400);
    const { accountName } = c.get('visitor');
    const sent = await runnerOf(c.env, accountName).send(accountName, message.data);
    return sent.busy ? c.json({ error: 'another reply is being written', busy: true }, 409) : events(sent.stream);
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

function runnerOf(env: Env, accountName: string) {
  const runners = env.REPLY_RUNNER!;
  return runners.get(runners.idFromName(accountName));
}

/** `stream` is untyped because Cloudflare's types and the browser's, which the web app compiles this against, each declare a `ReadableStream`. */
function events(stream: unknown): Response {
  // `no-transform` keeps anything between here and the tab from holding the words back to compress them.
  return new Response(stream as ReadableStream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' } });
}

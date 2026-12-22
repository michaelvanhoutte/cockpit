import { vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
// The Gmail connector's own recorded shapes, which its contract suite keeps
// true to Gmail (packages/connectors/gmail/tests/contract).
import { messageModifyAnswer, modifyAnswer } from '../../../../packages/connectors/gmail/tests/gmail-payloads.js';
import { GRAPH_API, graphAnswer, graphIsEmpty } from './graph.js';
import { madeUpSites } from '../../src/places/made-up-sites.js';

/**
 * A Google that can be reached from inside a test.
 *
 * Signing in is a conversation with an issuer, and an issuer is horizontal -
 * another service, over the network - which L2 may not touch
 * (.claude/skills/testing/SKILL.md, "What each level may use"). So the issuer is faked at the network boundary and nothing
 * else is: the application does its own redirect, its own code exchange and its
 * own signature check against a key this file publishes, exactly as it does
 * against Google.
 *
 * **Faked by replacing `fetch`**, which reaches the Worker because the pool
 * runs it in the same isolate as the test - the one thing that makes this
 * possible, and the reason it is written here once rather than per file.
 * (`cloudflare:test` exports no mock agent in this version.) Requests to
 * anywhere but the issuer are refused rather than let out, so a test that
 * starts talking to the real internet says so.
 *
 * Local development and the browser suite do the same thing with a real second
 * issuer instead (scripts/lib/stub-issuer.mjs), which is what keeps there being
 * one sign-in path everywhere rather than a bypass in the application.
 */

export const ISSUER = 'https://issuer.test';
export const CLIENT_ID = 'cockpit-test';

export interface Claims {
  email: string;
  nonce: string;
  subject?: string;
  emailVerified?: boolean;
  /** What Google calls them, which it gives for the `profile` scope. */
  name?: string;
  /**
   * The address a person signs in with, which Microsoft puts on a token and
   * Google does not - what an Outlook or Teams connection is named by before
   * its email (packages/connectors/outlook/src/sign-in.ts).
   */
  preferredUsername?: string;
  /**
   * The directory and the person inside it, which Microsoft puts on a token
   * and Google does not - what a connected Teams account is keyed on
   * (packages/connectors/teams/src/sign-in.ts), and so what an inbound saved message has to
   * name to find it ("Save a Teams message to Cockpit", issue 486).
   */
  tenant?: string;
  object?: string;
}

let keys: CryptoKeyPair | null = null;

/**
 * What the issuer hands back when each code is spent, or its refusal.
 *
 * Keyed by code rather than one answer for whichever comes next, so two
 * sign-ins in flight at once each get their own - which is what a case about
 * two tabs connecting one account needs.
 */
const answers = new Map<string, { claims: Claims; grant: Grant } | 'refuses'>();

/**
 * What the issuer hands over beside the identity, the way Google does for a
 * Gmail connection asked for offline access ("Connect a Gmail account to a
 * workspace, and disconnect it", issue 724): field names as Google spells
 * them, put into the answer as they are.
 */
export interface Grant {
  refresh_token?: string;
  access_token?: string;
  expires_in?: number;
  scope?: string;
}

/** Every token handed back to be revoked, oldest first. */
export const revoked: string[] = [];

/** How the issuer answers a revoke: as Google does, with a refusal, or never. */
let revoking: 'answers' | 'refuses' | 'times out' = 'answers';

/**
 * Exchanges held back until a number of them have arrived, then answered at
 * once - so the sign-ins behind them reach the register at the same instant.
 *
 * **Without it two sign-ins "at once" are not at once.** One finishes writing
 * before the other has looked, and a case about them racing passes against
 * code with no answer to the race at all - which is what the first version of
 * that case did.
 *
 * **Answered by the test, never by the last exchange to arrive, and arrival
 * is a count the test polls rather than a promise.** The runtime wakes a
 * request for a promise another request resolved only once that one is done.
 * Opened from inside the second sign-in, the first one's answer waited for the
 * second to finish altogether, so the two still ran one after the other; and a
 * promise telling the test they had arrived never reached it, because the
 * sign-in that settled it was waiting on the test.
 */
let gate: { expected: number; count: number; opened: Promise<void> } | null = null;

async function signingKeys(): Promise<CryptoKeyPair> {
  keys ??= await generateKeyPair('RS256', { extractable: true });
  return keys;
}

/**
 * Puts the issuer on the network: where it answers, and what it signs with.
 *
 * Stubs every time rather than once, because a case elsewhere that calls
 * `vi.unstubAllGlobals()` would otherwise leave a later sign-in reaching for
 * the real internet with nothing here noticing it had been undone.
 */
export async function issuerIsReachable(): Promise<void> {
  // A hold a failed case left armed would stall every exchange after it.
  gate = null;
  revoking = 'answers';
  revoked.length = 0;
  const { publicKey } = await signingKeys();
  const jwks = { keys: [{ ...(await exportJWK(publicKey)), alg: 'RS256', use: 'sig' }] };

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.origin === GMAIL_API) return gmailAnswer(url, init);
    if (url.origin === ANTHROPIC_API) return claudeAnswer(input, init);
    if (url.origin === GRAPH_API) return graphAnswer(url, init);
    // The made-up sites the digest's places are read through, where Claude is faked at the network and the places are not the stand-in's.
    if (url.hostname.endsWith('.example') || url.hostname === 'news.ycombinator.com' || url.hostname === 'hn.algolia.com') return madeUpSites(url.href, init ?? {});
    if (url.origin !== ISSUER) {
      throw new Error(`nothing in a test may reach ${url.origin}`);
    }

    if (url.pathname === '/.well-known/openid-configuration') {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        revocation_endpoint: `${ISSUER}/revoke`,
      });
    }
    if (url.pathname === '/jwks') return Response.json(jwks);
    if (url.pathname === '/revoke') {
      revoked.push(new URLSearchParams(init?.body as URLSearchParams).get('token') ?? '');
      // What `AbortSignal.timeout` rejects with, without waiting it out.
      if (revoking === 'times out') throw new DOMException('The operation timed out.', 'TimeoutError');
      return revoking === 'refuses'
        ? Response.json({ error: 'invalid_token' }, { status: 400 })
        : new Response(null, { status: 200 });
    }
    if (url.pathname === '/token') {
      if (gate) {
        const waiting = gate;
        waiting.count += 1;
        await waiting.opened;
      }
      const form = new URLSearchParams(init?.body as URLSearchParams);
      if (form.get('grant_type') === 'refresh_token') return refreshAnswer(form);
      const code = form.get('code') ?? '';
      const asked = answers.get(code);
      // Spent once, as a real code is: what a second exchange of the same code
      // gets is the refusal, not another identity.
      answers.delete(code);
      if (!asked || asked === 'refuses') return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ token_type: 'Bearer', ...asked.grant, id_token: await identityToken(asked.claims) });
    }
    throw new Error(`the issuer has no ${url.pathname}`);
  });
}

/**
 * Who the issuer will say somebody is, when the code they came back with is
 * spent - and what else it hands over beside that, where a case asks.
 */
export function issuerWillIdentify(claims: Claims, code = 'a-code', grant: Grant = {}): void {
  answers.set(code, { claims, grant });
}

/** The issuer refusing every revoke from now on, or never answering one. */
export function issuerRevokes(how: 'refuses' | 'times out'): void {
  revoking = how;
}

/** The issuer refusing to exchange a code, which is what a spent one gets. */
export function issuerWillRefuseTheExchange(code = 'a-code'): void {
  answers.set(code, 'refuses');
}

/**
 * Holds every exchange until `answer` lets them all through at once, once
 * `allArrived` says the expected number are waiting.
 */
export function issuerAnswersTogether(expected: number): {
  allArrived: () => boolean;
  answer: () => void;
} {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const waiting = { expected, count: 0, opened };
  gate = waiting;
  return {
    allArrived: () => waiting.count >= waiting.expected,
    answer: () => {
      gate = null;
      open();
    },
  };
}

/** Puts the issuer back out of reach, and forgets what it was going to say. */
export function issuerIsForgotten(): void {
  vi.unstubAllGlobals();
  claudeIsForgotten();
  gmailIsEmpty();
  graphIsEmpty();
  answers.clear();
  gate = null;
  revoking = 'answers';
  revoked.length = 0;
}

export async function identityToken({
  email,
  nonce,
  subject = `google|${email}`,
  emailVerified = true,
  name,
  preferredUsername,
  tenant,
  object,
}: Claims): Promise<string> {
  const { privateKey } = await signingKeys();
  return new SignJWT({
    nonce,
    email,
    email_verified: emailVerified,
    ...(name ? { name } : {}),
    ...(preferredUsername ? { preferred_username: preferredUsername } : {}),
    ...(tenant ? { tid: tenant } : {}),
    ...(object ? { oid: object } : {}),
  })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(ISSUER)
    .setAudience(CLIENT_ID)
    .setSubject(subject)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(privateKey);
}

/**
 * Gmail's API, on the same faked network ("Bring in the conversations already
 * labelled Cockpit as tasks", issue 725): one mailbox, answering the calls the
 * Gmail connector reads in the shapes Gmail answers them (the connector's own
 * tests/gmail-payloads.ts), and Google's token endpoint refreshing an access
 * token beside it - what the generic host is proved running Gmail against.
 */
export const GMAIL_API = 'https://gmail.googleapis.com';

interface Mailbox {
  labels: unknown;
  historyId: string;
  /** Every conversation's `threads.get` answer, in the order `threads.list` lists them. */
  threads: { id: string; labelled: boolean; answer: unknown }[];
  /** What changed, as `users.history.list` records it (the connector's `historyRecord`), oldest first; each record's id is its position. */
  history: { id: string }[];
  /** Whether Gmail has forgotten the positions it was asked from - it keeps them for about a week. */
  historyLapsed: boolean;
}

let mailbox: Mailbox = { labels: { labels: [] }, historyId: '1', threads: [], history: [], historyLapsed: false };

/** Every call Gmail was asked, as its path and query below `users/me/`, oldest first. */
export const gmailCalls: string[] = [];

/** Every change to a conversation's labels Gmail was asked for (`users.threads.modify`), oldest first. */
export const gmailModifies: { threadId: string; addLabelIds?: string[]; removeLabelIds?: string[] }[] = [];

/** Every change to one email's labels Gmail was asked for (`users.messages.modify`), oldest first: what a digest does to the emails it went through. */
export const gmailMessageModifies: { id: string; addLabelIds?: string[]; removeLabelIds?: string[] }[] = [];

/** A conversation as `threads.get` answers it, with these labels added to and taken off every message, as `threads.modify` does. */
function labelsChanged(answer: unknown, change: { addLabelIds?: string[]; removeLabelIds?: string[] }): unknown {
  const thread = answer as { messages?: { labelIds?: string[] }[] };
  return {
    ...thread,
    messages: (thread.messages ?? []).map((message) => ({
      ...message,
      labelIds: [
        ...new Set([...(message.labelIds ?? []), ...(change.addLabelIds ?? [])]),
      ].filter((label) => !(change.removeLabelIds ?? []).includes(label)),
    })),
  };
}

/** Every refresh Google was asked for, oldest first, by the refresh token it named. */
export const refreshes: string[] = [];

/**
 * Claude, as a draft is written by it ("Mail follow-up: Reply… in Gmail makes an
 * empty draft: have Claude write it from the Item, your points and the
 * conversation", issue 1730): the Messages API answering in its documented shape
 * (the contract tier checks the real one, apps/api/tests/contract/one-call.test.ts),
 * writing what a case says it writes, failing, or going silent until the request
 * is abandoned - what the SDK's own timer does at the cut-off.
 */
export const ANTHROPIC_API = 'https://api.anthropic.com';

/** Every request Claude was asked, oldest first: the model, the room for the answer, what it was told and what it was shown. */
export const claudeAsked: { model: string; maxTokens: number; system: string; message: string; tools: unknown[] }[] = [];

type ClaudeWill = { writes: { language: string; body: string } } | { says: unknown } | { answers: number } | 'goes silent';
let claudeWill: ClaudeWill = { writes: { language: 'English', body: 'Hi,\n\nThanks for your mail.\n\nAnna' } };

/** Claude writing this body in this language, from now on. */
export function claudeWrites(body: string, language = 'English'): void {
  claudeWill = { writes: { language, body } };
}

/** Claude answering every request with this, as the JSON its prompt asks for. */
export function claudeSays(answer: unknown): void {
  claudeWill = { says: answer };
}

/** Claude answering every request with this error status, as an overloaded API does. */
export function claudeAnswersWith(status: number): void {
  claudeWill = { answers: status };
}

/** Claude not answering until the request is abandoned. */
export function claudeGoesSilent(): void {
  claudeWill = 'goes silent';
}

export function claudeIsForgotten(): void {
  claudeAsked.length = 0;
  claudeWill = { writes: { language: 'English', body: 'Hi,\n\nThanks for your mail.\n\nAnna' } };
}

async function claudeAnswer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const sent = JSON.parse(input instanceof Request ? await input.clone().text() : String(init?.body ?? '{}')) as {
    model: string;
    max_tokens: number;
    system: { text: string }[];
    messages: { content: string }[];
    tools?: unknown[];
  };
  claudeAsked.push({
    model: sent.model,
    maxTokens: sent.max_tokens,
    system: sent.system.map((block) => block.text).join('\n\n'),
    message: sent.messages[0]!.content,
    tools: sent.tools ?? [],
  });
  if (claudeWill === 'goes silent') {
    return new Promise<Response>((_, reject) => {
      const abandoned = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (init?.signal?.aborted) abandoned();
      init?.signal?.addEventListener('abort', abandoned);
    });
  }
  if ('answers' in claudeWill) {
    return Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: claudeWill.answers });
  }
  return Response.json({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: sent.model,
    content: [{ type: 'text', text: JSON.stringify('says' in claudeWill ? claudeWill.says : claudeWill.writes) }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1200, output_tokens: 150 },
  });
}

/**
 * Every draft `users.drafts.create` made, oldest first ("Email… makes a Gmail
 * draft the Item then follows", issue 1708): its id, its message's, its
 * conversation's, and the message it was asked for decoded from `raw`. The
 * draft's message joins its conversation - a new one where none was named -
 * as Gmail keeps a draft, labelled Draft.
 */
export const gmailDrafts: { id: string; messageId: string; threadId: string; text: string }[] = [];

/** A draft's message as the mailbox keeps it: what `threads.get` lists, and what `drafts.get` reads with `format=full`. */
type DraftMessage = {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: string;
  payload: { mimeType: string; headers: { name: string; value: string }[]; body: { size: number; data?: string }; parts?: unknown[] };
};

/** Raw message text, from Gmail's URL-safe base64. */
function rawText(raw: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
}

/** A message's body as its encoding says, from its raw text. */
function bodyOfRaw(text: string): string {
  const [headers, ...rest] = text.split('\r\n\r\n');
  const body = rest.join('\r\n\r\n');
  if (!/^Content-Transfer-Encoding: base64$/im.test(headers!)) return body;
  return new TextDecoder().decode(Uint8Array.from(atob(body.replace(/\s+/g, '')), (c) => c.charCodeAt(0)));
}

/** Text in Gmail's URL-safe base64, as a message part's `body.data` carries it. */
function asBodyData(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The payload a draft's raw text makes: its subject, and its body as plain text. */
function payloadOf(text: string): DraftMessage['payload'] {
  const subject = /^Subject: (.*)$/m.exec(text)?.[1]?.replace(/\r$/, '') ?? '';
  const body = bodyOfRaw(text);
  return { mimeType: 'text/plain', headers: [{ name: 'Subject', value: subject }], body: body ? { size: body.length, data: asBodyData(body) } : { size: 0 } };
}

/** `users.drafts.create`, answered as Gmail answers it. */
function draftMade(body: string): Response {
  const asked = JSON.parse(body) as { message: { raw: string; threadId?: string } };
  const n = gmailDrafts.length + 1;
  const messageId = `draft-m-${n}`;
  const threadId = asked.message.threadId ?? messageId;
  const text = rawText(asked.message.raw);
  const draft: DraftMessage = { id: messageId, threadId, labelIds: ['DRAFT'], internalDate: String(Date.UTC(2026, 9, 9, 12, n)), payload: payloadOf(text) };
  const thread = mailbox.threads.find((one) => one.id === threadId);
  if (thread) ((thread.answer as { messages: unknown[] }).messages ??= []).push(draft);
  else mailbox.threads.push({ id: threadId, labelled: false, answer: { id: threadId, historyId: mailbox.historyId, messages: [draft] } });
  gmailDrafts.push({ id: `r-${n}`, messageId, threadId, text });
  return Response.json({ id: `r-${n}`, message: { id: messageId, threadId, labelIds: ['DRAFT'] } });
}

/** A draft's message while it is still a draft in the mailbox, with its labels - the Bin's among them once binned. */
function draftMessage(id: string): DraftMessage | undefined {
  const draft = gmailDrafts.find((one) => one.id === id);
  return draft
    ? (mailbox.threads
        .flatMap((thread) => (thread.answer as { messages?: DraftMessage[] }).messages ?? [])
        .find((message) => message.id === draft.messageId && (message.labelIds ?? []).includes('DRAFT')) as DraftMessage | undefined)
    : undefined;
}

/**
 * `users.drafts.get`: the draft while its message is still a draft in the
 * mailbox, else not found - with `format=full` its payload too, and with
 * `format=raw` the message as `raw` holds it (issue 1732).
 */
function draftRead(id: string, format: string | null): Response {
  const held = draftMessage(id);
  if (!held) return Response.json({ error: { code: 404, message: 'Requested entity was not found.' } }, { status: 404 });
  const draft = gmailDrafts.find((one) => one.id === id)!;
  const message = { id: draft.messageId, threadId: draft.threadId, labelIds: held.labelIds };
  if (format === 'full') return Response.json({ id, message: { ...message, payload: held.payload } });
  if (format === 'raw') return Response.json({ id, message: { ...message, raw: asBodyData(draft.text) } });
  return Response.json({ id, message });
}

/** Every draft `users.drafts.update` replaced, oldest first: its id and the message it was given, decoded from `raw` (issue 1732). */
export const gmailDraftsUpdated: { id: string; threadId: string | undefined; text: string }[] = [];

/** `users.drafts.update`: the draft's message replaced, the draft keeping its id and its conversation. */
function draftUpdated(id: string, body: string): Response {
  const held = draftMessage(id);
  if (!held) return Response.json({ error: { code: 404, message: 'Requested entity was not found.' } }, { status: 404 });
  const asked = JSON.parse(body) as { id?: string; message: { raw: string; threadId?: string } };
  const text = rawText(asked.message.raw);
  gmailDraftsUpdated.push({ id, threadId: asked.message.threadId, text });
  held.payload = payloadOf(text);
  gmailDrafts.find((one) => one.id === id)!.text = text;
  return Response.json({ id, message: { id: held.id, threadId: held.threadId, labelIds: held.labelIds } });
}

/**
 * A person editing a draft in Gmail (issue 1732): its body written anew,
 * and, where `attaching`, a file added, which makes it a message of parts.
 */
export function gmailDraftEdited(id: string, words: string, { attaching = false }: { attaching?: boolean } = {}): void {
  const held = draftMessage(id)!;
  const draft = gmailDrafts.find((one) => one.id === id)!;
  const [headers] = draft.text.split('\r\n\r\n');
  draft.text = `${headers}\r\n\r\n${words}`.replace(/^Content-Transfer-Encoding: base64\r\n/im, '');
  held.payload = attaching
    ? {
        ...held.payload,
        mimeType: 'multipart/mixed',
        body: { size: 0 },
        parts: [
          { mimeType: 'text/plain', body: { size: words.length, data: asBodyData(words) } },
          { mimeType: 'application/pdf', filename: 'menu.pdf', body: { size: 1000, attachmentId: 'a-1' } },
        ],
      }
    : { ...held.payload, body: { size: words.length, data: asBodyData(words) } };
}

/** How Google answers a refresh: as it does, refusing the sign-in, or not answering usefully. */
let refreshing: 'answers' | 'refuses' | 'fails' = 'answers';

/** Gmail answering one kind of call with a status, once or every time, in place of its answer. */
let gmailFailing: { when: (call: string) => boolean; status: number; once: boolean; applied: boolean; reason?: string | undefined } | null =
  null;

/** Something the person does while Gmail or Google is being asked one call, before it is answered. */
let meanwhile: { when: (call: string) => boolean; action: () => Promise<void> } | null = null;

/** Forgets the mailbox and everything Gmail and Google were asked - each case starts from nothing. */
export function gmailIsEmpty(): void {
  mailbox = { labels: { labels: [] }, historyId: '1', threads: [], history: [], historyLapsed: false };
  gmailCalls.length = 0;
  gmailMessageModifies.length = 0;
  gmailModifies.length = 0;
  gmailDrafts.length = 0;
  gmailDraftsUpdated.length = 0;
  refreshes.length = 0;
  refreshing = 'answers';
  gmailFailing = null;
  meanwhile = null;
}

/**
 * Runs `action` once, while the first call matching `when` waits for its
 * answer - a Gmail call as `gmailCalls` names it, or `refresh` for Google
 * refreshing a sign-in - so a case can act while a check is part-way through.
 */
export function whileGmailIsAsked(when: (call: string) => boolean, action: () => Promise<void>): void {
  meanwhile = { when, action };
}

async function actMeanwhile(call: string): Promise<void> {
  if (!meanwhile?.when(call)) return;
  const { action } = meanwhile;
  meanwhile = null;
  await action();
}

/** What the mailbox holds: its labels, and its conversations with whether each carries the label. */
export function gmailHolds(held: Partial<Mailbox>): void {
  mailbox = { ...mailbox, ...held };
}

/**
 * Gmail answering calls matching `when` with `status` instead - once, or until
 * told otherwise; and where `applied`, having done what was asked all the
 * same, as a change whose answer was lost on its way back. `reason` is the one
 * Gmail gives beside the status, as it does for a 403 that is a rate limit.
 */
export function gmailAnswersWith(
  status: number,
  when: (call: string) => boolean,
  { once = true, applied = false, reason }: { once?: boolean; applied?: boolean; reason?: string | undefined } = {},
): void {
  gmailFailing = { when, status, once, applied, reason };
}

/** Gmail answering every call as it does again. */
export function gmailAnswersAgain(): void {
  gmailFailing = null;
}

/** Google answering every refresh from now on by refusing the sign-in, or with a 503. */
export function googleRefreshes(how: 'answers' | 'refuses' | 'fails'): void {
  refreshing = how;
}

async function refreshAnswer(form: URLSearchParams): Promise<Response> {
  await actMeanwhile('refresh');
  const refreshToken = form.get('refresh_token') ?? '';
  refreshes.push(refreshToken);
  if (refreshing === 'refuses') return Response.json({ error: 'invalid_grant' }, { status: 400 });
  if (refreshing === 'fails') return Response.json({ error: 'backend_error' }, { status: 503 });
  return Response.json({
    access_token: `refreshed-${refreshes.length}-for-${refreshToken}`,
    expires_in: 3599,
    scope: 'https://www.googleapis.com/auth/gmail.modify',
    token_type: 'Bearer',
  });
}

async function gmailAnswer(url: URL, init?: RequestInit): Promise<Response> {
  const call = `${url.pathname.replace(/^\/gmail\/v1\/users\/me\//, '')}${url.search}`;
  gmailCalls.push(call);
  await actMeanwhile(call);
  const token = new Headers(init?.headers).get('authorization') ?? '';
  if (!token.startsWith('Bearer ') || token.length <= 'Bearer '.length) {
    return Response.json({ error: { code: 401, message: 'Invalid Credentials' } }, { status: 401 });
  }
  if (gmailFailing?.when(call)) {
    const { status, applied, reason } = gmailFailing;
    if (gmailFailing.once) gmailFailing = null;
    // Done at Gmail, and only the answer lost on its way back.
    if (applied) await answered(url, init);
    return Response.json(
      {
        error: {
          code: status,
          message: 'Gmail did not answer this time',
          ...(reason ? { errors: [{ domain: 'usageLimits', reason, message: reason }] } : {}),
        },
      },
      { status },
    );
  }
  return answered(url, init);
}

async function answered(url: URL, init?: RequestInit): Promise<Response> {
  const path = url.pathname.replace(/^\/gmail\/v1\/users\/me\//, '');
  if (path === 'labels') return Response.json(mailbox.labels);
  if (path === 'drafts' && init?.method === 'POST') return draftMade(String(init.body));
  const draft = /^drafts\/([^/]+)$/.exec(path);
  if (draft && init?.method === 'PUT') return draftUpdated(decodeURIComponent(draft[1]!), String(init.body));
  if (draft) return draftRead(decodeURIComponent(draft[1]!), url.searchParams.get('format'));
  if (path === 'profile') {
    return Response.json({ emailAddress: 'anna@example.com', messagesTotal: 10, threadsTotal: 10, historyId: mailbox.historyId });
  }
  if (path === 'history') {
    if (mailbox.historyLapsed) return Response.json({ error: { code: 404, message: 'Requested entity was not found.' } }, { status: 404 });
    const since = BigInt(url.searchParams.get('startHistoryId') ?? 0);
    const after = mailbox.history.filter((record) => BigInt(record.id) > since);
    const from = Number(url.searchParams.get('pageToken') ?? 0);
    const size = Number(url.searchParams.get('maxResults') ?? 100);
    const page = after.slice(from, from + size);
    return Response.json({
      ...(page.length > 0 ? { history: page } : {}),
      ...(from + size < after.length ? { nextPageToken: String(from + size) } : {}),
      historyId: mailbox.historyId,
    });
  }
  if (path === 'threads') {
    // Starred conversations are those with a message carrying the star; the
    // label's are the ones a case says are labelled.
    const labelled = mailbox.threads.filter((thread) =>
      url.searchParams.get('labelIds') === 'STARRED'
        ? ((thread.answer as { messages?: { labelIds?: string[] }[] }).messages ?? []).some((message) =>
            (message.labelIds ?? []).includes('STARRED'),
          )
        : thread.labelled,
    );
    const from = Number(url.searchParams.get('pageToken') ?? 0);
    const size = Number(url.searchParams.get('maxResults') ?? 100);
    const page = labelled.slice(from, from + size);
    return Response.json({
      threads: page.map((thread) => ({ id: thread.id, snippet: '', historyId: mailbox.historyId })),
      ...(from + size < labelled.length ? { nextPageToken: String(from + size) } : {}),
      resultSizeEstimate: labelled.length,
    });
  }
  // `users.messages.list` by sender (`q=from:<address>`, or `from:(<a> OR <b>)`
  // for LinkedIn's two message senders), which finds a LinkedIn notification
  // among the mail a page of history added (issue 1711, issue 1775).
  const query = url.searchParams.get('q') ?? '';
  const fromQuery = path === 'messages' ? /^from:(?:\((.+)\)|(\S+))$/.exec(query) : null;
  const senders = fromQuery ? (fromQuery[1] ?? fromQuery[2]!).split(/\s+OR\s+/i) : undefined;
  if (senders) {
    const sentBy = mailbox.threads.flatMap((one) =>
      ((one.answer as { messages?: { id: string; payload?: { headers?: unknown } }[] }).messages ?? [])
        .filter((message) => senders.some((sender) => JSON.stringify(message.payload?.headers ?? []).toLowerCase().includes(`<${sender.toLowerCase()}>`)))
        .map((message) => ({ id: message.id, threadId: one.id })),
    );
    return Response.json({ messages: sentBy, resultSizeEstimate: sentBy.length });
  }
  // `users.messages.list` of a period's mail but sent mail and drafts, newest first, a page of `maxResults` from `pageToken`: what
  // the reading digest looks through for newsletters ("Reading digest: there is nowhere to say what to read…", issue 2445).
  const period = path === 'messages' ? /^after:(\d+) before:(\d+) -in:sent -in:drafts$/.exec(query) : null;
  if (period) {
    const all = mailbox.threads
      .flatMap((one) =>
        ((one.answer as { messages?: { id: string; labelIds?: string[]; internalDate?: string }[] }).messages ?? [])
          .filter((message) => !['SENT', 'DRAFT', 'SPAM', 'TRASH'].some((label) => (message.labelIds ?? []).includes(label)))
          .map((message) => ({ id: message.id, threadId: one.id, at: Number(message.internalDate) })),
      )
      .filter((message) => message.at >= Number(period[1]) * 1000 && message.at < Number(period[2]) * 1000)
      .sort((a, b) => b.at - a.at);
    const from = Number(url.searchParams.get('pageToken') ?? 0);
    const size = Number(url.searchParams.get('maxResults') ?? 100);
    return Response.json({
      messages: all.slice(from, from + size).map(({ id, threadId }) => ({ id, threadId })),
      ...(from + size < all.length ? { nextPageToken: String(from + size) } : {}),
      resultSizeEstimate: all.length,
    });
  }
  // `users.messages.list` of the newest mail but drafts, newest first (*Follow an email…*, "Mail follow-up: an existing
  // Item can't follow an email", issue 2073): the messages of the conversations held that are not drafts, spam or in the bin.
  if (path === 'messages' && query === '-in:drafts') {
    const either = mailbox.threads
      .flatMap((one) =>
        ((one.answer as { messages?: { id: string; labelIds?: string[]; internalDate?: string }[] }).messages ?? [])
          .filter((message) => !['DRAFT', 'SPAM', 'TRASH'].some((label) => (message.labelIds ?? []).includes(label)))
          .map((message) => ({ id: message.id, threadId: one.id, at: Number(message.internalDate) })),
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, Number(url.searchParams.get('maxResults') ?? 100));
    return Response.json({ messages: either.map(({ id, threadId }) => ({ id, threadId })), resultSizeEstimate: either.length });
  }
  // `users.messages.list` of the mail sent from the mailbox, newest first ("Follow a sent
  // email… in Capture", issue 1710): the messages of the conversations held that carry the Sent label.
  if (path === 'messages' && url.searchParams.get('labelIds') === 'SENT') {
    const sent = mailbox.threads
      .flatMap((one) =>
        ((one.answer as { messages?: { id: string; labelIds?: string[]; internalDate?: string }[] }).messages ?? [])
          .filter((message) => (message.labelIds ?? []).includes('SENT') && !(message.labelIds ?? []).includes('TRASH'))
          .map((message) => ({ id: message.id, threadId: one.id, at: Number(message.internalDate) })),
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, Number(url.searchParams.get('maxResults') ?? 100));
    return Response.json({ messages: sent.map(({ id, threadId }) => ({ id, threadId })), resultSizeEstimate: sent.length });
  }
  const messageChange = /^messages\/([^/]+)\/modify$/.exec(path);
  if (messageChange && init?.method === 'POST') {
    const id = decodeURIComponent(messageChange[1]!);
    const change = JSON.parse(String(init.body)) as { addLabelIds?: string[]; removeLabelIds?: string[] };
    for (const one of mailbox.threads) {
      const held = one.answer as { messages?: { id: string; threadId: string; labelIds?: string[] }[] };
      const email = (held.messages ?? []).find((message) => message.id === id);
      if (!email) continue;
      gmailMessageModifies.push({ id, ...change });
      email.labelIds = [...new Set([...(email.labelIds ?? []), ...(change.addLabelIds ?? [])])].filter((label) => !(change.removeLabelIds ?? []).includes(label));
      return Response.json(messageModifyAnswer({ id, threadId: email.threadId, labelIds: email.labelIds }));
    }
    return Response.json({ error: { code: 404, message: 'Requested entity was not found.' } }, { status: 404 });
  }
  const modified = mailbox.threads.find((one) => path === `threads/${one.id}/modify`);
  if (modified && init?.method === 'POST') {
    const change = JSON.parse(String(init.body)) as { addLabelIds?: string[]; removeLabelIds?: string[] };
    gmailModifies.push({ threadId: modified.id, ...change });
    modified.answer = labelsChanged(modified.answer, change);
    // Starring and unstarring leave whether it is labelled as it was.
    const labels = (ids: string[] | undefined) => (ids ?? []).filter((id) => id !== 'STARRED');
    modified.labelled = labels(change.addLabelIds).length > 0 ? true : labels(change.removeLabelIds).length > 0 ? false : modified.labelled;
    return Response.json(modifyAnswer(modified.answer));
  }
  const thread = mailbox.threads.find((one) => path === `threads/${one.id}`);
  if (thread) return Response.json(thread.answer);
  // `users.messages.get`: one message of whichever conversation holds it, as
  // the conversation's own answer carries it (issue 1705).
  const email = /^messages\/([^/]+)$/.exec(path);
  if (email) {
    const id = decodeURIComponent(email[1]!);
    const found = mailbox.threads
      .flatMap((one) => ((one.answer as { messages?: { id?: string }[] }).messages ?? []))
      .find((message) => message.id === id);
    if (found) return Response.json(found);
  }
  return Response.json({ error: { code: 404, message: 'Requested entity was not found.' } }, { status: 404 });
}
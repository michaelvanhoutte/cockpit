import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, createVerify } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStubIssuer } from './stub-issuer.mjs';

//
// Script tier: the stub issuer is what local development and the browser suite
// sign in against, so a fault in it looks exactly like a fault in the
// application - and the browser suite would report it as one, from behind a
// redirect, with a screenshot of a logon page.
//
// What is worth pinning is the part a real issuer would refuse: the checks. A
// stub that handed out an identity for any code, any verifier, any second
// attempt would let a broken PKCE or replay defence pass here and fail against
// Google, which is the single failure this whole arrangement exists to prevent.
//

const seedPath = join(fileURLToPath(new URL('../../', import.meta.url)), 'apps/api/seed.sql');
const REDIRECT = 'http://localhost:1234/v1/sign-in/google/callback';

let issuer;
let endpoints;

before(async () => {
  issuer = await startStubIssuer({ port: 0, seedPath });
  endpoints = await (await fetch(`${issuer.origin}/.well-known/openid-configuration`)).json();
});

after(() => issuer.close());

/** Walks up to the point where a code has been issued, as a browser does. */
async function codeFor(email, { verifier = 'a-verifier-of-some-length', scope, name, offline } = {}) {
  const ask = new URLSearchParams({
    client_id: 'cockpit-test',
    redirect_uri: REDIRECT,
    state: 'the-state',
    nonce: 'the-nonce',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    as: email,
    ...(scope ? { scope } : {}),
    ...(name ? { name } : {}),
    ...(offline ? { access_type: 'offline' } : {}),
  });
  const picked = await fetch(`${issuer.origin}/authorize/pick?${ask}`, { redirect: 'manual' });
  return new URL(picked.headers.get('location')).searchParams.get('code');
}

function spend(code, { verifier = 'a-verifier-of-some-length', secret = 'a-secret' } = {}) {
  return fetch(endpoints.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code ?? '',
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: 'cockpit-test',
      client_secret: secret,
    }),
  });
}

describe('the stub issuer signs people in the way Google does', () => {
  it('offers the people the seed put in the register', async () => {
    const page = await (
      await fetch(
        `${issuer.origin}/authorize?redirect_uri=${encodeURIComponent(REDIRECT)}&state=s&code_challenge=c`,
      )
    ).text();
    assert.match(page, /michael@example\.com/);
    assert.match(page, /ada@example\.com/);
  });

  it('hands back an identity signed with the key it publishes', async () => {
    const spent = await spend(await codeFor('michael@example.com'));
    const { id_token: token } = await spent.json();
    const [header, payload, signature] = token.split('.');

    const { keys } = await (await fetch(endpoints.jwks_uri)).json();
    const verifies = createVerify('RSA-SHA256')
      .update(`${header}.${payload}`)
      .verify(createPublicKey({ key: keys[0], format: 'jwk' }), Buffer.from(signature, 'base64url'));

    assert.equal(verifies, true);
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    assert.deepEqual(
      { iss: claims.iss, aud: claims.aud, email: claims.email, verified: claims.email_verified },
      {
        iss: issuer.origin,
        aud: 'cockpit-test',
        email: 'michael@example.com',
        verified: true,
      },
    );
    assert.equal(claims.nonce, 'the-nonce');
  });

  it('names somebody the same way every time, whatever their address becomes', async () => {
    const first = await (await spend(await codeFor('ada@example.com'))).json();
    const again = await (await spend(await codeFor('ada@example.com'))).json();
    const subject = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
    assert.equal(subject(first.id_token), subject(again.id_token));
  });

  /**
   * Google gives a name only for the `profile` scope, so the stub does too: one
   * handing over a name the application never asked for would let a missing
   * scope pass here and fail there.
   */
  it('gives the name typed for somebody only where their profile was asked for', async () => {
    const claimsFor = async (scope) => {
      const code = await codeFor('rita@example.com', { scope, name: 'Rita Recruiter' });
      const { id_token: token } = await (await spend(code)).json();
      return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    };

    assert.equal((await claimsFor('openid email profile')).name, 'Rita Recruiter');
    assert.equal((await claimsFor('openid email')).name, undefined);
  });

  // What connecting Gmail is handed and hands back ("Connect a Gmail account
  // to a workspace, and disconnect it", issue 724).
  it('grants a refresh token and the scopes asked only where offline access was asked, and takes it back', async () => {
    const grantFor = async (offline) =>
      (await spend(await codeFor('michael@example.com', { scope: 'openid email gmail.modify', offline }))).json();

    const offline = await grantFor(true);
    assert.match(offline.refresh_token, /^stub-refresh-/);
    assert.equal(offline.scope, 'openid email gmail.modify');
    assert.equal((await grantFor(false)).refresh_token, undefined);

    const revoked = await fetch(endpoints.revocation_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: offline.refresh_token }),
    });
    assert.equal(revoked.status, 200);
    assert.deepEqual(await (await fetch(`${issuer.origin}/revoked`)).json(), [offline.refresh_token]);
  });

  // What checking a Gmail connection refreshes ("Bring in the conversations
  // already labelled Cockpit as tasks", issue 725).
  it('refreshes a sign-in it has not taken back, and refuses one it has', async () => {
    const refresh = (token) =>
      fetch(endpoints.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: 'c', client_secret: 's' }),
      });
    const granted = await (
      await spend(await codeFor('ada@example.com', { scope: 'openid email gmail.modify', offline: true }))
    ).json();

    const refreshed = await refresh(granted.refresh_token);
    assert.equal(refreshed.status, 200);
    assert.match((await refreshed.json()).access_token, /^stub-access-/);

    await fetch(endpoints.revocation_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: granted.refresh_token }),
    });
    assert.equal((await refresh(granted.refresh_token)).status, 400);
    assert.equal((await refresh('a-token-it-never-issued')).status, 400);
  });

  it('refuses a code spent with the wrong verifier', async () => {
    const spent = await spend(await codeFor('michael@example.com'), { verifier: 'not-the-one' });
    assert.equal(spent.status, 400);
  });

  it('refuses a code spent twice', async () => {
    const code = await codeFor('michael@example.com');
    assert.equal((await spend(code)).status, 200);
    assert.equal((await spend(code)).status, 400);
  });

  it('refuses an exchange with no client secret', async () => {
    const spent = await spend(await codeFor('michael@example.com'), { secret: '' });
    assert.equal(spent.status, 401);
  });

  it('refuses a sign-in that says nowhere to come back to', async () => {
    const asked = await fetch(`${issuer.origin}/authorize?state=s`);
    assert.equal(asked.status, 400);
  });

  /**
   * The page is rendered from a query string anybody can write, so what it
   * writes back has to be the flow's own parameters and nothing else. Both
   * halves have been wrong here: an unescaped value, and then a parameter whose
   * *name* closed the attribute it was written into.
   */
  it('writes nothing into the page that a sign-in did not ask for', async () => {
    const mischief = new URLSearchParams({
      redirect_uri: REDIRECT,
      state: 's',
      code_challenge: 'c',
      'x"><script>alert(1)</script': 'anything',
      nonce: '"><script>alert(2)</script>',
    });

    const page = await (await fetch(`${issuer.origin}/authorize?${mischief}`)).text();

    // Nothing got out of an attribute and became markup...
    assert.equal(/<script/i.test(page), false);
    // ...and the parameter that was not the flow's own is not on the page at
    // all, which is the half escaping alone would not give.
    assert.deepEqual(
      [...page.matchAll(/<input[^>]*name="([^"]*)"/g)].map((match) => match[1]).sort(),
      // `as` and `name` are the page's own boxes for anybody the seed does not
      // hold; the rest are the flow's, carried through.
      ['as', 'code_challenge', 'name', 'nonce', 'redirect_uri', 'state'],
    );
  });
});

describe('the stub issuer stands in for a Gmail mailbox the way Gmail answers', () => {
  async function accessTokenFor(email) {
    const granted = await (await spend(await codeFor(email, { scope: 'openid email gmail.modify', offline: true }))).json();
    return granted.access_token;
  }
  const read = (token, path) =>
    fetch(`${issuer.origin}/gmail/v1/users/me/${path}`, { headers: { authorization: `Bearer ${token}` } });

  it('lists the conversations labelled Cockpit a page at a time, and reads each', async () => {
    const token = await accessTokenFor('michael@example.com');
    const { labels } = await (await read(token, 'labels')).json();
    const cockpit = labels.find((label) => label.name === 'Cockpit');

    const first = await (await read(token, `threads?labelIds=${cockpit.id}&maxResults=2`)).json();
    const second = await (
      await read(token, `threads?labelIds=${cockpit.id}&maxResults=2&pageToken=${first.nextPageToken}`)
    ).json();
    assert.equal(first.threads.length, 2);
    assert.equal(second.threads.length, 1);
    assert.equal(second.nextPageToken, undefined);

    const thread = await (await read(token, `threads/${first.threads[0].id}`)).json();
    assert.equal(
      thread.messages[0].payload.headers.find((header) => header.name === 'Subject').value,
      'Quarterly figures for the board',
    );
    assert.equal((await read(token, 'threads/no-such-thread')).status, 404);
  });

  it('has no label called Cockpit for an address starting no-label, and refuses a token it never issued', async () => {
    const { labels } = await (await read(await accessTokenFor('no-label@example.com'), 'labels')).json();
    assert.equal(labels.some((label) => label.name === 'Cockpit'), false);
    assert.equal((await read('not-a-stub-token', 'labels')).status, 401);
  });

  it('records a conversation labelled and a reply arriving as history, which moves the position on', async () => {
    const token = await accessTokenFor('history@example.com');
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=history%40example.com&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const { historyId: before } = await (await read(token, 'profile')).json();

    const labelled = await act('label', 'subject=Hello');
    const reply = await act('reply', `thread=${labelled.thread}`);

    const { history, historyId } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.equal(historyId, reply.historyId);
    assert.deepEqual(
      history.map((record) => Object.keys(record).filter((key) => key.startsWith('messages') || key.startsWith('labels'))),
      [['messages', 'labelsAdded'], ['messages', 'messagesAdded']],
    );
    const { threads } = await (await read(token, `threads?labelIds=Label_1001`)).json();
    assert.equal(threads.some((thread) => thread.id === labelled.thread), true);
    assert.equal(
      (await (await read(token, `history?startHistoryId=${reply.historyId}`)).json()).history,
      undefined,
    );
  });

  // What a conversation's later messages look like to a check following it
  // ("A Gmail starred conversation is one Item whose status follows who wrote
  // last", issue 1705).
  it('adds a reply from whom it is told, or sent from the mailbox, and reads each one by its id', async () => {
    const token = await accessTokenFor('replies@example.com');
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=replies%40example.com&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const { thread } = await act('star', 'subject=Dinner');

    const theirs = await act('reply', `thread=${thread}&from=${encodeURIComponent('Steven Noels <steven@example.com>')}&text=Friday%3F`);
    const mine = await act('reply', `thread=${thread}&sent`);

    const header = (message, name) => message.payload.headers.find((one) => one.name === name).value;
    const theirMessage = await (await read(token, `messages/${theirs.message}?format=full`)).json();
    const myMessage = await (await read(token, `messages/${mine.message}?format=full`)).json();
    assert.deepEqual([header(theirMessage, 'From'), theirMessage.labelIds], ['Steven Noels <steven@example.com>', ['INBOX', 'UNREAD']]);
    assert.equal(Buffer.from(theirMessage.payload.body.data, 'base64url').toString(), 'Friday?');
    assert.deepEqual([header(myMessage, 'From'), myMessage.labelIds], ['replies@example.com', ['SENT']]);
    assert.equal((await read(token, 'messages/no-such-message?format=full')).status, 404);
  });

  // What Email… makes, and what a person then does with it ("Email… makes a
  // Gmail draft the Item then follows", issue 1708).
  it('makes a draft from its raw message, then sends one where it stands and deletes another unsent, as a test asks', async () => {
    const token = await accessTokenFor('drafts@example.com');
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=drafts%40example.com&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const draftOf = (subject) =>
      fetch(`${issuer.origin}/gmail/v1/users/me/drafts`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { raw: Buffer.from(`Subject: ${subject}\r\n\r\n`).toString('base64url') } }),
      }).then((answer) => answer.json());

    const sending = await draftOf('Plan a dinner');
    const deleting = await draftOf('Never mind');
    const listed = await (await fetch(`${issuer.origin}/gmail-stub/drafts?email=drafts%40example.com`)).json();
    assert.deepEqual(listed.map((one) => one.subject), ['Plan a dinner', 'Never mind']);
    assert.equal((await read(token, `drafts/${sending.id}?format=minimal`)).status, 200);

    await act('send-draft', `draft=${sending.id}`);
    await act('delete-draft', `draft=${deleting.id}`);

    assert.equal((await read(token, `drafts/${sending.id}?format=minimal`)).status, 404);
    assert.deepEqual((await (await read(token, `messages/${sending.message.id}?format=full`)).json()).labelIds, ['SENT']);
    assert.equal((await read(token, `threads/${deleting.message.threadId}?format=minimal`)).status, 404);
  });

  // What Claude wrote into a draft, which a test reads back (issue 1730).
  it('lists a draft with the body it was made with, decoded from the encoding it was sent in', async () => {
    const token = await accessTokenFor('drafts-with-a-body@example.com');
    const body = 'Dag Steven,\r\n\r\nDonderdag past ✓ [hoe laat?]';
    const raw = ['Subject: Plan', 'Content-Transfer-Encoding: base64', '', Buffer.from(body).toString('base64')].join('\r\n');

    await fetch(`${issuer.origin}/gmail/v1/users/me/drafts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { raw: Buffer.from(raw).toString('base64url') } }),
    });

    const listed = await (await fetch(`${issuer.origin}/gmail-stub/drafts?email=drafts-with-a-body%40example.com`)).json();
    assert.deepEqual(listed.map((one) => one.body), [body]);
  });

  // Claude's draft read back and written again in place, and a person editing it (issue 1732).
  it('reads a draft back whole or raw, replaces its message under the same id, and lets a test edit it', async () => {
    const token = await accessTokenFor('rewriting@example.com');
    const make = (text) => ['Subject: Plan', 'Content-Transfer-Encoding: base64', '', Buffer.from(text).toString('base64')].join('\r\n');
    const made = await fetch(`${issuer.origin}/gmail/v1/users/me/drafts`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { raw: Buffer.from(make('Thursday?')).toString('base64url') } }),
    }).then((answer) => answer.json());
    const words = async () => {
      const full = await (await read(token, `drafts/${made.id}?format=full`)).json();
      return Buffer.from(full.message.payload.body.data, 'base64url').toString();
    };
    assert.equal(await words(), 'Thursday?');
    const raw = (await (await read(token, `drafts/${made.id}?format=raw`)).json()).message.raw;
    assert.equal(Buffer.from(raw, 'base64url').toString(), make('Thursday?'));

    const updated = await fetch(`${issuer.origin}/gmail/v1/users/me/drafts/${made.id}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: made.id, message: { raw: Buffer.from(make('Friday!')).toString('base64url'), threadId: made.message.threadId } }),
    }).then((answer) => answer.json());

    assert.equal(updated.id, made.id);
    assert.equal(await words(), 'Friday!');
    const listed = await (await fetch(`${issuer.origin}/gmail-stub/drafts?email=rewriting%40example.com`)).json();
    assert.deepEqual(listed.map((one) => [one.id, one.body, one.rewritten]), [[made.id, 'Friday!', 1]]);

    await fetch(`${issuer.origin}/gmail-stub/edit-draft?email=rewriting%40example.com&draft=${made.id}&text=Saturday`, { method: 'POST' });
    assert.equal(await words(), 'Saturday');
  });

  // The mail sent from the mailbox, which Follow a sent email… lists (issue 1710).
  it('lists the mail sent from the mailbox, newest first, with each email carrying its recipients and snippet', async () => {
    const token = await accessTokenFor('sending@example.com');
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=sending%40example.com&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const { thread } = await act('star', 'subject=Dinner');
    const reply = await act('reply', `thread=${thread}&sent&text=Friday`);

    const listed = await (await read(token, 'messages?labelIds=SENT&maxResults=2')).json();

    assert.equal(listed.messages.length, 2);
    assert.equal(listed.messages[1] === undefined, false);
    const email = await (await read(token, `messages/${listed.messages[1].id}?format=metadata`)).json();
    assert.deepEqual(email.labelIds, ['SENT']);
    assert.match(email.snippet, /quote|offer|dinner/i);
    assert.equal(email.payload.headers.find((one) => one.name === 'To').value.includes('@'), true);
    const all = (await (await read(token, 'messages?labelIds=SENT')).json()).messages.map((one) => one.id);
    assert.equal(all.includes(reply.message), true);
  });

  it('sends an email a test asks for, which the Sent listing then names first, with its recipient and snippet', async () => {
    const token = await accessTokenFor('sending-now@example.com');
    const sent = await fetch(
      `${issuer.origin}/gmail-stub/send?email=sending-now%40example.com&subject=Just%20sent&to=${encodeURIComponent('Steven Noels <steven@example.com>')}&text=Friday%3F`,
      { method: 'POST' },
    ).then((answer) => answer.json());

    const listed = (await (await read(token, 'messages?labelIds=SENT&maxResults=10')).json()).messages;

    assert.equal(listed[0].id, sent.message);
    const email = await (await read(token, `messages/${sent.message}?format=metadata`)).json();
    assert.equal(email.snippet, 'Friday?');
    assert.deepEqual(
      email.payload.headers.filter((one) => ['Subject', 'To'].includes(one.name)).map((one) => one.value),
      ['Just sent', 'Steven Noels <steven@example.com>'],
    );
  });

  it('takes the label off, moves to the bin and labels again, each leaving the listing as Gmail would', async () => {
    const token = await accessTokenFor('closing@example.com');
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=closing%40example.com&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const listed = async () => (await (await read(token, 'threads?labelIds=Label_1001')).json()).threads.map((thread) => thread.id);
    const { thread } = await act('label', 'subject=To%20close');
    const { historyId: before } = await (await read(token, 'profile')).json();

    await act('unlabel', `thread=${thread}`);
    assert.equal((await listed()).includes(thread), false);
    await act('label', `thread=${thread}`);
    assert.equal((await listed()).includes(thread), true);
    await act('trash', `thread=${thread}`);
    assert.equal((await listed()).includes(thread), false);
    await act('label', `thread=${thread}&quietly`);
    assert.equal((await listed()).includes(thread), true);

    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(
      history.map((record) => [Object.keys(record).find((key) => key.startsWith('labels')), record[Object.keys(record).find((key) => key.startsWith('labels'))][0].labelIds]),
      [
        ['labelsRemoved', ['Label_1001']],
        ['labelsAdded', ['Label_1001']],
        ['labelsAdded', ['TRASH']],
      ],
    );
  });

  // What flagging a conversation in Outlook does to the mailbox ("Connect
  // Gmail by star, and bring in conversations starred from then on", issue
  // 822) - a label called Cockpit or not.
  it('stars a new conversation as history, in a mailbox with no label called Cockpit too, and lists what it was asked', async () => {
    const token = await accessTokenFor('no-label-starred@example.com');
    const { historyId: before } = await (await read(token, 'profile')).json();

    const starred = await fetch(`${issuer.origin}/gmail-stub/star?email=no-label-starred%40example.com&subject=Flagged`, {
      method: 'POST',
    }).then((answer) => answer.json());

    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(
      history.map((record) => [record.labelsAdded[0].message.threadId, record.labelsAdded[0].labelIds]),
      [[starred.thread, ['STARRED']]],
    );
    const { messages } = await (await read(token, 'messages?labelIds=STARRED')).json();
    assert.deepEqual(messages, [{ id: starred.message, threadId: starred.thread }]);
    const asked = await (await fetch(`${issuer.origin}/gmail-stub/asked?email=no-label-starred%40example.com`)).json();
    assert.deepEqual(asked, ['profile', 'history', 'messages']);
  });

  // Unstarring in Gmail, or clearing the flag in Outlook, and starring again
  // ("Keep a starred Gmail task in step with its star, both ways", issue 823).
  it('takes the star off a conversation and puts it back, each as history and in the listing', async () => {
    const token = await accessTokenFor('no-label-unstarred@example.com');
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=no-label-unstarred%40example.com&${query}`, { method: 'POST' }).then(
        (answer) => answer.json(),
      );
    const listed = async () => (await (await read(token, 'messages?labelIds=STARRED')).json()).messages.map((email) => email.threadId);
    const starred = async (thread) =>
      (await (await fetch(`${issuer.origin}/gmail-stub/thread?email=no-label-unstarred%40example.com&thread=${thread}`)).json())
        .starred;
    const { thread } = await act('star', 'subject=Flagged');
    const { historyId: before } = await (await read(token, 'profile')).json();

    await act('unstar', `thread=${thread}`);
    assert.equal(await starred(thread), false);
    assert.equal((await listed()).includes(thread), false);
    await act('star', `thread=${thread}`);
    assert.equal(await starred(thread), true);
    assert.equal((await listed()).includes(thread), true);

    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(
      history.map((record) => [Object.keys(record).find((key) => key.startsWith('labels')), record[Object.keys(record).find((key) => key.startsWith('labels'))][0].labelIds]),
      [
        ['labelsRemoved', ['STARRED']],
        ['labelsAdded', ['STARRED']],
      ],
    );
  });

  // A star belongs to one email ("Bring in each email you star in Gmail as its
  // own Item", issue 1398): the stand-in answers per email as Gmail does.
  it('stars one email of a conversation alone, as history and in the listing, naming the email and its conversation', async () => {
    const email = 'per-email@example.com';
    const token = await accessTokenFor(email);
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=${encodeURIComponent(email)}&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const labelsOf = async (message) =>
      (await (await fetch(`${issuer.origin}/gmail-stub/message?email=${encodeURIComponent(email)}&message=${message}`)).json()).labelIds;
    const { thread, message: first } = await act('label', 'subject=Invoice%20one');
    const { message: second } = await act('reply', `thread=${thread}`);
    const { historyId: before } = await (await read(token, 'profile')).json();

    await act('star', `message=${second}`);

    assert.equal((await labelsOf(second)).includes('STARRED'), true);
    assert.equal((await labelsOf(first)).includes('STARRED'), false);
    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(
      history.map((record) => [record.labelsAdded[0].message.id, record.labelsAdded[0].message.threadId, record.labelsAdded[0].labelIds]),
      [[second, thread, ['STARRED']]],
    );
    const listed = await (await read(token, 'messages?labelIds=STARRED')).json();
    assert.deepEqual(listed.messages, [{ id: second, threadId: thread }]);
  });

  // A LinkedIn message notification, for a test to deliver ("Follow the
  // LinkedIn conversation instead of the notification", issue 1711).
  it('delivers a LinkedIn message notification in a conversation of its own, found by its sender', async () => {
    const email = 'linkedin@example.com';
    const token = await accessTokenFor(email);
    const { thread, message } = await fetch(
      `${issuer.origin}/gmail-stub/linkedin?email=${encodeURIComponent(email)}&text=Friday%20works&conversation=2-abc`,
      { method: 'POST' },
    ).then((answer) => answer.json());

    const listed = await (await read(token, 'messages?q=from%3Amessages-noreply%40linkedin.com')).json();
    assert.deepEqual(listed.messages, [{ id: message, threadId: thread }]);
    const sent = await (await read(token, `messages/${message}`)).json();
    assert.equal(sent.payload.headers.find((header) => header.name === 'From').value, 'Steven Noels via LinkedIn <messages-noreply@linkedin.com>');
    assert.match(Buffer.from(sent.payload.body.data, 'base64url').toString(), /Friday works[\s\S]*thread\/2-abc\//);
  });

  it('delivers a digest-sender LinkedIn email with the digest link, found by a search naming both senders', async () => {
    const email = 'linkedin-digest@example.com';
    const token = await accessTokenFor(email);
    const { thread, message } = await fetch(
      `${issuer.origin}/gmail-stub/linkedin?email=${encodeURIComponent(email)}&sender=digest&text=Friday%20works&conversation=2-abc`,
      { method: 'POST' },
    ).then((answer) => answer.json());

    const query = encodeURIComponent('from:(messages-noreply@linkedin.com OR messaging-digest-noreply@linkedin.com)');
    const listed = await (await read(token, `messages?q=${query}`)).json();
    assert.deepEqual(listed.messages, [{ id: message, threadId: thread }]);
    const sent = await (await read(token, `messages/${message}`)).json();
    assert.equal(sent.payload.headers.find((header) => header.name === 'From').value, 'Steven Noels via LinkedIn <messaging-digest-noreply@linkedin.com>');
    assert.match(Buffer.from(sent.payload.body.data, 'base64url').toString(), /thread\/2-abc\?lipi=.*otpToken=/);
  });

  it('takes the star off one email alone, leaving the history record Gmail leaves and the other starred email listed', async () => {
    const email = 'per-email-off@example.com';
    const token = await accessTokenFor(email);
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=${encodeURIComponent(email)}&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const { thread, message: first } = await act('star', 'subject=Invoice%20one');
    const { message: second } = await act('reply', `thread=${thread}`);
    await act('star', `message=${second}`);
    const { historyId: before } = await (await read(token, 'profile')).json();

    await act('unstar', `message=${first}`);

    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(
      history.map((record) => [Object.keys(record).find((key) => key.startsWith('labels')), record.labelsRemoved[0].message.id, record.labelsRemoved[0].labelIds]),
      [['labelsRemoved', first, ['STARRED']]],
    );
    const listed = await (await read(token, 'messages?labelIds=STARRED')).json();
    assert.deepEqual(listed.messages, [{ id: second, threadId: thread }]);
  });

  it('unstars one email through messages.modify alone, recording that email and no other', async () => {
    const email = 'per-email-modify@example.com';
    const token = await accessTokenFor(email);
    const act = (what, query) =>
      fetch(`${issuer.origin}/gmail-stub/${what}?email=${encodeURIComponent(email)}&${query}`, { method: 'POST' }).then((answer) => answer.json());
    const { thread, message: first } = await act('star', 'subject=Invoice%20one');
    const { message: second } = await act('reply', `thread=${thread}`);
    await act('star', `message=${second}`);
    const { historyId: before } = await (await read(token, 'profile')).json();

    const modified = await fetch(`${issuer.origin}/gmail/v1/users/me/messages/${second}/modify`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ removeLabelIds: ['STARRED'] }),
    });

    assert.equal(modified.status, 200);
    assert.equal((await modified.json()).labelIds.includes('STARRED'), false);
    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(history.map((record) => record.labelsRemoved[0].message.id), [second]);
    const listed = await (await read(token, 'messages?labelIds=STARRED')).json();
    assert.deepEqual(listed.messages, [{ id: first, threadId: thread }]);
    const asked = await (await fetch(`${issuer.origin}/gmail-stub/modified?email=${encodeURIComponent(email)}`)).json();
    assert.deepEqual(asked, [{ email, thread, message: second, removeLabelIds: ['STARRED'] }]);
  });

  // What Cockpit asks of the mailbox when a task is done or reopened there
  // ("Take the Cockpit label off in Gmail when its task is done in Cockpit",
  // issue 728).
  it('takes the label off a conversation and puts it back when asked, recording only what changed', async () => {
    const token = await accessTokenFor('mirrored@example.com');
    const { thread } = await fetch(`${issuer.origin}/gmail-stub/label?email=mirrored%40example.com&subject=Mirrored`, {
      method: 'POST',
    }).then((answer) => answer.json());
    const { historyId: before } = await (await read(token, 'profile')).json();
    const modify = (change) =>
      fetch(`${issuer.origin}/gmail/v1/users/me/threads/${thread}/modify`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(change),
      });
    const labelled = async () =>
      (await (await fetch(`${issuer.origin}/gmail-stub/thread?email=mirrored%40example.com&thread=${thread}`)).json()).labelled;

    assert.equal((await modify({ removeLabelIds: ['Label_1001'] })).status, 200);
    assert.equal(await labelled(), false);
    await modify({ removeLabelIds: ['Label_1001'] });
    await modify({ addLabelIds: ['Label_1001'] });
    assert.equal(await labelled(), true);

    const { history } = await (await read(token, `history?startHistoryId=${before}`)).json();
    assert.deepEqual(
      history.map((record) => Object.keys(record).find((key) => key.startsWith('labels'))),
      ['labelsRemoved', 'labelsAdded'],
    );
    const asked = await (await fetch(`${issuer.origin}/gmail-stub/modified?email=mirrored%40example.com`)).json();
    assert.equal(asked.filter((one) => one.thread === thread).length, 3);
  });
});

// Gmail's search words, reading an email's headers alone, and the newsletters one
// mailbox holds ("Local development: the made-up mailbox has no newsletters…",
// issue 2440). The searches' own rules are in stub-gmail-search.test.mjs; what is
// held here is that the mailbox answers them in Gmail's shape.
describe('the stub issuer answers searches, headers alone and newsletters the way Gmail would', () => {
  async function accessTokenFor(email) {
    const granted = await (await spend(await codeFor(email, { scope: 'openid email gmail.modify', offline: true }))).json();
    return granted.access_token;
  }
  const read = (token, path) =>
    fetch(`${issuer.origin}/gmail/v1/users/me/${path}`, { headers: { authorization: `Bearer ${token}` } });
  const searched = async (token, query, extra = '', kind = 'messages') =>
    (await read(token, `${kind}?q=${encodeURIComponent(query)}${extra}`)).json();
  const subjectsOf = async (token, found) =>
    Promise.all(
      (found.messages ?? []).map(
        async ({ id }) => (await (await read(token, `messages/${id}?format=metadata&metadataHeaders=Subject`)).json()).payload.headers[0].value,
      ),
    );
  const act = (what, email, query = '') =>
    fetch(`${issuer.origin}/gmail-stub/${what}?email=${encodeURIComponent(email)}${query}`, { method: what === 'read' ? 'GET' : 'POST' });
  const decoded = (part) => Buffer.from(part.body.data, 'base64url').toString('utf8');

  it('finds mail by sender, folder and words, newest first, and leaves out what the bin holds', async () => {
    const token = await accessTokenFor('searching@example.com');
    assert.deepEqual(await subjectsOf(token, await searched(token, 'in:sent')), [
      'Quote for the kitchen renovation',
      'Offer for the new office lease',
      'Dinner with Steven Noels',
    ]);
    assert.deepEqual(await subjectsOf(token, await searched(token, 'from:(anna@example.com OR lotte)')), [
      '',
      'Quarterly figures for the board',
    ]);
    assert.deepEqual(await subjectsOf(token, await searched(token, 'subject:lunch -from:anna')), ['Lunch on Thursday?']);
    assert.deepEqual(await subjectsOf(token, await searched(token, 'in:inbox from:pieter', '&labelIds=Label_1001')), ['Lunch on Thursday?']);
    const threads = await searched(token, 'from:anna', '', 'threads');
    assert.deepEqual(threads.threads.map((one) => one.id), ['18f0a1b2c3d4e5f1']);

    // The bin is left out unless a search asks for it.
    await act('trash', 'searching@example.com', '&thread=18f0a1b2c3d4e5f1');
    assert.equal((await searched(token, 'from:anna')).resultSizeEstimate, 0);
    assert.equal((await searched(token, 'from:anna in:trash')).resultSizeEstimate, 1);
    assert.equal((await searched(token, 'from:anna in:anywhere')).resultSizeEstimate, 1);
  });

  it('pages a search, and answers a search that finds nothing with no list', async () => {
    const token = await accessTokenFor('paging@example.com');
    const first = await searched(token, 'in:sent', '&maxResults=2');
    const second = await searched(token, 'in:sent', `&maxResults=2&pageToken=${first.nextPageToken}`);
    assert.equal(first.messages.length, 2);
    assert.equal(second.messages.length, 1);
    assert.equal(second.nextPageToken, undefined);
    assert.equal(first.resultSizeEstimate, 3);
    assert.deepEqual(await searched(token, 'from:nobody@nowhere.example'), { resultSizeEstimate: 0 });
  });

  it('refuses a search word it does not know with a 400 in Google’s shape, naming it, for emails and conversations alike', async () => {
    const token = await accessTokenFor('refusing@example.com');
    for (const kind of ['messages', 'threads']) {
      const refused = await read(token, `${kind}?q=${encodeURIComponent('from:anna has:attachment')}`);
      assert.equal(refused.status, 400);
      const { error } = await refused.json();
      assert.equal(error.code, 400);
      assert.equal(error.status, 'INVALID_ARGUMENT');
      assert.match(error.message, /has:attachment/);
      assert.equal(error.errors[0].reason, 'invalidArgument');
    }
  });

  it('still answers the three searches Cockpit makes today', async () => {
    const token = await accessTokenFor('today@example.com');
    const linkedIn = 'messages-noreply@linkedin.com';
    await act('linkedin', 'today@example.com', '&text=Friday');
    const notified = await searched(token, `from:(${linkedIn} OR messaging-digest-noreply@linkedin.com)`);
    assert.equal(notified.messages.length, 1);
    assert.equal((await searched(token, '-in:drafts', '&maxResults=3')).messages.length, 3);
    const sent = await (await read(token, 'messages?labelIds=SENT')).json();
    assert.equal(sent.messages.length, 3);
  });

  it('gives the headers named, in any case, and no body, for one email and for a conversation', async () => {
    const token = await accessTokenFor('headers@example.com');
    const one = await (await read(token, 'messages/18f0a1b2c3d4e5f1?format=metadata&metadataHeaders=from&metadataHeaders=SUBJECT')).json();
    assert.deepEqual(one.payload.headers.map((header) => header.name), ['Subject', 'From']);
    assert.deepEqual(Object.keys(one.payload), ['mimeType', 'headers']);
    const everything = await (await read(token, 'messages/18f0a1b2c3d4e5f1?format=metadata')).json();
    assert.equal(everything.payload.body, undefined);
    const minimal = await (await read(token, 'messages/18f0a1b2c3d4e5f1?format=minimal')).json();
    assert.equal(minimal.payload, undefined);
    assert.equal(minimal.id, '18f0a1b2c3d4e5f1');
    const thread = await (await read(token, 'threads/18f0a1b2c3d4e5f3?format=metadata&metadataHeaders=From')).json();
    assert.equal(thread.messages.length, 2);
    assert.ok(thread.messages.every((message) => message.payload.body === undefined && message.payload.headers.length === 1));
  });

  it('lists an email as read only when its whole body was handed out, in the order it was', async () => {
    const token = await accessTokenFor('reading@example.com');
    await read(token, 'messages/18f0a1b2c3d4e5f1?format=metadata&metadataHeaders=From');
    await read(token, 'threads/18f0a1b2c3d4e5f2?format=minimal');
    assert.deepEqual(await (await act('read', 'reading@example.com')).json(), []);
    await read(token, 'messages/18f0a1b2c3d4e5f2?format=full');
    await read(token, 'threads/18f0a1b2c3d4e5f3');
    await read(token, 'messages/18f0a1b2c3d4e5f2');
    assert.deepEqual(await (await act('read', 'reading@example.com')).json(), ['18f0a1b2c3d4e5f2', '18f0a1b2c3d4e5f3', '18f0a1b2c3d4e5f4']);
  });

  it('holds nine newsletters over three days beside ordinary mail, for an address starting newsletters and no other', async () => {
    const email = 'newsletters@example.com';
    const token = await accessTokenFor(email);
    const headersOf = async (id) => {
      const message = await (await read(token, `messages/${id}?format=metadata`)).json();
      return Object.fromEntries(message.payload.headers.map((header) => [header.name, header.value]));
    };
    const recent = await searched(token, 'newer_than:3d');
    const all = await Promise.all(recent.messages.map(async ({ id }) => ({ id, ...(await headersOf(id)) })));
    const withUnsubscribe = all.filter((one) => one['List-Unsubscribe']);
    const letters = withUnsubscribe.filter((one) => !one.From.includes('bookinghelper.example'));
    assert.equal(letters.length, 9);
    // Told apart by name where an address is shared.
    const worknet = letters.filter((one) => one.From.includes('<newsletters@worknet.example>'));
    assert.deepEqual([...new Set(worknet.map((one) => one.From.split(' <')[0]))].sort(), ['Book Corner', 'Data Notes']);
    for (const one of letters) assert.ok(one['List-Id'] && one['Message-ID'] && one.To === email && one.Subject && one.Date, one.Subject);

    // Three on each of three days, counted back from the start.
    assert.equal(letters.filter((one) => one.id).length, 9);
    const onDay = async (query) => (await subjectsOf(token, await searched(token, `${query} -from:bookinghelper -from:ruben -from:sofie -subject:subscription`))).length;
    assert.equal(await onDay('newer_than:1d'), 3);
    assert.equal(await onDay('older_than:1d newer_than:2d'), 3);
    assert.equal(await onDay('older_than:2d newer_than:3d'), 3);

    // Ordinary mail carries no unsubscribe header, one of them from a newsletter's own address; the automated one carries it.
    const ordinary = all.filter((one) => !one['List-Unsubscribe']);
    assert.equal(ordinary.length, 3);
    assert.ok(ordinary.some((one) => one.From.includes('<daily@dailysample.example>')));
    assert.equal(withUnsubscribe.length - letters.length, 1);

    // Each newsletter is HTML, and most also plain text.
    const bodies = await Promise.all(letters.map(async (one) => (await (await read(token, `messages/${one.id}`)).json()).payload));
    assert.ok(bodies.every((payload) => (payload.parts ?? [payload]).some((part) => part.mimeType === 'text/html' && /<h2>.*<a href="https:\/\//.test(decoded(part)))));
    assert.ok(bodies.some((payload) => payload.mimeType === 'multipart/alternative'));
    assert.ok(bodies.some((payload) => payload.mimeType === 'text/html'));

    const other = await accessTokenFor('someone@example.com');
    assert.equal((await searched(other, 'newer_than:3d')).resultSizeEstimate, 0);
  });

  it('delivers the next prepared newsletter, one by name or one in the caller’s words, each as the newest mail', async () => {
    const email = 'newsletters-delivery@example.com';
    const token = await accessTokenFor(email);
    const newest = async () => (await searched(token, '', '&maxResults=1')).messages[0].id;
    const deliver = async (query) => (await act('newsletter', email, query)).json();

    const first = await deliver('');
    assert.equal(first.letter, 'daily-repeat');
    assert.equal(await newest(), first.message);
    const second = await deliver('');
    assert.equal(second.letter, 'people-and-tools-59');
    // One asked for by name counts as delivered, so the next one is not it again.
    const named = await deliver('&letter=lead-sample-wednesday');
    assert.equal(named.letter, 'lead-sample-wednesday');
    // All three delivered: the next starts again, as a new email.
    const again = await deliver('');
    assert.equal(again.letter, 'daily-repeat');
    assert.ok(![first.message, second.message, named.message].includes(again.message));

    const unknown = await act('newsletter', email, '&letter=nothing');
    assert.equal(unknown.status, 404);
    assert.ok((await unknown.json()).letters.includes('daily-repeat'));

    const own = await deliver(`&subject=${encodeURIComponent('A <b>bold</b> claim')}&name=Odd%20Letter&address=odd%40oddletter.example&text=${encodeURIComponent('Fish & chips')}&link=${encodeURIComponent('https://oddletter.example/a?x="1"')}`);
    assert.equal(await newest(), own.message);
    const message = await (await read(token, `messages/${own.message}`)).json();
    const html = decoded(message.payload.parts.find((part) => part.mimeType === 'text/html'));
    assert.ok(html.includes('A &lt;b&gt;bold&lt;/b&gt; claim') && html.includes('Fish &amp; chips') && html.includes('x=&quot;1&quot;'));
    assert.ok(!html.includes('<b>bold</b>'));
    assert.ok(message.payload.headers.some((header) => header.name === 'From' && header.value === 'Odd Letter <odd@oddletter.example>'));

    const { history } = await (await read(token, 'history?startHistoryId=1000')).json();
    assert.ok(history.some((record) => record.messagesAdded?.[0].message.id === own.message));
  });

  it('delivers a newsletter into a mailbox that has no label called Cockpit, where it is the newest mail', async () => {
    const email = 'no-label-newsletter@example.com';
    const token = await accessTokenFor(email);
    const delivered = await (await act('newsletter', email)).json();
    assert.equal((await searched(token, '', '&maxResults=1')).messages[0].id, delivered.message);

    // Another run of the stand-in starts its count again, and its first delivery is still a new email to Cockpit.
    const restarted = await startStubIssuer({ port: 0, seedPath });
    try {
      const after = await (await fetch(`${restarted.origin}/gmail-stub/newsletter?email=${encodeURIComponent(email)}`, { method: 'POST' })).json();
      assert.equal(after.historyId, delivered.historyId);
      assert.notEqual(after.message, delivered.message);
    } finally {
      restarted.close();
    }
  });
});

describe('the stub issuer stands in for an Outlook mailbox the way Microsoft Graph answers', () => {
  async function accessTokenFor(email) {
    // Microsoft asks for a refresh token with the scope `offline_access`, not Google's access type.
    const granted = await (await spend(await codeFor(email, { scope: 'openid email offline_access Mail.ReadWrite' }))).json();
    return granted.access_token;
  }
  const graph = (token, path, init = {}) =>
    fetch(`${issuer.origin}/v1.0/me/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
  const flagged = `messages?$filter=${encodeURIComponent("flag/flagStatus eq 'flagged'")}&$select=id,parentFolderId,flag,categories`;

  it('lists the flagged messages a page at a time and the categorised ones apart, and reads each', async () => {
    const token = await accessTokenFor('graph@example.com');
    const first = await (await graph(token, `${flagged}&$top=1`)).json();
    assert.equal(first.value.length, 1);
    const second = await (await fetch(first['@odata.nextLink'], { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(second.value.length, 1);
    assert.equal(second['@odata.nextLink'], undefined);

    const category = `messages?$filter=${encodeURIComponent("categories/any(c:c eq 'Cockpit')")}`;
    assert.equal((await (await graph(token, category)).json()).value.length, 1);

    const message = await (await graph(token, `messages/${first.value[0].id}`)).json();
    assert.equal(message.subject, 'Supplier contract to review');
    assert.equal((await graph(token, 'messages/no-such-message')).status, 404);
    assert.equal((await graph('not-a-stub-token', 'mailFolders/deleteditems')).status, 401);
  });

  it('lists the categories its messages carry as the mailbox category list', async () => {
    const token = await accessTokenFor('graph@example.com');
    const listed = await (await graph(token, 'outlook/masterCategories')).json();
    assert.ok(listed.value.some((one) => one.displayName === 'Cockpit'));
  });

  it('completes a flag, and refuses a category write made against a version it has moved past', async () => {
    const token = await accessTokenFor('graph-write@example.com');
    const [{ id }] = (await (await graph(token, flagged)).json()).value;
    const write = (body, ifMatch) =>
      graph(token, `messages/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...(ifMatch ? { 'if-match': ifMatch } : {}) },
        body: JSON.stringify(body),
      });
    const read = async () =>
      (await fetch(`${issuer.origin}/graph-stub/message?email=graph-write%40example.com&id=${id}`)).json();

    const { '@odata.etag': version } = await (await graph(token, `messages/${id}?$select=categories`)).json();
    assert.equal((await write({ flag: { flagStatus: 'complete' } })).status, 200);
    assert.equal((await read()).flagStatus, 'complete');
    assert.equal((await write({ categories: ['Cockpit'] }, version)).status, 412);
    assert.deepEqual((await read()).categories, []);
  });

  it('answers every call with a status a test asks for, until it asks for none', async () => {
    const token = await accessTokenFor('graph-refusing@example.com');
    const refuse = (status) =>
      fetch(`${issuer.origin}/graph-stub/refuse?email=graph-refusing%40example.com&status=${status}`, { method: 'POST' });

    await refuse(403);
    assert.equal((await graph(token, flagged)).status, 403);
    await refuse(0);
    assert.equal((await graph(token, flagged)).status, 200);
  });

  it('flags a new message for a test, and records the calls it was asked', async () => {
    const token = await accessTokenFor('graph-flagging@example.com');
    const { id } = await fetch(`${issuer.origin}/graph-stub/flag?email=graph-flagging%40example.com&subject=Just%20flagged`, {
      method: 'POST',
    }).then((answer) => answer.json());
    const listed = (await (await graph(token, flagged)).json()).value.map((one) => one.id);
    assert.ok(listed.includes(id));
    const asked = await (await fetch(`${issuer.origin}/graph-stub/asked?email=graph-flagging%40example.com`)).json();
    assert.deepEqual(asked, [`GET ${flagged.split('?')[0]}`]);
  });

  // What a followed conversation's later messages look like to a check ("Outlook
  // follows the flagged conversation as Gmail does", issue 1707).
  it('adds a reply to a conversation, sent from the mailbox or not, and lists a conversation and the mail received since', async () => {
    const token = await accessTokenFor('graph-replying@example.com');
    const at = (path) => `${issuer.origin}/graph-stub/${path}`;
    const act = (path) => fetch(at(path), { method: 'POST' }).then((answer) => answer.json());
    const { conversation } = await act('flag?email=graph-replying%40example.com&subject=Dinner');
    const theirs = await act(`reply?email=graph-replying%40example.com&conversation=${encodeURIComponent(conversation)}&text=Friday%3F`);
    const mine = await act(`reply?email=graph-replying%40example.com&conversation=${encodeURIComponent(conversation)}&sent`);
    const sentItems = (await (await graph(token, 'mailFolders/sentitems?$select=id')).json()).id;

    const whole = await (
      await graph(token, `messages?$filter=${encodeURIComponent(`conversationId eq '${conversation}'`)}&$select=id,parentFolderId,bodyPreview`)
    ).json();
    assert.equal(whole.value.length, 3);
    assert.ok([theirs.id, mine.id].every((id) => whole.value.some((one) => one.id === id)));
    assert.equal(whole.value.find((one) => one.id === mine.id).parentFolderId, sentItems);
    assert.equal(whole.value.find((one) => one.id === theirs.id).bodyPreview, 'Friday?');

    const since = new Date(Date.now() - 60_000).toISOString(); // clock-ok: the stub stamps what a test adds on the real clock
    const recent = await (
      await graph(token, `messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}&$orderby=receivedDateTime&$select=id,conversationId`)
    ).json();
    assert.deepEqual(recent.value.map((one) => one.conversationId), [conversation, conversation, conversation]);
  });

  // What Email… makes, and what a person then does with it ("Email… makes an
  // Outlook draft the Item then follows", issue 1709).
  it('makes a draft, new or a reply, then sends one where it stands and deletes another unsent, as a test asks', async () => {
    const token = await accessTokenFor('graph-drafting@example.com');
    const at = (path) => `${issuer.origin}/graph-stub/${path}`;
    const act = (path) => fetch(at(path), { method: 'POST' });
    const { id: original, conversation } = await act('flag?email=graph-drafting%40example.com&subject=Dinner').then((answer) => answer.json());
    const post = (path, body) =>
      graph(token, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((answer) => answer.json());

    const sending = await post('messages', { subject: 'Plan a dinner', body: { contentType: 'text', content: '' } });
    const replying = await post(`messages/${original}/createReply`, {});
    assert.equal(sending.isDraft, true);
    assert.equal(replying.conversationId, conversation);
    assert.equal(replying.subject, 'RE: Dinner');
    assert.match(sending.webLink, /ItemID=/);
    assert.equal((await graph(token, 'messages/no-such-message/createReply', { method: 'POST', body: '{}' })).status, 404);
    // A draft takes a body: a new one as it is made, a reply's by an update that leaves the email it quotes.
    const withBody = await post('messages', { subject: 'With words', body: { contentType: 'text', content: 'Hi Steven' } });
    assert.equal(withBody.body.content, 'Hi Steven');
    assert.match(replying.body.content, /divRplyFwdMsg/);
    const updated = await graph(token, `messages/${replying.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: { contentType: 'html', content: '<div>Words</div>' + replying.body.content } }),
    }).then((answer) => answer.json());
    assert.match(updated.body.content, /^<div>Words<\/div>/);
    const unique = (await graph(token, `messages/${replying.id}?$select=id,uniqueBody`).then((answer) => answer.json())).uniqueBody;
    assert.equal(unique.contentType, 'html');
    // What it adds to the conversation leaves out the email it quotes (issue 1732).
    assert.match(unique.content, /Words/);
    assert.doesNotMatch(unique.content, /divRplyFwdMsg/);
    await act(`edit-draft?email=graph-drafting%40example.com&id=${replying.id}&text=${encodeURIComponent('And the wine.')}`);
    const edited = await graph(token, `messages/${replying.id}?$select=id,uniqueBody`).then((answer) => answer.json());
    assert.match(edited.uniqueBody.content, /And the wine\./);
    const listed = await (await fetch(at('drafts?email=graph-drafting%40example.com'))).json();
    assert.deepEqual(listed.map((one) => one.subject), ['Plan a dinner', 'RE: Dinner', 'With words']);

    await act(`send-draft?email=graph-drafting%40example.com&id=${sending.id}`);
    await act(`delete-draft?email=graph-drafting%40example.com&id=${replying.id}`);

    const sentItems = (await (await graph(token, 'mailFolders/sentitems?$select=id')).json()).id;
    const deletedItems = (await (await graph(token, 'mailFolders/deleteditems?$select=id')).json()).id;
    const sent = await (await graph(token, `messages/${sending.id}`)).json();
    assert.deepEqual([sent.isDraft, sent.parentFolderId], [false, sentItems]);
    const deleted = await (await graph(token, `messages/${replying.id}`)).json();
    assert.deepEqual([deleted.isDraft, deleted.parentFolderId], [true, deletedItems]);
  });

  it('lists Sent Items newest first, a draft sent joining them and a draft unsent staying out', async () => {
    const token = await accessTokenFor('graph-sent@example.com');
    const post = (path, body) =>
      graph(token, path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((answer) => answer.json());
    const sending = await post('messages', { subject: 'Just sent', body: { contentType: 'text', content: '' } });
    await post('messages', { subject: 'Never sent', body: { contentType: 'text', content: '' } });
    await fetch(`${issuer.origin}/graph-stub/send-draft?email=graph-sent%40example.com&id=${sending.id}`, { method: 'POST' });

    const listed = await (
      await graph(token, 'mailFolders/sentitems/messages?$top=2&$orderby=sentDateTime%20desc&$select=id,subject,toRecipients,sentDateTime,conversationId')
    ).json();

    assert.deepEqual(listed.value.map((one) => one.subject), ['Just sent', 'Quote for the kitchen renovation']);
    assert.deepEqual(listed.value[1].toRecipients, [{ emailAddress: { name: 'Marc Lambrecht', address: 'marc@example.com' } }]);
  });

  it('flags a new message with the categories a test names, and adds one to it later', async () => {
    const at = (path) => `${issuer.origin}/graph-stub/${path}`;
    const { id } = await fetch(at('flag?email=graph-tagging%40example.com&category=Customer%20Atlas'), {
      method: 'POST',
    }).then((answer) => answer.json());
    await fetch(at(`tag?email=graph-tagging%40example.com&id=${id}&category=Admin`), { method: 'POST' });
    const read = await (await fetch(at(`message?email=graph-tagging%40example.com&id=${id}`))).json();
    assert.deepEqual(read.categories, ['Customer Atlas', 'Admin']);
  });
});

describe('the stub issuer refuses a sign-in asking what an administrator has to approve, as Microsoft does', () => {
  const asking = async (email, scope) => {
    const ask = new URLSearchParams({
      client_id: 'cockpit-test',
      redirect_uri: REDIRECT,
      state: 'the-state',
      nonce: 'the-nonce',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      as: email,
      scope,
    });
    const picked = await fetch(`${issuer.origin}/authorize/pick?${ask}`, { redirect: 'manual' });
    return new URL(picked.headers.get('location')).searchParams;
  };
  const needing = (email, needs) => fetch(`${issuer.origin}/admin-approval?email=${encodeURIComponent(email)}&needs=${needs}`);

  it('refuses the whole sign-in with access_denied and AADSTS65001, keeping the state, where one scope in it needs an administrator', async () => {
    await needing('admin-needed@example.com', 'ChannelMessage.Read.All');

    const reply = await asking('admin-needed@example.com', 'openid Chat.Read ChannelMessage.Read.All offline_access');

    assert.equal(reply.get('error'), 'access_denied');
    assert.match(reply.get('error_description'), /^AADSTS65001/);
    assert.equal(reply.get('state'), 'the-state');
    assert.equal(reply.get('code'), null);
  });

  it('gives a code to the sign-in that asks for less, and to everyone else, and stops refusing once cleared', async () => {
    await needing('admin-needed@example.com', 'ChannelMessage.Read.All');

    assert.ok((await asking('admin-needed@example.com', 'openid Chat.Read offline_access')).get('code'));
    assert.ok((await asking('somebody-else@example.com', 'openid ChannelMessage.Read.All')).get('code'));

    await needing('admin-needed@example.com', '');
    assert.ok((await asking('admin-needed@example.com', 'openid ChannelMessage.Read.All')).get('code'));
  });
});

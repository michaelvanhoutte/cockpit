import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createStubGraph } from './stub-graph.mjs';
import { UnsupportedSearch, asksForBin, matchesSearch, parseSearch } from './stub-gmail-search.mjs';
import {
  PREPARED_NEWSLETTER_KEYS,
  holdsNewsletters,
  isPreparedNewsletter,
  newsletterInOwnWords,
  newsletterThreads,
  preparedNewsletter,
} from './stub-newsletters.mjs';

//
// An OpenID Connect issuer, for local development and the browser suite.
//
// **This is what keeps there being one way in.** Signing in is Google's answer
// to "who is this", and neither a worktree nor a test run can ask Google: a web
// OAuth client demands exact redirect URIs and every checkout here has ports of
// its own (lib/ports.mjs), quite apart from a browser suite that would need a
// real Google account to drive. The alternatives were a name picker kept alive
// behind a flag - a sign-in bypass compiled into the deployed application,
// defended by a variable being unset - or this: a second issuer, and one line
// of configuration saying which to believe (OIDC_ISSUER, apps/api/src/auth/
// issuer.ts).
//
// So the application runs the same code here as against Google: a real
// redirect, a real code exchange, a real RS256 signature checked against a
// published key, real state, nonce and PKCE. What differs is the consent
// screen, where Google shows an account chooser and this shows the people the
// seed put in the register, beside a box for anybody else and the name Google
// would give them.
//
// **Nothing here ships.** It is a script, started by `pnpm dev` and by the
// browser suite's own stack, and no deployed environment sets OIDC_ISSUER.
//

/** The directory a locally connected Microsoft account belongs to. */
const LOCAL_TENANT = 'cockpit-local-tenant';

/** What the Bot Framework calls itself, and what a channel call has to name. */
const CHANNEL_ISSUER = 'https://api.botframework.com';

/**
 * The addresses to offer, read out of the seed rather than written down again.
 *
 * `seed.sql` is the file that decides who a fresh environment has, so a second
 * list here would be a thing to keep in step by hand - and the one already kept
 * in step by hand (apps/api/tests/integration/seed.ts) drifted within a day of
 * the column existing. If the shape of the seed ever changes, this offers
 * nobody, which is visible the moment anybody tries to sign in.
 */
export function accountsIn(seedPath) {
  // Comments first, or the file's own prose about placeholder addresses becomes
  // a person you can sign in as.
  const seed = readFileSync(seedPath, 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  const addresses = [...seed.matchAll(/'([^'\s]+@[^'\s]+)'/g)].map((match) => match[1]);
  return [...new Set(addresses)];
}

/**
 * Starts the issuer and answers its origin: on this computer alone, or at
 * `reachedAt` too, the address a phone on the same Wi-Fi reaches it by.
 *
 * The signing key is generated per run and never written down: it exists for as
 * long as the stack does, which is exactly as long as any token it signs is
 * worth anything.
 */
export async function startStubIssuer({ port, seedPath, reachedAt = null }) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'stub-issuer';
  // Not `const`, because a port of 0 means "any free one" and which one that
  // was is only knowable once it is listening. Every read of it happens inside
  // a request, by which time it is settled.
  let issuer = `http://127.0.0.1:${port}`;
  const accounts = accountsIn(seedPath);
  /** Codes are single-use: spent once, gone, exactly as a real one is. */
  const issued = new Map();
  /** Every token handed back at `/revoke`, newest last. */
  const revoked = [];
  /**
   * The scopes an administrator has to approve for each account, as a tenant
   * holds them back from its people ("Read pasted Teams links: connecting Teams
   * asks for no read permission", issue 1754): a sign-in asking any of them is
   * refused as Microsoft refuses it, whole, and the one asking for the rest goes
   * through. Set at `/admin-approval?email=&needs=Chat.Read,ChannelMessage.Read.All`,
   * and cleared by `needs=` left empty.
   */
  const adminNeeds = new Map();
  /** Every `threads.modify` and `messages.modify` Gmail was asked for, newest last - what `/gmail-stub/modified` lists, `?email=` keeping one mailbox's. */
  const modifications = [];

  /**
   * The stand-in mailboxes, kept for the life of the issuer so what is done to
   * one - a conversation labelled, a reply arriving - is still there when the
   * next check reads it ("Bring in a conversation within five minutes of
   * labelling it Cockpit", issue 726).
   */
  const mailboxes = new Map();
  function heldMailbox(email) {
    if (!mailboxes.has(email)) mailboxes.set(email, stubMailbox(email, Date.now()));
    return mailboxes.get(email);
  }

  /**
   * What a person does in Gmail, for a test to do it from outside:
   * `POST /gmail-stub/label?email=&subject=&text=` labels a new conversation
   * Cockpit, and `POST /gmail-stub/reply?email=&thread=` adds a reply to one -
   * each leaving the history record Gmail would, and moving the mailbox's
   * position on. `POST /gmail-stub/unlabel?email=&thread=` takes the label
   * off one, `/gmail-stub/trash?email=&thread=` moves it to the bin, and
   * `/gmail-stub/label?email=&thread=` puts the label back ("Close a Gmail
   * task when its label comes off", issue 727). `POST
   * /gmail-stub/star?email=&subject=&text=` stars a new conversation, as
   * flagging it in Outlook does ("Connect Gmail by star, and bring in
   * conversations starred from then on", issue 822), from Anna unless `from=`
   * names its sender;
   * `/gmail-stub/unstar?email=&thread=` takes the star off one, and
   * `/gmail-stub/star?email=&thread=` puts it back ("Keep a starred Gmail task
   * in step with its star, both ways", issue 823). A star belongs to one
   * email, so `/gmail-stub/star?email=&message=` and `/gmail-stub/unstar` with a
   * `message` change that email alone, as starring one email in Gmail does
   * ("Bring in each email you star in Gmail as its own Item", issue 1398);
   * `/gmail-stub/reply` answers the id of the email it adds, to star it, and
   * takes `from=` for who sent it, `text=` for what it says, or `sent` for a
   * reply sent from this mailbox ("A Gmail starred conversation is one Item
   * whose status follows who wrote last", issue 1705).
   * `POST /gmail-stub/send?email=&subject=&to=&text=` sends an email from the
   * mailbox in a conversation of its own, which `users.messages.list` with the
   * Sent label then lists first ("Follow a sent email… in Capture", issue 1710).
   * `POST /gmail-stub/linkedin?email=` delivers a LinkedIn message notification
   * in a conversation of its own, as LinkedIn sends one: `name=` for who wrote,
   * `text=` for what, `subject=`, `conversation=` for LinkedIn's thread id, `starred`
   * for one that arrives starred, and `sender=digest` for one from LinkedIn's digest
   * sender, with the digest's link (issue 1775) ("Follow the LinkedIn conversation instead of
   * the notification", issue 1711). Reconstructed, not captured.
   * `POST /gmail-stub/newsletter?email=` delivers a newsletter into any mailbox, as the
   * newest mail, leaving the history record a new email leaves ("Local development:
   * the made-up mailbox has no newsletters…", issue 2440): the next prepared one not
   * yet delivered (all delivered, it starts again, each time as a new email),
   * `letter=<key>` a named prepared one (404 listing the keys where unknown), or
   * `subject=` one in the caller's own words, with `name=`, `address=`, `text=` and
   * `link=` to say who sent it, what it says and where its one article is.
   * `GET /gmail-stub/read?email=` lists, in the order they were read, the emails
   * whose body Gmail was asked for, which `format=metadata` does not do.
   */
  function actInMailbox(action, url, response) {
    const email = url.searchParams.get('email') ?? '';
    const mailbox = heldMailbox(email);
    const cockpit = mailbox.labels.find((label) => label.name === 'Cockpit');
    const starring = action === 'star' || action === 'unstar';
    const letter = url.searchParams.get('letter');
    if (action === 'newsletter' && letter !== null && !isPreparedNewsletter(letter)) {
      return json(response, { error: 'no such letter', letters: PREPARED_NEWSLETTER_KEYS }, 404);
    }
    // Starring needs no label, as a mailbox followed by star needs none.
    if (!cockpit && !starring && action !== 'linkedin' && action !== 'send' && action !== 'newsletter') return json(response, { error: 'that mailbox has no label called Cockpit' }, 409);
    mailbox.historyId += 1;
    const at = String(mailbox.historyId);
    if (action === 'newsletter') {
      const subject = url.searchParams.get('subject');
      // The next one not yet delivered; once every one has been, they start again.
      let key = subject === null ? letter : null;
      if (subject === null && key === null) {
        if (PREPARED_NEWSLETTER_KEYS.every((one) => mailbox.delivered.has(one))) mailbox.delivered.clear();
        key = PREPARED_NEWSLETTER_KEYS.find((one) => !mailbox.delivered.has(one));
      }
      if (key) mailbox.delivered.add(key);
      const now = Date.now();
      // The moment as well as the position, which starts again with every `pnpm dev` while Cockpit remembers the ids it read.
      const id = `${now.toString(16)}${at}`;
      const thread =
        key === null
          ? newsletterInOwnWords(
              { subject, name: url.searchParams.get('name'), address: url.searchParams.get('address'), text: url.searchParams.get('text'), link: url.searchParams.get('link') },
              { to: email, now, id },
            )
          : preparedNewsletter(key, { to: email, now, id });
      mailbox.threads.push(thread);
      mailbox.history.push({ id: at, messages: [{ id, threadId: id }], messagesAdded: [{ message: { id, threadId: id, labelIds: thread.messages[0].labelIds } }] });
      return json(response, { thread: id, message: id, historyId: at, ...(key ? { letter: key } : {}) });
    }
    const messageOf = (id, threadId, labelIds, subject, from, words) => ({
      id,
      threadId,
      labelIds,
      snippet: '',
      internalDate: String(Date.now()),
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'Subject', value: subject },
          { name: 'From', value: from },
        ],
        body: { size: words.length, data: base64url(words) },
      },
    });
    if (action === 'send') {
      // An email sent from this mailbox, in a conversation of its own, as Gmail files one: the Sent label and no Inbox.
      const id = `sent-${at}`;
      const words = url.searchParams.get('text') ?? 'Sent a moment ago.';
      const sent = messageOf(id, id, ['SENT'], url.searchParams.get('subject') ?? 'Sent just now', `Michael <${email}>`, words);
      sent.snippet = words;
      sent.payload.headers.push({ name: 'To', value: url.searchParams.get('to') ?? 'Steven Noels <steven@example.com>' });
      mailbox.threads.push({ id, historyId: at, messages: [sent] });
      mailbox.history.push({ id: at, messages: [{ id, threadId: id }], messagesAdded: [{ message: { id, threadId: id, labelIds: sent.labelIds } }] });
      return json(response, { thread: id, message: id, historyId: at });
    }
    if (action === 'linkedin') {
      const id = `linkedin-${at}`;
      const name = url.searchParams.get('name') ?? 'Steven Noels';
      const thread = url.searchParams.get('conversation') ?? '2-c3R1Yi10aHJlYWQtMQ==';
      const text = url.searchParams.get('text') ?? 'Shall we have dinner on Thursday?';
      const labelIds = ['INBOX', 'UNREAD', ...(url.searchParams.has('starred') ? ['STARRED'] : [])];
      const digest = url.searchParams.get('sender') === 'digest';
      // The digest's button has no slash before the query and carries a sign-in token, which Cockpit must never keep.
      const button = digest
        ? `https://www.linkedin.com/comm/messaging/thread/${thread}?lipi=urn%3Ali%3Apage%3Aemail_messaging_digest%3BstubLipi&otpToken=STUBOTPTOKEN&midToken=stubMid`
        : `https://www.linkedin.com/comm/messaging/thread/${thread}/?trk=eml`;
      const notification = messageOf(
        id,
        id,
        labelIds,
        url.searchParams.get('subject') ?? (digest ? `${name} just messaged you` : `${name} sent you a message`),
        `${name} via LinkedIn <${digest ? 'messaging-digest-noreply@linkedin.com' : 'messages-noreply@linkedin.com'}>`,
        [
          name,
          '',
          text,
          '',
          `View message: ${button}`,
          '',
          '---',
          'You are receiving LinkedIn notification emails.',
        ].join('\n'),
      );
      mailbox.threads.push({ id, historyId: at, messages: [notification] });
      mailbox.history.push({ id: at, messages: [{ id, threadId: id }], messagesAdded: [{ message: { id, threadId: id, labelIds } }] });
      return json(response, { thread: id, message: id, historyId: at });
    }
    const named = url.searchParams.get('thread');
    const emailId = url.searchParams.get('message');
    const removing = action === 'unlabel' || action === 'unstar';
    if (removing || action === 'trash' || ((action === 'label' || action === 'star') && (named || emailId))) {
      const thread = emailId
        ? mailbox.threads.find((one) => one.messages.some((message) => message.id === emailId))
        : mailbox.threads.find((one) => one.id === named);
      if (!thread) return json(response, { error: 'no such thread' }, 404);
      const moved = action === 'trash' ? 'TRASH' : starring ? 'STARRED' : cockpit.id;
      // A star on one email changes that email alone; every other change is the
      // conversation's, and so every email in it.
      const changing = emailId ? thread.messages.filter((message) => message.id === emailId) : thread.messages;
      let recorded = false;
      for (const message of changing) {
        const had = message.labelIds.includes(moved);
        message.labelIds = removing
          ? message.labelIds.filter((label) => label !== moved)
          : [...new Set([...message.labelIds.filter((label) => !(action === 'label' && label === 'TRASH')), moved])];
        // One record for each email changed, as Gmail leaves them. `quietly`
        // leaves none, as a change the history missed - which only the nightly
        // read of the whole mailbox finds.
        if (url.searchParams.has('quietly') || had === !removing) continue;
        if (recorded) mailbox.historyId += 1;
        recorded = true;
        mailbox.history.push({
          id: String(mailbox.historyId),
          messages: [{ id: message.id, threadId: thread.id }],
          [removing ? 'labelsRemoved' : 'labelsAdded']: [
            { message: { id: message.id, threadId: thread.id, labelIds: message.labelIds }, labelIds: [moved] },
          ],
        });
      }
      return json(response, { thread: thread.id, ...(emailId ? { message: emailId } : {}), historyId: String(mailbox.historyId) });
    }
    if (action === 'label' || action === 'star') {
      const mark = action === 'star' ? 'STARRED' : cockpit.id;
      const id = `18f0a1b2c3d4e${at}`;
      const message = messageOf(
        id,
        id,
        ['INBOX', mark],
        url.searchParams.get('subject') ?? (action === 'star' ? 'Starred just now' : 'Labelled just now'),
        // `from=` names who sent it, so a test can bring in mail from somebody at a company (issue 2168).
        url.searchParams.get('from') ?? 'Anna Peeters <anna@example.com>',
        url.searchParams.get('text') ?? (action === 'star' ? 'Starred a moment ago.' : 'Labelled Cockpit a moment ago.'),
      );
      mailbox.threads.push({ id, historyId: at, messages: [message] });
      mailbox.history.push({
        id: at,
        messages: [{ id, threadId: id }],
        labelsAdded: [{ message: { id, threadId: id, labelIds: message.labelIds }, labelIds: [mark] }],
      });
      return json(response, { thread: id, message: id, historyId: at });
    }
    const thread = mailbox.threads.find((one) => one.id === url.searchParams.get('thread'));
    if (!thread) return json(response, { error: 'no such thread' }, 404);
    const id = `reply-${at}`;
    // `sent` is a reply sent from this mailbox, which Gmail labels Sent; `from`
    // names who else sent it ("A Gmail starred conversation is one Item whose
    // status follows who wrote last", issue 1705).
    const sent = url.searchParams.has('sent');
    const reply = messageOf(
      id,
      thread.id,
      sent ? ['SENT'] : ['INBOX', 'UNREAD'],
      // A reply carries its conversation's subject, as Gmail's does, so *Follow an email…* lists it by what it is about.
      `Re: ${(thread.messages[0]?.payload.headers.find((one) => one.name === 'Subject')?.value ?? '').replace(/^Re: /, '')}`.trim(),
      sent ? email : (url.searchParams.get('from') ?? 'pieter@example.com'),
      url.searchParams.get('text') ?? 'A reply, arriving without the label.',
    );
    thread.messages.push(reply);
    mailbox.history.push({
      id: at,
      messages: [{ id, threadId: thread.id }],
      messagesAdded: [{ message: { id, threadId: thread.id, labelIds: reply.labelIds } }],
    });
    json(response, { thread: thread.id, message: id, historyId: at });
  }

  // Microsoft Graph's stand-in mailbox, at Graph's own paths and read with an
  // access token this issuer issued (stub-graph.mjs).
  const graph = createStubGraph({ mailboxOfToken: (token) => mailboxOf(token, 'access'), json });

  const server = createServer((request, response) => {
    const url = new URL(request.url, issuer);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(response, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/revoke`,
      });
    }

    // Handing a Gmail connection's sign-in back on disconnecting ("Connect a
    // Gmail account to a workspace, and disconnect it", issue 724): answered as
    // Google answers, and listed at `/revoked` for a test to read back.
    if (url.pathname === '/revoke' && request.method === 'POST') {
      let body = '';
      request.on('data', (chunk) => (body += chunk));
      request.on('end', () => {
        revoked.push(new URLSearchParams(body).get('token') ?? '');
        response.writeHead(200).end();
      });
      return;
    }
    if (url.pathname === '/revoked') return json(response, revoked);
    if (url.pathname === '/admin-approval') {
      const email = url.searchParams.get('email') ?? '';
      const needs = (url.searchParams.get('needs') ?? '').split(',').map((scope) => scope.trim().toLowerCase()).filter(Boolean);
      if (needs.length > 0) adminNeeds.set(email, new Set(needs));
      else adminNeeds.delete(email);
      return json(response, { email, needs });
    }

    if (url.pathname === '/jwks') {
      // Exported off the key itself: `createPublicKey` takes key *material* or a
      // private key, and refuses a public KeyObject it has already made.
      const jwk = publicKey.export({ format: 'jwk' });
      return json(response, { keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }] });
    }

    // The Bot Framework's half: the keys a saved Teams message is checked
    // against, and a way to mint the call itself ("Save a Teams message to
    // Cockpit", issue 486). Here rather than in a second script for the reason
    // Microsoft's sign-in is here: it is the same key, the same signing, and
    // one address to print.
    if (url.pathname === '/botframework/.well-known/openidconfiguration') {
      return json(response, {
        issuer: CHANNEL_ISSUER,
        jwks_uri: `${issuer}/botframework/keys`,
        id_token_signing_alg_values_supported: ['RS256'],
      });
    }
    if (url.pathname === '/botframework/keys') {
      const jwk = publicKey.export({ format: 'jwk' });
      return json(response, { keys: [{ ...jwk, kid, alg: 'RS256', use: 'sig' }] });
    }
    // A channel token, for driving the ingress by hand: `?aud=<the bot's app
    // id>&serviceUrl=<the address the call claims to come from>`. Teams mints
    // this for itself; locally there is no Teams, so this stands in for the one
    // thing a person cannot produce.
    if (url.pathname === '/botframework/token') {
      const now = Math.floor(Date.now() / 1000);
      return json(response, {
        token: jwt(
          { alg: 'RS256', kid, typ: 'JWT' },
          {
            iss: CHANNEL_ISSUER,
            aud: url.searchParams.get('aud') ?? 'cockpit-local-bot',
            serviceurl: url.searchParams.get('serviceUrl') ?? 'https://smba.trafficmanager.net/emea/',
            iat: now,
            exp: now + 600,
          },
        ),
      });
    }

    if (graph.handle(url, request, response, issuer)) return;
    if (url.pathname.startsWith('/gmail/v1/users/me/')) return gmail(url, request, response);
    const acting = url.pathname.match(/^\/gmail-stub\/(label|unlabel|trash|reply|star|unstar|linkedin|send|newsletter)$/);
    if (acting && request.method === 'POST') return actInMailbox(acting[1], url, response);
    const onDraft = url.pathname.match(/^\/gmail-stub\/(send-draft|delete-draft)$/);
    if (onDraft && request.method === 'POST') return actOnDraft(onDraft[1], url, response);
    if (url.pathname === '/gmail-stub/edit-draft' && request.method === 'POST') return editDraft(url, response);
    // Every draft Cockpit had the mailbox make, oldest first, for a test to send or delete one (issue 1708).
    if (url.pathname === '/gmail-stub/drafts') return json(response, heldMailbox(url.searchParams.get('email') ?? '').drafts);
    // What a test reads back of a conversation Cockpit changed (issue 728):
    // whether it is labelled Cockpit now, or starred (issue 823), and every
    // change Cockpit asked for.
    if (url.pathname === '/gmail-stub/thread') {
      const mailbox = heldMailbox(url.searchParams.get('email') ?? '');
      const cockpit = mailbox.labels.find((label) => label.name === 'Cockpit');
      const thread = mailbox.threads.find((one) => one.id === url.searchParams.get('thread'));
      if (!thread) return json(response, { error: 'no such thread' }, 404);
      return json(response, {
        thread: thread.id,
        labelled: thread.messages.some((message) => cockpit && message.labelIds.includes(cockpit.id)),
        starred: thread.messages.some((message) => message.labelIds.includes('STARRED')),
      });
    }
    // One email, for a test to read back whether it is starred (issue 1398).
    if (url.pathname === '/gmail-stub/message') {
      const mailbox = heldMailbox(url.searchParams.get('email') ?? '');
      const found = findMessage(mailbox, url.searchParams.get('message'));
      if (!found) return json(response, { error: 'no such message' }, 404);
      return json(response, {
        message: found.message.id,
        thread: found.thread.id,
        starred: found.message.labelIds.includes('STARRED'),
        labelIds: found.message.labelIds,
      });
    }
    if (url.pathname === '/gmail-stub/modified') {
      const email = url.searchParams.get('email');
      return json(response, email === null ? modifications : modifications.filter((one) => one.email === email));
    }
    // Every call Gmail was asked of one mailbox, oldest first - so a test can
    // wait for a check to have read the mailbox's position before acting.
    if (url.pathname === '/gmail-stub/asked') {
      return json(response, heldMailbox(url.searchParams.get('email') ?? '').asked);
    }
    // The emails whose body was handed out, oldest read first, for a test to prove mail was left unread (issue 2440).
    if (url.pathname === '/gmail-stub/read') {
      return json(response, heldMailbox(url.searchParams.get('email') ?? '').read);
    }

    if (url.pathname === '/authorize') return authorize(url, response);
    if (url.pathname === '/authorize/pick') return pick(url, response);
    if (url.pathname === '/token') return token(request, response);

    response.writeHead(404).end('no such endpoint');
  });

  /**
   * The consent screen: who do you want to be.
   *
   * A page rather than an immediate redirect, because that is what the real one
   * is - a browser test that presses a button here presses a button there, and
   * a redirect that happened by itself would prove a flow nobody drives.
   */
  function authorize(url, response) {
    const ask = whatWasAsked(url);
    if (!ask.redirect_uri || !ask.state || !ask.code_challenge) {
      return response.writeHead(400).end('a sign-in has to say where to come back to');
    }

    const buttons = accounts
      .map(
        (email) =>
          `<li><a class="who" href="/authorize/pick?${new URLSearchParams({ ...ask, as: email })}">${escaped(email)}</a></li>`,
      )
      .join('');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(
      `<!doctype html><meta charset="utf-8"><title>Sign in</title>
       <style>body{font:16px system-ui;margin:3rem auto;max-width:28rem}
         li{list-style:none;margin:.5rem 0}
         a.who{display:block;padding:.6rem .8rem;border:1px solid #999;border-radius:.4rem;color:inherit;text-decoration:none}
         form{margin-top:1.5rem;display:flex;gap:.5rem}input{flex:1;padding:.5rem}</style>
       <h1>Choose an account</h1>
       <ul>${buttons}</ul>
       <form action="/authorize/pick"><input name="as" placeholder="somebody@example.com" required>
         <input name="name" placeholder="Their name at Google">
         ${Object.entries(ask)
           .map(([name, value]) => `<input type="hidden" name="${name}" value="${escaped(value)}">`)
           .join('')}
         <button>Continue</button></form>`,
    );
  }

  /** Picking somebody: a code, and back to where the sign-in came from. */
  function pick(url, response) {
    const ask = whatWasAsked(url);
    // A scope this account's tenant keeps for an administrator: refused whole, as
    // Microsoft does, with the code it names for it.
    const heldBack = adminNeeds.get(ask.as);
    if (heldBack && (ask.scope ?? '').split(' ').some((scope) => heldBack.has(scope.toLowerCase()))) {
      const refused = new URL(ask.redirect_uri);
      refused.searchParams.set('error', 'access_denied');
      refused.searchParams.set(
        'error_description',
        'AADSTS65001: The user or administrator has not consented to use the application. Send an interactive authorization request for this user and resource.',
      );
      refused.searchParams.set('state', ask.state);
      return response.writeHead(302, { location: refused.toString() }).end();
    }
    const code = randomUUID();
    issued.set(code, {
      email: ask.as,
      // Given only where `profile` was asked for, as Google gives it: a stub
      // handing over a name the application never asked for would pass here
      // what fails there.
      name: (ask.scope ?? '').split(' ').includes('profile') ? ask.name || undefined : undefined,
      nonce: ask.nonce,
      // What Google grants a Gmail connection (issue 724): a refresh token
      // only where offline access was asked for, and every scope asked
      // granted, as if nothing on the consent screen was unticked.
      scope: ask.scope ?? '',
      // Google's way of asking for a refresh token, or Microsoft's: the scope
      // `offline_access`, which is all the Outlook connector's sign-in asks.
      offline: ask.access_type === 'offline' || (ask.scope ?? '').split(' ').includes('offline_access'),
      challenge: ask.code_challenge,
      clientId: ask.client_id,
      redirectUri: ask.redirect_uri,
    });
    const back = new URL(ask.redirect_uri);
    back.searchParams.set('code', code);
    back.searchParams.set('state', ask.state);
    response.writeHead(302, { location: back.toString() }).end();
  }

  /**
   * Spending a code for an identity.
   *
   * The verifier is checked against the challenge, and the code is spent once -
   * both because a stub that skipped them would let a broken PKCE
   * implementation pass locally and fail against Google, which is the one
   * failure this whole arrangement exists to prevent.
   */
  function token(request, response) {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const form = new URLSearchParams(body);
      if (form.get('grant_type') === 'refresh_token') return refresh(form, response);
      const held = issued.get(form.get('code') ?? '');
      issued.delete(form.get('code') ?? '');
      if (!held) return json(response, { error: 'invalid_grant' }, 400);
      if (!form.get('client_secret')) return json(response, { error: 'invalid_client' }, 401);
      if (challengeFor(form.get('code_verifier') ?? '') !== held.challenge) {
        return json(response, { error: 'invalid_grant' }, 400);
      }
      if (form.get('redirect_uri') !== held.redirectUri) {
        return json(response, { error: 'invalid_grant' }, 400);
      }
      json(response, {
        token_type: 'Bearer',
        id_token: identityToken(held),
        ...(held.offline
          ? {
              access_token: tokenFor('access', held.email),
              expires_in: 3599,
              refresh_token: tokenFor('refresh', held.email),
              scope: held.scope,
            }
          : {}),
      });
    });
  }

  /**
   * Refreshing a Gmail connection's access token ("Bring in the conversations
   * already labelled Cockpit as tasks", issue 725): refused as Google refuses
   * a revoked one, and otherwise a new access token for the same mailbox.
   */
  function refresh(form, response) {
    const refreshToken = form.get('refresh_token') ?? '';
    const email = mailboxOf(refreshToken, 'refresh');
    if (!email || revoked.includes(refreshToken)) return json(response, { error: 'invalid_grant' }, 400);
    json(response, { access_token: tokenFor('access', email), expires_in: 3599, token_type: 'Bearer' });
  }

  /**
   * The stand-in mailbox at Gmail's own paths, read with an access token this
   * stub issued, so the token says whose it is.
   */
  function gmail(url, request, response) {
    const email = mailboxOf((request.headers.authorization ?? '').replace(/^Bearer /, ''), 'access');
    if (!email) return json(response, { error: { code: 401, message: 'Invalid Credentials' } }, 401);
    const path = url.pathname.slice('/gmail/v1/users/me/'.length);
    const mailbox = heldMailbox(email);
    mailbox.asked.push(path);
    if (path === 'labels') return json(response, { labels: mailbox.labels });
    if (path === 'profile') {
      return json(response, { emailAddress: email, messagesTotal: 3, threadsTotal: 3, historyId: String(mailbox.historyId) });
    }
    if (path === 'history') {
      const since = Number(url.searchParams.get('startHistoryId') ?? 0);
      const after = mailbox.history.filter((record) => Number(record.id) > since);
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const size = Number(url.searchParams.get('maxResults') ?? 100);
      const page = after.slice(from, from + size);
      return json(response, {
        ...(page.length > 0 ? { history: page } : {}),
        ...(from + size < after.length ? { nextPageToken: String(from + size) } : {}),
        historyId: String(mailbox.historyId),
      });
    }
    // `users.messages.list` and `users.threads.list` with a search: whatever Gmail's search words the mailbox understands (stub-gmail-search.mjs), and an error naming the one it does not.
    if ((path === 'messages' || path === 'threads') && url.searchParams.has('q')) return listBySearch(mailbox, path, url, response);
    if (path === 'messages' && url.searchParams.get('labelIds') === 'SENT') {
      // `users.messages.list` of the mail sent from the mailbox, newest first as Gmail lists it ("Follow a sent email… in Capture", issue 1710).
      const sent = mailbox.threads
        .flatMap((thread) =>
          thread.messages
            .filter((message) => message.labelIds.includes('SENT') && !message.labelIds.includes('TRASH'))
            .map((message) => ({ id: message.id, threadId: thread.id, at: Number(message.internalDate) })),
        )
        .sort((a, b) => b.at - a.at)
        .slice(0, Number(url.searchParams.get('maxResults') ?? 100));
      return json(response, { messages: sent.map(({ id, threadId }) => ({ id, threadId })), resultSizeEstimate: sent.length });
    }
    if (path === 'messages') {
      // `users.messages.list`: the emails carrying a label, the bin left out as
      // Gmail leaves it, each with its conversation's id (issue 1398).
      const labelled = mailbox.threads.flatMap((thread) =>
        thread.messages
          .filter((message) => message.labelIds.includes(url.searchParams.get('labelIds')) && !message.labelIds.includes('TRASH'))
          .map((message) => ({ id: message.id, threadId: thread.id })),
      );
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const size = Number(url.searchParams.get('maxResults') ?? 100);
      const page = labelled.slice(from, from + size);
      return json(response, {
        messages: page,
        ...(from + size < labelled.length ? { nextPageToken: String(from + size) } : {}),
        resultSizeEstimate: labelled.length,
      });
    }
    if (path === 'threads') {
      // Gmail leaves the bin out of a listing unless asked for it.
      const labelled = mailbox.threads.filter((thread) =>
        thread.messages.some(
          (message) => message.labelIds.includes(url.searchParams.get('labelIds')) && !message.labelIds.includes('TRASH'),
        ),
      );
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const size = Number(url.searchParams.get('maxResults') ?? 100);
      const page = labelled.slice(from, from + size);
      return json(response, {
        threads: page.map((thread) => ({ id: thread.id, snippet: '', historyId: String(mailbox.historyId) })),
        ...(from + size < labelled.length ? { nextPageToken: String(from + size) } : {}),
        resultSizeEstimate: labelled.length,
      });
    }
    if (path === 'drafts' && request.method === 'POST') return makeDraft(mailbox, request, response);
    const readDraft = path.match(/^drafts\/([^/]+)$/);
    if (readDraft) {
      // `users.drafts.get`: the draft while its message is still a draft, else gone - sent or deleted.
      const draft = mailbox.drafts.find((one) => one.id === decodeURIComponent(readDraft[1]));
      const held = draft && findMessage(mailbox, draft.message);
      if (!held || !held.message.labelIds.includes('DRAFT')) {
        return json(response, { error: { code: 404, message: 'Requested entity was not found.' } }, 404);
      }
      // `users.drafts.update`: the draft's message replaced, the draft keeping its id (issue 1732).
      if (request.method === 'PUT') return updateDraft(mailbox, draft, held.message, request, response);
      const message = { id: draft.message, threadId: draft.thread, labelIds: held.message.labelIds };
      // With `format=full` its payload, with `format=raw` the message itself, as Gmail reads a draft back (issue 1732).
      const format = url.searchParams.get('format');
      if (format === 'full') return json(response, { id: draft.id, message: { ...message, payload: held.message.payload } });
      if (format === 'raw') return json(response, { id: draft.id, message: { ...message, raw: draft.raw } });
      return json(response, { id: draft.id, message });
    }
    const modified = mailbox.threads.find((one) => path === `threads/${one.id}/modify`);
    if (modified && request.method === 'POST') return modifyThread(mailbox, modified, request, response);
    const modifiedEmail = path.match(/^messages\/([^/]+)\/modify$/);
    const foundEmail = modifiedEmail && findMessage(mailbox, decodeURIComponent(modifiedEmail[1]));
    if (foundEmail && request.method === 'POST') return modifyThread(mailbox, foundEmail.thread, request, response, foundEmail.message);
    const thread = mailbox.threads.find((one) => path === `threads/${one.id}`);
    if (thread) return json(response, readThread(mailbox, thread, url));
    // `users.messages.get`: one email, read for the turn it is in a followed conversation (issue 1705).
    const readEmail = path.match(/^messages\/([^/]+)$/);
    const foundRead = readEmail && findMessage(mailbox, decodeURIComponent(readEmail[1]));
    if (foundRead) return json(response, readMessage(mailbox, foundRead.message, url));
    json(response, { error: { code: 404, message: 'Requested entity was not found.' } }, 404);
  }

  /**
   * `users.messages.list` or `users.threads.list` with `q`, as Gmail answers it
   * ("Local development: the made-up mailbox has no newsletters…", issue 2440):
   * the emails the search finds among those carrying every `labelIds` named, newest
   * first, a page at a time, with spam and the bin left out unless the search or a
   * label asks for them. A thread is listed when any of its emails is found. Where
   * nothing is found the list is absent, as Gmail's is. A word the mailbox does not
   * understand is a 400 in Google's own shape, naming it.
   */
  function listBySearch(mailbox, path, url, response) {
    let tree;
    try {
      tree = parseSearch(url.searchParams.get('q') ?? '');
    } catch (error) {
      if (!(error instanceof UnsupportedSearch)) throw error;
      const message = `Invalid search: ${error.message}, which the made-up mailbox does not understand`;
      return json(response, { error: { code: 400, message, errors: [{ message, domain: 'global', reason: 'invalidArgument' }], status: 'INVALID_ARGUMENT' } }, 400);
    }
    const now = Date.now();
    const labels = url.searchParams.getAll('labelIds');
    const reachesBin = asksForBin(tree) || labels.includes('SPAM') || labels.includes('TRASH');
    let order = 0;
    const found = mailbox.threads
      .flatMap((thread) => thread.messages.map((message) => ({ thread, message, order: order++ })))
      .filter(
        ({ message }) =>
          labels.every((label) => message.labelIds.includes(label)) &&
          (reachesBin || !(message.labelIds.includes('SPAM') || message.labelIds.includes('TRASH'))) &&
          matchesSearch(tree, message, now),
      )
      // Newest first; two sent in the same millisecond, the one added later.
      .sort((a, b) => Number(b.message.internalDate) - Number(a.message.internalDate) || b.order - a.order);
    const listed =
      path === 'messages'
        ? found.map(({ thread, message }) => ({ id: message.id, threadId: thread.id }))
        : [...new Map(found.map(({ thread }) => [thread.id, { id: thread.id, snippet: '', historyId: String(mailbox.historyId) }])).values()];
    const from = Number(url.searchParams.get('pageToken') ?? 0);
    const size = Number(url.searchParams.get('maxResults') ?? 100);
    const page = listed.slice(from, from + size);
    return json(response, {
      ...(page.length > 0 ? { [path]: page } : {}),
      ...(from + size < listed.length ? { nextPageToken: String(from + size) } : {}),
      resultSizeEstimate: listed.length,
    });
  }

  /**
   * One email as `format` asks for it: `metadata` is its headers alone (those named
   * by `metadataHeaders`, any case, or all of them), `minimal` no payload, and any
   * other the whole email, which counts as read (`/gmail-stub/read`).
   */
  function readMessage(mailbox, message, url) {
    const format = url.searchParams.get('format');
    if (format === 'minimal') return withoutPayload(message);
    if (format === 'metadata') {
      const wanted = url.searchParams.getAll('metadataHeaders').map((name) => name.toLowerCase());
      const headers = message.payload.headers.filter((one) => wanted.length === 0 || wanted.includes(one.name.toLowerCase()));
      return { ...withoutPayload(message), payload: { mimeType: message.payload.mimeType, headers } };
    }
    if (!mailbox.read.includes(message.id)) mailbox.read.push(message.id);
    return message;
  }

  /** A conversation with each of its emails read as `format` asks. */
  function readThread(mailbox, thread, url) {
    return { ...thread, messages: thread.messages.map((message) => readMessage(mailbox, message, url)) };
  }

  /**
   * `users.drafts.create` ("Email… makes a Gmail draft the Item then follows",
   * issue 1708): the message `raw` holds, labelled Draft, in the conversation
   * named - a new one where none is - leaving the history record Gmail does for
   * a message added.
   */
  function makeDraft(mailbox, request, response) {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      let asked;
      try {
        asked = JSON.parse(body || '{}');
      } catch {
        return json(response, { error: { code: 400, message: 'Invalid JSON payload received.' } }, 400);
      }
      const raw = Buffer.from(asked.message?.raw ?? '', 'base64url').toString('utf8');
      const headers = raw
        .split('\r\n\r\n')[0]
        .split('\r\n')
        .map((line) => /^([^:]+): (.*)$/.exec(line))
        .filter(Boolean)
        .map(([, name, value]) => ({ name, value }));
      mailbox.historyId += 1;
      const at = String(mailbox.historyId);
      // Hexadecimal, as Gmail's ids are, so a draft's link is the one real Gmail gets.
      const id = `dd${at}`;
      const threadId = asked.message?.threadId ?? id;
      const thread = mailbox.threads.find((one) => one.id === threadId);
      if (asked.message?.threadId && !thread) return json(response, { error: { code: 404, message: 'Requested entity was not found.' } }, 404);
      // What the draft says, as a test reads it back: the body after the headers, decoded as its encoding says (issue 1730).
      const draftText = bodyOfRaw(raw);
      const message = {
        id,
        threadId,
        labelIds: ['DRAFT'],
        snippet: '',
        internalDate: String(Date.now()),
        payload: { mimeType: 'text/plain', headers: [...headers, { name: 'From', value: mailbox.email }], body: { size: draftText.length, data: base64url(draftText) } },
      };
      if (thread) thread.messages.push(message);
      else mailbox.threads.push({ id: threadId, historyId: at, messages: [message] });
      mailbox.history.push({ id: at, messages: [{ id, threadId }], messagesAdded: [{ message: { id, threadId, labelIds: message.labelIds } }] });
      const draft = {
        id: `r-${at}`,
        message: id,
        thread: threadId,
        subject: headers.find((one) => one.name === 'Subject')?.value ?? '',
        body: draftText,
        raw: asked.message?.raw ?? '',
        // How many times Cockpit wrote it again in place (issue 1732).
        rewritten: 0,
      };
      mailbox.drafts.push(draft);
      json(response, { id: draft.id, message: { id, threadId, labelIds: message.labelIds } });
    });
  }

  /**
   * `users.drafts.update` ("Mail follow-up: a Claude draft looks like any other
   * and cannot be redone…", issue 1732): the draft's message replaced by the one
   * `raw` holds, in the same conversation and under the same draft id, leaving
   * the history record Gmail does for a message changed.
   */
  function updateDraft(mailbox, draft, message, request, response) {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      let asked;
      try {
        asked = JSON.parse(body || '{}');
      } catch {
        return json(response, { error: { code: 400, message: 'Invalid JSON payload received.' } }, 400);
      }
      const raw = Buffer.from(asked.message?.raw ?? '', 'base64url').toString('utf8');
      const text = bodyOfRaw(raw);
      message.payload = { ...message.payload, body: { size: text.length, data: base64url(text) } };
      draft.body = text;
      draft.raw = asked.message?.raw ?? '';
      draft.rewritten += 1;
      mailbox.historyId += 1;
      json(response, { id: draft.id, message: { id: message.id, threadId: draft.thread, labelIds: message.labelIds } });
    });
  }

  /**
   * A person editing a draft in Gmail (issue 1732): `POST
   * /gmail-stub/edit-draft?email=&draft=&text=` writes its body anew, so
   * Cockpit finds it changed and leaves it as theirs.
   */
  function editDraft(url, response) {
    const mailbox = heldMailbox(url.searchParams.get('email') ?? '');
    const draft = mailbox.drafts.find((one) => one.id === url.searchParams.get('draft'));
    const found = draft && findMessage(mailbox, draft.message);
    if (!found || !found.message.labelIds.includes('DRAFT')) return json(response, { error: 'no such draft' }, 404);
    const text = url.searchParams.get('text') ?? '';
    const raw = Buffer.from(draft.raw, 'base64url').toString('utf8');
    const head = raw.split('\r\n\r\n')[0].replace(/\r\nContent-Transfer-Encoding: base64/i, '');
    draft.raw = base64url(`${head}\r\n\r\n${text}`);
    draft.body = text;
    found.message.payload = { ...found.message.payload, body: { size: text.length, data: base64url(text) } };
    json(response, { draft: draft.id, body: text });
  }

  /**
   * What a person does to a draft in Gmail (issue 1708): `POST
   * /gmail-stub/send-draft?email=&draft=` sends it where it stands - Draft off,
   * Sent on, the same message, as the history Gmail leaves for a draft sent -
   * and `/gmail-stub/delete-draft` deletes it unsent, with its conversation
   * where that held nothing else.
   */
  function actOnDraft(action, url, response) {
    const mailbox = heldMailbox(url.searchParams.get('email') ?? '');
    const draft = mailbox.drafts.find((one) => one.id === url.searchParams.get('draft'));
    const found = draft && findMessage(mailbox, draft.message);
    if (!found || !found.message.labelIds.includes('DRAFT')) return json(response, { error: 'no such draft' }, 404);
    const { thread, message } = found;
    mailbox.historyId += 1;
    if (action === 'send-draft') {
      message.labelIds = ['SENT'];
      message.internalDate = String(Date.now());
      mailbox.history.push({
        id: String(mailbox.historyId),
        messages: [{ id: message.id, threadId: thread.id }],
        labelsRemoved: [{ message: { id: message.id, threadId: thread.id, labelIds: message.labelIds }, labelIds: ['DRAFT'] }],
        labelsAdded: [{ message: { id: message.id, threadId: thread.id, labelIds: message.labelIds }, labelIds: ['SENT'] }],
      });
    } else {
      thread.messages = thread.messages.filter((one) => one !== message);
      if (thread.messages.length === 0) mailbox.threads = mailbox.threads.filter((one) => one !== thread);
      mailbox.history.push({
        id: String(mailbox.historyId),
        messages: [{ id: message.id, threadId: thread.id }],
        messagesDeleted: [{ message: { id: message.id, threadId: thread.id } }],
      });
    }
    json(response, { draft: draft.id, message: message.id, thread: thread.id, historyId: String(mailbox.historyId) });
  }

  /**
   * `users.threads.modify` ("Take the Cockpit label off in Gmail when its task
   * is done in Cockpit", issue 728): the labels added to and taken off every
   * message of the conversation, leaving a history record for each message
   * whose labels actually changed - none where they were already so, as Gmail
   * records none.
   */
  function modifyThread(mailbox, thread, request, response, onlyMessage = null) {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      let change;
      try {
        change = JSON.parse(body || '{}');
      } catch {
        return json(response, { error: { code: 400, message: 'Invalid JSON payload received.' } }, 400);
      }
      const adding = change.addLabelIds ?? [];
      const removing = change.removeLabelIds ?? [];
      for (const message of onlyMessage ? [onlyMessage] : thread.messages) {
        const before = message.labelIds;
        const after = [...new Set([...before, ...adding])].filter((label) => !removing.includes(label));
        const added = after.filter((label) => !before.includes(label));
        const removed = before.filter((label) => !after.includes(label));
        message.labelIds = after;
        if (added.length === 0 && removed.length === 0) continue;
        mailbox.historyId += 1;
        mailbox.history.push({
          id: String(mailbox.historyId),
          messages: [{ id: message.id, threadId: thread.id }],
          ...(added.length > 0
            ? { labelsAdded: [{ message: { id: message.id, threadId: thread.id, labelIds: after }, labelIds: added }] }
            : {}),
          ...(removed.length > 0
            ? { labelsRemoved: [{ message: { id: message.id, threadId: thread.id, labelIds: after }, labelIds: removed }] }
            : {}),
        });
      }
      if (onlyMessage) {
        // `users.messages.modify`: the one email changed, and its answer is that email.
        modifications.push({ email: mailbox.email, thread: thread.id, message: onlyMessage.id, ...change });
        return json(response, { id: onlyMessage.id, threadId: thread.id, labelIds: onlyMessage.labelIds });
      }
      modifications.push({ email: mailbox.email, thread: thread.id, ...change });
      json(response, {
        id: thread.id,
        historyId: String(mailbox.historyId),
        messages: thread.messages.map((message) => ({ id: message.id, threadId: thread.id, labelIds: message.labelIds })),
      });
    });
  }

  function identityToken(held) {
    const now = Math.floor(Date.now() / 1000);
    return jwt(
      { alg: 'RS256', kid, typ: 'JWT' },
      {
        iss: issuer,
        aud: held.clientId,
        // Stable for an address, and unlike an address it never changes - which
        // is the distinction the application relies on.
        sub: `stub|${held.email}`,
        // The directory and the person inside it, which Microsoft puts on a
        // token and Google does not. Signing in reads neither, and connecting
        // a Teams account keys on the pair (packages/connectors/teams/src/sign-in.ts) -
        // so without them a locally connected account would be keyed on
        // something a saved message can never name, and the one path this stub
        // exists to make drivable would not be.
        tid: LOCAL_TENANT,
        oid: `stub|${held.email}`,
        email: held.email,
        email_verified: true,
        ...(held.name ? { name: held.name } : {}),
        nonce: held.nonce,
        iat: now,
        exp: now + 300,
      },
    );
  }

  function jwt(header, payload) {
    const signing = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
    return `${signing}.${base64url(sign('sha256', Buffer.from(signing), privateKey))}`;
  }

  // Under `pnpm dev --phone` a phone is sent here to sign in, so it listens on
  // every network card and names itself by the address the phone reaches.
  server.listen(port, reachedAt ? '0.0.0.0' : '127.0.0.1');
  await once(server, 'listening');
  issuer = `http://${reachedAt ?? '127.0.0.1'}:${server.address().port}`;
  return { origin: issuer, close: () => server.close() };
}

/**
 * What a sign-in asked for: the parameters of the flow and nothing else.
 *
 * **An allowlist rather than everything that arrived**, because everything that
 * arrived is a name *and* a value somebody else chose, and both end up in the
 * page below. Escaping the values and interpolating the names was the version
 * of this that shipped to review: a parameter *named* `x"><script>` closed the
 * attribute and put script on the page. Only these names can be written now, so
 * the question does not arise - and a stub nobody would attack is still a page
 * a browser renders, on a port every worktree runs.
 */
const OF_THE_FLOW = [
  'client_id',
  'redirect_uri',
  'response_type',
  'scope',
  'state',
  'nonce',
  'code_challenge',
  'code_challenge_method',
  'prompt',
  'access_type',
  'as',
  'name',
];

function whatWasAsked(url) {
  return Object.fromEntries(
    OF_THE_FLOW.filter((name) => url.searchParams.has(name)).map((name) => [
      name,
      url.searchParams.get(name),
    ]),
  );
}

/**
 * A token naming the mailbox it is for, so it outlives the stub: `pnpm dev`
 * starts a new one every run, and a connection made under the last one has
 * to go on being checked.
 */
function tokenFor(kind, email) {
  return `stub-${kind}-${base64url(email)}-${randomUUID()}`;
}

/** The mailbox a token this stub issued is for, or null for one it did not. */
function mailboxOf(token, kind) {
  const match = new RegExp(`^stub-${kind}-([A-Za-z0-9_-]+)-[0-9a-f-]{36}$`).exec(token);
  return match ? Buffer.from(match[1], 'base64url').toString('utf8') : null;
}

/** An email without its payload, which `format=minimal` and `format=metadata` leave out. */
function withoutPayload({ payload: _held, ...message }) {
  return message;
}

/** The email with this id and the conversation it is in, or null. */
function findMessage(mailbox, id) {
  for (const thread of mailbox.threads) {
    const message = thread.messages.find((one) => one.id === id);
    if (message) return { thread, message };
  }
  return null;
}

/** The stand-in Cockpit label's id, as Gmail names a label somebody made. */
const COCKPIT_LABEL_ID = 'Label_1001';

/**
 * What every stand-in mailbox holds: three conversations labelled Cockpit,
 * shaped as Gmail's `threads.get` answers - one plain text, one HTML only,
 * and one with no subject whose labelled message is not its last. An address
 * starting `no-label` has no label called Cockpit at all, which is the row's
 * failing state. One starting `newsletters` also holds nine newsletters and four
 * ordinary emails, dated back from `now` (stub-newsletters.mjs).
 */
export function stubMailbox(email, now) {
  const labels = [
    { id: 'INBOX', name: 'INBOX', type: 'system' },
    ...(email.startsWith('no-label') ? [] : [{ id: COCKPIT_LABEL_ID, name: 'Cockpit', type: 'user' }]),
  ];
  const labelled = ['INBOX', COCKPIT_LABEL_ID];
  const message = (id, threadId, at, labelIds, headers, part) => ({
    id,
    threadId,
    labelIds,
    snippet: '',
    internalDate: String(Date.parse(at)),
    payload: { mimeType: part.mimeType, headers: Object.entries(headers).map(([name, value]) => ({ name, value })), body: part.body, parts: part.parts },
  });
  const text = (mimeType, words) => ({ mimeType, body: { size: words.length, data: base64url(words) } });
  return {
    email,
    labels,
    // Gmail's position in the mailbox, and what changed at each one since.
    historyId: 1000,
    history: [],
    // Every path Gmail was asked for, oldest first (`/gmail-stub/asked`).
    asked: [],
    // The id of every email whose body was handed out, oldest read first (`/gmail-stub/read`).
    read: [],
    // The prepared newsletters already delivered, which `/gmail-stub/newsletter` moves on from.
    delivered: new Set(),
    // Every draft `users.drafts.create` made, oldest first: its id, its message's and its conversation's (`/gmail-stub/drafts`).
    drafts: [],
    threads: [
      {
        id: '18f0a1b2c3d4e5f1',
        historyId: '1000',
        messages: [
          message(
            '18f0a1b2c3d4e5f1',
            '18f0a1b2c3d4e5f1',
            '2026-10-01T08:30:00Z',
            labelled,
            { Subject: 'Quarterly figures for the board', From: 'Anna Peeters <anna@example.com>' },
            text('text/plain', 'Can you send me the Q3 figures before Friday?\n\nThanks, Anna'),
          ),
        ],
      },
      {
        id: '18f0a1b2c3d4e5f2',
        historyId: '1000',
        messages: [
          message(
            '18f0a1b2c3d4e5f2',
            '18f0a1b2c3d4e5f2',
            '2026-10-02T12:00:00Z',
            labelled,
            { Subject: 'Lunch on Thursday?', From: 'pieter@example.com' },
            {
              mimeType: 'multipart/alternative',
              body: { size: 0 },
              parts: [text('text/html', '<div>Shall we have <b>lunch</b> on Thursday?</div><div>Pieter</div>')],
            },
          ),
        ],
      },
      {
        id: '18f0a1b2c3d4e5f3',
        historyId: '1000',
        messages: [
          message(
            '18f0a1b2c3d4e5f3',
            '18f0a1b2c3d4e5f3',
            '2026-10-03T09:00:00Z',
            labelled,
            { Subject: '', From: '"Lotte Janssens" <lotte@example.com>' },
            text('text/plain', 'The contract is signed - please file it.'),
          ),
          message(
            '18f0a1b2c3d4e5f4',
            '18f0a1b2c3d4e5f3',
            '2026-10-03T10:00:00Z',
            ['INBOX'],
            { Subject: 'Re:', From: 'michael@example.com' },
            text('text/plain', 'Thanks, will do.'),
          ),
        ],
      },
      ...sentThreads(message, text),
      ...(holdsNewsletters(email) ? newsletterThreads(email, now) : []),
    ],
  };
}

/**
 * The mail every stand-in mailbox has sent, which `users.messages.list` with the
 * Sent label lists ("Follow a sent email… in Capture", issue 1710): one email
 * each in three conversations, none labelled Cockpit or starred.
 */
function sentThreads(message, text) {
  const sent = (id, at, to, subject, words) => ({
    id,
    historyId: '1000',
    messages: [
      {
        ...message(id, id, at, ['SENT'], { Subject: subject, From: 'Michael <michael@example.com>', To: to }, text('text/plain', words)),
        snippet: words,
      },
    ],
  });
  return [
    sent('18f0a1b2c3d4e6a1', '2026-10-08T09:15:00Z', 'Marc Lambrecht <marc@example.com>', 'Quote for the kitchen renovation', 'Hi Marc, attached is the quote we spoke about on Monday. Let me know what you think.'),
    sent('18f0a1b2c3d4e6a2', '2026-10-06T14:40:00Z', 'Sofie Maes <sofie@example.com>, legal@example.com', 'Offer for the new office lease', 'Sofie, our offer for the lease is below. We can sign before the end of the month.'),
    sent('18f0a1b2c3d4e6a3', '2026-10-05T18:05:00Z', 'Steven Noels <steven@example.com>', 'Dinner with Steven Noels', 'Steven, are you free one evening next week for dinner?'),
  ];
}

/** Text going into an attribute or a body, with what would end either taken out. */
function escaped(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function json(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function challengeFor(verifier) {
  return base64url(createHash('sha256').update(verifier).digest());
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

/** A message's body from its raw text, decoded as its encoding says. */
function bodyOfRaw(raw) {
  const [head = '', ...rest] = raw.split('\r\n\r\n');
  const afterHeaders = rest.join('\r\n\r\n');
  return /^Content-Transfer-Encoding: base64$/im.test(head) ? Buffer.from(afterHeaders, 'base64').toString('utf8') : afterHeaders;
}

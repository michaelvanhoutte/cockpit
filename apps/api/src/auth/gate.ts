import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { dueInDaysSchema, ownAliasSchema } from '@cockpit/shared';
import type { Env } from '../env.js';
import { USAGE_RECORDS_PATH } from '../gateway/receive.js';
import { ATTACHMENT_LINK_PREFIX } from './attachment-link.js';
import type { Attempt } from './oidc.js';
import { MOVED_OPERATOR_PREFIXES, isOperatorPath } from './operator.js';
import { extendSession, sessionHeld, type Visitor } from './register.js';
import { returnPathFrom } from './return-path.js';
import { recogniseSession, SIGN_IN_LIFETIME_MS } from './session.js';

/**
 * The gate: nothing but the logon page's own two reads works until you have
 * signed in.
 *
 * **It refuses in the application's own format and never with a web page.**
 * That is the point of building this rather than leaning on a perimeter in
 * front of the deployment: a gate that answers a background revalidation or a
 * live-updates stream with HTML produces a failure which does not read like a
 * sign-in problem at all. A `401` with `{ "error": ... }` is something the
 * client can act on.
 */

/** What the gate leaves on the request for the routes behind it. */
export interface GateVariables {
  visitor: Visitor;
  /** So signing out can end the exact sign-in this request arrived with. */
  sessionId: string;
}

export type GatedEnv = { Bindings: Env; Variables: GateVariables };

/** The cookie is a name for a row in the register and carries nothing else. */
export const SESSION_COOKIE = 'cockpit_session';

/**
 * That name, with the address's port on it wherever there is one.
 *
 * **Cookies are not scoped by port**, and every `pnpm dev` worktree plus the
 * browser suite's own stack is `localhost` to a browser (scripts/lib/ports.mjs
 * moves the ports so several can run at once, which only isolates localStorage
 * and IndexedDB). One name would therefore be one slot shared between them all,
 * and since each stack has a register of its own, every other stack refuses the
 * sign-in it finds there *and* deletes it on the way out - signing you out of
 * the one it belonged to, whichever of them you were using.
 *
 * A deployed address has no port in it, and `URL` drops an explicitly written
 * `:443` or `:80` as well, so a deployment keeps the bare name and no release
 * changes what anybody is already holding.
 */
export function sessionCookieName(url: string): string {
  return perStack(SESSION_COOKIE, url);
}

/**
 * The same name, per stack, for every cookie this application sets - the
 * session, the sign-in being attempted, and the connect attempt too. Written
 * once, because two copies of this rule is two chances for one cookie to be
 * shared between stacks while another is not.
 */
function perStack(name: string, url: string): string {
  const { port } = new URL(url);
  return port ? `${name}_${port}` : name;
}

/**
 * Addresses this application used to have and no longer does.
 *
 * **They answer, rather than being refused**, and that is the whole point:
 * a browser holding an older build goes on asking for them, and a refusal is
 * indistinguishable to it from "you are not signed in" - which lands it on a
 * failure panel offering *Try again* for a read that can never work again
 * ("Update instead of failing when a build asks for an address that has been
 * retired", issue 217). What they answer is `410`, which that build reads as
 * "you are behind" and acts on by fetching the new version
 * (apps/web/src/updating.ts).
 *
 * **Outside the gate for the same reason**: the browser this exists for is
 * sitting on the logon page holding no sign-in at all, so an answer behind the
 * gate would never reach it. Nothing is disclosed by saying an address used to
 * exist - it is in the git history of a public repository either way.
 *
 * The first two went with the list of names ("Sign in with Google, and retire
 * the list of names", issue 196); the next six are the read and the five commands
 * behind the two learning settings screens ("Remove the two learning settings
 * screens, and the commands that write to them", issue 452); the next four are
 * the commands that made and removed Screen sizes and Layouts ("Convert every
 * Dashboard to its widest Layout and retire Screen sizes", issue 713); the
 * five after them made, changed and hid the dock's Agents ("Retire the agents'
 * dock and routines, keeping what each agent knew", issue 1165); the last three
 * wrote a Panel of text ("Dashboards: Panels of text go unused", issue 1932). A retired
 * address is kept here until no browser can plausibly still be holding a build
 * that asks for it.
 */
export const RETIRED_PATHS: readonly string[] = [
  '/v1/users',
  '/v1/sign-in',
  '/v1/text-learning-rules',
  '/v1/commands/set_text_learning_rules',
  '/v1/commands/pin_text_example',
  '/v1/commands/edit_pinned_example',
  '/v1/commands/delete_pinned_example',
  '/v1/commands/set_routing_summary_correction',
  '/v1/commands/create_screen_size',
  '/v1/commands/rename_screen_size',
  '/v1/commands/delete_screen_size',
  '/v1/commands/delete_layout',
  '/v1/commands/create_agent',
  '/v1/commands/update_agent',
  '/v1/commands/delete_agent',
  '/v1/commands/hide_agent_on_dashboard',
  '/v1/commands/show_agent_on_dashboard',
  '/v1/commands/set_panel_text',
  '/v1/commands/set_panel_read_only',
  '/v1/commands/set_panel_format',
];

/**
 * The only paths that answer without a sign-in, and each is here for a stated
 * reason rather than by omission:
 *
 * - `/health` is deliberately outside every gate, including this one
 *   (docs/deployment.md, "`/health` answers without a sign-in"): the client asks
 *   it precisely when its requests are getting nowhere, to tell a dead
 *   connection from a deployment that is answering, and the uptime monitor and
 *   the post-deploy assertion both read it.
 * - `/v1/sign-in/google` is how you stop being nobody: it sends you to Google
 *   to be asked who you are, and it is the only thing a person who is nobody
 *   yet can usefully reach - unless the environment also offers the guest
 *   route below.
 * - `/v1/sign-in/google/callback` is where Google sends you back, carrying
 *   nothing this application will believe until it has checked it
 *   (src/auth/oidc.ts).
 * - `/v1/sign-in/guest` is the other way to stop being nobody, where the
 *   environment offers one ("Sign in as a guest, without a password", issue
 *   354). Whether it does is the route's own question and not this gate's: a
 *   request that never gets past here could not be refused for the right
 *   reason.
 * - `/v1/usage-records` is where staging and a laptop send the records of
 *   their Claude calls to production ("Record staging's and local Claude calls
 *   in production, under a token per environment", issue 1458). Whoever calls
 *   it holds no session, and the route is not open: it answers only to one of
 *   three recording tokens, checked in `gateway/receive.ts`, none of which
 *   opens anything else. Its GET, which the Harness Monitor reads Cockpit's
 *   Claude calls from, answers only to `USAGE_READ_TOKEN` (`gateway/feed.ts`).
 *
 * **The list of people to choose from is gone from here**, along with the
 * endpoint behind it: once it is no longer the way in, publishing who has an
 * account is a leak rather than a necessity ("Sign in with Google, and retire
 * the list of names", issue 196).
 *
 * Exact matches, not prefixes, so a path that merely starts with one of these
 * is not a hole nobody chose.
 */
export const PATHS_OUTSIDE_THE_GATE: readonly string[] = [
  '/health',
  '/v1/sign-in/google',
  '/v1/sign-in/google/callback',
  '/v1/sign-in/guest',
  USAGE_RECORDS_PATH,
  ...RETIRED_PATHS,
];

/**
 * The first of the prefixes outside the gate, and the only one this file owns:
 * **webhook ingress is called by Slack, Gmail and the rest**, which can never
 * hold a session cookie, so a sign-in is the wrong question to ask of it. What
 * authenticates a delivery is the connector's own signature verification
 * (architecture, "Connectors"), which lives behind this route and not in front
 * of it.
 *
 * It has to be a prefix because the path carries the connector's id and
 * whatever the source appends after it. **Every prefix here is one somebody
 * argued for by name**, and there are four: this, the operator's own, the
 * addresses the operator's routes have moved off, and an agent's attachment
 * links (`auth/attachment-link.ts`), which a Claude Code session downloads
 * without a sign-in and which the sealed token in the path authenticates. The gate stands in front of
 * everything it has not been told about, so a route added later is refused
 * until somebody decides otherwise rather than open until somebody notices.
 */
const INGRESS_PREFIX = '/ingress/';

/**
 * The other two, and the same shape of reason: **the operator's commands hold
 * no session cookie**, so a sign-in is the wrong question to ask of them or of
 * the addresses they have moved off. What authenticates one is the secret
 * checked in `auth/operator.ts`, which stands in front of this gate rather than
 * behind it; what the moved addresses answer is a `410` saying where the routes
 * went, and why that is not the sign-in gate's refusal is argued there.
 *
 * Outside *this* gate is not outside every gate, and that distinction is the
 * whole safety of the line above: `/health` is genuinely open, while the
 * operator's routes are shut to everyone without the secret. Removing the
 * operator's gate would therefore not reopen the sign-in gate, it would open
 * those routes to everybody - so the two belong together and neither is a
 * spare.
 *
 * Both imported rather than written again here: two copies of a prefix is a
 * hole that can outlive the gate it was cut for, and one of the two edits is
 * the easy one to forget.
 *
 * **`/mcp` is not in this list, and never reaches this gate at all** ("Connect
 * Claude to Cockpit, and capture an item from it", issue 599). It is answered
 * in front of the application (`worker.ts`), together with the OAuth
 * library's token, registration and discovery addresses and Cockpit's own
 * consent page (`auth/mcp-paths.ts`). What admits a call to `/mcp` is an access
 * token this Cockpit issued, checked by the library, and nothing else - so a
 * session cookie must never be enough, which is why it is routed before this
 * gate rather than waved through it: a browser sends its cookie to every
 * request a page can make it send, and a capture any website could trigger is
 * the thing this keeps impossible. The token, code exchange and registration
 * addresses are the library's own door. The consent page reads the sign-in
 * itself (`mcp/consent.ts`), because what it does with somebody who has none
 * is send them through Google and back, where this gate would answer `401`.
 */
export function isOutsideTheGate(path: string): boolean {
  return (
    PATHS_OUTSIDE_THE_GATE.includes(path) ||
    path.startsWith(INGRESS_PREFIX) ||
    path.startsWith(ATTACHMENT_LINK_PREFIX) ||
    isOperatorPath(path) ||
    MOVED_OPERATOR_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
}

/**
 * The session cookie this request arrived holding, or `undefined` for one
 * that holds none - read the one way, so a request asked twice (the gate, and
 * anything outside it that still cares whether a browser is already signed
 * in) cannot end up reading two different cookies for two different reasons.
 */
export function heldSessionId(c: Context): string | undefined {
  return getCookie(c, sessionCookieName(c.req.url));
}

/**
 * Refuses anything that did not arrive with a current sign-in, and extends the
 * ones that did.
 *
 * The extension is a write on every request, which is a deliberate trade: this
 * is one small `UPDATE` against the register, and the alternative - only
 * renewing once a sign-in is past some fraction of its life - is a second rule
 * with its own branch to get wrong, for a saving nothing here is short of.
 */
export function gate(): MiddlewareHandler<GatedEnv> {
  return async (c, next) => {
    // `c.req.path` rather than the raw URL's pathname, so this gate and the
    // router answer one question with one string - see `auth/operator.ts` for the
    // hole the difference opened there. This one failed the safe way round (an
    // escaped `/health` got *more* protection, not less) and is changed anyway,
    // because leaving two spellings of "which path is this" in one directory is
    // how the next gate inherits the wrong one.
    if (isOutsideTheGate(c.req.path)) return next();

    const now = new Date();
    const held = await visitorHeld(c, now);

    if (!held) {
      // The cookie names nothing worth keeping, so it goes rather than being
      // offered again on every later request.
      if (heldSessionId(c)) forgetSessionCookie(c);
      return c.json({ error: 'sign in to continue' }, 401);
    }

    await extendSession(c.env, held.sessionId, held.expiresAt, now);
    rememberSessionCookie(c, held.sessionId);
    c.set('sessionId', held.sessionId);
    c.set('visitor', held.visitor);
    return next();
  };
}

/**
 * Who this request's sign-in belongs to, where it is current - or `null` for
 * no cookie, a cookie naming nothing, and a sign-in that has run out or whose
 * person has lost access.
 *
 * **The one reading of a session**, for the gate and for the consent page
 * that stands outside it (`mcp/consent.ts`), so the two cannot come to
 * disagree about who is signed in. It neither extends the sign-in nor touches
 * the cookie: those are the gate's, for requests it admits.
 */
export async function visitorHeld(
  c: Context,
  now: Date,
): Promise<{ sessionId: string; visitor: Visitor; expiresAt: string } | null> {
  const sessionId = heldSessionId(c);
  if (!sessionId) return null;
  const held = await sessionHeld(c.env as Env, sessionId);
  const verdict = recogniseSession(held?.session, now);
  if (!verdict.recognised) return null;
  return { sessionId, visitor: held!.visitor, expiresAt: verdict.expiresAt };
}

/**
 * Whether the sign-in something was started with is *still* current.
 *
 * The gate answers that once, on the way in, which is all a request needs
 * because a request is over in milliseconds. A live-updates stream is not: it is
 * held open for hours, and without this it would go on delivering an account's
 * changes long after that sign-in was ended - which is precisely what signing
 * out is supposed to stop. So the stream asks again as it goes (see the
 * `/v1/events` handler).
 *
 * Deliberately does **not** extend the sign-in. A stream is a listener, not use:
 * a person actually working makes other requests, and renewing from an open
 * socket would keep a forgotten tab's sign-in alive for as long as the tab was
 * left open.
 */
export async function stillSignedIn(env: Env, sessionId: string): Promise<boolean> {
  const held = await sessionHeld(env, sessionId);
  return recogniseSession(held?.session, new Date()).recognised;
}

/**
 * Sets the cookie, and re-sets it on every request so the browser's own copy
 * slides along with the row.
 *
 * `httpOnly` so script cannot read it, `sameSite: 'Lax'` so it is not sent on
 * a cross-site POST while a normal navigation back into the app still carries
 * it, and `secure` wherever the request came in over TLS. It is conditional
 * rather than always on for one reason: local development and the browser
 * suite both run over plain HTTP, and a `Secure` cookie there is one the
 * browser refuses to store at all, which would make signing in silently
 * impossible everywhere except a deployment.
 */
export function rememberSessionCookie(c: Context, sessionId: string): void {
  setCookie(c, sessionCookieName(c.req.url), sessionId, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
    maxAge: Math.floor(SIGN_IN_LIFETIME_MS / 1000),
  });
}

export function forgetSessionCookie(c: Context): void {
  deleteCookie(c, sessionCookieName(c.req.url), {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(c.req.url).protocol === 'https:',
    path: '/',
  });
}

/**
 * The sign-in being attempted, kept where only the browser that started it can
 * carry it back.
 *
 * **`sameSite: 'Lax'` is what makes this work at all**, and it is the one
 * place in the application where that is load-bearing rather than a default:
 * Google sends the browser back with a top-level navigation, which `Lax` sends
 * cookies on and `Strict` does not - a `Strict` cookie here would make every
 * sign-in look like one that never began.
 *
 * `httpOnly` because nothing in the page has any business reading it, and ten
 * minutes because that is a generous length for choosing a Google account and a
 * short one for a value that completes a sign-in.
 */
const ATTEMPT_COOKIE = 'cockpit_sign_in';
const ATTEMPT_LIFETIME_S = 10 * 60;

/**
 * The same, for a Workspace connecting a source account ("Connect a Microsoft
 * Teams source account", issue 485).
 *
 * **A cookie of its own rather than the one above**, for one reason: signing
 * in to Cockpit in a second tab while the first is away at Microsoft would
 * otherwise overwrite the connection's attempt, and the connection would come
 * back looking like one that never began. Two names, one set of rules.
 *
 * It carries the Workspace as well as the three secrets, because the reply
 * from Microsoft says nothing about which Workspace asked - and taking that
 * from the address the browser came back to would let a page somebody else
 * made choose the Workspace a connection lands in.
 *
 * **And the account, because the Workspace alone does not name one.** Every
 * account is handed a workspace under the same id (`0015-first-workspace`,
 * accounts/changes.ts), so a sign-out and a different sign-in while somebody
 * was away at Microsoft would otherwise land the credential in whoever is
 * signed in when the reply arrives.
 */
const CONNECT_COOKIE = 'cockpit_connect';

/** What a connection attempt has to carry back, on top of what any attempt does. */
export interface ConnectAttempt extends Attempt {
  readonly workspaceId: string;
  readonly accountName: string;
  /**
   * Which source it was started for, so each callback refuses an attempt
   * started for another (issue 892).
   */
  readonly connectorId: string;
  /**
   * The value of the one choice a described source's connection makes, as the
   * Connect window asked it ("Ask a connection's one choice on connecting, and
   * change it later", issue 942). Carried here, where the browser cannot
   * choose it, so a callback is never handed a choice the person did not make
   * at the start; the callback checks it against the connector's options
   * before it is stored. Absent for a source that asks nothing.
   */
  readonly choice?: string;
  /**
   * The answer to whether the connection files by the names its source gives
   * mail, for a connector that reports names ("Ask on Connect whether a mail
   * connection files by label or category", issue 1147). Carried like the
   * choice, and checked on the way back in: anything but a yes or no is no
   * answer. Absent for a source that reports no names.
   */
  readonly filesByName?: boolean;
  /**
   * The answer to how many days after it arrives each Item the connection
   * brings in is due, for a connector that is pulled ("Give each email a Gmail
   * or Outlook connection brings in a due date a set number of days out", issue
   * 1409): a number of days, or `null` for none. Carried like the choice, and
   * checked on the way back in: anything but a whole number in range or none is
   * no answer. Absent for a source that is not pulled.
   */
  readonly dueInDays?: number | null;
  /**
   * Your Cockpit alias on the mailbox, for a connector that asks for one
   * (issue 1760): an email address, or `null` for none. Carried like the days,
   * and checked on the way back in: anything but an email address or none is
   * no attempt at all. Absent for a source that asks for none.
   */
  readonly ownAlias?: string | null;
  /**
   * Which of the connector's permission tiers this attempt asked, 0 being the
   * first ("Read pasted Teams links: connecting Teams asks for no read
   * permission", issue 1754). Each step down is a new attempt with the next
   * number, which the callback checks against the connector's tiers; the
   * cookie is the visitor's own, so what it can change is only which of
   * those tiers is stored for their own connection. Absent for a connector
   * that asks in no tiers.
   */
  readonly tier?: number;
}

function attemptCookieName(url: string): string {
  return perStack(ATTEMPT_COOKIE, url);
}

function connectCookieName(url: string): string {
  return perStack(CONNECT_COOKIE, url);
}

/** The rules every attempt cookie is kept under, written once for both of them. */
function attemptCookieOptions(url: string) {
  return {
    httpOnly: true,
    sameSite: 'Lax',
    secure: new URL(url).protocol === 'https:',
    path: '/',
  } as const;
}

/**
 * A sign-in's attempt, and where to go once it is finished where that is not
 * `/` - the consent page an app opened (`auth/return-path.ts`). Carried here
 * rather than through Google, for the reason the Workspace rides in the connect
 * cookie: nothing the issuer sends back can choose it.
 */
export interface SignInAttempt extends Attempt {
  readonly returnTo?: string;
}

export function rememberAttempt(c: Context, attempt: SignInAttempt): void {
  setCookie(c, attemptCookieName(c.req.url), JSON.stringify(attempt), {
    ...attemptCookieOptions(c.req.url),
    maxAge: ATTEMPT_LIFETIME_S,
  });
}

export function rememberConnectAttempt(c: Context, attempt: ConnectAttempt): void {
  setCookie(c, connectCookieName(c.req.url), JSON.stringify(attempt), {
    ...attemptCookieOptions(c.req.url),
    maxAge: ATTEMPT_LIFETIME_S,
  });
}

/**
 * What the browser is carrying, or `null` - which is the same answer for a
 * sign-in that was never started here, one whose ten minutes ran out, and one
 * whose cookie has been tampered with.
 */
export function attemptHeld(c: Context): SignInAttempt | null {
  const held = readAttempt(getCookie(c, attemptCookieName(c.req.url)));
  if (!held) return null;
  // Read through the same rule it was written under, so a cookie edited by
  // hand cannot name another origin either.
  const returnTo = returnPathFrom(
    typeof held.also.returnTo === 'string' ? held.also.returnTo : undefined,
  );
  return {
    state: held.state,
    nonce: held.nonce,
    codeVerifier: held.codeVerifier,
    ...(returnTo ? { returnTo } : {}),
  };
}

/**
 * The same, for a connection - and the account, Workspace and connector it was
 * started from. A cookie missing any of those is no attempt at all, which is
 * also how one written by an older release is refused rather than
 * half-believed.
 */
export function connectAttemptHeld(c: Context): ConnectAttempt | null {
  const held = readAttempt(getCookie(c, connectCookieName(c.req.url)));
  if (!held) return null;
  const { workspaceId, accountName, connectorId, choice, filesByName, dueInDays, ownAlias, tier } = held.also;
  if (typeof workspaceId !== 'string' || !workspaceId) return null;
  if (typeof accountName !== 'string' || !accountName) return null;
  if (typeof connectorId !== 'string' || !connectorId) return null;
  // Absent is no answer; anything but a yes or no is no attempt at all (issue 1147).
  if (filesByName !== undefined && typeof filesByName !== 'boolean') return null;
  // The same for the days: absent, none, or a whole number in range (issue 1409).
  if (dueInDays !== undefined && dueInDays !== null && !dueInDaysSchema.safeParse(dueInDays).success) return null;
  // And the alias: absent, none, or an email address (issue 1760).
  if (ownAlias !== undefined && ownAlias !== null && !ownAliasSchema.safeParse(ownAlias).success) return null;
  // The tier is absent or a small whole number; whether the connector has that
  // tier is the callback's to say (issue 1754).
  if (tier !== undefined && !(typeof tier === 'number' && Number.isInteger(tier) && tier >= 0 && tier < 10)) return null;
  return {
    state: held.state,
    nonce: held.nonce,
    codeVerifier: held.codeVerifier,
    workspaceId,
    accountName,
    connectorId,
    ...(typeof choice === 'string' && choice ? { choice } : {}),
    // Kept only as a yes or no; whether the connector wants one is the callback's to say.
    ...(typeof filesByName === 'boolean' ? { filesByName } : {}),
    // Kept only as a number in range or none; whether the connector is pulled is the callback's to say.
    ...(dueInDays === null || typeof dueInDays === 'number' ? { dueInDays } : {}),
    // Kept only as an address or none; whether the connector asks for one is the callback's to say.
    ...(ownAlias === null || typeof ownAlias === 'string' ? { ownAlias } : {}),
    ...(typeof tier === 'number' ? { tier } : {}),
  };
}

/**
 * The three secrets a cookie is carrying, and whatever else was written
 * beside them for the caller that knows what it put there - or `null`, the
 * same answer for a cookie that was never set, one whose ten minutes ran out,
 * and one that has been tampered with.
 */
function readAttempt(held: string | undefined): (Attempt & { also: Record<string, unknown> }) | null {
  if (!held) return null;
  try {
    const parsed: unknown = JSON.parse(held);
    if (!parsed || typeof parsed !== 'object') return null;
    const also = parsed as Record<string, unknown>;
    const { state, nonce, codeVerifier } = also;
    if (typeof state !== 'string' || typeof nonce !== 'string' || typeof codeVerifier !== 'string') {
      return null;
    }
    return { state, nonce, codeVerifier, also };
  } catch {
    return null;
  }
}

/**
 * Ends the attempt, whichever way it went. **An attempt is spent once**: the
 * cookie goes before the reply is acted on, so the same reply delivered twice
 * finds nothing to check itself against the second time.
 */
export function forgetAttempt(c: Context): void {
  deleteCookie(c, attemptCookieName(c.req.url), attemptCookieOptions(c.req.url));
}

export function forgetConnectAttempt(c: Context): void {
  deleteCookie(c, connectCookieName(c.req.url), attemptCookieOptions(c.req.url));
}

/**
 * Where Google is told to send the browser back: this environment's own
 * address, configured, and never taken from the request.
 *
 * **It is the address the person is looking at, which is not the address this
 * Worker answers on.** In development they are two different servers - the
 * browser is on Vite, which proxies `/v1` through - so a callback built from
 * the request would take the browser off the application it is using and onto
 * the Worker, where it would land on the last *built* copy of the app rather
 * than the one being edited. Found by driving it, not by reading it.
 *
 * Configured rather than derived also settles the other half: it has to be
 * character-for-character one of the redirect URIs registered with the Google
 * client (docs/deployment.md, "A Google OAuth client"), and a Host header is
 * something a request carries rather than something this application knows.
 */
export function callbackUrl(c: Context): string {
  return new URL('/v1/sign-in/google/callback', c.env.APP_ORIGIN).toString();
}

/**
 * A sign-in that will not be completed, whether something was wrong with it or
 * something broke.
 *
 * **Why goes to the log and never to the browser.** Each reason names something
 * an attacker got wrong, and the person actually signing in can do nothing with
 * any of them; the page says the sign-in failed and offers to start another.
 * The refusals they *can* act on - an address a different Google account holds
 * here, or access taken away - are the ones the callback answers with a reason
 * of its own.
 */
export function refuseSignIn(c: Context, reason: string, cause?: unknown) {
  console.error(
    JSON.stringify({
      level: 'error',
      message: `sign-in refused: ${reason}`,
      ...(cause === undefined
        ? {}
        : { cause: cause instanceof Error ? cause.message : String(cause) }),
    }),
  );
  return c.redirect('/signin?refused=failed', 302);
}

import { Hono, type Context } from 'hono';
import { NEUTRAL_GROUND } from '@cockpit/shared';
import { AuthorizationError, CimdFetchError, type AuthRequest } from '@cloudflare/workers-oauth-provider';
import type { Env } from '../env.js';
import { visitorHeld } from '../auth/gate.js';
import { returnPathFrom } from '../auth/return-path.js';
import type { Visitor } from '../auth/register.js';
import { whoCanConsent, type GrantProps } from './grant.js';
import { asReachedAt, oauthHelpersFor } from './oauth.js';
import { kindOfResource } from './resources.js';
import { AUTHORIZE_PATH } from '../auth/mcp-paths.js';

/**
 * The consent page: "Allow Claude to create, read and change items in your Cockpit?"
 * ("Connect Claude to Cockpit, and capture an item from it", issue 599; "change"
 * since "MCP changes and deletes", issue 1809) - or,
 * for an app that asks for the `/apps` resource, "Allow … to read your Panels in
 * your Cockpit?" ("Read a Panel from an app allowed only to read, and open
 * Capture from its address", issue 1445). **What the page says is what the
 * grant holds**: the resource the request names is the one the grant is made
 * for (`oauth.ts`), so nothing is granted that the page did not name.
 *
 * **The only place a grant is made**, and only by somebody signed in with
 * Google. In order, and each step before anything is shown:
 *
 * 1. The request is checked by the library - the client exists and the
 *    redirect address is one it registered. A request failing that is
 *    refused on this page and never sent anywhere, since an address the
 *    client never registered is exactly the one not to trust.
 * 2. Somebody not signed in is sent through Google sign-in and back here
 *    (`auth/return-path.ts`).
 * 3. The guest is refused, and told to sign in with Google: the guest account
 *    is shared by everybody who presses "Continue as guest" (`grant.ts`).
 * 4. Only then the page, whose form works once, for ten minutes, in this
 *    browser (the library's consent transaction).
 *
 * **Outside the sign-in gate and in front of the application**, routed by
 * `worker.ts`: the gate answers nobody with a `401`, and somebody arriving
 * here from an app has to be walked through signing in instead. The page reads
 * the sign-in itself, the way the gate does.
 *
 * **A page the Worker writes rather than one the SPA draws**, because the
 * library's consent transaction is a cookie and two headers on the response
 * that shows the form - and because nothing about this page is the app's.
 */
export const consent = new Hono<{ Bindings: Env }>();

consent.get(AUTHORIZE_PATH, async (c) => {
  const oauth = oauthHelpersFor(c.env);
  let request: AuthRequest;
  try {
    request = await oauth.parseAuthRequest(asReachedAt(c.req.raw, c.env));
  } catch (error) {
    return refused(c, error);
  }

  const visitor = await signedIn(c);
  if (!visitor) {
    const back = returnPathFrom(`${AUTHORIZE_PATH}${new URL(c.req.url).search}`);
    // An address too long to carry through signing in would come back as
    // `/`, leaving the app waiting on a page nobody returns to - so say so,
    // and the second attempt, signed in already, needs no carrying.
    if (!back) return signInFirst(c);
    return c.redirect(`/v1/sign-in/google?${new URLSearchParams({ return: back })}`, 302);
  }
  if (!(await whoCanConsent(c.env, visitor.userId))) return guestRefused(c);

  const details = await oauth.describeConsent(request);
  const transaction = await oauth.beginConsent(request);
  transaction.headers.set('Content-Type', 'text/html; charset=utf-8');
  const name = escape(details.clientName);
  const asks =
    kindOfResource(c.env, request.resource) === 'reads-panels'
      ? {
          heading: `Allow ${name} to read your Panels in your Cockpit?`,
          what: `${name} will be able to read the Panels of <strong>${escape(visitor.name)}</strong>'s Cockpit: the names of your Workspaces, Dashboards and Panels and, for every Item on them, its label, priority, due date and the other Panels it is filed on. It may read your Panels, and nothing else: it cannot capture, change or delete anything.`,
        }
      : {
          heading: `Allow ${name} to create, read and change items in your Cockpit?`,
          what: `${name} will be able to capture notes into the Inbox of <strong>${escape(visitor.name)}</strong>'s Cockpit, or straight onto one of its Panels, and to see the names of your workspaces and types so it can say where each note goes. It can read your items in every workspace: what each says, its status, priority and due date, where it is filed, and its attached files, which it is given links to open for an hour. It can also tell Cockpit how a task you send it from an item is going, which shows on that item. It can change your items: their title, next action, description, priority, due date, status, the Panels they are filed on and their files, which it can add and remove. It can also dismiss your items, as a swipe does, and bring one back. It can read your whiteboards, listing the whiteboards on each Dashboard and showing what one holds: its boxes, cards, links and lines. It can add a whiteboard to a Dashboard, and change what one holds: rename it, place, move and take off cards of your items, and draw, rename, recolour, resize, collapse, move and remove boxes, all of a request or none of it. It can read how your Cockpit is arranged: the names of your Workspaces and Dashboards and, for one of them, its Panels with their settings and the stages and Filters they use. It can make a Workspace, rename it, give it a colour of the palette and put it in a different place among your Workspaces, all of a request or none of it. It can add a Dashboard, rename it, put it in a different place among its Workspace's Dashboards, delete it with its Panels and put a deleted one back, and add, rename, move and remove the Sections on a Dashboard, all of a request or none of it. It can add a Panel of items or a Filter panel to a Dashboard, rename a Panel, move it to another Dashboard of its Workspace, give it a colour, set how it is sorted, put it next to another Panel or in a row of its own, and delete it and put a deleted one back, all of a request or none of it. Deleting a Dashboard or a Panel sends an item on no other Panel back to the Inbox; putting it back files the item there again. It can also set up a Panel as its settings do: draw it as a list or as a board by step or by due date, in one list or in columns, with its categories shown or not, give it stages and endings of its own or the stages of another Panel, choose whether the Inbox may suggest it and where new note sections go, set the card size of a whiteboard, and set what a Filter panel shows and groups by, all of a request or none of it. It cannot do anything else.`,
        };
  return new Response(
    page({
      title: `Allow ${details.clientName}?`,
      body: `
        <h1>${asks.heading}</h1>
        <p>${asks.what}</p>
        <p class="faint">${sentTo(details)} This app named itself; Cockpit has not checked the name.</p>
        <form method="post" action="${AUTHORIZE_PATH}">
          <input type="hidden" name="handle" value="${escape(transaction.handle)}">
          <input type="hidden" name="for" value="${escape(visitor.userId)}">
          <div class="actions">
            <button type="submit" name="decision" value="deny" class="secondary">Deny</button>
            <button type="submit" name="decision" value="allow">Allow</button>
          </div>
        </form>`,
    }),
    { status: 200, headers: transaction.headers },
  );
});

consent.post(AUTHORIZE_PATH, async (c) => {
  const form = await c.req.parseBody();
  const handle = typeof form.handle === 'string' ? form.handle : '';
  // The form's own request, without its body (already read above): what the
  // library reads off it is the address and the consent cookie.
  const asked = asReachedAt(new Request(c.req.url, { method: 'POST', headers: c.req.raw.headers }), c.env);
  const oauth = oauthHelpersFor(c.env);

  try {
    // **Deny first, and with no sign-in needed**: the handle and the cookie
    // binding it to this browser are what make a press genuine, and refusing
    // an app is never something to stop somebody doing. A sign-in that ran out
    // while the page stood open still tells the app it was refused.
    if (form.decision !== 'allow') {
      const denied = await oauth.denyConsent(asked, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    // Asked again rather than trusted from the page: a sign-out, or another
    // sign-in in another tab, between showing the form and pressing Allow.
    // **And it must be the person the page was shown to**, which the form
    // carries: a different person signed in since would otherwise hand the app
    // their own account from a page that named somebody else's.
    const visitor = await signedIn(c);
    if (!visitor) return cannotConnect(c);
    if (form.for !== visitor.userId) return somebodyElse(c);
    const consenting = await whoCanConsent(c.env, visitor.userId);
    if (!consenting) return guestRefused(c);

    const approved = await oauth.approveConsent(asked, handle);
    const details = await oauth.describeConsent(approved.request);
    const props: GrantProps = {
      userId: visitor.userId,
      subject: consenting.subject,
      clientName: details.clientName,
    };
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: visitor.userId,
      metadata: { clientName: details.clientName },
      scope: approved.request.scope,
      props,
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    return refused(c, error);
  }
});

/** Who is signed in on this browser, or `null` - read the way the gate reads it. */
async function signedIn(c: Context<{ Bindings: Env }>): Promise<Visitor | null> {
  return (await visitorHeld(c, new Date()))?.visitor ?? null;
}

/**
 * What a request the library would not accept is answered with.
 *
 * Sent back to the client only where the library says that is safe - the
 * client and its exact redirect address are both known good - and shown here
 * otherwise. Anything that is not the library's own refusal is a fault rather
 * than a bad request, and is thrown on to answer `500`.
 */
function refused(c: Context<{ Bindings: Env }>, error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo) return c.redirect(error.redirectTo, 302);
  if (!(error instanceof AuthorizationError || error instanceof CimdFetchError)) throw error;
  console.warn(
    JSON.stringify({
      level: 'warn',
      message: 'an app could not be connected',
      cause: error instanceof AuthorizationError ? error.description : error.message,
    }),
  );
  return cannotConnect(c);
}

/**
 * Where the access goes, in words. **An app's own private address is named
 * whole**, since its host is a word the app chose and says nothing about where
 * the access goes (RFC 8252): it is an app on this device, which is opened by
 * that address.
 */
function sentTo(details: { redirectUri: string; redirectHost: string; redirectIsLoopback: boolean }): string {
  if (!/^https?:$/.test(new URL(details.redirectUri).protocol)) {
    return `Access will be sent to an app on this device, by opening <strong>${escape(details.redirectUri)}</strong>: allow it only if you just started connecting it.`;
  }
  return `Access will be sent to <strong>${escape(details.redirectHost)}</strong>.${
    details.redirectIsLoopback ? ' That is an app on this computer: allow it only if you just started connecting it.' : ''
  }`;
}

/** Somebody other than the person the page was shown to pressed Allow. */
function somebodyElse(c: Context<{ Bindings: Env }>): Response {
  return c.html(
    page({
      title: 'Signed in as somebody else',
      body: `
        <h1>Signed in as somebody else</h1>
        <p>Somebody else signed in to Cockpit on this browser after this page was shown, so it has not connected the app. Start connecting again from the app.</p>`,
    }),
    409,
  );
}

/** Somebody not signed in, from an app whose address is too long to come back to after signing in. */
function signInFirst(c: Context<{ Bindings: Env }>): Response {
  return c.html(
    page({
      title: 'Sign in to Cockpit first',
      body: `
        <h1>Sign in to Cockpit first</h1>
        <p>This app's request is too long to bring back here after signing in. Sign in to Cockpit in this browser, then start connecting again from the app.</p>
        <div class="actions"><a class="button" href="/v1/sign-in/google">Sign in with Google</a></div>`,
    }),
    200,
  );
}

/** The one page a request that cannot go anywhere is shown. */
function cannotConnect(c: Context<{ Bindings: Env }>): Response {
  return c.html(
    page({
      title: 'This app cannot be connected',
      body: `
        <h1>This app cannot be connected</h1>
        <p>The request it opened this page with is not one Cockpit can accept, or this page has already been used. Start connecting again from the app.</p>`,
    }),
    400,
  );
}

/** Somebody signed in as the guest, or without a Google identity this Cockpit can hold a grant for. */
function guestRefused(c: Context<{ Bindings: Env }>): Response {
  const back = returnPathFrom(`${AUTHORIZE_PATH}${new URL(c.req.url).search}`);
  const signIn = back ? `/v1/sign-in/google?${new URLSearchParams({ return: back })}` : '/v1/sign-in/google';
  return c.html(
    page({
      title: 'Sign in with Google to connect an app',
      body: `
        <h1>Sign in with Google to connect an app</h1>
        <p>The guest account is shared by everybody who uses it, so no app can be given access to it.</p>
        ${
          c.req.method === 'GET'
            ? `<div class="actions"><a class="button" href="${escape(signIn)}">Sign in with Google</a></div>`
            : ''
        }`,
    }),
    403,
  );
}

/** Everything the client chose - its name above all - is escaped before it reaches the page. */
function escape(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The page's frame, in the app's own palette (docs/design-system.md): the
 * page's warm grey, ink, and the default theme's violet for the one action.
 * Nothing is loaded from anywhere - the page has to render for somebody whose
 * app shell is not cached and who is midway through connecting something.
 */
function page({ title, body }: { title: string; body: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} - Cockpit</title>
<style>
  body { margin: 0; background: ${NEUTRAL_GROUND}; color: #23242a; font: 15px/1.55 system-ui, -apple-system, 'Segoe UI', sans-serif; }
  main { max-width: 32rem; margin: 12vh auto; padding: 2rem; background: #fff; border-radius: 14px; box-shadow: 0 1px 2px rgba(0,0,0,.06), 0 8px 24px rgba(0,0,0,.08); }
  h1 { font-size: 1.3rem; line-height: 1.3; margin: 0 0 1rem; color: #594e91; }
  p { margin: 0 0 1rem; }
  .faint { color: #5f6068; font-size: .9rem; }
  .actions { display: flex; gap: .75rem; justify-content: flex-end; margin-top: 1.5rem; }
  button, .button { font: inherit; padding: .5rem 1.1rem; border-radius: 8px; border: 1px solid #594e91; background: #6f62b5; color: #fff; cursor: pointer; text-decoration: none; }
  button.secondary { background: transparent; color: #594e91; }
  @media (max-width: 30rem) { main { margin: 0; border-radius: 0; min-height: 100vh; box-sizing: border-box; } }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

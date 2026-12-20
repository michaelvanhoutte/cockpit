import type { MiddlewareHandler } from 'hono';
import { isTheGuest } from '../auth/guest-connections.js';
import type { GatedEnv } from '../auth/gate.js';
import { digestCanRead, noClaudeKeyBecause } from '../gateway/environment.js';

/**
 * The reading digest is offered to everyone but the guest ("Reading digest: there is nowhere to say what to read…", issue 2445; its
 * limit to a local stack went in issue 2446). The page hides it from the guest; this is the guarantee, a refusal at the route before
 * anything is read or stored, as `guestConnectionGate` is for connections.
 *
 * **Where nothing can read newsletters, turning on and looking through the mail are refused too**: no key for Claude and no stand-in
 * (`digestCanRead`). The page says why and leaves *Turn on* off; nothing is looked through, since nothing could then be read.
 *
 * `c.req.path` rather than the raw URL, for the reason `auth/admin.ts` gives.
 */
export function isDigestRequest(path: string): boolean {
  return (
    /^\/v1\/workspaces\/[^/]+\/digest(\/|$)/.test(path) ||
    /^\/v1\/commands\/(turn_on_digest|set_digest_settings|turn_off_digest|set_newsletter_read|rate_story)$/.test(path)
  );
}

/** What starts reading: pressing *Turn on*, and the look through the mail the page asks for. */
function startsReading(method: string, path: string): boolean {
  return method === 'POST' && (path === '/v1/commands/turn_on_digest' || /^\/v1\/workspaces\/[^/]+\/digest\/look$/.test(path));
}

export function digestGate(): MiddlewareHandler<GatedEnv> {
  return async (c, next) => {
    if (!isDigestRequest(c.req.path)) return next();
    if (isTheGuest(c.get('visitor'))) return c.json({ error: 'The reading digest is not available here' }, 403);
    if (startsReading(c.req.method, c.req.path) && !digestCanRead(c.env)) {
      return c.json({ error: `Newsletters cannot be read here: ${noClaudeKeyBecause(c.env)}` }, 409);
    }
    return next();
  };
}

import type { MiddlewareHandler } from 'hono';
import { isTheGuest } from '../auth/guest-connections.js';
import type { GatedEnv } from '../auth/gate.js';

/**
 * The reading digest is offered only where its switch is set (`DIGEST_STAND_IN`), and never to the guest ("Reading digest:
 * there is nowhere to say what to read…", issue 2445). The page hides it from both; this is the guarantee, a refusal at the
 * route before anything is read or stored, as `guestConnectionGate` is for connections.
 *
 * `c.req.path` rather than the raw URL, for the reason `auth/admin.ts` gives.
 */
export function isDigestRequest(path: string): boolean {
  return (
    /^\/v1\/workspaces\/[^/]+\/digest(\/|$)/.test(path) ||
    /^\/v1\/commands\/(turn_on_digest|set_digest_settings|turn_off_digest|set_newsletter_read)$/.test(path)
  );
}

export function digestGate(): MiddlewareHandler<GatedEnv> {
  return async (c, next) => {
    if (isDigestRequest(c.req.path) && (c.env.DIGEST_STAND_IN !== 'true' || isTheGuest(c.get('visitor')))) {
      return c.json({ error: 'The reading digest is not available here' }, 403);
    }
    return next();
  };
}

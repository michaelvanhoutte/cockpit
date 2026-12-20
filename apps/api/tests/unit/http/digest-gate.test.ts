import { describe, expect, it } from 'vitest';
import { isDigestRequest } from '../../../src/http/digest-gate.js';

/**
 * L1: which requests the guest is refused as the reading digest's ("Reading digest: a story does not show its article or newsletters
 * and teaches nothing…", issue 2447, adds a thumb). The refusal itself is the gate's, in front of every route.
 */

describe('Reading digest', () => {
  describe('the guest has no digest, so every request of it is the digest’s', () => {
    it.each([
      '/v1/commands/turn_on_digest',
      '/v1/commands/set_digest_settings',
      '/v1/commands/turn_off_digest',
      '/v1/commands/set_newsletter_read',
      '/v1/commands/rate_story',
      '/v1/workspaces/ws-1/digest',
      '/v1/workspaces/ws-1/digest/look',
    ])('treats %s as one', (path) => {
      expect(isDigestRequest(path)).toBe(true);
    });

    it('treats an ordinary change, and a look-alike, as none', () => {
      expect(isDigestRequest('/v1/commands/set_dismissed')).toBe(false);
      expect(isDigestRequest('/v1/commands/rate_story_twice')).toBe(false);
      expect(isDigestRequest('/v1/workspaces/ws-1/snapshot')).toBe(false);
    });
  });
});

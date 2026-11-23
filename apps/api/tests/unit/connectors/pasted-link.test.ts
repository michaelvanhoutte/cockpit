import { describe, expect, it } from 'vitest';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { readsPastedLinks } from '../../../src/connectors/pasted-link.js';

/**
 * L1: whose notes are read from a pasted link. The read itself is
 * tests/integration/http/pasted-message-links.test.ts's.
 */

describe('Capture', () => {
  describe('the guest account’s notes are never read from a pasted link, whatever its connections are granted', () => {
    it.each([
      { situation: 'the guest', accountName: GUEST_ACCOUNT_NAME, reads: false },
      { situation: 'a signed-in account', accountName: 'tenant-default', reads: true },
    ])('$situation', ({ accountName, reads }) => {
      expect(readsPastedLinks(accountName)).toBe(reads);
    });
  });
});

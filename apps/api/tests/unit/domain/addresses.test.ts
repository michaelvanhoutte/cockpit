import { describe, expect, it } from 'vitest';
import { ITEM_ADDRESSES_MOST } from '@cockpit/shared';
import { addressesGained, addressesOfYourConnections, companyPartOf } from '../../../src/domain/addresses.js';

/**
 * L1: what an address says about where an email is filed, and how an Item's
 * list grows, are pure ("Inbox filing suggestions: a Gmail email's addresses
 * are dropped when it is brought in…", issue 2168). That the store keeps them
 * is apps/api/tests/integration/http/item-addresses.test.ts's, and where notes
 * sharing them sit is filing-by-address.test.ts's.
 */

describe('Triage', () => {
  describe('the company part of an address is its domain, and a public mail domain has none', () => {
    it.each([
      { address: 'bart@cubigo.com', company: 'cubigo.com' },
      { address: 'somebody@gmail.com', company: null },
      { address: 'somebody@outlook.com', company: null },
      { address: 'somebody@telenet.be', company: null },
      { address: 'Bart@Cubigo.COM', company: 'cubigo.com' },
      // Inferred: the domain as written, so a subdomain is its own company part.
      { address: 'bart@mail.cubigo.com', company: 'mail.cubigo.com' },
      { address: 'not an address', company: null },
    ])('$address: $company', ({ address, company }) => {
      expect(companyPartOf(address)).toBe(company);
    });
  });

  describe('an Item only gains addresses, each once, up to the most it keeps', () => {
    it.each([
      { situation: 'none held', held: null, reported: ['bart@cubigo.com'], kept: ['bart@cubigo.com'] },
      { situation: 'a new one', held: ['bart@cubigo.com'], reported: ['lien@cubigo.com'], kept: ['bart@cubigo.com', 'lien@cubigo.com'] },
      { situation: 'only ones it holds', held: ['bart@cubigo.com'], reported: ['bart@cubigo.com'], kept: null },
      { situation: 'none reported', held: ['bart@cubigo.com'], reported: [], kept: null },
    ])('with $situation', ({ held, reported, kept }) => {
      expect(addressesGained(held, reported)).toEqual(kept);
    });

    it(`keeps the first ${ITEM_ADDRESSES_MOST} and drops none it held`, () => {
      const held = Array.from({ length: ITEM_ADDRESSES_MOST - 1 }, (_, at) => `held${at}@cubigo.com`);

      expect(addressesGained(held, ['new1@cubigo.com', 'new2@cubigo.com'])).toEqual([...held, 'new1@cubigo.com']);
      expect(addressesGained([...held, 'new1@cubigo.com'], ['new2@cubigo.com'])).toBeNull();
    });
  });

  describe('the addresses of your connections are those their names and aliases are', () => {
    it('reads a sign-in address and an alias, trimmed and lower-case, and ignores a name, an empty one and a missing alias', () => {
      const yours = addressesOfYourConnections([
        { displayName: 'Anna Peeters', ownAlias: null },
        { displayName: '', ownAlias: '' },
        { displayName: ' Anna@Work.example ', ownAlias: null },
        { displayName: 'Microsoft account anna', ownAlias: null },
      ]);

      expect([...yours]).toEqual(['anna@work.example']);
    });

    it('counts an alias beside the sign-in address', () => {
      const yours = addressesOfYourConnections([{ displayName: 'anna@work.example', ownAlias: 'Cockpit@Work.example' }]);

      expect([...yours]).toEqual(['anna@work.example', 'cockpit@work.example']);
    });
  });
});

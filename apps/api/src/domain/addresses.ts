import { ITEM_ADDRESSES_MOST, conversationAddressSchema } from '@cockpit/shared';

/**
 * The addresses of the people on an Item's conversation, and what they say
 * about where it is filed ("Inbox filing suggestions: a Gmail email's addresses
 * are dropped when it is brought in…", issue 2168). Pure.
 */

/**
 * Mail domains anybody can have an address at, which say nothing about a
 * company: an address there counts only as itself. A fixed list, by decision;
 * a public domain missing from it is read as a company until it is added.
 */
export const PUBLIC_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  // Global
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'ymail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'zoho.com',
  'yandex.com',
  'fastmail.com',
  'hey.com',
  'tutanota.com',
  // Belgium
  'telenet.be',
  'skynet.be',
  'proximus.be',
  'scarlet.be',
  'pandora.be',
  'belgacom.net',
  'outlook.be',
  'hotmail.be',
  'live.be',
  // Netherlands
  'ziggo.nl',
  'kpnmail.nl',
  'planet.nl',
  'hotmail.nl',
  'live.nl',
  'outlook.nl',
  // France, Germany and the United Kingdom
  'orange.fr',
  'free.fr',
  'wanadoo.fr',
  'laposte.net',
  'sfr.fr',
  'hotmail.fr',
  'yahoo.fr',
  'gmx.de',
  'web.de',
  't-online.de',
  'hotmail.co.uk',
  'yahoo.co.uk',
  'btinternet.com',
]);

/**
 * The company an address points at: its domain, lower-case and as written
 * (`bart@mail.cubigo.com` is `mail.cubigo.com`), or null for a public mail
 * domain and for text with no domain.
 */
export function companyPartOf(address: string): string | null {
  const at = address.lastIndexOf('@');
  if (at < 0) return null;
  const domain = address
    .slice(at + 1)
    .trim()
    .toLowerCase();
  if (!domain || PUBLIC_MAIL_DOMAINS.has(domain)) return null;
  return domain;
}

/** How many of a waiting note's addresses Claude is shown, with where notes sharing each sit. */
export const ADDRESSES_SHOWN = 10;

/** The most Panels shown beside one address or company part. */
export const PANELS_PER_ADDRESS = 3;

/**
 * The most notes inside the placed notes that are read for their addresses: a
 * bound on a read that otherwise grows with every child ever made.
 */
export const NOTES_INSIDE_READ = 1000;

/** One of the waiting note's addresses, its company part, and the Panels where notes holding that same address sit. */
export interface AddressSeen {
  address: string;
  company: string | null;
  panelIds: string[];
}

/** One company part of the waiting note's addresses, and the Panels where notes holding any address at it sit. */
export interface CompanySeen {
  company: string;
  panelIds: string[];
}

/** A note counted as evidence: the addresses it holds, the Panels it counts for, and when it landed there. */
export interface NoteCounted {
  addresses: readonly string[];
  panelIds: readonly string[];
  since: string;
}

/**
 * Where notes sharing the waiting note's addresses sit ("Inbox filing
 * suggestions: an email's addresses are not read…", issue 2166): for each of
 * its first `ADDRESSES_SHOWN` addresses, the Panels of the notes holding that
 * same address, and for each company part among them, the Panels of the notes
 * holding any address at it. Each with at most `PANELS_PER_ADDRESS` Panels, the
 * one most notes count for first, then the one placed on most recently. A
 * public mail domain is no company part, so it shares nothing beyond the one
 * address.
 */
export function whereAddressesSit(noteAddresses: readonly string[], counted: readonly NoteCounted[]): { addresses: AddressSeen[]; companies: CompanySeen[] } {
  const shown = noteAddresses.slice(0, ADDRESSES_SHOWN);
  const ranked = (matches: (one: NoteCounted) => boolean): string[] => {
    const tally = new Map<string, { notes: number; latest: string }>();
    for (const one of counted) {
      if (!matches(one)) continue;
      for (const panelId of new Set(one.panelIds)) {
        const held = tally.get(panelId) ?? { notes: 0, latest: '' };
        tally.set(panelId, { notes: held.notes + 1, latest: one.since > held.latest ? one.since : held.latest });
      }
    }
    return [...tally]
      .sort(([aId, a], [bId, b]) => b.notes - a.notes || (a.latest < b.latest ? 1 : a.latest > b.latest ? -1 : aId < bId ? -1 : 1))
      .slice(0, PANELS_PER_ADDRESS)
      .map(([panelId]) => panelId);
  };
  const addresses = shown.map((address) => ({ address, company: companyPartOf(address), panelIds: ranked((one) => one.addresses.includes(address)) }));
  const companies = [...new Set(addresses.flatMap((one) => (one.company === null ? [] : [one.company])))].map((company) => ({
    company,
    panelIds: ranked((one) => one.addresses.some((address) => companyPartOf(address) === company)),
  }));
  return { addresses, companies };
}

/**
 * The addresses an Item holds once `reported` is added to `held`: what it held,
 * in its order, then each new one, until `ITEM_ADDRESSES_MOST`. An Item only
 * gains addresses, so nothing held is ever dropped. Null where the result is
 * what it held, so the caller writes nothing.
 */
export function addressesGained(held: readonly string[] | null, reported: readonly string[] | undefined): string[] | null {
  const kept = [...(held ?? [])];
  for (const address of reported ?? []) {
    if (kept.length >= ITEM_ADDRESSES_MOST) break;
    if (!kept.includes(address)) kept.push(address);
  }
  return kept.length === (held ?? []).length ? null : kept;
}

/**
 * The addresses that are yours: those the tenant's connections are signed in as (a connection's display name, where it has an
 * address's shape) and each connection's own Cockpit alias, lower-case ("Inbox filing suggestions: Outlook reports the
 * addresses on an email…", issue 2169). A display name that is no address (a person's name) is ignored. Pure.
 */
export function addressesOfYourConnections(connections: readonly { displayName: string | null; ownAlias: string | null }[]): Set<string> {
  const yours = new Set<string>();
  for (const one of connections) {
    for (const name of [one.displayName, one.ownAlias]) {
      const address = (name ?? '').trim().toLowerCase();
      if (address && conversationAddressSchema.safeParse(address).success) yours.add(address);
    }
  }
  return yours;
}

import { DIGEST_PLACE_QUIET_DAYS, DIGEST_SUGGESTED_AT_ONCE, DIGEST_SUGGESTED_PROPOSED, DIGEST_SUGGESTED_SHOWN } from '@cockpit/shared/digest';
import type { Finding } from './discover.js';

/**
 * Which of the places Claude proposed are shown ("Reading digest: you can add only sites you already know…", issue 2453, decision 4):
 * the first 12, each checked as an address a person typed, 6 at once. **Claude answers from what it knows and Cockpit reads every feed
 * before showing it**, so a place that cannot be read, has had no news in 30 days, is on the list already or is a second way to a feed
 * already shown is left out, and at most 6 are shown, in the order Claude gave them. Nothing here contacts a site: `find` does.
 */

/** One place as Claude proposed it: its name, a feed's address and a site's address (either may be empty, not both), and why it fits. */
export interface Proposal {
  name: string;
  feed: string;
  site: string;
  why: string;
}

/** A place that works, as the page shows it. `address` is its feed's, as `find` found it. */
export interface Checked {
  name: string;
  address: string;
  why: string;
  latestSubject: string | null;
  latestAt: string | null;
}

const DAY = 86_400_000;

/** The addresses to try for one proposal, in order: its feed, then its site. */
const addressesOf = (one: Proposal): string[] => [one.feed, one.site].filter((address) => address.trim() !== '');

/**
 * The proposals that work. `find` is given the addresses to try one after the other within one wait, and answers the feed the first
 * that leads to one is; `listed` are the feed addresses already on the list. A `find` that throws is a place that cannot be read.
 */
export async function checkProposals(
  proposals: readonly Proposal[],
  listed: readonly string[],
  find: (typed: readonly string[]) => Promise<Finding>,
  now: number,
): Promise<Checked[]> {
  const asked = proposals.filter((one) => addressesOf(one).length > 0).slice(0, DIGEST_SUGGESTED_PROPOSED);
  const found: (Finding | null)[] = new Array(asked.length).fill(null);
  let next = 0;
  const lane = async (): Promise<void> => {
    for (;;) {
      const at = next++;
      const one = asked[at];
      if (one === undefined) return;
      try {
        found[at] = await find(addressesOf(one));
      } catch {
        found[at] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(DIGEST_SUGGESTED_AT_ONCE, asked.length) }, lane));

  const onTheList = new Set(listed);
  const shown: Checked[] = [];
  for (const [at, one] of asked.entries()) {
    const finding = found[at];
    if (!finding?.found) continue;
    const { address, name, latest } = finding.place;
    // News in the last 30 days, which a post with no time cannot show.
    if (latest === null || latest.at === null || now - Date.parse(latest.at) >= DIGEST_PLACE_QUIET_DAYS * DAY) continue;
    if (onTheList.has(address) || shown.some((already) => already.address === address)) continue;
    shown.push({ name, address, why: one.why, latestSubject: latest.title, latestAt: latest.at });
    if (shown.length === DIGEST_SUGGESTED_SHOWN) break;
  }
  return shown;
}

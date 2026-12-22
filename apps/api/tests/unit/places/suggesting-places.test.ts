import { describe, expect, it } from 'vitest';
import type { Finding } from '../../../src/places/discover.js';
import { checkProposals, type Proposal } from '../../../src/places/suggest.js';

/**
 * Nothing real: which of the places Claude proposed are shown ("Reading digest: you can add only sites you already know…", issue 2453).
 * A site is a table of answers; nothing is sent anywhere.
 */
const NOW = Date.UTC(2026, 12 - 1, 20, 8, 0, 0);
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const daysAgo = (days: number) => hoursAgo(days * 24);

const proposal = (n: number, extra: Partial<Proposal> = {}): Proposal => ({ name: `Site ${n}`, feed: `https://site${n}.example/feed`, site: `https://site${n}.example/`, why: `reason ${n}`, ...extra });
const works = (address: string, name = 'A site', at: string | null = hoursAgo(5)): Finding => ({
  found: true,
  place: { address, name, latest: { title: `Latest of ${name}`, at } },
});
const nothing: Finding = { found: false, why: 'No news feed was found' };

/** Every site works, its feed at the address that was asked. */
const everySiteWorks = async (typed: readonly string[]): Promise<Finding> => works(typed[0]!, `Name of ${typed[0]}`);

describe('Reading digest', () => {
  describe('Only places that work are proposed', () => {
    it('shows the first 6 of 12 that work, in the order Claude gave them, each as read just now', async () => {
      const twelve = Array.from({ length: 12 }, (_, at) => proposal(at + 1));

      const shown = await checkProposals(twelve, [], everySiteWorks, NOW);

      expect(shown.map((one) => one.address)).toEqual(twelve.slice(0, 6).map((one) => one.feed));
      expect(shown[0]).toEqual({ name: 'Name of https://site1.example/feed', address: 'https://site1.example/feed', why: 'reason 1', latestSubject: 'Latest of Name of https://site1.example/feed', latestAt: hoursAgo(5) });
    });

    it('asks only for the first 12 of what Claude gave', async () => {
      const asked: string[] = [];
      await checkProposals(Array.from({ length: 15 }, (_, at) => proposal(at + 1)), [], async (typed) => {
        asked.push(typed[0]!);
        return nothing;
      }, NOW);

      expect(asked).toHaveLength(12);
    });

    it('leaves out a site that cannot be read, one quiet for 30 days, one with no time on its post, and one with no post, and says nothing of them', async () => {
      const table: Record<string, Finding> = {
        'https://site1.example/feed': nothing,
        'https://site2.example/feed': works('https://site2.example/feed', 'Quiet', daysAgo(30)),
        'https://site3.example/feed': works('https://site3.example/feed', 'Dateless', null),
        'https://site4.example/feed': { found: true, place: { address: 'https://site4.example/feed', name: 'Empty', latest: null } },
        'https://site5.example/feed': works('https://site5.example/feed', 'Fine', daysAgo(29)),
      };

      const shown = await checkProposals([1, 2, 3, 4, 5].map((n) => proposal(n)), [], async (typed) => table[typed[0]!]!, NOW);

      expect(shown.map((one) => one.name)).toEqual(['Fine']);
    });

    it('leaves out a place that is on the list, found by its feed’s address whichever address Claude gave, and shows two proposals that lead to one feed once', async () => {
      const onTheList = ['https://secnotes.example/feed.xml'];
      const leadsTo: Record<string, string> = {
        'https://a.example/feed': 'https://secnotes.example/feed.xml',
        'https://b.example/feed': 'https://dev.example/feed',
        'https://c.example/feed': 'https://dev.example/feed',
        'https://d.example/feed': 'https://other.example/feed',
      };

      const shown = await checkProposals(
        ['a', 'b', 'c', 'd'].map((letter, at) => proposal(at, { feed: `https://${letter}.example/feed` })),
        onTheList,
        async (typed) => works(leadsTo[typed[0]!]!, typed[0]),
        NOW,
      );

      expect(shown.map((one) => one.address)).toEqual(['https://dev.example/feed', 'https://other.example/feed']);
      expect(shown[0]!.why).toBe('reason 1');
    });

    it('tries the site’s address where the feed Claude gave leads nowhere, and only the one it was given where it gave one', async () => {
      const asked: (readonly string[])[] = [];

      await checkProposals(
        [proposal(1), proposal(2, { feed: '' }), proposal(3, { site: '' })],
        [],
        async (typed) => {
          asked.push(typed);
          return nothing;
        },
        NOW,
      );

      expect(asked).toEqual([
        ['https://site1.example/feed', 'https://site1.example/'],
        ['https://site2.example/'],
        ['https://site3.example/feed'],
      ]);
    });

    it('checks 6 at once and not more, and goes on with the next as each ends', async () => {
      let running = 0;
      let most = 0;
      const releases: (() => void)[] = [];
      const checking = checkProposals(
        Array.from({ length: 12 }, (_, at) => proposal(at + 1)),
        [],
        async (typed) => {
          running += 1;
          most = Math.max(most, running);
          await new Promise<void>((resolve) => releases.push(resolve));
          running -= 1;
          return works(typed[0]!);
        },
        NOW,
      );
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(running).toBe(6);
      while (releases.length > 0) {
        releases.shift()!();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      await checking;

      expect(most).toBe(6);
    });

    it('goes on without a site that fails or throws, so one site does not cost the others', async () => {
      const shown = await checkProposals(
        [1, 2, 3].map((n) => proposal(n)),
        [],
        async (typed) => {
          if (typed[0] === 'https://site2.example/feed') throw new Error('the network fell over');
          return works(typed[0]!, typed[0]);
        },
        NOW,
      );

      expect(shown.map((one) => one.address)).toEqual(['https://site1.example/feed', 'https://site3.example/feed']);
    });
  });
});

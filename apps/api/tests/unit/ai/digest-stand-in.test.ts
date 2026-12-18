import { describe, expect, it } from 'vitest';
import { PREPARED_NEWSLETTER_KEYS, newsletterThreads, preparedNewsletter, type StubMessage } from '../../../../../scripts/lib/stub-newsletters.mjs';
import { PICKS_ON_TOPICS, PICKS_OUTSIDE_TOPICS, PICKS_WITHOUT_TOPICS, standInChoice, standInSplit, type StoryToChoose } from '../../../src/ai/digest-stand-in.js';

/**
 * L1: the digest's two Claude calls, answered by hand for the made-up newsletters
 * ("Local development: the made-up mailbox has no newsletters…", issue 2440). The
 * newsletters (scripts/lib/stub-newsletters.mjs) and the answers
 * (src/ai/digest-stand-in-recordings.ts) never read each other, so the first
 * describe runs the real split and choice over the real emails. Whether Claude
 * itself splits and chooses well is no part of this: the answers are written by
 * hand, and the prompts belong to the digest.
 */

const NOW = Date.UTC(2026, 11, 18, 9, 0, 0);
const MAILBOX = 'newsletters@example.com';

/** What a digest would read out of an email: who sent it, what it says, and the addresses in its HTML, numbered by the order they appear in. */
function readNewsletter(message: StubMessage) {
  const header = (name: string) => message.payload.headers.find((one) => one.name === name)?.value ?? '';
  const parts = message.payload.parts ?? [message.payload];
  const html = Buffer.from(parts.find((part) => part.mimeType === 'text/html')?.body.data ?? '', 'base64url').toString('utf8');
  const links = [...new Set([...html.matchAll(/href="([^"]+)"/g)].map((found) => found[1]!.replaceAll('&amp;', '&')))];
  const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
  return { name: header('From').split(' <')[0]!, subject: header('Subject'), unsubscribes: header('List-Unsubscribe') !== '', html, links, text };
}

const standing = newsletterThreads(MAILBOX, NOW)
  .map((thread) => readNewsletter(thread.messages[0]!))
  .filter((one) => one.unsubscribes && one.name !== 'Booking Helper');
const prepared = PREPARED_NEWSLETTER_KEYS.map((key) => readNewsletter(preparedNewsletter(key, { to: MAILBOX, now: NOW, id: `prepared-${key}` }).messages[0]!));
/** Oldest day first, as a first digest would list them: the standing newsletters come newest first. */
const inReadingOrder = [...standing].reverse();

const split = (one: ReturnType<typeof readNewsletter>) => standInSplit(one);
const TOPICS = ['AI agents', 'Claude Code', 'Security'];
const allStories = (letters: typeof standing) => letters.flatMap((one) => split(one).stories.map((story) => ({ ...story, newsletter: one.subject })));

describe('Connector management', () => {
  describe('every made-up newsletter has an answer that fits it', () => {
    it('holds nine standing and some prepared newsletters, each with answers that are not the one-story fallback', () => {
      expect(standing).toHaveLength(9);
      expect(prepared.length).toBeGreaterThanOrEqual(2);
      for (const one of [...standing, ...prepared]) {
        const { stories } = split(one);
        expect(stories.length, one.subject).toBeGreaterThan(1);
        expect(stories.map((story) => story.title), one.subject).not.toContain(one.subject);
      }
    });

    it('numbers each article by the link it is, which is in that email', () => {
      for (const one of [...standing, ...prepared]) {
        for (const story of split(one).stories) {
          if (story.link === null) continue;
          expect(one.links[story.link - 1], story.title).toBeDefined();
          expect(one.html, story.title).toContain(one.links[story.link - 1]!.replaceAll('&', '&amp;'));
        }
      }
    });

    it('holds the cases a digest has to cope with: a story with no article, advertisements, a tracking link, two newsletters on one address', () => {
      const stories = allStories(standing);
      expect(stories.filter((story) => story.link === null)).toHaveLength(1);
      expect(stories.filter((story) => story.advertisement).length).toBeGreaterThanOrEqual(3);
      expect(standing.some((one) => one.links.some((link) => link.startsWith('https://click.')))).toBe(true);
      const shared = standing.filter((one) => one.html.includes('worknet.example')).map((one) => one.name);
      expect(new Set(shared)).toEqual(new Set(['Data Notes', 'Book Corner']));
    });

    it('is told the same story twice in one morning, and again on a later day, and says so', () => {
      const chosen = standInChoice({ topics: TOPICS, stories: allStories(inReadingOrder), earlier: 0 }).stories;
      const stories = allStories(inReadingOrder);
      const titleOf = (number: number) => stories[number - 1]!.title;
      const repeats = chosen.filter((one) => one.sameAs !== null).map((one) => [titleOf(one.sameAs!), titleOf(one.story)].sort());

      // Two newsletters, one morning, differently worded.
      expect(repeats).toContainEqual(['Agent builders get a safer way to run shell commands', 'Open-source toolkit gives AI agents a sandboxed shell']);
      // Printed on the third day and again on the first.
      expect(repeats).toContainEqual(['Hidden text in a pull request fooled a review bot', 'Review bot maker ships a fix for the hidden-text trick'].sort());
      // A prepared one that repeats an earlier day's story.
      const withPrepared = [...stories, ...prepared.flatMap((one) => split(one).stories)];
      const later = standInChoice({ topics: TOPICS, stories: withPrepared, earlier: stories.length }).stories;
      expect(later.some((one) => one.sameAs !== null && one.sameAs <= stories.length)).toBe(true);
    });

    it('splits and chooses over all nine at once, each repeat naming a lower number and none picked', () => {
      const stories = allStories(inReadingOrder);
      const { stories: chosen } = standInChoice({ topics: TOPICS, stories, earlier: 0 });
      expect(chosen.map((one) => one.story)).toEqual(stories.map((_, at) => at + 1));
      for (const one of chosen) if (one.sameAs !== null) expect(one.sameAs).toBeLessThan(one.story);
      expect(chosen.filter((one) => one.sameAs !== null).every((one) => !one.pick)).toBe(true);
      expect(chosen.filter((one) => stories[one.story - 1]!.advertisement).some((one) => one.pick)).toBe(false);
    });

    it('has more on-topic stories and more outside them than a digest picks, so the limits are met', () => {
      const stories = allStories(inReadingOrder);
      const free = standInChoice({ topics: TOPICS, stories, earlier: 0 }).stories.filter((one) => one.sameAs === null && !stories[one.story - 1]!.advertisement);
      expect(free.filter((one) => one.topic !== null).length).toBeGreaterThan(PICKS_ON_TOPICS);
      expect(free.filter((one) => one.topic === null).length).toBeGreaterThan(PICKS_OUTSIDE_TOPICS);
      const picked = standInChoice({ topics: TOPICS, stories, earlier: 0 }).stories.filter((one) => one.pick);
      expect(picked.filter((one) => one.topic !== null)).toHaveLength(PICKS_ON_TOPICS);
      expect(picked.filter((one) => one.topic === null)).toHaveLength(PICKS_OUTSIDE_TOPICS);
    });
  });

  describe('the stand-in splits a newsletter in the agreed format', () => {
    const recorded = { name: 'Lead Sample', subject: 'Lead Sample: your Tuesday brief' };
    const links = ['https://click.leadsample.example/t/Lm83bd?to=rotate-keys', 'https://other.example/', 'https://click.leadsample.example/t/9fK2xQ?to=planning-agents-ask'];

    it('gives the number of each article’s link as the caller numbered it, and none for a story with no article', () => {
      const { stories } = standInSplit({ ...recorded, text: '', links });
      expect(stories.map((story) => story.link)).toEqual([3, null, 1]);
      expect(stories[0]).toEqual(expect.objectContaining({ title: 'Planning agents that ask before they act', advertisement: false }));
    });

    it('fails loudly, naming the link and the newsletter, where a recorded link was not found', () => {
      expect(() => standInSplit({ ...recorded, text: '', links: ['https://other.example/'] })).toThrow(/Lead Sample.*https:\/\/click\.leadsample\.example\/t\/9fK2xQ/);
    });

    it.each([
      { situation: 'with links', links: ['https://a.example/', 'https://b.example/'], link: 1 },
      { situation: 'without links', links: [], link: null },
    ])('makes a newsletter it does not know one story, $situation', ({ links: given, link }) => {
      const text = `${'Hello there. '.repeat(40)}`;
      const { stories } = standInSplit({ name: 'Unknown Letter', subject: 'Issue 5', text, links: given });
      expect(stories).toEqual([{ title: 'Issue 5', summary: text.trim().slice(0, 200).trim(), link, advertisement: false }]);
    });

    it('answers a newsletter it does not know with no text', () => {
      expect(standInSplit({ name: 'Unknown Letter', subject: 'Issue 6', text: '', links: [] }).stories[0]?.summary).toBe('');
    });
  });

  describe('the stand-in chooses stories in the agreed format', () => {
    const story = (title: string): StoryToChoose => ({ title });
    const known = {
      shellA: 'Open-source toolkit gives AI agents a sandboxed shell',
      shellB: 'Agent builders get a safer way to run shell commands',
      leak: 'A leaked key in a notebook, and how it was found',
      ad: 'Sponsored: Quillbase, the notebook for busy teams',
      book: "A novel about a lighthouse keeper's ledger",
    };

    it('answers once for every new story and for no earlier one', () => {
      const { stories } = standInChoice({ topics: TOPICS, stories: [story(known.shellA), story(known.leak), story(known.book)], earlier: 1 });
      expect(stories.map((one) => one.story)).toEqual([2, 3]);
    });

    it.each([
      { situation: 'in one morning', list: [known.shellA, known.shellB], earlier: 0, answer: [{ story: 2, sameAs: 1, pick: false }] },
      { situation: 'across days', list: [known.shellA, known.shellB], earlier: 1, answer: [{ story: 2, sameAs: 1, pick: false }] },
      { situation: 'by an equal title that is not recorded', list: ['Something new', 'Something new'], earlier: 0, answer: [{ story: 2, sameAs: 1, pick: false }] },
    ])('names the earlier story a repeat is, and does not pick it, $situation', ({ list, earlier, answer }) => {
      const { stories } = standInChoice({ topics: TOPICS, stories: list.map(story), earlier });
      expect(stories.filter((one) => one.story === 2)).toEqual([expect.objectContaining(answer[0])]);
    });

    it('names the lowest-numbered story of those it repeats', () => {
      const { stories } = standInChoice({ topics: TOPICS, stories: [story(known.shellA), story(known.shellB), story(known.shellB)], earlier: 0 });
      expect(stories.map((one) => one.sameAs)).toEqual([null, 1, 1]);
    });

    it('answers a topic in the person’s own spelling, or none for a story outside their topics', () => {
      const { stories } = standInChoice({ topics: ['security'], stories: [story(known.leak), story(known.book), story('Never heard of')], earlier: 0 });
      expect(stories.map((one) => one.topic)).toEqual(['security', null, null]);
    });

    it('does not pick an advertisement, which is outside every topic', () => {
      const { stories } = standInChoice({ topics: TOPICS, stories: [story(known.ad)], earlier: 0 });
      expect(stories[0]).toEqual({ story: 1, sameAs: null, topic: null, pick: false });
    });

    it('picks at most 2 from outside the topics, the first two in list order', () => {
      const { stories: chosen } = standInChoice({ topics: TOPICS, stories: [known.book, 'Never heard of', 'Another unknown', known.leak].map(story), earlier: 0 });
      expect(chosen.filter((one) => one.pick).map((one) => one.story)).toEqual([1, 2, 4]);
    });

    it('picks at most 10, all without a topic, where the person has no topics', () => {
      const stories = Array.from({ length: PICKS_WITHOUT_TOPICS + 3 }, (_, n) => ({ title: `Plain story ${n}` }));
      const { stories: chosen } = standInChoice({ topics: [], stories, earlier: 0 });
      expect(chosen.every((one) => one.topic === null)).toBe(true);
      expect(chosen.filter((one) => one.pick).map((one) => one.story)).toEqual(Array.from({ length: PICKS_WITHOUT_TOPICS }, (_, n) => n + 1));
    });

    it('picks 10 stories of the made-up newsletters where the person has no topics, leaving out repeats and advertisements', () => {
      const stories = allStories(inReadingOrder);
      const { stories: chosen } = standInChoice({ topics: [], stories, earlier: 0 });
      expect(chosen.filter((one) => one.pick)).toHaveLength(PICKS_WITHOUT_TOPICS);
      expect(chosen.filter((one) => one.pick).every((one) => one.sameAs === null && !stories[one.story - 1]!.advertisement)).toBe(true);
    });

    it('gives an answer for no stories at all, and for no topics', () => {
      expect(standInChoice({ topics: TOPICS, stories: [], earlier: 0 })).toEqual({ stories: [] });
      expect(standInChoice({ topics: [], stories: [], earlier: 0 })).toEqual({ stories: [] });
    });
  });
});

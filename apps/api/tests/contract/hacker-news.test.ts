import { describe, expect, it } from 'vitest';
import { HACKER_NEWS_SEARCH } from '../../src/places/hacker-news.js';

/**
 * The contract tier for Hacker News's search service ("Reading digest: it reads only newsletters: add sites by pasting their address…",
 * issue 2452): asked live, free and keyless, for stories with 60 votes or more, it answers with the fields the read uses. A failure is the
 * service having changed its answer, and the read in `src/places/hacker-news.ts` comes first.
 */

describe('Reading digest', () => {
  describe('Hacker News still answers a search for stories with the fields the read uses', () => {
    it('gives each story an id, a title, votes and a time, and a link or none', async () => {
      const since = Math.floor((Date.now() - 7 * 86_400_000) / 1000); // clock-ok: a live call asks for the last week by the real clock
      const url = new URL(HACKER_NEWS_SEARCH);
      url.searchParams.set('tags', 'story');
      url.searchParams.set('numericFilters', `points>=60,created_at_i>${since}`);
      url.searchParams.set('hitsPerPage', '20');

      const response = await fetch(url, { redirect: 'manual', headers: { accept: 'application/json' } });
      const body = (await response.json()) as { hits: Record<string, unknown>[] };

      expect(response.status).toBe(200);
      expect(body.hits.length).toBeGreaterThan(0);
      for (const hit of body.hits) {
        expect(typeof hit.objectID).toBe('string');
        expect(typeof hit.title).toBe('string');
        expect(typeof hit.points).toBe('number');
        expect(typeof hit.created_at_i).toBe('number');
        expect(['string', 'object', 'undefined']).toContain(typeof hit.url); // absent on an Ask HN story, null on some
      }
    });
  });
});

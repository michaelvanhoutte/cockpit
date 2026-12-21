import { describe, expect, it } from 'vitest';
import { postsOfAPlace, postsOfHackerNews } from '../../../src/places/share.js';
import type { Post } from '../../../src/places/feed.js';

/** Nothing real: which posts a place puts forward each morning ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452). */
const NOW = new Date('2026-12-20T08:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const post = (id: string, over: Partial<Post> = {}): Post => ({ id, title: `Post ${id}`, link: null, description: '', at: hoursAgo(1), ...over });
const nothingKnown = { now: NOW, known: new Set<string>(), newestStoredAt: null };
const ids = (posts: readonly { id: string }[]) => posts.map((one) => one.id);

describe('Reading digest', () => {
  describe('A place puts forward its newest new posts', () => {
    it('puts forward the posts of the last 7 days, newest first', () => {
      const posts = [post('old', { at: hoursAgo(24 * 8) }), post('a', { at: hoursAgo(30) }), post('b', { at: hoursAgo(2) })];

      expect(ids(postsOfAPlace(posts, nothingKnown))).toEqual(['b', 'a']);
    });

    it('puts forward at most the 20 newest', () => {
      const posts = Array.from({ length: 35 }, (_, at) => post(`p${String(at).padStart(2, '0')}`, { at: hoursAgo(at + 1) }));

      const put = postsOfAPlace(posts, nothingKnown);

      expect(put).toHaveLength(20);
      expect(put[0]?.id).toBe('p00');
      expect(put[19]?.id).toBe('p19');
    });

    it('leaves out a post it stored before', () => {
      expect(ids(postsOfAPlace([post('a'), post('b')], { ...nothingKnown, known: new Set(['a']) }))).toEqual(['b']);
    });

    it('leaves out what is older than the newest it stored, so a post left out the first day is not found the next', () => {
      const posts = [post('left-out', { at: hoursAgo(50) }), post('fresh', { at: hoursAgo(1) })];

      expect(ids(postsOfAPlace(posts, { ...nothingKnown, newestStoredAt: hoursAgo(20) }))).toEqual(['fresh']);
    });

    it('keeps the order a feed lists its posts in where none has a time', () => {
      const posts = ['z', 'm', 'a'].map((id) => post(id, { at: null }));

      expect(ids(postsOfAPlace(posts, nothingKnown))).toEqual(['z', 'm', 'a']);
    });

    it('counts a post with no time, or one dated in the future, as new now', () => {
      const put = postsOfAPlace([post('none', { at: null }), post('future', { at: '2027-01-01T00:00:00.000Z' })], nothingKnown);

      expect(put.map((one) => one.at)).toEqual([NOW.toISOString(), NOW.toISOString()]);
    });
  });

  describe('Hacker News puts forward the stories with the most votes', () => {
    it('puts forward stories of 60 votes or more, most votes first', () => {
      const posts = [post('few', { votes: 59 }), post('mid', { votes: 100 }), post('top', { votes: 1700 }), post('exact', { votes: 60 })];

      expect(ids(postsOfHackerNews(posts, nothingKnown))).toEqual(['top', 'mid', 'exact']);
    });

    it('looks 7 days back the first time and 3 days after', () => {
      const posts = [post('five-days', { votes: 200, at: hoursAgo(24 * 5) }), post('one-day', { votes: 100, at: hoursAgo(24) })];

      expect(ids(postsOfHackerNews(posts, nothingKnown))).toEqual(['five-days', 'one-day']);
      expect(ids(postsOfHackerNews(posts, { ...nothingKnown, newestStoredAt: hoursAgo(30) }))).toEqual(['one-day']);
    });

    it('puts forward at most 60, and none it stored before', () => {
      const posts = Array.from({ length: 80 }, (_, at) => post(`s${at}`, { votes: 1000 - at }));

      const put = postsOfHackerNews(posts, { ...nothingKnown, known: new Set(['s0']) });

      expect(put).toHaveLength(60);
      expect(put[0]?.id).toBe('s1');
    });
  });
});

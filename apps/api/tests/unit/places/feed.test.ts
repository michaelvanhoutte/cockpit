import { describe, expect, it } from 'vitest';
import { feedsNamedBy, newestOf, parseFeed } from '../../../src/places/feed.js';

/** Nothing real: a feed's posts as far as they can be read ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452). */
const rss = (items: string, head = '<title>Secnotes</title>') => `<?xml version="1.0"?><rss version="2.0"><channel>${head}${items}</channel></rss>`;
const item = (inner: string) => `<item>${inner}</item>`;

describe('Reading digest', () => {
  describe('A feed’s posts are read as far as they can be', () => {
    it('reads an RSS post’s title, link, description, time and own id', () => {
      const feed = parseFeed(
        rss(item('<title>Hidden text</title><link>https://secnotes.example/hidden</link><guid>post-1</guid><description>A trick.</description><pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate>')),
      );

      expect(feed).toEqual({
        title: 'Secnotes',
        posts: [{ id: 'post-1', title: 'Hidden text', link: 'https://secnotes.example/hidden', description: 'A trick.', at: '2026-12-14T09:00:00.000Z' }],
      });
    });

    it('reads an Atom post, its alternate link first', () => {
      const feed = parseFeed(
        `<feed xmlns="http://www.w3.org/2005/Atom"><title>Dev</title><entry><title>Plan first</title><link rel="replies" href="https://dev.example/comments"/><link rel="alternate" href="https://dev.example/plan"/><id>tag:dev,1</id><summary>Short.</summary><updated>2026-12-15T10:30:00Z</updated></entry></feed>`,
      );

      expect(feed?.posts).toEqual([{ id: 'tag:dev,1', title: 'Plan first', link: 'https://dev.example/plan', description: 'Short.', at: '2026-12-15T10:30:00.000Z' }]);
    });

    it('uses the link as the id where a post has none, and the title where it has neither', () => {
      const feed = parseFeed(rss(item('<title>One</title><link>https://a.example/1</link>') + item('<title>Two</title>')));

      expect(feed?.posts.map((one) => one.id)).toEqual(['https://a.example/1', 'title:Two']);
    });

    it('keeps a post with no time, link or description, each as missing', () => {
      const feed = parseFeed(rss(item('<title>Bare</title><guid>g</guid>')));

      expect(feed?.posts).toEqual([{ id: 'g', title: 'Bare', link: null, description: '', at: null }]);
    });

    it('leaves a post with no title out', () => {
      expect(parseFeed(rss(item('<link>https://a.example/1</link><guid>g</guid>')))?.posts).toEqual([]);
    });

    it.each([
      { situation: 'a script', link: 'javascript:alert(1)' },
      { situation: 'a file', link: 'file:///etc/passwd' },
      { situation: 'an email address', link: 'mailto:a@example.com' },
    ])('takes no link that is $situation', ({ link }) => {
      expect(parseFeed(rss(item(`<title>T</title><link>${link}</link><guid>g</guid>`)))?.posts[0]?.link).toBeNull();
    });

    it('reads the posts that arrived whole of a feed cut off at its size', () => {
      const whole = item('<title>First</title><guid>1</guid>') + item('<title>Second</title><guid>2</guid>');
      const cut = `<?xml version="1.0"?><rss><channel><title>Big</title>${whole}<item><title>Third</title><guid>3</gu`;

      expect(parseFeed(cut)?.posts.map((one) => one.title)).toEqual(['First', 'Second']);
    });

    it('reads a feed with no posts as one with none', () => {
      expect(parseFeed(rss(''))).toEqual({ title: 'Secnotes', posts: [] });
    });

    it.each([
      { situation: 'a page of HTML', text: '<html><body><p>Hello' },
      { situation: 'words', text: 'not xml at all' },
      { situation: 'broken markup', text: '<<<>>> &&& <item>' },
      { situation: 'an empty answer', text: '' },
    ])('takes $situation for no feed', ({ text }) => {
      expect(parseFeed(text)).toBeNull();
    });

    it('does not follow a definition from outside, nor expand its entity', () => {
      const text = `<?xml version="1.0"?><!DOCTYPE rss [<!ENTITY secret SYSTEM "http://169.254.169.254/latest/meta-data">]><rss><channel><title>T</title><item><title>&secret; leaked?</title><guid>g</guid></item></channel></rss>`;

      const feed = parseFeed(text);

      expect(feed?.posts[0]?.title).toBe('&secret; leaked?');
      expect(JSON.stringify(feed)).not.toContain('169.254');
    });

    it('turns formatting in a title or description into plain text', () => {
      const feed = parseFeed(
        rss(
          item(
            '<title><![CDATA[A <b>bold</b> &amp; plain title]]></title><guid>g</guid><description>&lt;p&gt;Some &lt;a href=&quot;https://x.example&quot;&gt;linked&lt;/a&gt; words&lt;/p&gt;</description>',
          ),
        ),
      );

      expect(feed?.posts[0]).toMatchObject({ title: 'A bold & plain title', description: 'Some linked words' });
    });

    it('decodes an entity once, and keeps text that only looks like a tag when it is escaped', () => {
      const feed = parseFeed(rss(item('<title>Q&amp;amp;A</title><guid>g</guid><description>if (a &amp;&amp; b)</description>') + item('<title>Why a &lt; b and c &gt; d</title><guid>h</guid>')));

      expect(feed?.posts.map((one) => one.title)).toEqual(['Q&amp;A', 'Why a < b and c > d']);
      expect(feed?.posts[0]?.description).toBe('if (a && b)');
    });

    it('decodes what escaped markup held, and drops the markup', () => {
      const feed = parseFeed(rss(item('<title>t</title><guid>g</guid><description>&lt;p&gt;It&amp;#8217;s Tom &amp;amp; Jerry&lt;/p&gt;</description>')));

      expect(feed?.posts[0]?.description).toBe('It’s Tom & Jerry');
    });

    it('keeps the posts of a feed that holds a comment or an instruction nothing closes', () => {
      const feed = parseFeed(rss(item('<title>Code</title><guid>g</guid><description><![CDATA[<pre><?php echo 1;</pre> <!-- a note]]></description>') + item('<title>After</title><guid>h</guid>')));

      expect(feed?.posts.map((one) => one.title)).toEqual(['Code', 'After']);
    });

    it('ignores a time in a year no store can hold', () => {
      const feed = parseFeed(rss(item('<title>Far</title><guid>g</guid><pubDate>Sat, 01 Jan 12345 00:00:00 GMT</pubDate>')));

      expect(feed?.posts[0]?.at).toBeNull();
    });

    it.each([
      { situation: 'items never closed', body: '<item>'.repeat(100_000) },
      { situation: 'tags never ended', body: '<title <link <guid '.repeat(40_000) },
      { situation: 'comments and definitions never ended', body: '<!--<!DOCTYPE x [<?'.repeat(40_000) },
      { situation: 'cdata never ended', body: '<item><title><![CDATA['.repeat(30_000) },
      { situation: 'less-than signs in a description', body: `<item><title>t</title><description>${'<'.repeat(400_000)}</description></item>` },
    ])('reads a feed of $situation in well under a second', ({ body }) => {
      const started = performance.now();

      parseFeed(`<rss><channel><title>T</title>${body}</channel></rss>`);
      feedsNamedBy(body);

      expect(performance.now() - started).toBeLessThan(1_000);
    });

    it('names the feeds a page lists in the order it lists them, and no other link', () => {
      const html = `<html><head>
        <link rel="stylesheet" href="/s.css">
        <link rel="alternate" type="application/atom+xml" href="/atom.xml">
        <link rel="alternate" type="application/rss+xml" href="https://feeds.example.org/rss">
        <link rel="alternate" hreflang="nl" href="/nl">
      </head></html>`;

      expect(feedsNamedBy(html)).toEqual(['/atom.xml', 'https://feeds.example.org/rss']);
    });

    it('names a feed written with bare values, ignores `data-` look-alikes and a link in a comment', () => {
      const html = `<head><!-- <link rel="alternate" type="application/rss+xml" href="/commented"> --><link data-href="/lazy" rel=alternate type=application/rss+xml href=/index.xml></head>`;

      expect(feedsNamedBy(html)).toEqual(['/index.xml']);
    });

    it('drops a link too long to keep', () => {
      const feed = parseFeed(rss(item(`<title>Long</title><link>https://a.example/${'x'.repeat(3_000)}</link>`)));

      expect(feed?.posts[0]).toMatchObject({ link: null, id: expect.stringMatching(/^title:Long/) });
    });

    it('takes the newest by time, else the first listed', () => {
      const feed = parseFeed(rss(item('<title>Old</title><guid>1</guid><pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate>') + item('<title>New</title><guid>2</guid><pubDate>Tue, 15 Dec 2026 09:00:00 GMT</pubDate>')))!;
      const timeless = parseFeed(rss(item('<title>A</title><guid>1</guid>') + item('<title>B</title><guid>2</guid>')))!;

      expect(newestOf(feed.posts)?.title).toBe('New');
      expect(newestOf(timeless.posts)?.title).toBe('A');
      expect(newestOf([])).toBeNull();
    });
  });
});

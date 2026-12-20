import { describe, expect, it } from 'vitest';
import { NEWSLETTER_LINKS_LIMIT, NEWSLETTER_TEXT_LIMIT, newsletterWords } from '../../../src/domain/newsletter-text.js';

/**
 * L1: what a newsletter's words and numbered links come to, from what a connector gave ("Reading digest: nothing reads the
 * newsletters you added…", issue 2446). Nothing here knows which connector the email came from.
 */
describe('Reading digest', () => {
  describe('A newsletter’s text keeps its words and numbers its links', () => {
    it('keeps the words of nested tables and drops hidden preview text, styles, scripts and images', () => {
      const html = `
        <html><head><style>.a { color: red }</style><title>Ignored title</title></head><body>
        <div style="display:none">Hidden preview text &zwnj;&nbsp;&zwnj;</div>
        <div hidden>Also hidden</div>
        <span style="font-size:0px">Tiny</span>
        <table><tr><td><table><tr><td><h1>Agents <b>in</b> practice</h1></td></tr>
        <tr><td><p>Teams ship <a href="https://example.com/a">a loop</a> that works.</p><img src="https://example.com/p.png" alt="Banner"></td></tr></table></td></tr></table>
        <script>alert('x')</script></body></html>`;

      const words = newsletterWords({ html, text: null });

      expect(words.text).toBe('Agents in practice\n\nTeams ship a loop [1] that works.');
      expect(words.links).toEqual(['https://example.com/a']);
    });

    it('reads plain text, numbering each address where it stands', () => {
      const words = newsletterWords({ html: null, text: 'Read https://example.com/one today.\nThen <https://example.com/two>, or again https://example.com/one.' });

      expect(words.text).toBe('Read [1] today.\nThen [2], or again [1].');
      expect(words.links).toEqual(['https://example.com/one', 'https://example.com/two']);
    });

    it('falls back to the text where the HTML holds no words', () => {
      expect(newsletterWords({ html: '<div style="display:none">x</div>', text: 'Plain words' }).text).toBe('Plain words');
    });

    it('answers no words and no links for an email holding nothing to read', () => {
      expect(newsletterWords({ html: null, text: null })).toEqual({ text: '', links: [] });
      expect(newsletterWords({ html: '  ', text: '  ' })).toEqual({ text: '', links: [] });
      expect(newsletterWords({ html: '<img src="https://example.com/p.png">', text: null })).toEqual({ text: '', links: [] });
    });

    it('numbers links in the order they stand, one number for one address', () => {
      const html = '<p><a href="https://b.example/x">B</a> then <a href="https://a.example/y">A</a> then <a href="https://b.example/x">B again</a></p>';

      const words = newsletterWords({ html, text: null });

      expect(words.text).toBe('B [1] then A [2] then B again [1]');
      expect(words.links).toEqual(['https://b.example/x', 'https://a.example/y']);
    });

    it('leaves out links that are not http or https, keeping the words they carried', () => {
      const html = `<p><a href="mailto:a@b.example">Mail us</a> <a href="javascript:alert(1)">Click</a> <a href="tel:+32123">Call</a>
        <a href="ftp://example.com/f">Files</a> <a href="/relative">Relative</a> <a href="HTTPS://Example.com/ok">Fine</a></p>`;

      const words = newsletterWords({ html, text: null });

      expect(words.links).toEqual(['HTTPS://Example.com/ok']);
      expect(words.text).toBe('Mail us Click Call Files Relative Fine [1]');
    });

    it('decodes entities', () => {
      expect(newsletterWords({ html: '<p>Tom &amp; Jerry &#8212; &lt;3 &#x41;</p>', text: null }).text).toBe('Tom & Jerry — <3 A');
    });

    it('numbers at most 200 links and leaves the rest as words', () => {
      const html = `<p>${Array.from({ length: 250 }, (_, at) => `<a href="https://example.com/${at}">w${at}</a>`).join(' ')}</p>`;

      const words = newsletterWords({ html, text: null });

      expect(words.links).toHaveLength(NEWSLETTER_LINKS_LIMIT);
      expect(words.text).toContain('w249');
      expect(words.text).not.toContain('[201]');
    });

    it('cuts the text at 60,000 characters and keeps no number whose words were cut away', () => {
      const html = `<p>${'word '.repeat(20_000)}<a href="https://example.com/late">late</a></p>`;

      const words = newsletterWords({ html, text: null });

      expect(words.text.length).toBeLessThanOrEqual(NEWSLETTER_TEXT_LIMIT);
      expect(words.links).toEqual([]);
      expect(words.text).not.toMatch(/\[\d*$/);
    });

    it('keeps a word like hidden in a title or a class, and drops only what is hidden', () => {
      const html = '<p><a href="https://example.com/a" title="The hidden costs of AI">Read the story</a> <span class="card hidden-sm">kept</span> <i hidden>gone</i></p>';

      const words = newsletterWords({ html, text: null });

      expect(words.text).toBe('Read the story [1] kept');
      expect(words.links).toEqual(['https://example.com/a']);
    });

    it('decodes the entities of French, Dutch and German mail, and keeps the joiners that words are spelled with', () => {
      const words = newsletterWords({ html: '<p>caf&eacute; &euro;5 &Aacute;lvaro &ouml;l&nbsp;&amp; &toString; \u0645\u06cc&zwnj;\u062e\u0648\u0627\u0647\u0645 &zwnj;&#8204;</p>', text: null });

      expect(words.text).toBe('café €5 Álvaro öl & &toString; \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645');
    });
  });

  describe('A newsletter written to be slow to read is read in one pass', () => {
    // At this size a pattern that scans on from each unclosed tag takes tens of seconds, past the test's time limit.
    const SIZE = 400_000;
    const crafted = (piece: string) => newsletterWords({ html: piece.repeat(Math.ceil(SIZE / piece.length)), text: null });

    it.each([
      ['unclosed tags', '<a '],
      ['unclosed quotes', '<a "'],
      ['unclosed comments', '<!--'],
      ['unclosed declarations', '<![CDATA['],
      ['unclosed instructions', '<?x '],
    ])('reads %s as the words they are, up to the limit', (_what, piece) => {
      const words = crafted(piece);

      expect(words.text.length).toBeGreaterThan(NEWSLETTER_TEXT_LIMIT - 10);
      expect(words.text.length).toBeLessThanOrEqual(NEWSLETTER_TEXT_LIMIT);
      expect(words.links).toEqual([]);
    });

    it('reads many unclosed paragraphs and cells, and closing tags with nothing to close', () => {
      expect(newsletterWords({ html: '<div hidden>' + '<p>x<td>y'.repeat(SIZE / 9), text: null })).toEqual({ text: '', links: [] });
      expect(newsletterWords({ html: '</b></p>'.repeat(SIZE / 8) + 'words', text: null }).text).toBe('words');
      // Thousands of anchors never closed nest past any real email: the reading stops there, with what it has.
      expect(newsletterWords({ html: 'start <a href="https://example.com/a">'.repeat(SIZE / 37) + 'end', text: null }).text.startsWith('start')).toBe(true);
    });

    it('keeps a style and an attribute name inside another attribute’s value from hiding anything, and reads a long style once', () => {
      const html = '<a href="https://example.com/a" title="set style=display:none and aria-hidden=true">Read it</a> <p style="color:red;display:none;">gone</p>';

      expect(newsletterWords({ html, text: null })).toEqual({ text: 'Read it [1]', links: ['https://example.com/a'] });
    });

    it('finds the trailing punctuation of an address in plain text without trying every start', () => {
      const words = newsletterWords({ html: null, text: `see https://a.example/${'.'.repeat(SIZE)}x and https://b.example/?q=1.` });

      expect(words.links).toHaveLength(2);
      expect(words.links[1]).toBe('https://b.example/?q=1');
    });

    it('reads a style written at length without scanning it again and again', () => {
      const words = newsletterWords({ html: `<div style="${'height:0;'.repeat(SIZE / 9)}">kept</div>`, text: null });

      expect(words.text).toBe('kept');
    });
  });
});

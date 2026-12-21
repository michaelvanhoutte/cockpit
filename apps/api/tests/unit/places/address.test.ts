import { describe, expect, it } from 'vitest';
import { judgeNamed, judgeTyped, NOT_AN_ADDRESS, NOT_READ, ownHostsOf } from '../../../src/places/address.js';

/** Nothing real: which addresses Cockpit contacts for a place ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452, decision 7). */
const own = ownHostsOf(['https://cockpit.example.test']);

describe('Reading digest', () => {
  describe('Cockpit contacts only public addresses', () => {
    it.each([
      { situation: 'a name without https', typed: 'example.com', becomes: 'https://example.com/' },
      { situation: 'spaces around it', typed: '  https://example.com/feed  ', becomes: 'https://example.com/feed' },
      { situation: 'http on its usual port', typed: 'http://example.com/news', becomes: 'http://example.com/news' },
      { situation: 'the usual port written out', typed: 'https://example.com:443/feed', becomes: 'https://example.com/feed' },
      { situation: 'a part after # dropped', typed: 'https://example.com/feed#top', becomes: 'https://example.com/feed' },
    ])('takes $situation', ({ typed, becomes }) => {
      const judged = judgeTyped(typed, own);

      expect(judged.ok && judged.url.href).toBe(becomes);
    });

    it.each([
      { situation: 'nothing', typed: '', why: NOT_AN_ADDRESS },
      { situation: 'words with a space in them', typed: 'my favourite site', why: NOT_AN_ADDRESS },
      { situation: 'a single word', typed: 'hello', why: NOT_AN_ADDRESS },
      { situation: 'a script', typed: 'javascript:alert(1)', why: NOT_AN_ADDRESS },
      { situation: 'a file', typed: 'file:///etc/passwd', why: NOT_AN_ADDRESS },
      { situation: 'an email address', typed: 'mailto:a@example.com', why: NOT_AN_ADDRESS },
      { situation: 'a bare IP address', typed: 'https://93.184.216.34/feed', why: NOT_READ },
      { situation: 'the Worker’s workers.dev name', typed: 'https://cockpit.some-account.workers.dev/feed', why: NOT_READ },
      { situation: 'a bare IP address without a scheme', typed: '10.0.0.1', why: NOT_READ },
      { situation: 'an IP address written as one number', typed: 'http://2130706433/', why: NOT_READ },
      { situation: 'an IPv6 address', typed: 'http://[::1]/', why: NOT_READ },
      { situation: 'localhost', typed: 'localhost', why: NOT_READ },
      { situation: 'a name under localhost', typed: 'https://app.localhost/feed', why: NOT_READ },
      { situation: 'Cockpit’s own address', typed: 'https://cockpit.example.test/v1/anything', why: NOT_READ },
      { situation: 'Cockpit’s own address in capitals', typed: 'COCKPIT.example.test', why: NOT_READ },
      { situation: 'another port', typed: 'https://example.com:8443/feed', why: NOT_READ },
      { situation: 'a port written without a scheme', typed: 'example.com:8080', why: NOT_READ },
      { situation: 'the other scheme’s usual port', typed: 'https://example.com:80/feed', why: NOT_READ },
      { situation: 'an address holding a password', typed: 'https://reader:secret@example.com/feed', why: NOT_READ },
      { situation: 'an address holding a name alone', typed: 'https://reader@example.com/feed', why: NOT_READ },
    ])('refuses $situation', ({ typed, why }) => {
      expect(judgeTyped(typed, own)).toEqual({ ok: false, why });
    });

    it.each([
      { situation: 'a relative address', named: '/feed.xml', becomes: 'https://example.com/feed.xml' },
      { situation: 'one on another site', named: 'https://feeds.example.org/all', becomes: 'https://feeds.example.org/all' },
    ])('follows $situation named by a page or a redirect', ({ named, becomes }) => {
      const judged = judgeNamed(named, new URL('https://example.com/blog/'), own);

      expect(judged.ok && judged.url.href).toBe(becomes);
    });

    it.each([
      { situation: 'a bare IP address', named: 'http://169.254.169.254/latest/meta-data' },
      { situation: 'localhost', named: 'http://localhost/admin' },
      { situation: 'Cockpit itself', named: 'https://cockpit.example.test/v1/me' },
      { situation: 'another port', named: 'https://example.com:9000/feed' },
      { situation: 'an address holding a password', named: 'https://u:p@example.com/feed' },
      { situation: 'a file', named: 'file:///etc/passwd' },
    ])('refuses to be sent on to $situation', ({ named }) => {
      expect(judgeNamed(named, new URL('https://example.com/'), own).ok).toBe(false);
    });
  });
});

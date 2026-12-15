import { describe, expect, it } from 'vitest';
import boot from '../../src/visitCount.js?raw';

type Added = { tag: string; src?: string; defer?: boolean; type?: string; attributes: Record<string, string>; parent: string };

/** A window with only what the script reads: the address's host, the load event, and a document that records what is added to it. */
function pageOpenedAt(hostname: string) {
  const added: Added[] = [];
  let onLoad: (() => void) | undefined;
  const parent = (name: string) => ({ appendChild: (element: Added) => added.push({ ...element, parent: name }) });
  const fakeWindow = {
    location: { hostname },
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'load') onLoad = listener;
    },
    document: {
      head: parent('head'),
      body: parent('body'),
      createElement: (tag: string): Added => {
        const element: Added = { tag, attributes: {}, parent: '' };
        return Object.assign(element, { setAttribute: (name: string, value: string) => (element.attributes[name] = value) });
      },
    },
  };
  new Function('window', boot)(fakeWindow);
  return { added, finishLoading: () => onLoad?.() };
}

describe('User management', () => {
  describe('a visit is counted on production’s address and nowhere else', () => {
    it('adds Cloudflare’s script once, with Cockpit’s token, on cockpit.conselit.be', () => {
      const page = pageOpenedAt('cockpit.conselit.be');
      page.finishLoading();

      expect(page.added).toHaveLength(1);
      expect(page.added[0]).toMatchObject({
        tag: 'script',
        src: 'https://static.cloudflareinsights.com/beacon.min.js',
        attributes: { 'data-cf-beacon': '{"token": "f47757a2f1b14ed184e75f2c45ee3f2c"}' },
      });
    });

    it.each([
      { situation: 'staging', hostname: 'cockpit-staging.vanhoutte-michael.workers.dev' },
      { situation: 'a local address', hostname: 'localhost' },
      { situation: 'a local address by number', hostname: '127.0.0.1' },
      { situation: 'the maker’s own website', hostname: 'www.conselit.be' },
      { situation: 'an address that only starts with production’s', hostname: 'cockpit.conselit.be.example.com' },
      { situation: 'an address that only ends with production’s', hostname: 'notcockpit.conselit.be' },
    ])('adds nothing on $situation', ({ hostname }) => {
      const page = pageOpenedAt(hostname);
      page.finishLoading();

      expect(page.added).toEqual([]);
    });
  });

  describe('counting never delays Cockpit or confuses its check for a new version', () => {
    it('adds nothing while the page is still loading, and the script once it has finished', () => {
      const page = pageOpenedAt('cockpit.conselit.be');
      expect(page.added).toEqual([]);

      page.finishLoading();
      expect(page.added).toHaveLength(1);
    });

    it('adds a plain script, so the app’s own module script stays the first one', () => {
      const page = pageOpenedAt('cockpit.conselit.be');
      page.finishLoading();

      expect(page.added[0]?.type).not.toBe('module');
      expect(page.added[0]?.attributes['type']).toBeUndefined();
    });
  });
});

/**
 * What Cockpit may contact for the reading digest's places ("Reading digest: it reads only newsletters: add sites by pasting their
 * address…", issue 2452, decision 7). Pure: an address somebody typed, or one a site sent Cockpit on to, is judged here before anything is
 * asked of it.
 *
 * **Allowed**: `https` or `http` on the usual port, by name. **Never**: a bare IP address, `localhost`, Cockpit's own address (the configured one and any `workers.dev` name), any
 * other port, or an address holding a password. The same rules judge the address a redirect names.
 */

/** Why an address is not one to contact, as a person is told. One sentence for every refusal, so it does not say which rule held. */
export const NOT_AN_ADDRESS = 'That is not a web address. Paste a site’s address, such as example.com.';
export const NOT_READ = 'Cockpit does not read that address. Use a public site’s own name, on the usual port.';

export type Judged = { ok: true; url: URL } | { ok: false; why: string };

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The hosts of Cockpit itself, so a place can never be Cockpit's own address. `own` is what the deployment says it is served at. */
export function ownHostsOf(origins: readonly (string | undefined)[]): string[] {
  const hosts: string[] = [];
  for (const origin of origins) {
    if (!origin) continue;
    try {
      hosts.push(new URL(origin).hostname.toLowerCase());
    } catch {
      // A value that is no address names no host.
    }
  }
  return hosts;
}

/**
 * Whether an already-parsed address may be contacted. **This reads the address as written**: a public name that resolves to a private
 * address passes, and only a Worker that cannot reach a private network stops it, which Cloudflare's does.
 */
export function mayContact(url: URL, own: readonly string[]): boolean {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username !== '' || url.password !== '') return false;
  // `port` is empty for the scheme's own port, which the URL parser also drops where it is written out.
  if (url.port !== '') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === '' || host.startsWith('[') || host.includes(':')) return false;
  if (IPV4.test(host) || /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (!host.includes('.')) return false;
  if (own.includes(host)) return false;
  // The Worker also answers on its `workers.dev` name, whatever the deployment says it is served at.
  if (host === 'workers.dev' || host.endsWith('.workers.dev')) return false;
  return true;
}

/** What somebody typed, as an address to contact: spaces around it dropped, `https://` supplied where it is missing. */
export function judgeTyped(typed: string, own: readonly string[]): Judged {
  const trimmed = typed.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return { ok: false, why: NOT_AN_ADDRESS };
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  // `javascript:`, `mailto:` and the like are no address; `example.com:8080` has no `//` and is a host and a port.
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:(?!\d+(\/|$))/i.test(trimmed)) return { ok: false, why: NOT_AN_ADDRESS };
  let url: URL;
  try {
    url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, why: NOT_AN_ADDRESS };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, why: NOT_AN_ADDRESS };
  if (!mayContact(url, own)) {
    // A word with no dot in it is a mistake in typing, except `localhost`, which is a name Cockpit refuses.
    const host = url.hostname.toLowerCase();
    return { ok: false, why: host.includes('.') || host === 'localhost' || host.startsWith('[') ? NOT_READ : NOT_AN_ADDRESS };
  }
  url.hash = '';
  return { ok: true, url };
}

/** An address a redirect or a page names, against the one it came from: contacted only where it may be. */
export function judgeNamed(named: string, base: URL, own: readonly string[]): Judged {
  let url: URL;
  try {
    url = new URL(named, base);
  } catch {
    return { ok: false, why: NOT_AN_ADDRESS };
  }
  if (!mayContact(url, own)) return { ok: false, why: NOT_READ };
  url.hash = '';
  return { ok: true, url };
}

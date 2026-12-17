//
// The GitHub App's token for the nightly dependency fixes ("Find the package that
// breaks CI, leave it out and list it", issue 2421). An installation access
// token "will expire after 1 hour" (GitHub's page "Generating an installation
// access token for a GitHub App") and a night of 8 rounds of CI is longer, so
// the job asks for a new one as it goes. That takes the App's key, so the key
// stays in this process: it goes to no child process (`withoutSecrets`), no log
// and no issue. The JWT that asks is signed with RS256, its `iat` 60 seconds in
// the past and its `exp` under 10 minutes ahead (GitHub's page "Generating a
// JSON Web Token (JWT) for a GitHub App"). The token is asked for with the
// `permissions` body parameter, so it holds only what the job uses, whatever else
// the App was given.
//

import { createSign } from 'node:crypto';

import { NightError } from './dependency-issue.mjs';

/** What the job's token may do, and nothing else. */
export const APP_PERMISSIONS = { contents: 'write', pull_requests: 'write' };

/** A token is replaced this long before it expires, so a request in flight never meets the end. */
const RENEW_BEFORE_MS = 10 * 60_000;

const b64url = (value) => Buffer.from(value).toString('base64url');

/** The JWT that proves the job is the App, for the few minutes it is good for. */
export function appJwt({ appId, key, now }) {
  const seconds = Math.floor(now / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: String(appId) }));
  const signature = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key).toString('base64url');
  return `${head}.${body}.${signature}`;
}

/**
 * Gives the App's token, a new one whenever it is near its end.
 *
 * @param {{ appId: string, key: string, repo: string, now: () => number, fetchImpl?: typeof fetch, onToken?: (token: string) => void }} options
 *   `onToken` hears each token as it is made, for masking it in the log
 */
export function tokenSource({ appId, key, repo, now, fetchImpl = fetch, onToken = () => {} }) {
  let current = null;
  let expires = 0;
  let installation = null;
  const minted = [];

  const call = async (method, path, jwt, body) => {
    let response;
    try {
      response = await fetchImpl(`https://api.github.com${path}`, {
        method,
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'cockpit-dependency-fixes', authorization: `Bearer ${jwt}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (error) {
      throw new NightError('token', `the App's token could not be asked for: ${error.message}`);
    }
    // The status and the address only: a body can hold anything.
    if (!response.ok) throw new NightError('token', `GitHub answered ${response.status} for ${method} ${path}`);
    return response.json();
  };

  return {
    /** Every token made so far, which the log must never print. */
    get minted() {
      return [...minted];
    },
    async get() {
      if (current && expires - now() > RENEW_BEFORE_MS) return current;
      const jwt = appJwt({ appId, key, now: now() });
      installation ??= (await call('GET', `/repos/${repo}/installation`, jwt)).id;
      const made = await call('POST', `/app/installations/${installation}/access_tokens`, jwt, { repositories: [repo.split('/')[1]], permissions: APP_PERMISSIONS });
      current = made.token;
      expires = Date.parse(made.expires_at);
      if (!current || !Number.isFinite(expires)) throw new NightError('token', 'GitHub gave no usable token');
      minted.push(current);
      onToken(current);
      return current;
    },
  };
}

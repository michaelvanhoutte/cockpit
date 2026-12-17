//
// Unit test over scripts/lib/dependency-app.mjs: how the nightly dependency fixes
// get the GitHub App's token and a new one as the hour runs out ("Find the
// package that breaks CI, leave it out and list it", issue 2421). GitHub is a
// recording stand-in and the clock is handed in.
//

import assert from 'node:assert/strict';
import { createPublicKey, createVerify, generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';

import { APP_PERMISSIONS, appJwt, tokenSource } from './dependency-app.mjs';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const HOUR = 60 * 60_000;

/** GitHub as the token source meets it: the installation, then a token that lasts an hour from the stand-in's clock. */
function github(clock, { status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (status !== 200) return { ok: false, status, json: async () => ({ message: 'secret body' }) };
    if (url.endsWith('/installation')) return { ok: true, status: 200, json: async () => ({ id: 77 }) };
    return { ok: true, status: 201, json: async () => ({ token: `ghs_token${calls.length}`, expires_at: new Date(clock.at + HOUR).toISOString() }) };
  };
  return { fetchImpl, calls };
}

describe('Harness Monitor', () => {
  describe('the nightly dependency fixes ask GitHub for the App’s token themselves, and for a new one as it goes', () => {
    it('signs the proof with RS256, issued a minute back and good for under ten minutes', () => {
      const now = Date.parse('2026-12-17T04:00:00Z');
      const [head, body, signature] = appJwt({ appId: 123, key: privateKey, now }).split('.');
      assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'RS256', typ: 'JWT' });
      const claims = JSON.parse(Buffer.from(body, 'base64url'));
      assert.equal(claims.iss, '123');
      assert.equal(claims.iat, now / 1000 - 60);
      assert.ok(claims.exp - now / 1000 < 10 * 60);
      assert.ok(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(createPublicKey(publicKey), Buffer.from(signature, 'base64url')));
    });

    it('asks for a token holding only what the job uses, on this repository only', async () => {
      const clock = { at: Date.parse('2026-12-17T04:00:00Z') };
      const { fetchImpl, calls } = github(clock);
      const source = tokenSource({ appId: '1', key: privateKey, repo: 'o/r', now: () => clock.at, fetchImpl });
      await source.get();
      const request = calls.at(-1);
      assert.match(request.url, /\/app\/installations\/77\/access_tokens$/);
      assert.deepEqual(JSON.parse(request.init.body), { repositories: ['r'], permissions: { contents: 'write', pull_requests: 'write' } });
      assert.deepEqual(APP_PERMISSIONS, { contents: 'write', pull_requests: 'write' });
      assert.match(request.init.headers.authorization, /^Bearer eyJ/);
    });

    it('keeps one token while it lasts, and makes a new one before it ends, across a night longer than an hour', async () => {
      const clock = { at: Date.parse('2026-12-17T04:00:00Z') };
      const { fetchImpl, calls } = github(clock);
      const heard = [];
      const source = tokenSource({ appId: '1', key: privateKey, repo: 'o/r', now: () => clock.at, fetchImpl, onToken: (token) => heard.push(token) });
      const first = await source.get();
      clock.at += 30 * 60_000;
      assert.equal(await source.get(), first);
      clock.at += 25 * 60_000;
      const second = await source.get();
      assert.notEqual(second, first);
      clock.at += 4 * HOUR;
      const third = await source.get();
      assert.notEqual(third, second);
      assert.deepEqual(heard, [first, second, third]);
      assert.deepEqual(source.minted, heard);
      // The installation is looked up once.
      assert.equal(calls.filter((call) => call.url.endsWith('/installation')).length, 1);
    });

    it('fails as the token step, with the status and the address and none of GitHub’s answer', async () => {
      const clock = { at: Date.parse('2026-12-17T04:00:00Z') };
      const source = tokenSource({ appId: '1', key: privateKey, repo: 'o/r', now: () => clock.at, fetchImpl: github(clock, { status: 401 }).fetchImpl });
      await assert.rejects(source.get(), (error) => error.step === 'token' && /401/.test(error.message) && !/secret body/.test(error.message));
    });
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { phoneAddress, wantsPhone } from './phone-address.mjs';

const card = (address, internal = false) => ({ address, family: 'IPv4', internal });

describe('pnpm dev --phone', () => {
  describe('the address a phone on the same Wi-Fi is sent to', () => {
    for (const { situation, interfaces, env, address } of [
      {
        situation: 'a laptop on home Wi-Fi with WSL beside it takes the Wi-Fi',
        interfaces: { 'vEthernet (WSL)': [card('172.28.48.1')], 'Wi-Fi': [card('192.168.1.23')], Loopback: [card('127.0.0.1', true)] },
        address: '192.168.1.23',
      },
      {
        situation: 'an office network on 10.* is taken over a Docker bridge',
        interfaces: { docker0: [card('172.17.0.1')], eth0: [card('10.4.2.9')] },
        address: '10.4.2.9',
      },
      {
        situation: 'a numeric family, as older Node answers, still counts',
        interfaces: { en0: [{ address: '192.168.0.5', family: 4, internal: false }] },
        address: '192.168.0.5',
      },
      {
        situation: 'IPv6 and public addresses are passed over',
        interfaces: { en0: [{ address: 'fe80::1', family: 'IPv6', internal: false }, card('84.195.10.2')] },
        address: null,
      },
      {
        situation: 'COCKPIT_DEV_PHONE_HOST names it where the guess is wrong',
        interfaces: { 'Wi-Fi': [card('192.168.1.23')] },
        env: { COCKPIT_DEV_PHONE_HOST: ' 192.168.56.10 ' },
        address: '192.168.56.10',
      },
      { situation: 'no network at all answers none', interfaces: { lo: [card('127.0.0.1', true)] }, address: null },
    ]) {
      it(situation, () => assert.equal(phoneAddress(interfaces, env), address));
    }
  });

  it('refuses an override that is not an IPv4 address, which no origin could hold unbracketed', () => {
    assert.throws(() => phoneAddress({}, { COCKPIT_DEV_PHONE_HOST: 'fe80::1' }), /IPv4/);
  });

  it('is asked for by the flag alone, so plain pnpm dev stays on localhost', () => {
    assert.equal(wantsPhone(['node', 'dev.mjs', '--phone']), true);
    assert.equal(wantsPhone(['node', 'dev.mjs']), false);
    assert.equal(wantsPhone(['node', 'dev.mjs', '--only', 'web']), false);
  });
});

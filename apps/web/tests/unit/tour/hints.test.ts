import { describe, expect, it } from 'vitest';
import type { SettledGuide } from '@cockpit/shared';
import { guestRememberHint, guestRemembersHint, hintIsDue } from '../../../src/tour/hints';
import type { Memory } from '../../../src/tour/theStart';

/**
 * F1: the one rule every one-time hint asks ("Getting started: a first whiteboard and a first "How did it
 * end?" say nothing about what they are for…", issue 2204): shown to an account that has not settled it,
 * never to one whose core guide is `existing`, and, for the shared guest account, by what the browser
 * remembers.
 */

const guide = (name: string, how: string): SettledGuide => ({ name, how, settledAt: '2026-12-01T09:00:00.000Z' });

describe('Onboarding', () => {
  describe('a one-time hint is due only to an account that has not settled it and was not here before guides', () => {
    it.each([
      { situation: 'nothing settled', guides: [], expected: true },
      { situation: 'this hint settled', guides: [guide('whiteboard', 'seen')], expected: false },
      { situation: 'core finished, hint not settled', guides: [guide('core', 'finished')], expected: true },
      { situation: 'core existing', guides: [guide('core', 'existing')], expected: false },
      { situation: 'a copy that does not say', guides: undefined, expected: false },
    ])('a signed-in account with $situation', ({ guides, expected }) => {
      expect(hintIsDue({ name: 'whiteboard', guides, guest: false, rememberedHere: false })).toBe(expected);
    });

    it('the guest account is asked what this browser remembers, whatever the copy holds', () => {
      expect(hintIsDue({ name: 'endings', guides: undefined, guest: true, rememberedHere: false })).toBe(true);
      expect(hintIsDue({ name: 'endings', guides: [], guest: true, rememberedHere: true })).toBe(false);
    });
  });

  describe('what the guest account remembers of a hint', () => {
  const memory = (): Memory & { kept: Map<string, string> } => {
    const kept = new Map<string, string>();
    return { kept, getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) };
  };

  it('remembers each hint by itself', () => {
    const local = memory();
    guestRememberHint(local, 'whiteboard');

    expect(guestRemembersHint(local, 'whiteboard')).toBe(true);
    expect(guestRemembersHint(local, 'endings')).toBe(false);
  });

  it('remembers nothing, and does not throw, where the browser keeps nothing', () => {
    const refusing: Memory = {
      getItem: () => {
        throw new Error('no storage');
      },
      setItem: () => {
        throw new Error('no storage');
      },
      removeItem: () => {},
    };

    expect(() => guestRememberHint(refusing, 'endings')).not.toThrow();
    expect(guestRemembersHint(refusing, 'endings')).toBe(false);
  });
});
});

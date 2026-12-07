import { CORE_GUIDE, type GuideName, type SettledGuide } from '@cockpit/shared';
import type { Memory } from './theStart';

// Kept out of `theStart.ts`, which the first paint loads: only the hints' own chunks read these.

/**
 * Whether a one-time hint (a guide with a name of its own, as the whiteboard's and the endings'; issue 2204) is shown now.
 * **One rule for every hint**, so the next one asks the same: an account whose core guide is `existing` was using Cockpit
 * before there were guides and is shown none; a hint the account has settled is not shown again; and a copy that does not
 * say (saved by a release before the account carried its guides) shows nothing, as `startsByItself` does. The shared guest
 * account settles nothing on the server, so it is asked what this browser remembers.
 */
export function hintIsDue(input: {
  name: GuideName;
  guides: SettledGuide[] | undefined;
  guest: boolean;
  rememberedHere: boolean;
}): boolean {
  if (input.guest) return !input.rememberedHere;
  if (!input.guides) return false;
  if (input.guides.some((guide) => guide.name === CORE_GUIDE && guide.how === 'existing')) return false;
  return !input.guides.some((guide) => guide.name === input.name);
}

const hintKey = (name: GuideName) => `cockpit-hint-guest:${name}`;

/** Whether the shared guest account has settled this hint in this browser. */
export function guestRemembersHint(local: Memory, name: GuideName): boolean {
  try {
    return local.getItem(hintKey(name)) !== null;
  } catch {
    return false;
  }
}

export function guestRememberHint(local: Memory, name: GuideName): void {
  try {
    local.setItem(hintKey(name), 'seen');
  } catch {
    // Not kept: the hint shows again in this browser, which costs a hint.
  }
}

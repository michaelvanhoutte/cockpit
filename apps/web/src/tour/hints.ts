import { CORE_GUIDE, FIRST_FILED_GUIDE, type GuideName, type SettledGuide } from '@cockpit/shared';

/** The part of a browser's storage the hints use, so a test brings its own. */
export type Memory = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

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

/**
 * Whether "Filed" (the `first-filed` hint, issue 2239) is still ahead of this account: it has filed something that files, and
 * has neither a core guide of any kind (an account that took the tour, or was in use before there were guides, is past its
 * first steps) nor a `first-filed` row. Whether the Inbox is empty is asked apart: empty, "Filed" is drawn; holding something,
 * it is settled. The shared guest account settles nothing on the server, so it is asked what this browser remembers.
 */
export function firstFiledIsAhead(input: {
  filedSomething: boolean;
  guides: SettledGuide[] | undefined;
  guest: boolean;
  rememberedHere: boolean;
}): boolean {
  if (!input.filedSomething) return false;
  if (input.guest) return !input.rememberedHere;
  if (!input.guides) return false;
  return !input.guides.some((guide) => guide.name === CORE_GUIDE || guide.name === FIRST_FILED_GUIDE);
}

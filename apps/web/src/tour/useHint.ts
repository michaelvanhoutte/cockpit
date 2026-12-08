import { useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ACCOUNT_WIDE, GUEST_USER_ID, uuidv7, type GuideName } from '@cockpit/shared';
import { meQuery, useSendCommand } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { guestRememberHint, guestRemembersHint, hintIsDue } from './hints';

/**
 * Hints (`account:name`) this tab has settled and the server may not have: a refused or lost send leaves the hint to show again on the next
 * load, but not again in this tab, where it was already read.
 */
const settledInThisTab = new Set<string>();

/** Whether this tab has already settled the hint for this person, whether or not the server took it. */
export function hintSettledInThisTab(userId: string, name: GuideName): boolean {
  return settledInThisTab.has(`${userId}:${name}`);
}

/** For a test: a fresh tab. */
export function forgetHintsSettledInThisTab(): void {
  settledInThisTab.clear();
}

/**
 * A one-time hint ("Getting started: a first whiteboard and a first "How did it end?" say nothing about what they are
 * for…", issue 2204): a settled guide of its own name, read from the Workspace the tab already holds.
 *
 * - `shown` is decided once, when the copy first says, and kept: settling it (which the copy draws at once) never takes it
 *   from under the reader.
 * - `settle` hides nothing itself. It sends `settle_guide` `seen` without waiting, and the Workspace is read once after
 *   (`useSendCommand`); a refusal is dropped, and the hint shows again on the next load. The guest account settles nothing on
 *   the server and remembers it in this browser.
 */
export function useHint(name: GuideName, workspaceId: string): { shown: boolean; settle: () => void } {
  const { data: me } = useQuery(meQuery);
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  const guest = me?.user.id === GUEST_USER_ID;
  const decided = useRef<boolean | null>(null);
  const [, redraw] = useState(0);
  if (decided.current === null && me && data) {
    decided.current =
      !settledInThisTab.has(`${me.user.id}:${name}`) &&
      hintIsDue({ name, guides: data.guides, guest, rememberedHere: guestRemembersHint(localStorage, name) });
  }
  const settle = useCallback(() => {
    const key = `${me?.user.id ?? ''}:${name}`;
    if (settledInThisTab.has(key)) return;
    settledInThisTab.add(key);
    if (guest) guestRememberHint(localStorage, name);
    else {
      send({
        name: 'settle_guide',
        payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: ACCOUNT_WIDE, name, how: 'seen' },
      }).catch(() => {});
    }
    redraw((n) => n + 1);
  }, [guest, me?.user.id, name, send]);
  return { shown: decided.current === true, settle };
}

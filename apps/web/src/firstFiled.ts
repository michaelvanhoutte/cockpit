import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FIRST_FILED_GUIDE, GUEST_USER_ID, filingsThatFile, itemsInTheInbox } from '@cockpit/shared';
import { meQuery } from './api/queries';
import { useSnapshot } from './api/useSnapshot';
import { firstFiledIsAhead, guestRemembersHint } from './tour/hints';
import { hintSettledInThisTab, useHint } from './tour/useHint';

/**
 * "Filed", the one line a new account's empty Inbox says right after its first filing ("Getting started: a new
 * account's empty Inbox and board say nothing about what to do…", issue 2239). Read from the Workspace the tab already holds.
 *
 * - **Drawn** while the Inbox is empty, the Workspace holds a filing that files, and the account has no core guide and no
 *   `first-filed` row (`firstFiledIsAhead`).
 * - **Settled** (`seen`, through the hint's own settle) the first time the Inbox holds something while it is still ahead: the
 *   next note, or two captured and one filed, which settles it unseen. The guest remembers it in this browser.
 * - **A refused settle** is not drawn again in this tab (`hintSettledInThisTab`) and is on the next load.
 */
export function useFirstFiled(workspaceId: string): boolean {
  const { data: me } = useQuery(meQuery);
  const { data } = useSnapshot(workspaceId);
  const hint = useHint(FIRST_FILED_GUIDE, workspaceId);
  const guest = me?.user.id === GUEST_USER_ID;
  const filed = data ? filingsThatFile(data.filings, data.panels, data.whiteboards?.cards) : null;
  const inboxHolds = data && filed ? itemsInTheInbox(data.items, filed, data.children).length > 0 : null;
  const ahead =
    me !== undefined &&
    data !== undefined &&
    filed !== null &&
    firstFiledIsAhead({
      filedSomething: filed.length > 0,
      guides: data.guides,
      guest,
      rememberedHere: guestRemembersHint(localStorage, FIRST_FILED_GUIDE),
    }) &&
    !hintSettledInThisTab(me.user.id, FIRST_FILED_GUIDE);
  const settle = hint.settle;
  const settleNow = ahead && inboxHolds === true;
  useEffect(() => {
    if (settleNow) settle();
  }, [settleNow, settle]);
  return ahead && inboxHolds === false;
}

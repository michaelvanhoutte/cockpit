import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { addedDigestPlaceSchema, digestOfferedSchema, digestPageSchema, suggestedDigestPlacesSchema, type AddedDigestPlace, type DigestPage, type SuggestedDigestPlaces } from '@cockpit/shared/digest';
import { api, refusal } from './client';

/**
 * The requests behind *Settings › Reading digest* ("Reading digest: there is nowhere to say what to read…", issue 2445), apart from
 * `client.ts` so they are fetched with the section's own chunk rather than in the initial bundle.
 *
 * **Never saved on the device**: neither key has a check in `savedReads.ts`, so the names and subjects the page holds are read
 * from the server each time and gone with the tab.
 */

/** Whether this visitor is offered the section: everyone but the guest. */
export const digestOfferedQuery = {
  queryKey: ['digest-offered'] as const,
  queryFn: async (): Promise<boolean> => {
    const res = await api.v1.digest.offered.$get();
    if (!res.ok) throw refusal('reading whether the reading digest is offered', res.status);
    return digestOfferedSchema.parse(await res.json()).offered;
  },
  staleTime: 5 * 60_000,
};

export const digestPageKey = (workspaceId: string) => ['digest', workspaceId] as const;

async function fetchDigestPage(workspaceId: string): Promise<DigestPage> {
  const res = await api.v1.workspaces[':workspaceId'].digest.$get({ param: { workspaceId } });
  if (!res.ok) throw refusal('reading the reading digest', res.status);
  return digestPageSchema.parse(await res.json());
}

/**
 * The page's answer for one Workspace, read again whenever the server says the Workspace changed (`useServerEvents.ts`): a look
 * through a mailbox ends, or another tab changes a setting. Always read, never held as fresh.
 */
export function useDigestPage(workspaceId: string) {
  return useQuery({ queryKey: digestPageKey(workspaceId), queryFn: () => fetchDigestPage(workspaceId), staleTime: 0, refetchOnWindowFocus: true });
}

/** Asks for a look through each mailbox of the Workspace that was not looked through this hour; answers how many were started. */
export function useAskForALook(workspaceId: string): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    const res = await api.v1.workspaces[':workspaceId'].digest.look.$post({ param: { workspaceId } });
    if (!res.ok) throw refusal('looking for newsletters', res.status);
    // The mailboxes now say they are looking.
    await queryClient.invalidateQueries({ queryKey: digestPageKey(workspaceId) });
  }, [queryClient, workspaceId]);
}

/**
 * Adds a place by the address typed ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452). The
 * server waits on the site for at most 10 seconds and answers with the place, or why it cannot be added. The page is read again after
 * an addition, so the place is on the list the server holds.
 */
export function useAddPlace(workspaceId: string): (address: string) => Promise<AddedDigestPlace> {
  const queryClient = useQueryClient();
  return useCallback(
    async (address: string) => {
      const res = await api.v1.workspaces[':workspaceId'].digest.places.$post({ param: { workspaceId }, json: { address } });
      if (!res.ok) throw refusal('adding a place', res.status);
      const answer = addedDigestPlaceSchema.parse(await res.json());
      if (answer.added) await queryClient.invalidateQueries({ queryKey: digestPageKey(workspaceId) });
      return answer;
    },
    [queryClient, workspaceId],
  );
}

/**
 * *Suggest places* ("Reading digest: you can add only sites you already know…", issue 2453): the words as they stand on the page, which
 * may not be saved yet, and the places that fit them, read just now, or why Claude was not asked. The server waits for Claude for at most
 * 20 seconds and then for the sites, 5 seconds for each, 6 at once. **Nothing is kept**: neither here nor on the server.
 */
export function useSuggestPlaces(workspaceId: string): (words: string) => Promise<SuggestedDigestPlaces> {
  return useCallback(
    async (words: string) => {
      const res = await api.v1.workspaces[':workspaceId'].digest['suggest-places'].$post({ param: { workspaceId }, json: { words } });
      if (!res.ok) throw refusal('suggesting places', res.status);
      return suggestedDigestPlacesSchema.parse(await res.json());
    },
    [workspaceId],
  );
}

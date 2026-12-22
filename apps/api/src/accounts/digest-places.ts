import { and, count, desc, eq, gt, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import { DIGEST_PLACE_TRIES_PER_HOUR, DIGEST_PLACES_MOST, DIGEST_SUGGESTIONS_PER_HOUR, type DigestPlace } from '@cockpit/shared/digest';
import type { AccountDb } from './client.js';
import { WorkspaceNotFoundError } from './command-service.js';
import { DigestRefusedError } from './digest.js';
import { getWorkspace } from './repo.js';
import { commands, digestRuns, digestSources } from './schema.js';

/**
 * The reading digest's places, as the store keeps them ("Reading digest: it reads only newsletters: add sites by pasting their address…",
 * issue 2452): a place is a source of the kind `place`, known in its Workspace by its feed's address, on the list while `added_at` is set.
 * **A place taken off is the same row**, taken off by the command newsletters use, so adding it again finds it. Nothing here contacts a
 * site: the Worker did that, and hands the store what it found.
 *
 * Names and posts never go to the command log: a line says only that a place was added or a try made.
 */

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
const HOUR = 3_600_000;

/** What the Worker found for an address: the place's own id, its feed's address and name, and its latest post. */
export interface PlaceToAdd {
  id: string;
  address: string;
  name: string;
  latestSubject: string | null;
  latestAt: string | null;
}

const placeOfRow = (row: typeof digestSources.$inferSelect): DigestPlace => ({
  id: row.id,
  name: row.name,
  address: row.address,
  latestSubject: row.latestSubject,
  latestAt: row.latestAt,
  unreadable: row.readFailure !== null,
});

/** The places on a Workspace's list, the newest added first. */
export function placesOnTheList(db: AccountDb | InATransaction, tenantId: string, workspaceId: string): DigestPlace[] {
  return db
    .select()
    .from(digestSources)
    .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, workspaceId), eq(digestSources.kind, 'place'), isNotNull(digestSources.addedAt)))
    .orderBy(desc(digestSources.addedAt), desc(digestSources.id))
    .limit(DIGEST_PLACES_MOST)
    .all()
    .map(placeOfRow);
}

/** How many places a Workspace has on its list. */
export function addedPlacesOf(db: AccountDb | InATransaction, tenantId: string, workspaceId: string): number {
  return (
    db
      .select({ total: count() })
      .from(digestSources)
      .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, workspaceId), eq(digestSources.kind, 'place'), isNotNull(digestSources.addedAt)))
      .get()?.total ?? 0
  );
}

const FULL = `A Workspace watches at most ${DIGEST_PLACES_MOST} places. Take one off first.`;

/**
 * A try to add a place, counted before the site is asked: refused where the Workspace has 30 already, or the account has made 60 tries
 * in the last hour. A try is kept as a line of the command log with no word of the address, so the count outlives the Worker.
 */
export function tryAPlace(db: AccountDb, tenantId: string, workspaceId: string, now: Date): void {
  db.transaction((tx) => {
    if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
    if (addedPlacesOf(tx, tenantId, workspaceId) >= DIGEST_PLACES_MOST) throw new DigestRefusedError(FULL);
    const tries =
      tx
        .select({ total: count() })
        .from(commands)
        .where(and(eq(commands.tenantId, tenantId), eq(commands.name, 'try_digest_place'), gt(commands.receivedAt, new Date(now.getTime() - HOUR).toISOString())))
        .get()?.total ?? 0;
    if (tries >= DIGEST_PLACE_TRIES_PER_HOUR) throw new DigestRefusedError('Too many addresses were tried in the last hour. Try again later.');
    const at = now.toISOString();
    tx.insert(commands).values({ commandId: crypto.randomUUID(), tenantId, workspaceId, name: 'try_digest_place', payload: '{}', issuedAt: at, receivedAt: at }).run();
  });
}

/**
 * A press of *Suggest places*, counted before Claude is asked ("Reading digest: you can add only sites you already know…", issue 2453):
 * refused where the account has pressed it 10 times in the last hour, and otherwise answers the places already on the list, which is all
 * of the account Claude is told besides the person's words. A press is kept as a line of the command log with no word of anything, so the
 * count outlives the Worker. **A press whose answer failed counts**, since Claude was asked. Nothing else is stored.
 */
export function trySuggesting(db: AccountDb, tenantId: string, workspaceId: string, now: Date): { name: string; address: string }[] {
  return db.transaction((tx) => {
    if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
    const presses =
      tx
        .select({ total: count() })
        .from(commands)
        .where(and(eq(commands.tenantId, tenantId), eq(commands.name, 'try_digest_suggestion'), gt(commands.receivedAt, new Date(now.getTime() - HOUR).toISOString())))
        .get()?.total ?? 0;
    if (presses >= DIGEST_SUGGESTIONS_PER_HOUR) throw new DigestRefusedError('Places were suggested too often in the last hour. Try again later, or paste an address.');
    const at = now.toISOString();
    tx.insert(commands).values({ commandId: crypto.randomUUID(), tenantId, workspaceId, name: 'try_digest_suggestion', payload: '{}', issuedAt: at, receivedAt: at }).run();
    return placesOnTheList(tx, tenantId, workspaceId).map((one) => ({ name: one.name, address: one.address }));
  });
}

/**
 * Adds a place, or finds the one it is: by its feed's address in this Workspace, so two tabs, an answer lost and sent again, and the
 * site's address and its feed's all make one. A place taken off is put back on the list as the same row. Refused for the 31st.
 */
export function addAPlace(db: AccountDb, tenantId: string, workspaceId: string, found: PlaceToAdd, now: Date): DigestPlace {
  return db.transaction((tx) => {
    if (!getWorkspace(db, tenantId, workspaceId)) throw new WorkspaceNotFoundError(workspaceId);
    const at = now.toISOString();
    const held = tx
      .select()
      .from(digestSources)
      .where(and(eq(digestSources.tenantId, tenantId), eq(digestSources.workspaceId, workspaceId), eq(digestSources.kind, 'place'), eq(digestSources.address, found.address)))
      .get();
    if (held?.addedAt != null) return placeOfRow(held);
    if (addedPlacesOf(tx, tenantId, workspaceId) >= DIGEST_PLACES_MOST) throw new DigestRefusedError(FULL);
    if (held) {
      tx.update(digestSources).set({ addedAt: at, readFailure: null }).where(eq(digestSources.id, held.id)).run();
    } else {
      tx.insert(digestSources)
        .values({
          id: found.id,
          tenantId,
          workspaceId,
          kind: 'place',
          connectorId: '',
          externalAccountKey: '',
          address: found.address,
          name: found.name,
          addedAt: at,
          latestSubject: found.latestSubject,
          latestAt: found.latestAt,
          createdAt: at,
        })
        .run();
    }
    tx.insert(commands).values({ commandId: crypto.randomUUID(), tenantId, workspaceId, name: 'add_digest_place', payload: '{}', issuedAt: at, receivedAt: at }).run();
    return placeOfRow(tx.select().from(digestSources).where(eq(digestSources.id, held?.id ?? found.id)).get()!);
  });
}

/** The row of a place a command names, where it is one of this Workspace's. Used to hold the 30 where a place is put back by the newsletters' own command. */
export function mayPutBack(tx: InATransaction, tenantId: string, workspaceId: string, source: { kind: string; addedAt: string | null }): boolean {
  return source.kind !== 'place' || source.addedAt !== null || addedPlacesOf(tx, tenantId, workspaceId) < DIGEST_PLACES_MOST;
}

export const PLACES_FULL = FULL;

/**
 * Whether the run still waits for its places: they are not marked read, and one on the list, there when the run began, was not read since.
 * A place added after the run began joins the next morning; one taken off is not waited for. A run begun before places existed holds none.
 */
export function placesPending(db: AccountDb | InATransaction, run: typeof digestRuns.$inferSelect): boolean {
  if (run.placesReadAt !== null) return false;
  const waiting = db
    .select({ id: digestSources.id })
    .from(digestSources)
    .where(
      and(
        eq(digestSources.tenantId, run.tenantId),
        eq(digestSources.workspaceId, run.workspaceId),
        eq(digestSources.kind, 'place'),
        isNotNull(digestSources.addedAt),
        lte(digestSources.createdAt, run.startedAt),
        or(isNull(digestSources.readAt), lt(digestSources.readAt, run.startedAt)),
      ),
    )
    .limit(1)
    .get();
  return waiting !== undefined;
}

import { and, asc, desc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { CommandPayload, DigestStory, StoryMail } from '@cockpit/shared';
import { tasteOf, type Taste, THUMBS_LOOKED_AT } from '../domain/digest-taste.js';
import { calendarDaysBetween, STORY_KEPT_DAYS } from '../domain/digest-time.js';
import type { AccountDb } from './client.js';
import { runCommand } from './command-service.js';
import { DigestNotFoundError } from './digest.js';
import { stillTheDigestsOwn } from './digest-own.js';
import { getItem, itemsOfTheRead, type ItemsOfTheRead } from './repo.js';
import { commands, digests, digestEditions, digestSources, digestStories, items } from './schema.js';

/**
 * The reading digest's stories as the Workspace's read, a thumb, and what the next choice learns from the thumbs ("Reading digest: a
 * story does not show its article or newsletters and teaches nothing…", issue 2447). Stored in `digest_stories` (`schema.ts`), no schema change.
 *
 * **Nothing here names a connector**, and **a title, a name or a subject never goes to a log, an announcement or a queue message**:
 * the command log holds an Item's id and the thumb.
 */

type CommandRow = typeof commands.$inferInsert;

/** The Panel the Workspace's digest files its stories on, which is the only one whose rows carry thumbs; null where it has no digest. */
export function digestPanelIdOf(db: AccountDb, tenantId: string, workspaceId: string): string | null {
  return (
    db
      .select({ panelId: digests.panelId })
      .from(digests)
      .where(and(eq(digests.tenantId, tenantId), eq(digests.workspaceId, workspaceId)))
      .get()?.panelId ?? null
  );
}

/** One email of a story, with the story it is of. */
interface MailRow {
  itemId: string;
  name: string;
  subject: string;
  receivedAt: string;
  link: string;
  editionId: string;
  connectorId: string;
  sourceRef: string;
  place: boolean;
  votes: number | null;
}

/** The stories of the Items one read carries: found by Item id, so a thousand stories with no Item are never read. */
export function storiesInWorkspace(
  db: AccountDb,
  tenantId: string,
  workspaceId: string,
  of: ItemsOfTheRead = 'every',
): DigestStory[] {
  const own = storiesOfTheRead(db, tenantId, workspaceId, of).all();
  if (own.length === 0) return [];
  const repeats = repeatsOfTheRead(db, tenantId, workspaceId, of).all();
  const byItem = new Map<string, DigestStory>();
  for (const row of own) {
    byItem.set(row.itemId, {
      itemId: row.itemId,
      rating: row.rating === 'up' || row.rating === 'down' ? row.rating : null,
      link: row.storyLink,
      mails: [],
    });
  }
  const mails = new Map<string, MailRow[]>();
  const add = (row: MailRow) => {
    const held = mails.get(row.itemId) ?? [];
    // One email once: two stories of an email repeating each other name it twice.
    if (!held.some((one) => one.editionId === row.editionId)) held.push(row);
    mails.set(row.itemId, held);
  };
  for (const row of own) add({ itemId: row.itemId, name: row.name, subject: row.subject, receivedAt: row.receivedAt, link: row.editionLink, editionId: row.editionId, connectorId: row.connectorId, sourceRef: row.sourceRef, place: row.kind === 'place', votes: row.votes });
  for (const row of repeats) add({ itemId: row.itemId, name: row.name, subject: row.subject, receivedAt: row.receivedAt, link: row.editionLink, editionId: row.editionId, connectorId: row.connectorId, sourceRef: row.sourceRef, place: row.kind === 'place', votes: row.votes });
  return [...byItem.values()].map((story) => ({
    ...story,
    mails: (mails.get(story.itemId) ?? [])
      .sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : a.editionId < b.editionId ? -1 : 1))
      .map(
        (one): StoryMail => ({ name: one.name, subject: one.subject, receivedAt: one.receivedAt, link: one.link === '' ? null : one.link, connectorId: one.connectorId, sourceRef: one.sourceRef, ...(one.place ? { place: true, votes: one.votes } : {}) }),
      ),
  }));
}

/** The statement the stories are read with, apart so its plan can be read: Items first, then each one's story by `digest_stories_item`. */
export function storiesOfTheRead(db: AccountDb, tenantId: string, workspaceId: string, of: ItemsOfTheRead) {
  return db
    .select({
      itemId: items.id,
      rating: digestStories.rating,
      storyLink: digestStories.link,
      editionId: digestEditions.id,
      editionLink: digestEditions.link,
      subject: digestEditions.subject,
      receivedAt: digestEditions.receivedAt,
      name: digestSources.name,
      connectorId: digestSources.connectorId,
      sourceRef: digestEditions.sourceRef,
      kind: digestSources.kind,
      votes: digestEditions.votes,
    })
    .from(items)
    .innerJoin(digestStories, eq(digestStories.itemId, items.id))
    .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .where(
      and(
        eq(items.tenantId, tenantId),
        eq(digestStories.tenantId, tenantId),
        eq(digestStories.workspaceId, workspaceId),
        or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
        isNull(items.deletedAt),
        itemsOfTheRead(of),
      ),
    )
    .orderBy(asc(items.id));
}

/** The emails of the later stories that repeat a story with an Item, by `digest_stories_same_as`. */
export function repeatsOfTheRead(db: AccountDb, tenantId: string, workspaceId: string, of: ItemsOfTheRead) {
  const first = db.$with('first_story').as(
    db
      .select({ id: digestStories.id, itemId: digestStories.itemId })
      .from(items)
      .innerJoin(digestStories, eq(digestStories.itemId, items.id))
      .where(
        and(
          eq(items.tenantId, tenantId),
          eq(digestStories.tenantId, tenantId),
          eq(digestStories.workspaceId, workspaceId),
          or(eq(items.workspaceId, workspaceId), eq(items.workspaceDecided, false)),
          isNull(items.deletedAt),
          itemsOfTheRead(of),
        ),
      ),
  );
  return db
    .with(first)
    .select({
      itemId: sql<string>`${first.itemId}`,
      editionId: digestEditions.id,
      editionLink: digestEditions.link,
      subject: digestEditions.subject,
      receivedAt: digestEditions.receivedAt,
      name: digestSources.name,
      connectorId: digestSources.connectorId,
      sourceRef: digestEditions.sourceRef,
      kind: digestSources.kind,
      votes: digestEditions.votes,
    })
    .from(first)
    .innerJoin(digestStories, and(eq(digestStories.tenantId, tenantId), eq(digestStories.sameAsId, first.id)))
    .innerJoin(digestEditions, eq(digestEditions.id, digestStories.editionId))
    .innerJoin(digestSources, eq(digestSources.id, digestEditions.sourceId))
    .orderBy(asc(digestStories.id));
}

// --- the thumb --------------------------------------------------------------

/**
 * `rate_story`: a thumb on the story behind an Item, in one transaction with what it brings. **Down also dismisses the Item** and
 * **up also marks it done**, bringing it back first where it was dismissed; none writes the story alone and leaves the Item as it
 * is, its last-changed time included. Each has an Undo that is this command again, with the thumb there was: `bringsBack` takes a
 * down's dismissal back, `reopens` an up's Done. All are the commands a person's own press is (`set_dismissed`, `set_done`), inside
 * this one.
 *
 * **Last write wins on the command's time**, a thumb older than the one held changing nothing; so does one that would change an Item
 * changed since, which leaves the thumb as it was too, since the two are one. `left_at` is the Item's last-changed time as the
 * digest left it, which these changes move with the Item where nothing else had changed it, so they never count as a change of the
 * person's.
 *
 * Refused as not found for an Item that is no story of this Workspace's digest, another Workspace's included.
 */
export function rateStory(db: AccountDb, tenantId: string, cmd: CommandPayload<'rate_story'>, commandRow: CommandRow): boolean {
  return db.transaction((tx) => {
    const inside = tx as unknown as AccountDb;
    const story = tx
      .select({ id: digestStories.id, rating: digestStories.rating, ratedAt: digestStories.ratedAt, leftAt: digestStories.leftAt })
      .from(digestStories)
      .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.workspaceId, cmd.workspaceId), eq(digestStories.itemId, cmd.itemId)))
      .get();
    const item = story ? getItem(inside, tenantId, cmd.itemId) : null;
    if (!story || !item) throw new DigestNotFoundError('That Item is not a story of this Workspace’s reading digest');

    // An Undo gives back the thumb there was, and is no press of it: it neither finishes nor dismisses the Item again.
    const undoes = cmd.bringsBack !== undefined || cmd.reopens !== undefined;
    const likes = cmd.rating === 'up' && !undoes;
    const dismisses = cmd.rating === 'down' && !undoes && item.deletedAt === null;
    const bringsBack = (cmd.bringsBack === true || likes) && item.deletedAt !== null;
    const finishes = likes && item.completedAt === null;
    const reopens = cmd.reopens === true && item.completedAt !== null;
    const changesTheItem = dismisses || bringsBack || finishes || reopens;
    // Older than the thumb held, or than the Item's last change where the Item is to change: it changes nothing.
    if ((story.ratedAt !== null && cmd.issuedAt < story.ratedAt) || (changesTheItem && cmd.issuedAt < item.updatedAt)) {
      tx.insert(commands).values(commandRow).run();
      return false;
    }
    // The Item as the digest left it: nothing but the digest and thumbs has written it since.
    const untouched = story.leftAt !== null && story.leftAt === item.updatedAt;
    tx.update(digestStories)
      .set({ rating: cmd.rating, ratedAt: cmd.issuedAt })
      .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.id, story.id)))
      .run();
    const envelope = () => ({ commandId: crypto.randomUUID(), issuedAt: cmd.issuedAt, workspaceId: cmd.workspaceId, itemId: cmd.itemId });
    const run = cmd.reopensRunId ? { reopensRunId: cmd.reopensRunId } : {};
    if (bringsBack) runCommand(inside, tenantId, 'set_dismissed', { ...envelope(), dismissed: false, ...(cmd.bringsBack ? run : {}) });
    if (finishes || reopens) {
      runCommand(inside, tenantId, 'set_done', { ...envelope(), done: finishes, ...(reopens ? { ...run, ...(cmd.stageId ? { stageId: cmd.stageId } : {}) } : {}) });
    }
    if (dismisses) runCommand(inside, tenantId, 'set_dismissed', { ...envelope(), dismissed: true });
    if (changesTheItem && untouched) {
      tx.update(digestStories)
        .set({ leftAt: getItem(inside, tenantId, cmd.itemId)?.updatedAt ?? story.leftAt })
        .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.id, story.id)))
        .run();
    }
    tx.insert(commands).values(commandRow).run();
    return true;
  });
}

// --- what the next choice learns --------------------------------------------

/** The statement the thumbs are read with, apart so its plan can be read: newest first by `digest_stories_rated`, and no further than 500. */
export function thumbsOfTheChoice(db: AccountDb, tenantId: string, workspaceId: string) {
  return db
    .select({ title: digestStories.title, rating: digestStories.rating })
    .from(digestStories)
    .where(and(eq(digestStories.tenantId, tenantId), eq(digestStories.workspaceId, workspaceId), isNotNull(digestStories.ratedAt), isNotNull(digestStories.rating)))
    .orderBy(desc(digestStories.ratedAt), desc(digestStories.id))
    .limit(THUMBS_LOOKED_AT);
}

/** The titles the next choice is told were liked and disliked (`tasteOf`). */
export function tasteForTheChoice(db: AccountDb, tenantId: string, workspaceId: string): Taste {
  return tasteOf(
    thumbsOfTheChoice(db, tenantId, workspaceId)
      .all()
      .flatMap((row) => (row.rating === 'up' || row.rating === 'down' ? [{ title: row.title, rating: row.rating }] : [])),
  );
}

// --- the 5 days -------------------------------------------------------------

/** How many stories one morning dismisses at most: a backlog is cleared over the mornings, oldest first. */
const DISMISSED_AT_MOST = 500;
const DAY = 86_400_000;

/**
 * Step 1 of the morning: dismisses the Workspace's open stories that are still the digest's (`stillTheDigestsOwn`) and unchanged on the
 * fifth calendar day after they were made, in `zone`, the digest's: one made on Monday goes on Saturday morning, and a morning missed
 * is covered by the next. **Unchanged** is no write to the Item since the digest left it (`left_at`, which a thumb's dismissal and
 * its Undo move with the Item), no file, child, link to another Item, Claude run or note. A thumb alone changes nothing.
 * **A story with no `left_at` (made before it was stored) is never dismissed**: nothing says what the digest left, and an Item's last change
 * is not its creation (the digest's own capture leaves it a moment later), so it is not known to be untouched. Only local data holds one.
 *
 * Each goes as Cockpit's own change, `set_dismissed` in the command log as a thumb's down is, and teaches nothing: no thumb is written,
 * and only a thumb teaches. Brought back, the Item has been written since, so it stays. Run twice, the second finds nothing. Inside the
 * caller's transaction. Returns how many went.
 */
export function dismissOldStories(db: AccountDb, tenantId: string, workspaceId: string, zone: string, now: Date): number {
  // A cheap cut before the calendar is asked: 5 calendar days are a little over 4 days, so a story under 3 is never one, whatever the zone (a day's change of clock included).
  const cut = new Date(now.getTime() - (STORY_KEPT_DAYS - 2) * DAY).toISOString();
  const rows = db.all<{ itemId: string; createdAt: string }>(sql`
    SELECT i.id AS itemId, i.created_at AS createdAt
      FROM digest_stories s JOIN items i ON i.id = s.item_id AND i.tenant_id = s.tenant_id
     WHERE s.tenant_id = ${tenantId} AND s.workspace_id = ${workspaceId} AND s.item_id IS NOT NULL
       AND i.deleted_at IS NULL AND i.completed_at IS NULL AND i.created_at <= ${cut}
       AND s.left_at IS NOT NULL AND i.updated_at <= s.left_at
       AND ${sql.raw(stillTheDigestsOwn('s'))}
       AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.tenant_id = i.tenant_id AND a.item_id = i.id)
       AND NOT EXISTS (SELECT 1 FROM item_children c WHERE c.tenant_id = i.tenant_id AND c.parent_id = i.id AND c.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM item_links l WHERE l.tenant_id = i.tenant_id AND l.from_item_id = i.id AND l.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM item_links l WHERE l.tenant_id = i.tenant_id AND l.to_item_id = i.id AND l.deleted_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id)
       AND NOT EXISTS (SELECT 1 FROM item_additions n WHERE n.tenant_id = i.tenant_id AND n.item_id = i.id)
     ORDER BY i.created_at, i.id
     LIMIT ${DISMISSED_AT_MOST}`);
  let gone = 0;
  for (const row of rows) {
    if (calendarDaysBetween(new Date(row.createdAt), now, zone) < STORY_KEPT_DAYS) continue;
    const done = runCommand(db, tenantId, 'set_dismissed', {
      commandId: crypto.randomUUID(),
      issuedAt: now.toISOString(),
      workspaceId,
      itemId: row.itemId,
      dismissed: true,
    });
    if (done.applied) gone += 1;
  }
  return gone;
}

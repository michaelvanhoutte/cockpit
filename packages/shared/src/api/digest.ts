import { z } from 'zod';
import { itemCategorySchema, categoryKey } from '../domain/item.js';

/**
 * The reading digest's page and what it sends ("Reading digest: there is nowhere to say what to read…", issue 2445). Its own
 * entry point (`@cockpit/shared/digest`), outside the package's index, so the app fetches it with the page's chunk rather
 * than in its initial bundle.
 */

/** The longest the words saying what to read can be. */
export const DIGEST_WANTS_LENGTH = 2_000;
/** The most stories a day, and the fewest. */
export const DIGEST_MOST = { min: 1, max: 30, default: 10 } as const;
/** The default for how many of them may sit a little outside what was written. */
export const DIGEST_OUTSIDE_DEFAULT = 2;
/** The most categories one digest files its stories under. */
export const DIGEST_CATEGORIES_MOST = 20;
/** How many newsletters the page lists, newest first. */
export const DIGEST_SOURCES_SHOWN = 200;
/** How long a look through a mailbox reaches back on its first time, and what it keeps of an email it did not split. */
export const DIGEST_LOOK_DAYS = 30;
/** The most emails a first look goes through; a later one only covers what came in since, and runs to its end. */
export const DIGEST_LOOK_EMAILS = 1_000;

export const digestWantsSchema = z.string().trim().max(DIGEST_WANTS_LENGTH);
export const digestMostSchema = z.number().int().min(DIGEST_MOST.min).max(DIGEST_MOST.max);
export const digestOutsideSchema = z.number().int().min(0).max(DIGEST_MOST.max);

/** At most twenty categories, each held to an Item category's own rule, no two alike. */
export const digestCategoriesSchema = z
  .array(itemCategorySchema)
  .max(DIGEST_CATEGORIES_MOST)
  .refine((all) => new Set(all.map(categoryKey)).size === all.length, { message: 'A category is listed once.' });

/** One mailbox the page lists: whose it is, and how its last look went. */
export const digestMailboxSchema = z.object({
  /** The connection (mailbox) the newsletters were found in. */
  connectorId: z.string(),
  externalAccountKey: z.string(),
  /** The connector's own name for itself, from its manifest: *Gmail* in the words on the page. */
  connectorName: z.string(),
  /** The connection's name as Settings shows it. */
  account: z.string(),
  /** A look is under way. */
  looking: z.boolean(),
  /** What went wrong the last time, in words for a person, or null. */
  failure: z.string().nullable(),
});
export type DigestMailbox = z.infer<typeof digestMailboxSchema>;

/** One newsletter, as the list shows it. */
export const digestSourceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  address: z.string(),
  /** The connection's name, since the same newsletter in two mailboxes is two. */
  account: z.string(),
  latestSubject: z.string().nullable(),
  latestAt: z.iso.datetime().nullable(),
  added: z.boolean(),
});
export type DigestSource = z.infer<typeof digestSourceSchema>;

/** A Panel a digest can fill: one of items, named `Dashboard › Panel`. */
export const digestPanelChoiceSchema = z.object({
  panelId: z.string(),
  dashboardId: z.string(),
  label: z.string(),
});
export type DigestPanelChoice = z.infer<typeof digestPanelChoiceSchema>;

/** What the page holds. `digest` is null until it was turned on once. */
export const digestPageSchema = z.object({
  digest: z
    .object({
      wants: z.string(),
      most: z.number().int(),
      outside: z.number().int(),
      categories: z.array(z.string()),
      panelId: z.string().nullable(),
      timeZone: z.string(),
      on: z.boolean(),
      /** Why a digest that is on is paused, or null. */
      paused: z.enum(['panel-deleted', 'no-mailbox']).nullable(),
    })
    .nullable(),
  panels: z.array(digestPanelChoiceSchema),
  dashboards: z.array(z.object({ dashboardId: z.string(), name: z.string() })),
  mailboxes: z.array(digestMailboxSchema),
  sources: z.array(digestSourceSchema).max(DIGEST_SOURCES_SHOWN),
  /** Whether a mailbox that reads newsletters is connected in the Workspace. */
  hasConnection: z.boolean(),
});
export type DigestPage = z.infer<typeof digestPageSchema>;

/** Whether the visitor is offered the page: where the switch is set, and not the guest. */
export const digestOfferedSchema = z.object({ offered: z.boolean() });
export type DigestOffered = z.infer<typeof digestOfferedSchema>;

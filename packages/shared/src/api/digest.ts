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
/**
 * Places to watch ("Reading digest: it reads only newsletters: add sites by pasting their address…", issue 2452): how many a Workspace
 * has, how many tries to add one an account gets in an hour, and the days without a new post after which a row says so.
 */
export const DIGEST_PLACES_MOST = 30;
export const DIGEST_PLACE_TRIES_PER_HOUR = 60;
export const DIGEST_PLACE_QUIET_DAYS = 30;
/** What one place puts forward in a morning: at most this many of its newest new posts. */
export const DIGEST_PLACE_POSTS_MOST = 20;
/** Hacker News puts forward more, most votes first, of those with at least this many votes and at most this many days old (7 the first time). */
export const DIGEST_HN_POSTS_MOST = 60;
export const DIGEST_HN_VOTES_LEAST = 60;
export const DIGEST_HN_DAYS = 3;
/** How far back a place's posts are looked for, the first morning and where a morning was missed. */
export const DIGEST_PLACE_DAYS = 7;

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

/** One place to watch, as the list shows it. `unreadable` is that this morning's read of it failed. */
export const digestPlaceSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Its feed's address. */
  address: z.string(),
  latestSubject: z.string().nullable(),
  latestAt: z.iso.datetime().nullable(),
  unreadable: z.boolean(),
});
export type DigestPlace = z.infer<typeof digestPlaceSchema>;

/** Adding a place: the address as typed, which the server finds a feed for. */
export const addDigestPlaceSchema = z.object({ address: z.string().max(2_000) });
export type AddDigestPlace = z.infer<typeof addDigestPlaceSchema>;

/** The answer: the place with its name and latest story, or why it cannot be added, in words for a person. */
export const addedDigestPlaceSchema = z.discriminatedUnion('added', [
  z.object({ added: z.literal(true), place: digestPlaceSchema }),
  z.object({ added: z.literal(false), why: z.string() }),
]);
export type AddedDigestPlace = z.infer<typeof addedDigestPlaceSchema>;

/**
 * *Suggest places* ("Reading digest: you can add only sites you already know…", issue 2453): Claude proposes at most this many places,
 * the server checks them this many at once for this many seconds each, and shows at most `DIGEST_SUGGESTED_SHOWN`. An account may press it
 * `DIGEST_SUGGESTIONS_PER_HOUR` times an hour. Fewer than `DIGEST_SUGGESTED_FEW` shown, and the page says that little is left.
 */
export const DIGEST_SUGGESTED_PROPOSED = 12;
export const DIGEST_SUGGESTED_SHOWN = 6;
export const DIGEST_SUGGESTED_AT_ONCE = 6;
export const DIGEST_SUGGESTED_SECONDS = 5;
export const DIGEST_SUGGESTED_FEW = 3;
export const DIGEST_SUGGESTIONS_PER_HOUR = 10;

/** What a press sends: the words as they stand on the page, which may not be saved yet. The places already on the list are the server's own. */
export const suggestDigestPlacesSchema = z.object({ words: z.string().max(DIGEST_WANTS_LENGTH) });
export type SuggestDigestPlaces = z.infer<typeof suggestDigestPlacesSchema>;

/** One place proposed and checked: read just now, with news in the last 30 days, and not on the list. `address` is its feed's. */
export const suggestedDigestPlaceSchema = z.object({
  name: z.string(),
  address: z.string(),
  why: z.string(),
  latestSubject: z.string().nullable(),
  latestAt: z.iso.datetime().nullable(),
});
export type SuggestedDigestPlace = z.infer<typeof suggestedDigestPlaceSchema>;

/** Nothing is stored: the places, or why Claude was not asked or could not be, in words for a person. */
export const suggestedDigestPlacesSchema = z.discriminatedUnion('asked', [
  z.object({ asked: z.literal(true), places: z.array(suggestedDigestPlaceSchema).max(DIGEST_SUGGESTED_SHOWN) }),
  z.object({ asked: z.literal(false), why: z.string() }),
]);
export type SuggestedDigestPlaces = z.infer<typeof suggestedDigestPlacesSchema>;

/** A Panel a digest can fill: one of items, named `Dashboard › Panel`. */
export const digestPanelChoiceSchema = z.object({
  panelId: z.string(),
  dashboardId: z.string(),
  label: z.string(),
});
export type DigestPanelChoice = z.infer<typeof digestPanelChoiceSchema>;

/** The most emails one digest splits into stories, newest first. */
export const DIGEST_EMAILS_MOST = 100;
/** How many days back an email is read, for the first digest and for one that covers missed mornings. */
export const DIGEST_READ_DAYS = 7;
/** The hour a digest starts at, on the clock of the zone the device last sent. */
export const DIGEST_START_HOUR = 5;

/**
 * How the last digest went, for the line under *On* ("Reading digest: nothing reads the newsletters you added…", issue 2446).
 * `making` is one under way, `first` where none was made before; `made` and `failed` are the last one ended, at `at`.
 * `missed` is how many mailboxes it could not look through.
 */
export const digestLastSchema = z.object({
  state: z.enum(['making', 'made', 'failed']),
  first: z.boolean(),
  at: z.iso.datetime().nullable(),
  stories: z.number().int(),
  /** From how many places and how many newsletters the stories came. */
  places: z.number().int(),
  newsletters: z.number().int(),
  failure: z.string().nullable(),
  missed: z.number().int(),
});
export type DigestLast = z.infer<typeof digestLastSchema>;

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
      /** How the last digest went, or null where none was made or is under way. */
      last: digestLastSchema.nullable(),
    })
    .nullable(),
  panels: z.array(digestPanelChoiceSchema),
  dashboards: z.array(z.object({ dashboardId: z.string(), name: z.string() })),
  mailboxes: z.array(digestMailboxSchema),
  sources: z.array(digestSourceSchema).max(DIGEST_SOURCES_SHOWN),
  /** The places to watch, newest added first. */
  places: z.array(digestPlaceSchema).max(DIGEST_PLACES_MOST),
  /** Whether a mailbox that reads newsletters is connected in the Workspace. */
  hasConnection: z.boolean(),
  /** Whether this environment can read them: it holds a key for Claude, or the stand-in that answers in its place. Without, *Turn on* is off and nothing is looked through. */
  canRead: z.boolean(),
});
export type DigestPage = z.infer<typeof digestPageSchema>;

/** Whether the visitor is offered the page: everyone but the guest. */
export const digestOfferedSchema = z.object({ offered: z.boolean() });
export type DigestOffered = z.infer<typeof digestOfferedSchema>;

/** One place as Claude proposed it: its name, a feed's address and a site's address (either may be empty, not both), and why it fits. */
export interface Proposal {
  name: string;
  feed: string;
  site: string;
  why: string;
}

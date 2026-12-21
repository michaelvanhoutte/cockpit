import { z } from 'zod';

/**
 * What the Workspace's read says of an Item that is a story of the reading digest ("Reading digest: a story does not show its
 * article or newsletters and teaches nothing…", issue 2447): its thumb, the article it links to, and each newsletter it came in with
 * the email's subject, time and address. Found by Item id, so the read grows with the Items it carries and not with the stories
 * that have none. Nothing here names a connector: an email opens as the connector declares.
 */

/** A thumb: up is interesting, down is not (and dismisses the Item). No thumb is `null`. */
export const storyRatingSchema = z.enum(['up', 'down']);
export type StoryRating = z.infer<typeof storyRatingSchema>;

/** One email a story came in: the newsletter's name, the email's subject and time, and where its source shows it. */
export const storyMailSchema = z.object({
  name: z.string(),
  subject: z.string(),
  receivedAt: z.iso.datetime(),
  /** Where the source shows the email, where it gave an address; only an http(s) address is ever opened. */
  link: z.string().nullable(),
  /** The connector the email was read through and its id at that source: what phoneAddress needs to open it as the connector declares. */
  connectorId: z.string(),
  sourceRef: z.string(),
  /** A post of a place on the list, not an email: `name` is the place, `subject` the post's title and `link` the post or its discussion. */
  place: z.boolean().optional(),
  /** The votes a post had when the digest was made, where its place counts them (Hacker News). */
  votes: z.number().int().nullable().optional(),
});
export type StoryMail = z.infer<typeof storyMailSchema>;

export const digestStorySchema = z.object({
  itemId: z.string(),
  rating: storyRatingSchema.nullable(),
  /** The article's address, or null for a story the email holds whole. */
  link: z.string().nullable(),
  /** The email it came in first, then the emails of the stories that repeated it, oldest first. */
  mails: z.array(storyMailSchema),
});
export type DigestStory = z.infer<typeof digestStorySchema>;

/** The story of an Item, where the read carries one. */
export function storyOf(stories: readonly DigestStory[] | undefined, itemId: string): DigestStory | undefined {
  return stories?.find((story) => story.itemId === itemId);
}

/** The same lookup for a row drawn many times: stories by Item id. */
export function storiesByItem(stories: readonly DigestStory[] | undefined): ReadonlyMap<string, DigestStory> {
  return new Map((stories ?? []).map((story) => [story.itemId, story]));
}

/**
 * The site an article address is on, by its host without `www.`, and nothing looked up. Null for an address that is not an
 * `http` or `https` one, so a button never names, or opens, anything else.
 */
export function siteOf(link: string | null): string | null {
  if (link === null) return null;
  try {
    const url = new URL(link);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.replace(/^www\./i, '');
    return host === '' ? null : host;
  } catch {
    return null;
  }
}

/** Whether an address may be opened from a story: `http` or `https` only. */
export function isWebAddress(link: string | null): link is string {
  return siteOf(link) !== null;
}

/** The newsletters a story came in, each name once in the order told, joined as a row says them. */
export function newsletterNames(story: DigestStory): string {
  return [...new Set(story.mails.map((mail) => mail.name.trim()).filter((name) => name !== ''))].join(', ');
}

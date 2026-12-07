import { z } from 'zod';

/**
 * A guide is a one-time hint Cockpit shows an account once ("Getting
 * started: nothing remembers which tours an account has finished…", issue
 * 2190). The account remembers each guide it has
 * settled, and a settled guide never starts by itself again, on any device.
 * An unsettled guide has no row at all.
 */

/** The core guide of the driven tour, removed in issue 2240: no longer written, but still accepted, since deployed accounts hold its rows (an `existing` one keeps the hints from an account in use before there were guides). */
export const CORE_GUIDE = 'core';

/**
 * How a guide was settled. `existing` is written only by the store's one-time
 * change (`0145-guides-settled-for-existing`), for an account somebody had
 * already used; the other three are what a person does.
 */
export const GUIDE_HOWS = ['finished', 'skipped', 'seen', 'existing'] as const;
export const guideHowSchema = z.enum(GUIDE_HOWS);
export type GuideHow = z.infer<typeof guideHowSchema>;

/** The ways a person settles a guide, which *settle a guide* takes; never `existing`. */
export const SETTLED_BY_A_PERSON = ['finished', 'skipped', 'seen'] as const;
export const settledByAPersonSchema = z.enum(SETTLED_BY_A_PERSON);

/** The one-time hint on the first whiteboard an account opens at a desk (issue 2204). */
export const WHITEBOARD_GUIDE = 'whiteboard';
/** The one-time line on the first *How did it end?* an account is asked (issue 2204). */
export const ENDINGS_GUIDE = 'endings';
/** The one-time offer to connect mail (issue 2205). No longer written (issue 2239); the name stays accepted and a stored row still reads. */
export const CONNECT_MAIL_GUIDE = 'connect-mail';
/** The one-time "Filed" on an empty Inbox right after a new account's first filing (issue 2239). */
export const FIRST_FILED_GUIDE = 'first-filed';

/**
 * Every guide there is, which *settle a guide* takes and nothing else, so an
 * account holds at most one row per name here. A hint adds its name to this
 * list in the change that shows it. The snapshot reads names as plain text,
 * so a name later taken off this list still reads.
 */
export const GUIDE_NAMES = [CORE_GUIDE, WHITEBOARD_GUIDE, ENDINGS_GUIDE, CONNECT_MAIL_GUIDE, FIRST_FILED_GUIDE] as const;
export const guideNameSchema = z.enum(GUIDE_NAMES);
export type GuideName = z.infer<typeof guideNameSchema>;

/** One guide the account has settled, as the Workspace snapshot carries it. */
export const settledGuideSchema = z.object({
  name: z.string(),
  how: z.string(),
  settledAt: z.string(),
});
export type SettledGuide = z.infer<typeof settledGuideSchema>;

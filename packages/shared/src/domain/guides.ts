import { z } from 'zod';

/**
 * A guide is a tour or a one-time hint Cockpit shows an account once ("Getting
 * started: nothing remembers which tours an account has finished…", issue
 * 2190, a child of issue 2189). The account remembers each guide it has
 * settled, and a settled guide never starts by itself again, on any device.
 * An unsettled guide has no row at all.
 */

/** The core tour: one guide for the computer tour and the phone's first run (decision 5 of issue 2189). */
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

/**
 * How long a guide's name may be. Names are the app's own (`core`, a hint's
 * name), never typed by a person, so this only bounds what a request can make
 * the store hold.
 */
export const GUIDE_NAME_LENGTH = 64;
export const guideNameSchema = z.string().min(1).max(GUIDE_NAME_LENGTH);

/** One guide the account has settled, as the Workspace snapshot carries it. */
export const settledGuideSchema = z.object({
  name: z.string(),
  how: z.string(),
  settledAt: z.string(),
});
export type SettledGuide = z.infer<typeof settledGuideSchema>;

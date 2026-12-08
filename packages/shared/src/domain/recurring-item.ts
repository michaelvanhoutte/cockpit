import { z } from 'zod';
import { captureTimeZoneSchema, itemDescriptionSchema, itemTitleSchema, prioritySchema } from './item.js';
import { repeatRuleSchema } from './series.js';

/**
 * What the Recurring items window sent to make, or write whole, a recurring
 * item: the shape its two commands still carry, so a tab opened before the
 * window went is answered rather than refused unread ("Recurring items: ones
 * made in the Recurring items window do not follow the new chip…", issue 2236).
 */
export const recurringItemContentSchema = z.object({
  title: itemTitleSchema.refine((title) => title.length > 0, { message: 'A recurring item needs a title' }),
  description: itemDescriptionSchema,
  priority: prioritySchema.nullable(),
  panelIds: z.array(z.uuid()).max(50),
  repeat: repeatRuleSchema.extend({ timeZone: captureTimeZoneSchema }),
});

/** Why a change to a recurring item is refused, in the words the person is told. */
export const RECURRING_REFUSALS = {
  /** What the three commands of the Recurring items window are refused with, now that a schedule is set on the Item. */
  setOnTheItem: 'Recurring items are set on the Item now: open the Item and use ↻ Repeats.',
} as const;

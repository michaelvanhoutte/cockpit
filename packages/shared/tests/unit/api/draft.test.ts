import { describe, expect, it } from 'vitest';
import { draftAskedSchema, draftInNewChildAskedSchema, draftRequestSchema } from '../../../src/api/draft.js';

/**
 * L1: *Email in a new child…* names its click apart from `clickId` (issue
 * 1925), so a Worker from before it - whose schema is `draftAskedSchema`, which
 * is unchanged and needs `clickId` - refuses the request instead of ignoring the
 * new name and making the draft on the Item.
 */

const CLICK = '0190b6a2-7a6e-7c3d-9f00-000000000001';

describe('Triage', () => {
  describe('an older Worker refuses a draft in a new child rather than make it on the Item', () => {
    it('is refused by the version before, which would otherwise make the draft on the Item itself', () => {
      const asked = { newChildClickId: CLICK, sourceAccountId: 'sa-work' };

      expect(draftAskedSchema.safeParse(asked).success).toBe(false);
      expect(draftInNewChildAskedSchema.safeParse(asked).success).toBe(true);
      expect(draftRequestSchema.safeParse(asked).success).toBe(true);
    });

    it('still reads a draft on the Item as before, and refuses a request naming neither click', () => {
      expect(draftRequestSchema.safeParse({ sourceAccountId: 'sa-work' }).success).toBe(false);
      expect(draftRequestSchema.safeParse({ clickId: CLICK, sourceAccountId: 'sa-work' }).success).toBe(true);
    });
  });
});

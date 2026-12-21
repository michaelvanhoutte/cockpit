import { describe, expect, it } from 'vitest';
import { enrichmentJobSchema } from '../../../src/jobs/enrichment.js';

/**
 * L1: which queued clean-ups this release takes is the job's schema alone. A
 * connector's captures name it by its id, so no source has a trigger of its
 * own ("Store every connector Item under its connector id, old Gmail Items
 * included", issue 993); one this release does not know is refused at parse
 * and logged by the consumer, never run.
 */
describe('Capture', () => {
  describe('a note’s clean-up names what started it: the app, an app connection, or a connector by its id', () => {
    it.each([
      { situation: 'a capture in the app', triggeredBy: 'captured-in-app', taken: true },
      { situation: 'an app connection’s capture', triggeredBy: 'mcp', taken: true },
      { situation: 'a connector’s capture, by its id', triggeredBy: 'connector:gmail', taken: true },
      { situation: 'Gmail’s old check, by a name of its own', triggeredBy: 'gmail-check', taken: false },
    ])('started by $situation is taken: $taken', ({ triggeredBy, taken }) => {
      const job = {
        kind: 'clean-up-a-note',
        accountName: 'acct-1',
        itemId: '018f0000-0000-7000-8000-000000000001',
        triggeredBy,
      };

      expect(enrichmentJobSchema.safeParse(job).success).toBe(taken);
    });
  });
});

/** The morning digest's steps ("Reading digest: nothing reads the newsletters you added…", issue 2446): each names ids and nothing of an email. */
describe('Reading digest', () => {
  const UUID = '018f0000-0000-7000-8000-000000000001';

  describe('a step of a digest names the account, the Workspace, the run and the email by id', () => {
    it.each([
      { kind: 'split-a-newsletter', accountName: 'acct-1', workspaceId: 'ws-1', runId: UUID, editionId: UUID },
      { kind: 'read-places', accountName: 'acct-1', workspaceId: 'ws-1', runId: UUID },
      { kind: 'choose-stories', accountName: 'acct-1', workspaceId: 'ws-1', runId: UUID },
      { kind: 'mark-newsletters-read', accountName: 'acct-1', workspaceId: 'ws-1', sourceAccountId: UUID },
    ])('takes $kind', (job) => {
      expect(enrichmentJobSchema.safeParse(job).success).toBe(true);
    });

    it('refuses a split with no email, and a run that is not an id', () => {
      expect(enrichmentJobSchema.safeParse({ kind: 'split-a-newsletter', accountName: 'acct-1', workspaceId: 'ws-1', runId: UUID }).success).toBe(false);
      expect(enrichmentJobSchema.safeParse({ kind: 'choose-stories', accountName: 'acct-1', workspaceId: 'ws-1', runId: 'a subject line' }).success).toBe(false);
    });

    it('drops an address a place message was given, so none is ever carried', () => {
      const parsed = enrichmentJobSchema.parse({ kind: 'read-places', accountName: 'acct-1', workspaceId: 'ws-1', runId: UUID, address: 'https://secnotes.example/feed.xml' });

      expect(JSON.stringify(parsed)).not.toContain('secnotes');
    });

    it('drops any word of an email a message was given, so none is ever carried', () => {
      const parsed = enrichmentJobSchema.parse({ kind: 'split-a-newsletter', accountName: 'acct-1', workspaceId: 'ws-1', runId: UUID, editionId: UUID, subject: 'A secret subject', text: 'words' });

      expect(JSON.stringify(parsed)).not.toContain('secret');
      expect(Object.keys(parsed).sort()).toEqual(['accountName', 'editionId', 'kind', 'runId', 'workspaceId']);
    });
  });
});

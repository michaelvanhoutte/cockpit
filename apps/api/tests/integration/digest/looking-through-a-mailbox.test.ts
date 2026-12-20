import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env } from 'cloudflare:test';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inStoreAsItIs, inTheStore, seedRegister, startFromEmpty } from '../seed.js';
import { gmailAnswersWith, gmailCalls, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import {
  addsEvery,
  connectGmail,
  daysAgo,
  deliver,
  holdTheQueue,
  listedNames,
  looksRun,
  looksThroughTheMailbox,
  mailboxHolds,
  nextId,
  opensThePage,
  pageOf,
  post,
  queuedLooks,
  releaseTheQueue,
  type Mail,
} from './digest-world.js';
import { graphCalls } from '../graph.js';

/**
 * Integration level: the reading digest's look through a mailbox, through the real routes, queue handler and store, Gmail
 * faked at the network ("Reading digest: there is nowhere to say what to read…", issue 2445). What is under test is the
 * Worker's and the store's: the newsletters and emails a look writes, a step delivered twice, a mailbox that fails beside one
 * that does not, a connection gone meanwhile. Which emails are newsletters is the connector's
 * (packages/connectors/gmail/tests/unit/finding-newsletters.test.ts).
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  holdTheQueue();
  await issuerIsReachable();
});

afterEach(() => {
  releaseTheQueue();
  issuerIsForgotten();
});

const newsletter = (id: string, from: string, at = daysAgo(2), subject = `Issue ${id}`): Mail => ({ id, from, at, subject, newsletter: true });
const ordinary = (id: string): Mail => ({ id, from: 'Pieter Claes <pieter@example.com>', at: daysAgo(1), subject: 'Dinner?' });

const counts = () =>
  inTheStore((sql) => ({
    sources: [...sql.exec<{ n: number }>('SELECT count(*) AS n FROM digest_sources')][0]!.n,
    editions: [...sql.exec<{ n: number }>('SELECT count(*) AS n FROM digest_editions')][0]!.n,
  }));

describe('Reading digest', () => {
  describe('Looking through a mailbox lists the newsletters in it', () => {
    it('lists each newsletter with its latest subject, not added, and leaves ordinary mail out', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>', daysAgo(3), 'Why agents loop'), ordinary('o1')]);

      const page = await looksThroughTheMailbox();

      expect(page.sources).toMatchObject([{ name: 'Data Notes', address: 'news@datanotes.example', latestSubject: 'Why agents loop', added: false, account: 'anna@example.com' }]);
      expect(page.mailboxes).toMatchObject([{ connectorName: 'Gmail', account: 'anna@example.com', looking: false, failure: null }]);
    });

    it('lists a newsletter that arrives later and does not add it', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      const first = await looksThroughTheMailbox();
      await addsEvery(first);

      // The first look ended three days ago, and Weekly arrived after it.
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>'), newsletter('n2', 'Weekly <hello@weekly.example>', daysAgo(1))]);
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_at = ?, looked_until = ?', daysAgo(2), daysAgo(3)));
      const second = await looksThroughTheMailbox();

      expect(second.sources.map((one) => [one.name, one.added])).toEqual([
        ['Weekly', false],
        ['Data Notes', true],
      ]);
    });

    it('is the same newsletters and emails when looked twice', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>'), newsletter('n2', 'Weekly <hello@weekly.example>', daysAgo(1))]);
      await looksThroughTheMailbox();
      const once = await counts();

      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_at = ?', daysAgo(1)));
      await looksThroughTheMailbox();

      expect(once).toEqual({ sources: 2, editions: 2 });
      expect(await counts()).toEqual(once);
    });

    it('is the same newsletters and emails when a step is delivered twice', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      await opensThePage();
      const [step] = queuedLooks();

      await deliver(step!);
      const once = await counts();
      await deliver(step!);

      expect(once).toEqual({ sources: 1, editions: 1 });
      expect(await counts()).toEqual(once);
    });

    it('lists one address under two names as two newsletters', async () => {
      await connectGmail();
      mailboxHolds([newsletter('a', 'Daily <hello@shared.example>'), newsletter('b', 'Weekly <hello@shared.example>', daysAgo(3))]);

      const page = await looksThroughTheMailbox();

      expect(listedNames(page)).toEqual(['Daily <hello@shared.example>', 'Weekly <hello@shared.example>']);
    });

    it('lists the same newsletter in two mailboxes as two, each naming its account', async () => {
      await connectGmail('anna@example.com');
      await connectGmail('anna.work@example.com');
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);

      const page = await looksThroughTheMailbox();

      expect(page.sources.map((one) => [one.name, one.account]).sort()).toEqual([
        ['Data Notes', 'anna.work@example.com'],
        ['Data Notes', 'anna@example.com'],
      ]);
    });

    it('lists another Workspace’s newsletters there and not here', async () => {
      await alsoWorkspaces();
      await connectGmail('anna@example.com', 'ws-atlas');
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);

      const there = await looksThroughTheMailbox('ws-atlas');
      const here = await pageOf();

      expect(there.sources).toHaveLength(1);
      expect(here.body.sources).toEqual([]);
      expect(here.body.hasConnection).toBe(false);
    });
  });

  describe('A look is bounded and goes on from where it stopped', () => {
    it('reaches back 30 days on a first look and not further', async () => {
      await connectGmail();
      mailboxHolds([newsletter('recent', 'Recent <recent@x.example>', daysAgo(29)), newsletter('old', 'Old <old@x.example>', daysAgo(31))]);

      const page = await looksThroughTheMailbox();

      expect(listedNames(page)).toEqual(['Recent <recent@x.example>']);
    });

    it('goes through several steps, the next starting where the last stopped', async () => {
      await connectGmail();
      mailboxHolds(Array.from({ length: 450 }, (_, n) => newsletter(`n${n}`, `Sender ${n} <s${n}@x.example>`, new Date(new Date().getTime() - (n + 1) * 60_000).toISOString()))); // clock-ok: the look is counted from the real clock

      await opensThePage();
      const steps = await looksRun();

      expect(steps).toBe(3);
      expect(await counts()).toEqual({ sources: 450, editions: 450 });
    });

    it('ends a first look after 1,000 emails looked at', async () => {
      await connectGmail();
      mailboxHolds(Array.from({ length: 1_050 }, (_, n) => newsletter(`n${n}`, `Sender ${n} <s${n}@x.example>`, new Date(new Date().getTime() - (n + 1) * 60_000).toISOString()))); // clock-ok: the look is counted from the real clock

      await opensThePage();
      await looksRun();

      expect((await counts()).editions).toBe(1_000);
      expect((await pageOf()).body.mailboxes[0]!.looking).toBe(false);
    });

    it('lets a later look run to the end of its period, past 1,000 emails', async () => {
      await connectGmail();
      mailboxHolds([newsletter('first', 'First <first@x.example>', daysAgo(3))]);
      await looksThroughTheMailbox();
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_at = ?, looked_until = ?', daysAgo(2), daysAgo(3)));
      mailboxHolds(Array.from({ length: 1_050 }, (_, n) => newsletter(`n${n}`, `Sender ${n} <s${n}@x.example>`, new Date(new Date().getTime() - (n + 1) * 60_000).toISOString()))); // clock-ok: the look is counted from the real clock

      await looksThroughTheMailbox();

      expect((await counts()).editions).toBe(1_051);
    });

    it('starts a later look one hour before the last one ended', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      await looksThroughTheMailbox();
      const ended = daysAgo(3);
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_at = ?, looked_until = ?', daysAgo(2), ended));
      gmailCalls.length = 0;

      await looksThroughTheMailbox();

      const asked = gmailCalls.filter((call) => call.startsWith('messages?')).map((call) => decodeURIComponent(new URL(call, 'http://gmail.test/').searchParams.get('q') ?? ''));
      expect(asked[0]).toContain(`after:${Math.floor((Date.parse(ended) - 3_600_000) / 1000)} `);
    });

    it('forgets an email nobody split once it is 30 days old, and keeps one that was split', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      await looksThroughTheMailbox();
      await inTheStore((sql) => {
        const source = [...sql.exec<{ id: string }>('SELECT id FROM digest_sources')][0]!.id;
        for (const [id, split] of [
          ['old-unsplit', null],
          ['old-split', daysAgo(5)],
        ] as const) {
          sql.exec(
            `INSERT INTO digest_editions (id, tenant_id, workspace_id, source_id, source_ref, subject, received_at, link, split_at, created_at)
             VALUES (?, ?, ?, ?, ?, 'Old', ?, 'https://mail.example/old', ?, ?)`,
            id, ACCOUNT_NAME, WORKSPACE_ID, source, id, daysAgo(31), split, daysAgo(31),
          );
        }
        sql.exec('UPDATE digest_mailboxes SET looked_at = ?', daysAgo(1));
      });

      await looksThroughTheMailbox();

      const left = await inTheStore((sql) => [...sql.exec<{ id: string }>("SELECT id FROM digest_editions WHERE id LIKE 'old-%'")].map((row) => row.id));
      expect(left).toEqual(['old-split']);
    });
  });

  describe('A mailbox that fails is named and the others are listed', () => {
    it('lists the other mailbox’s newsletters, keeps the failure in words for a person, and starts the next look from the same place', async () => {
      await connectGmail('anna@example.com');
      await connectGmail('anna.work@example.com');
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      await looksThroughTheMailbox();
      const lookedUntil = () => inTheStore((sql) => Object.fromEntries([...sql.exec<{ external_account_key: string; looked_until: string }>('SELECT external_account_key, looked_until FROM digest_mailboxes')].map((row) => [row.external_account_key, row.looked_until])));
      const until = await lookedUntil();
      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_at = ?', daysAgo(1)));

      gmailAnswersWith(503, (call) => call.startsWith('messages?'), { once: true });
      const failed = await looksThroughTheMailbox();

      expect(failed.mailboxes.map((one) => [one.account, one.failure === null ? null : /Gmail/.test(one.failure)])).toEqual([
        ['anna@example.com', true],
        ['anna.work@example.com', null],
      ]);
      expect(failed.sources).toHaveLength(2);
      const kept = await lookedUntil();
      expect(kept['anna@example.com']).toBe(until['anna@example.com']);
      expect(kept['anna.work@example.com']).not.toBe(until['anna.work@example.com']);

      await inTheStore((sql) => sql.exec('UPDATE digest_mailboxes SET looked_at = ?', daysAgo(1)));
      const mended = await looksThroughTheMailbox();
      expect(mended.mailboxes.map((one) => one.failure)).toEqual([null, null]);
    });
  });

  describe('A connection that goes mid-look stops the look', () => {
    it('writes nothing more once disconnected, and the added newsletters are still added once connected again', async () => {
      const connection = await connectGmail();
      mailboxHolds([
        newsletter('keep', 'Keeper <keep@x.example>', new Date(new Date().getTime() - 30_000).toISOString()), // clock-ok: the look is counted from the real clock
        ...Array.from({ length: 250 }, (_, n) => newsletter(`n${n}`, `Sender ${n} <s${n}@x.example>`, new Date(new Date().getTime() - (n + 2) * 60_000).toISOString())), // clock-ok: the look is counted from the real clock
      ]);
      await opensThePage();
      const [first] = queuedLooks();
      await deliver(first!);
      const written = await counts();
      const added = (await pageOf()).body.sources.find((one) => one.name === 'Keeper')!;
      expect((await post('set_newsletter_read', { sourceId: added.id, read: true })).status).toBe(200);

      expect((await post('disconnect_source_account', { sourceAccountId: connection })).status).toBe(200);
      await looksRun();

      expect(await counts()).toEqual(written);
      expect((await pageOf()).body.sources).toEqual([]);
      await connectGmail();
      expect((await pageOf()).body.sources.find((one) => one.name === 'Keeper')?.added).toBe(true);
    });
  });

  describe('A connector that does not read newsletters is never asked', () => {
    it('starts no look for it and asks neither Gmail nor Outlook', async () => {
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO connector_accounts (id, tenant_id, workspace_id, connector_id, external_account_key, display_name,
             encrypted_credential, credential_nonce, connected_at, updated_at)
           VALUES (?, ?, ?, 'outlook', 'anna@example.com', 'Anna', 'sealed', 'nonce', ?, ?)`,
          nextId(), ACCOUNT_NAME, WORKSPACE_ID, daysAgo(5), daysAgo(5),
        ),
      );
      const gmailBefore = gmailCalls.length;
      const graphBefore = graphCalls.length;

      const started = await opensThePage();
      await looksRun();

      expect(started).toBe(0);
      expect((await pageOf()).body).toMatchObject({ hasConnection: false, mailboxes: [] });
      expect(gmailCalls.length).toBe(gmailBefore);
      expect(graphCalls.length).toBe(graphBefore);
    });
  });

  describe('The reading digest is offered everywhere but to the guest', () => {
    it('is offered to a signed-in visitor, with or without the switch', async () => {
      expect(((await (await asUser('http://cockpit.test/v1/digest/offered')).json()) as { offered: boolean }).offered).toBe(true);

      env.DIGEST_STAND_IN = '';

      expect(((await (await asUser('http://cockpit.test/v1/digest/offered')).json()) as { offered: boolean }).offered).toBe(true);
      expect((await pageOf()).status).toBe(200);
    });

    it('says it cannot read newsletters where there is no key and no stand-in, and looks through nothing', async () => {
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      env.DIGEST_STAND_IN = '';
      const gmailBefore = gmailCalls.length;

      const look = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/digest/look`, { method: 'POST' });
      const turnOn = await post('turn_on_digest', { wants: 'agents', most: 10, outside: 2, categories: [], timeZone: 'UTC', panel: { kind: 'new-dashboard', panelId: nextId(), dashboardId: nextId(), dashboardName: 'Reading' } });
      await looksRun();

      expect([look.status, turnOn.status]).toEqual([409, 409]);
      expect((await pageOf()).body.canRead).toBe(false);
      expect(queuedLooks()).toEqual([]);
      expect(gmailCalls.length).toBe(gmailBefore);
      expect(await counts()).toEqual({ sources: 0, editions: 0 });
    });

    it('says it can read newsletters where the stand-in is set', async () => {
      expect((await pageOf()).body.canRead).toBe(true);
    });

    it('refuses the guest everything, though the switch is set, and stores nothing', async () => {
      const back = await SELF.fetch('http://cockpit.test/v1/sign-in/guest', { redirect: 'manual' });
      const cookie = back.headers.getSetCookie().map((one) => one.split(';')[0]!).find((one) => one.startsWith('cockpit_session='))!;
      const workspaces = (await (await SELF.fetch('http://cockpit.test/v1/workspaces', { headers: { cookie } })).json()) as { workspaces: { id: string }[] };
      const workspaceId = workspaces.workspaces[0]!.id;

      const page = await SELF.fetch(`http://cockpit.test/v1/workspaces/${workspaceId}/digest`, { headers: { cookie } });
      const turnOn = await SELF.fetch('http://cockpit.test/v1/commands/turn_off_digest', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: nextId(), issuedAt: daysAgo(0), workspaceId }),
      });
      const offered = (await (await SELF.fetch('http://cockpit.test/v1/digest/offered', { headers: { cookie } })).json()) as { offered: boolean };

      expect([page.status, turnOn.status, offered.offered]).toEqual([403, 403, false]);
      expect(await inStoreAsItIs(GUEST_ACCOUNT_NAME, (sql) => [...sql.exec('SELECT * FROM commands WHERE name LIKE \'%digest%\'')].length)).toBe(0);
    });
  });
});

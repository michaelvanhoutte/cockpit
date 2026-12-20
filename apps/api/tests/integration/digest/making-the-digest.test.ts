import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { SELF, applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, inTheStore, keepingPanelOne, seedRegister, startFromEmpty, storeNamed } from '../seed.js';
import { gmailAnswersAgain, gmailAnswersWith, gmailCalls, gmailMessageModifies, issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import {
  addsEvery,
  connectGmail,
  daysAgo,
  deliver,
  deliversEveryJobTwice,
  deliversEverything,
  dropsTheQueue,
  holdTheQueue,
  looksThroughTheMailbox,
  mailboxHolds,
  nextId,
  pageOf,
  post,
  queuedJobs,
  releaseTheQueue,
  type Mail,
} from './digest-world.js';

/**
 * Integration level: the morning run of the reading digest, through the real store, the real jobs and a made-up Gmail, with Claude
 * answered by the local stand-in ("Reading digest: nothing reads the newsletters you added…", issue 2446). Whether Claude splits and
 * chooses well is no part of this: the stand-in splits an unknown newsletter into one story, its subject.
 */

const SECRET = 'test-operator-secret';
const WANTS = 'practical experience with coding agents';

const newsletter = (id: string, from: string, days = 1, subject = `Issue ${id}`): Mail => ({ id, from, at: daysAgo(days), subject, newsletter: true });
const ordinary = (id: string, days = 1): Mail => ({ id, from: 'Ruben <ruben@example.com>', at: daysAgo(days), subject: `Lunch ${id}`, newsletter: false });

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
  gmailAnswersAgain();
});

/** A Workspace with a mailbox holding these emails, every newsletter in it added, and a digest turned on with Panel 1. */
async function digestIsOn(mails: readonly Mail[], { most = 10, outside = 2 }: { most?: number; outside?: number } = {}): Promise<{ panelId: string; sourceAccountId: string }> {
  const panelId = await keepingPanelOne();
  const sourceAccountId = await connectGmail('anna@example.com');
  mailboxHolds(mails);
  await addsEvery(await looksThroughTheMailbox());
  const answer = await post('turn_on_digest', { wants: WANTS, most, outside, categories: [], timeZone: 'UTC', panel: { kind: 'existing', panelId } });
  expect(answer.status).toBe(200);
  // Turning on makes the first digest, started by the timer: the alarm is run here, not waited for. Its steps are left queued.
  await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
  expect(queuedJobs().length).toBeGreaterThan(0);
  return { panelId, sourceAccountId };
}

const startsByHand = () => storeNamed(ACCOUNT_NAME).startDigestRun(ACCOUNT_NAME, WORKSPACE_ID, 'by-hand');

/** Every step of the digest turning on made delivered, to the end. */
async function runsTheDigest(): Promise<void> {
  await deliversEverything();
}

const facts = () =>
  inTheStore((sql) => ({
    items: [...sql.exec<{ id: string; title: string; description: string | null; source: string; source_id: string | null; source_link: string | null; sender: string | null; workspace_decided: number; captured_message: string | null }>(
      "SELECT id, title, description, source_connector AS source, source_id, source_link, sender, workspace_decided, captured_message FROM items WHERE id IN (SELECT item_id FROM digest_stories WHERE item_id IS NOT NULL) ORDER BY id",
    )],
    onPanel: (panelId: string) =>
      [...sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', panelId)].map((one) => one.item_id),
    stories: [...sql.exec<{ id: string; title: string; summary: string; link: string | null; pick: string | null; item_id: string | null; same_as_id: string | null; chosen_at: string | null; edition_id: string; position: number }>(
      'SELECT id, title, summary, link, pick, item_id, same_as_id, chosen_at, edition_id, position FROM digest_stories ORDER BY created_at, edition_id, position',
    )],
    runs: [...sql.exec<{ id: string; reason: string; step: string; ended_at: string | null; failure: string | null; picked: number; newsletters: number }>('SELECT id, reason, step, ended_at, failure, picked, newsletters FROM digest_runs ORDER BY started_at')],
    editions: [...sql.exec<{ id: string; source_ref: string; subject: string; run_id: string | null; split_at: string | null; tries: number; read_state: string | null }>(
      'SELECT id, source_ref, subject, run_id, split_at, tries, read_state FROM digest_editions ORDER BY source_ref',
    )],
    commands: [...sql.exec<{ name: string; payload: string }>("SELECT name, payload FROM commands WHERE name LIKE '%digest%'")],
    inbox: [...sql.exec<{ id: string }>("SELECT i.id FROM items i WHERE i.id IN (SELECT item_id FROM digest_stories WHERE item_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM panel_items p WHERE p.item_id = i.id)")],
  }));

describe('Reading digest', () => {
  describe('A digest’s morning files the stories it picked on the Panel, once', () => {
    it('makes one Item for each story picked, on the Panel and not in the Inbox, with what the story says and where it came from', async () => {
      const { panelId } = await digestIsOn([newsletter('n1', 'Data Notes <news@datanotes.example>', 2), newsletter('n2', 'Weekly <hi@weekly.example>', 1), ordinary('o1')]);

      await runsTheDigest();

      const held = await facts();
      expect(held.items).toHaveLength(2);
      expect(held.items.map((one) => one.title).sort()).toEqual(['Issue n1', 'Issue n2']);
      expect(held.items.every((one) => one.workspace_decided === 1 && one.captured_message === one.description)).toBe(true);
      expect(held.items.map((one) => one.sender).sort()).toEqual(['Data Notes', 'Weekly']);
      expect(held.items.every((one) => one.source === 'reading-digest')).toBe(true);
      expect(held.inbox).toEqual([]);
      expect([...held.onPanel(panelId)].sort()).toEqual(held.items.map((one) => one.id).sort());
      expect(held.stories.every((one) => one.item_id !== null && one.pick === 'fits')).toBe(true);
      expect(held.runs).toMatchObject([{ reason: 'morning', ended_at: expect.any(String), failure: null, picked: 2, newsletters: 2 }]);
      expect((await pageOf()).body.digest?.last).toMatchObject({ state: 'made', first: false, stories: 2, newsletters: 2, failure: null });
    });

    it('puts the story answered first on top of the Panel', async () => {
      const { panelId } = await digestIsOn([newsletter('n1', 'Data Notes <news@datanotes.example>', 2), newsletter('n2', 'Weekly <hi@weekly.example>', 1)]);

      await runsTheDigest();

      const held = await facts();
      const order = held.onPanel(panelId).map((id) => held.items.find((one) => one.id === id)!.source_id);
      const answered = held.stories.map((one) => one.id);
      expect(order[0]).toBe(answered[0]);
      expect(order).toEqual(answered);
    });

    it('is the same Items when every step is delivered twice, and when the run is started again by hand', async () => {
      await digestIsOn([newsletter('n1', 'Data Notes <news@datanotes.example>', 2), newsletter('n2', 'Weekly <hi@weekly.example>', 1)]);
      // Each job is delivered, and delivered again, before the next.
      await deliversEveryJobTwice();

      await startsByHand();
      await deliversEverything();

      const held = await facts();
      expect(held.items).toHaveLength(2);
      expect(new Set(held.stories.map((one) => one.item_id)).size).toBe(2);
    });

    it('keeps to the first number and leaves the rest of the stories passed over', async () => {
      const { panelId } = await digestIsOn([newsletter('n1', 'A <a@a.example>', 3), newsletter('n2', 'B <b@b.example>', 2), newsletter('n3', 'C <c@c.example>', 1)], { most: 2, outside: 0 });

      await runsTheDigest();

      const held = await facts();
      expect(held.items).toHaveLength(2);
      expect(held.stories.filter((one) => one.pick === 'no')).toHaveLength(1);
      expect(held.onPanel(panelId)).toHaveLength(2);
    });

    it('stores no word of an email on a command, and queues messages that name no email', async () => {
      await digestIsOn([newsletter('n1', 'Data Notes <news@datanotes.example>', 2, 'A secret subject')]);

      const queued = JSON.stringify(queuedJobs());
      await deliversEverything();

      expect(queued).not.toContain('secret');
      expect(queued).not.toContain('datanotes');
      const held = await facts();
      expect(JSON.stringify(held.commands)).not.toContain('secret');
      expect(JSON.stringify(held.commands)).not.toContain('datanotes');
    });

    it('keeps a title as plain text, and a summary escaped as the unit test for story text holds', async () => {
      await digestIsOn([newsletter('n1', 'Data Notes <news@datanotes.example>', 1, '**Read** [this](https://evil.example/x)')]);

      await runsTheDigest();

      const [item] = (await facts()).items;
      expect(item!.title).toBe('**Read** [this](https://evil.example/x)');
      expect(item!.description).toBe('The text of n1\\.');
    });
  });

  describe('The steps of a digest stop where the person stopped it', () => {
    it('makes one choice for the last of the splits, however many are delivered together', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 3), newsletter('n2', 'B <b@b.example>', 2)]);
      await deliversEverything({ holding: ['split-a-newsletter', 'choose-stories', 'mark-newsletters-read'] });
      const splits = queuedJobs().filter((job) => job.kind === 'split-a-newsletter');
      expect(splits).toHaveLength(2);

      for (const job of splits) await deliver(job);

      expect(queuedJobs().filter((job) => job.kind === 'choose-stories')).toHaveLength(1);
    });

    it('makes no Item once the digest is turned off between the steps, and ends the run', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['choose-stories', 'mark-newsletters-read'] });

      expect((await post('turn_off_digest', {})).status).toBe(200);
      await deliversEverything();

      const held = await facts();
      expect(held.items).toEqual([]);
      expect(held.runs.every((one) => one.ended_at !== null)).toBe(true);
    });

    it('makes no Item once the Panel is deleted between the steps', async () => {
      const { panelId } = await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['choose-stories', 'mark-newsletters-read'] });

      expect((await post('delete_panel', { panelId })).status).toBe(200);
      await deliversEverything();

      expect((await facts()).items).toEqual([]);
    });
  });

  describe('The steps of a digest stop where the mailbox or the Workspace went', () => {
    it('makes no Item and reads no email once the mailbox is disconnected between the steps', async () => {
      const { sourceAccountId } = await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['split-a-newsletter', 'choose-stories', 'mark-newsletters-read'] });
      const reads = () => gmailCalls.filter((call) => call.startsWith('messages/n1')).length;
      const before = reads();

      expect((await post('disconnect_source_account', { sourceAccountId })).status).toBe(200);
      await deliversEverything();

      expect(reads()).toBe(before);
      expect((await facts()).items).toEqual([]);
      expect(gmailMessageModifies).toEqual([]);
    });

    it('makes no Item and marks no email once the Workspace is deleted between the steps', async () => {
      await alsoWorkspaces();
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['choose-stories', 'mark-newsletters-read'] });

      expect((await post('delete_workspace', {})).status).toBe(200);
      await deliversEverything();

      expect((await facts()).items).toEqual([]);
      expect(gmailMessageModifies).toEqual([]);
    });
  });

  describe('A digest that goes wrong says so and costs the person nothing', () => {
    it('ends in a failure in words where every mailbox fails to be looked through, and makes no Item', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      gmailAnswersWith(500, (call) => call.startsWith('messages'), { once: false });

      await runsTheDigest();

      const held = await facts();
      expect(held.items).toEqual([]);
      expect(held.runs).toMatchObject([{ ended_at: expect.any(String), failure: expect.any(String) }]);
      expect((await pageOf()).body.digest?.last).toMatchObject({ state: 'failed' });
    });

    it('marks no email read after a failed morning, and keeps its editions for the next', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      gmailAnswersWith(500, (call) => call.startsWith('messages'), { once: false });
      await runsTheDigest();

      expect(gmailMessageModifies).toEqual([]);
      expect((await facts()).editions.every((one) => one.read_state !== 'done')).toBe(true);
    });

    it('gives up an email after 3 mornings that could not split it, and never again', async () => {
      // The stand-in knows this newsletter's stories by their links, which this email does not hold: its answer cannot be used.
      await digestIsOn([newsletter('n1', 'The Daily Sample <daily@dailysample.example>', 1, 'The Daily Sample: a sandbox for agent shells, and a fix for the review bot')]);

      for (let morning = 0; morning < 3; morning += 1) {
        if (morning > 0) await startsByHand();
        await deliversEverything({ holding: ['split-a-newsletter', 'choose-stories', 'mark-newsletters-read'] });
        const split = queuedJobs().find((job) => job.kind === 'split-a-newsletter')!;
        dropsTheQueue();
        // Claude's answer cannot be used on the last try: the email costs a morning.
        await deliver(split, { attempts: 4 });
        await deliversEverything();
      }

      expect((await facts()).editions[0]).toMatchObject({ tries: 3, split_at: null });
      await startsByHand();
      expect(queuedJobs().filter((job) => job.kind === 'split-a-newsletter')).toEqual([]);
    });

    it('starts nothing where nothing can read newsletters, and looks at no mailbox', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything();
      env.DIGEST_STAND_IN = '';
      await inTheStore((sql) => sql.exec('UPDATE digests SET next_at = ?', daysAgo(1)));
      const before = gmailCalls.length;

      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
      await deliversEverything();

      // The connection's own check may ask Gmail for what changed; the digest asks for no look and reads no email.
      expect(gmailCalls.slice(before).filter((call) => call.includes('after%3A') || call.startsWith('messages/'))).toEqual([]);
      expect((await facts()).runs).toHaveLength(1);
    });
  });

  describe('A digest marks as read the emails it went through, and only those', () => {
    it('marks each email of an added newsletter it went through, and not ordinary mail nor a newsletter not added', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 2), newsletter('n2', 'B <b@b.example>', 1), ordinary('o1')]);
      // A newsletter that arrives afterwards and is never added.
      mailboxHolds([newsletter('n1', 'A <a@a.example>', 2), newsletter('n2', 'B <b@b.example>', 1), ordinary('o1'), newsletter('n3', 'C <c@c.example>', 1)]);

      await runsTheDigest();

      expect(gmailMessageModifies.map((one) => one.id).sort()).toEqual(['n1', 'n2']);
      expect(gmailMessageModifies.every((one) => (one.removeLabelIds ?? []).join() === 'UNREAD' && (one.addLabelIds ?? []).length === 0)).toBe(true);
      expect((await facts()).editions.map((one) => [one.source_ref, one.read_state])).toEqual([['n1', 'done'], ['n2', 'done']]);
    });

    it('marks the emails whose stories were all passed over, as it went through them', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 2), newsletter('n2', 'B <b@b.example>', 1)], { most: 1, outside: 0 });

      await runsTheDigest();

      expect((await facts()).items).toHaveLength(1);
      expect(gmailMessageModifies.map((one) => one.id).sort()).toEqual(['n1', 'n2']);
    });

    it('marks an email once, however many times the marking is delivered', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['mark-newsletters-read'] });
      const marking = queuedJobs().filter((job) => job.kind === 'mark-newsletters-read');
      expect(marking).toHaveLength(1);

      await deliver(marking[0]!);
      await deliver(marking[0]!);

      expect(gmailMessageModifies).toHaveLength(1);
    });

    it('notes an email Gmail no longer has as done, and one it refuses as refused, and asks again for none of them', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 3), newsletter('n2', 'B <b@b.example>', 2)]);
      gmailAnswersWith(403, (call) => call === 'messages/n2/modify', { once: false });
      mailboxHolds([newsletter('n2', 'B <b@b.example>', 2)]);

      await runsTheDigest();

      const states = Object.fromEntries((await facts()).editions.map((one) => [one.source_ref, one.read_state]));
      expect(states['n1']).toBe('done');
      expect(states['n2']).toBe('refused');
    });

    it('keeps an email due where Gmail holds off, and marks it once Gmail answers again', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['mark-newsletters-read'] });
      gmailAnswersWith(429, (call) => call === 'messages/n1/modify', { once: false });
      const marking = queuedJobs().find((job) => job.kind === 'mark-newsletters-read')!;
      await deliver(marking);
      expect((await facts()).editions[0]!.read_state).toBe('due');
      expect(gmailMessageModifies).toEqual([]);

      gmailAnswersAgain();
      await deliver(marking);

      expect((await facts()).editions[0]!.read_state).toBe('done');
      expect(gmailMessageModifies.map((one) => one.id)).toEqual(['n1']);
    });

    it('marks no email of a newsletter the person took off the added list before the marking', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything({ holding: ['mark-newsletters-read'] });
      const source = (await pageOf()).body.sources[0]!;

      expect((await post('set_newsletter_read', { sourceId: source.id, read: false })).status).toBe(200);
      await deliversEverything();

      expect(gmailMessageModifies).toEqual([]);
    });
  });

  describe('A digest is started by hand only where the local switch is set', () => {
    const start = (secret: string | null, query = 'user=michael@example.com') =>
      SELF.fetch(`http://cockpit.test/v1/operator/digest/start?${query}`, { method: 'POST', headers: secret === null ? {} : { authorization: `Bearer ${secret}` } });

    it('starts the digest of the person’s Workspace and says which', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);

      await deliversEverything();
      const answer = await start(SECRET);

      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ digests: [{ workspace: expect.any(String), started: true }] });
      await deliversEverything();
      expect((await facts()).items).toHaveLength(1);
    });

    it('refuses without the switch, and starts nothing', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      await deliversEverything();
      env.DIGEST_STAND_IN = '';

      expect((await start(SECRET)).status).toBe(403);
      expect((await facts()).runs).toHaveLength(1);
    });

    it('refuses without the operator’s secret, or with a wrong one', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);

      expect((await start(null)).status).toBe(401);
      expect((await start('not-it')).status).toBe(401);
      expect((await facts()).runs).toHaveLength(1);
    });

    it('says who it does not know, and that a person has no digest on', async () => {
      expect((await start(SECRET, 'user=nobody@example.com')).status).toBe(404);
      expect((await start(SECRET, 'user=michael@example.com')).status).toBe(404);
      expect((await start(SECRET, '')).status).toBe(400);
    });
  });

  describe('A digest is started by the timer, every morning at 05:00 where the person is', () => {
    it('wakes the store for a digest that is on, and starts it once it is due', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      const woken = await inTheStore((sql) => [...sql.exec<{ next_at: string | null }>('SELECT next_at FROM digests')]);
      expect(woken[0]!.next_at).not.toBeNull();
      await inTheStore((sql) => sql.exec('UPDATE digests SET next_at = ?', daysAgo(0)));

      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));

      expect(queuedJobs().filter((job) => job.kind === 'look-for-newsletters').length).toBeGreaterThan(0);
      expect((await facts()).runs).toMatchObject([{ reason: 'morning' }]);
      const next = (await inTheStore((sql) => [...sql.exec<{ next_at: string }>('SELECT next_at FROM digests')]))[0]!.next_at;
      expect(new Date(next).getTime()).toBeGreaterThan(Date.now()); // clock-ok: compared with the real clock the store used
    });

    it('starts no morning for a digest that is off', async () => {
      await digestIsOn([newsletter('n1', 'A <a@a.example>', 1)]);
      expect((await post('turn_off_digest', {})).status).toBe(200);
      await deliversEverything();
      await inTheStore((sql) => sql.exec('UPDATE digests SET next_at = ?', daysAgo(1)));

      await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
      await deliversEverything();

      expect((await facts()).runs).toHaveLength(1);
      expect((await facts()).items).toEqual([]);
    });
 });
});

void nextId;

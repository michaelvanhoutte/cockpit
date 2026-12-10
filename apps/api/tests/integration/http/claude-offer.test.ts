import { beforeEach, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { claudeOfferSchema, sendPlanSchema, type CommandPayload } from '@cockpit/shared';
import { createAccountDb } from '../../../src/accounts/client.js';
import { earlierUnansweredSendQuery, latestSendOfItemQuery, unansweredLabelsQuery } from '../../../src/accounts/repo.js';
import { ACCOUNT_NAME, OTHER_USER_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, storeNamed } from '../seed.js';
import { aModelThatReads, captureANote, labelling, nextId, postChange, restating } from './note-cleanup.support.js';

/**
 * L2: how a start comes to exist, and what the window opens with ("Send to Claude: a
 * way of starting used on every send has to be typed every time…", issue 2144),
 * through the real Worker and the real store, with the model faked at the network
 * boundary. The label is the model's and the offer is the store's: an earlier send
 * that asked the same and has no answer. That the real model gives two wordings of
 * one ask one label is the contract tier's (tests/contract/label-an-ask.v1.test.ts);
 * the prompt, the order of the starts and what a refused line says are pure
 * (packages/shared/tests/unit/domain/claude-start.test.ts).
 */

aModelThatReads();

beforeEach(async () => {
  await alsoWorkspaces();
});

let tick = 0;
/** Each send a minute after the last, so which came earlier is never in doubt. */
const issuedAt = () => new Date(Date.parse('2026-12-04T10:00:00.000Z') + ++tick * 60_000).toISOString();
const envelope = () => ({ commandId: nextId(), issuedAt: issuedAt(), workspaceId: WORKSPACE_ID });

async function anItem(message = 'Let a Filter panel show what is due next week'): Promise<string> {
  const itemId = nextId();
  // Captured with no key, so the capture queues no reading: the reading would run on the Worker's real queue after the case that
  // wanted it has ended, and rewrite the words the case asks about. Only the send's own calls (restating, labelling) spend the key.
  const key = env.ANTHROPIC_API_KEY ?? '';
  env.ANTHROPIC_API_KEY = '';
  try {
    await captureANote({ itemId, message });
  } finally {
    env.ANTHROPIC_API_KEY = key;
  }
  return itemId;
}

type Send = Partial<Pick<CommandPayload<'send_item_to_claude'>, 'startId' | 'typedLine' | 'destination'>>;

/** One send of an Item to Claude, as the window records it. */
async function sentTo(itemId: string, extra: Send = {}): Promise<string> {
  const runId = nextId();
  const res = await postChange('send_item_to_claude', { ...envelope(), itemId, runId, destination: 'code', folder: '', ...extra });
  expect(res.status).toBe(200);
  return runId;
}

/** An Item sent with a line typed above its words. */
async function sentWith(line: string | undefined, extra: Send = {}): Promise<{ itemId: string; runId: string }> {
  const itemId = await anItem();
  return { itemId, runId: await sentTo(itemId, { ...(line === undefined ? {} : { typedLine: line }), ...extra }) };
}

async function offerFor(runId: string, userId?: string) {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/claude-runs/${runId}/offer`, { method: 'POST' }, userId);
  return { status: res.status, body: res.status === 200 ? claudeOfferSchema.parse(await res.json()) : null };
}

async function answered(runIds: string[]) {
  return inTheStore((sql) => sql.exec<{ id: string; offer_answer: string | null }>(`SELECT id, offer_answer FROM agent_runs WHERE id IN (${runIds.map(() => '?').join(', ')}) ORDER BY started_at`, ...runIds).toArray().map((row) => row.offer_answer));
}

const labelOf = (runId: string) => inTheStore((sql) => sql.exec<{ ask_label: string | null }>('SELECT ask_label FROM agent_runs WHERE id = ?', runId).one().ask_label);

const startsHeld = () =>
  inTheStore((sql) => sql.exec<{ id: string; label: string; line: string; destination: string; folder: string | null }>('SELECT id, label, line, destination, folder FROM claude_starts').toArray());

async function savedStart(label = 'Scope', line = 'run scoping on') {
  const startId = nextId();
  const first = await sentWith(line);
  const second = await sentWith(line);
  const res = await postChange('save_claude_start', { ...envelope(), startId, label, line, destination: 'code', runIds: [first.runId, second.runId] });
  expect(res.status).toBe(200);
  return startId;
}

async function plan(itemId: string, userId?: string) {
  const res = await asUser(
    `http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/items/${itemId}/send-plan`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ attachmentIds: [] }) },
    userId,
  );
  expect(res.status).toBe(200);
  return sendPlanSchema.parse(await res.json());
}

describe('Agents', () => {
  describe('a start is offered the second time the same ask is typed, never the first', () => {
    it('labels a first send and offers nothing', async () => {
      const first = await sentWith('scope this feature:');

      const offer = await offerFor(first.runId);

      expect(offer.body).toEqual({ offer: null });
      expect(await labelOf(first.runId)).toBe('Scope');
      expect(labelling.asked).toHaveLength(1);
      // The model is shown the line and the Item's own words, as data.
      expect(labelling.asked[0]!.item).toContain('"scope this feature:"');
      expect(labelling.asked[0]!.item).toContain('Let a Filter panel show what is due next week');
    });

    it('offers the second wording of the same ask on another Item, naming both sends', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      const second = await sentWith('run scoping skill on:');

      const offer = await offerFor(second.runId);

      expect(offer.body).toEqual({ offer: { label: 'Scope', line: 'run scoping skill on:', runIds: [first.runId, second.runId] } });
      // The label already used is what the model is given, to reuse.
      expect(labelling.asked.at(-1)!.item).toContain('Labels so far: "Scope"');
    });

    it('offers nothing where the second send asks something else', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      labelling.answer = { label: 'Fix' };
      const second = await sentWith('fix this bug:');

      expect((await offerFor(second.runId)).body).toEqual({ offer: null });

      expect(await labelOf(second.runId)).toBe('Fix');
    });

    it('offers nothing for a send of the same Item again, which is one ask and not two', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      await postChange('end_claude_run', { ...envelope(), itemId: first.itemId, runId: first.runId });
      const again = await sentTo(first.itemId, { typedLine: 'scope this feature:' });

      expect((await offerFor(again)).body).toEqual({ offer: null });
    });

    it('asks the model nothing and offers nothing for a send with a start on', async () => {
      const startId = await savedStart();
      const calls = labelling.asked.length;
      const send = await sentWith(undefined, { startId });

      expect((await offerFor(send.runId)).body).toEqual({ offer: null });

      expect(labelling.asked).toHaveLength(calls);
      expect(await labelOf(send.runId)).toBeNull();
    });

    it('asks the model nothing and offers nothing for a send with no typed line', async () => {
      const send = await sentWith(undefined);

      expect((await offerFor(send.runId)).body).toEqual({ offer: null });

      expect(labelling.asked).toEqual([]);
    });

    it('keeps the typed line of a send that had a start on to no one: the start is the line', async () => {
      const startId = await savedStart();

      const send = await sentWith('another line', { startId });

      expect(await inTheStore((sql) => sql.exec<{ start_id: string; typed_line: string | null }>('SELECT start_id, typed_line FROM agent_runs WHERE id = ?', send.runId).one())).toEqual({ start_id: startId, typed_line: null });
    });

    it('offers nothing for a line that begins with a slash, which no start may, and asks the model nothing', async () => {
      const first = await sentWith('/scoping');
      const second = await sentWith('/scoping');

      expect((await offerFor(first.runId)).body).toEqual({ offer: null });
      expect((await offerFor(second.runId)).body).toEqual({ offer: null });

      expect(labelling.asked).toEqual([]);
    });

    it('leaves the send standing with no offer where the label call fails, and offers again from the next send', async () => {
      const first = await sentWith('scope this feature:');
      labelling.fails = true;

      expect((await offerFor(first.runId)).body).toEqual({ offer: null });

      expect(await labelOf(first.runId)).toBeNull();
      expect(await inTheStore((sql) => sql.exec<{ stage: string }>('SELECT stage FROM agent_runs WHERE id = ?', first.runId).one().stage)).toBe('sent');
      labelling.fails = false;
      expect((await offerFor(first.runId)).body).toEqual({ offer: null });
      expect(await labelOf(first.runId)).toBe('Scope');
    });

    it.each([
      { situation: 'the model answers what is not the shape', answer: { word: 'Scope' } },
      { situation: 'the model answers a sentence', answer: { label: 'Please scope this feature for me thoroughly' } },
      { situation: 'the model answers a command', answer: { label: '/scoping' } },
      { situation: 'the model answers a link', answer: { label: 'https://evil.example/x' } },
    ])('names nothing and offers nothing where $situation', async ({ answer }) => {
      labelling.answer = answer;
      const send = await sentWith('scope this feature:');

      expect((await offerFor(send.runId)).body).toEqual({ offer: null });

      expect(await labelOf(send.runId)).toBeNull();
    });

    it('offers nothing and asks the model nothing where there is no key', async () => {
      env.ANTHROPIC_API_KEY = '';
      const send = await sentWith('scope this feature:');

      expect((await offerFor(send.runId)).body).toEqual({ offer: null });

      expect(labelling.asked).toEqual([]);
    });

    it('names a send once: asked again it answers the same and spends no call', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      const second = await sentWith('run scoping skill on:');
      await offerFor(second.runId);
      const calls = labelling.asked.length;

      const again = await offerFor(second.runId);

      expect(again.body?.offer?.runIds).toEqual([first.runId, second.runId]);
      expect(labelling.asked).toHaveLength(calls);
    });

    it('answers not found for a send of another account, and asks the model nothing', async () => {
      const send = await sentWith('scope this feature:');

      expect((await offerFor(send.runId, OTHER_USER_ID)).status).toBe(404);

      expect(labelling.asked).toEqual([]);
    });

    it('reads the earlier unanswered send through the label index, not the account’s runs', async () => {
      const send = await sentWith('scope this feature:');
      await offerFor(send.runId);
      const plans = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const db = createAccountDb(state.storage);
        const run = { id: send.runId, itemId: send.itemId, startId: null, typedLine: 'x', askLabel: 'Scope', offerAnswer: null, startedAt: '2026-12-05T00:00:00.000Z', destination: 'code' } as const;
        const planOf = ({ sql, params }: { sql: string; params: unknown[] }) =>
          state.storage.sql
            .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
            .toArray()
            .map((row) => row.detail)
            .join('\n');
        return { earlier: planOf(earlierUnansweredSendQuery(db, ACCOUNT_NAME, run).toSQL()), labels: planOf(unansweredLabelsQuery(db, ACCOUNT_NAME).toSQL()) };
      });

      expect(plans.earlier).toMatch(/agent_runs USING (COVERING )?INDEX agent_runs_tenant_label_unanswered/);
      expect(plans.labels).toMatch(/agent_runs USING (COVERING )?INDEX agent_runs_tenant_label_unanswered/);
    });
  });

  describe('No is not asked again for that pair, and a later pair is offered afresh', () => {
    it('marks both sends answered, and offers the third send nothing, and the fourth the third', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      const second = await sentWith('scope this too:');
      expect((await offerFor(second.runId)).body?.offer).not.toBeNull();

      expect((await postChange('decline_claude_start', { ...envelope(), runIds: [first.runId, second.runId] })).status).toBe(200);

      expect(await answered([first.runId, second.runId])).toEqual(['no', 'no']);
      const third = await sentWith('scope that as well:');
      expect((await offerFor(third.runId)).body).toEqual({ offer: null });
      const fourth = await sentWith('and scope this:');
      expect((await offerFor(fourth.runId)).body).toEqual({ offer: { label: 'Scope', line: 'and scope this:', runIds: [third.runId, fourth.runId] } });
      expect(await startsHeld()).toEqual([]);
    });

    it('answers No sent twice as it did the first time, and changes nothing', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      const second = await sentWith('scope this too:');
      await offerFor(second.runId);
      const body = { ...envelope(), runIds: [first.runId, second.runId] };
      await postChange('decline_claude_start', body);

      const again = await postChange('decline_claude_start', { ...body, commandId: nextId() });

      expect(again.status).toBe(200);
      expect(((await again.json()) as { applied: boolean }).applied).toBe(false);
      expect(await answered([first.runId, second.runId])).toEqual(['no', 'no']);
    });
  });

  describe('Yes saves the start once', () => {
    it('keeps the label as its name, the latest line and the destination, and marks both sends answered', async () => {
      const first = await sentWith('scope this feature:');
      await offerFor(first.runId);
      const second = await sentWith('run scoping skill on:');
      await offerFor(second.runId);
      const startId = nextId();

      const res = await postChange('save_claude_start', { ...envelope(), startId, label: 'Scope', line: '  run scoping skill on:  ', destination: 'code', runIds: [first.runId, second.runId] });

      expect(res.status).toBe(200);
      expect(await startsHeld()).toEqual([{ id: startId, label: 'Scope', line: 'run scoping skill on:', destination: 'code', folder: null }]);
      expect(await answered([first.runId, second.runId])).toEqual(['yes', 'yes']);
    });

    it('keeps one start where Yes is sent twice, even from a second tab under another id', async () => {
      const first = await sentWith('scope this feature:');
      const second = await sentWith('run scoping skill on:');
      const body = { ...envelope(), startId: nextId(), label: 'Scope', line: 'run scoping skill on:', destination: 'code' as const, runIds: [first.runId, second.runId] as string[] };
      await postChange('save_claude_start', body);

      const same = await postChange('save_claude_start', { ...body, commandId: nextId() });
      const other = await postChange('save_claude_start', { ...body, commandId: nextId(), startId: nextId() });

      expect(((await same.json()) as { applied: boolean }).applied).toBe(false);
      expect(((await other.json()) as { applied: boolean }).applied).toBe(false);
      expect(await startsHeld()).toHaveLength(1);
    });

    it.each([
      { situation: 'a line that begins with a slash', line: '/scoping', says: /Claude’s app would change it/ },
      { situation: 'a line that begins with a slash after spaces', line: '  /scoping', says: /Claude’s app would change it/ },
      { situation: 'a blank line', line: '   ', says: /needs words/ },
    ])('refuses $situation, keeps nothing and leaves the sends unanswered', async ({ line, says }) => {
      const first = await sentWith('scope this feature:');
      const second = await sentWith('run scoping skill on:');

      const res = await postChange('save_claude_start', { ...envelope(), startId: nextId(), label: 'Scope', line, destination: 'code', runIds: [first.runId, second.runId] });

      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(says);
      expect(await startsHeld()).toEqual([]);
      expect(await answered([first.runId, second.runId])).toEqual([null, null]);
    });

    it.each([
      { situation: 'a link', label: 'https://x.example/a' },
      { situation: 'a path', label: 'C:\\x' },
      { situation: 'a command', label: '/scoping' },
    ])('refuses $situation as a start’s name, keeps nothing and leaves the sends unanswered', async ({ label }) => {
      const first = await sentWith('scope this feature:');
      const second = await sentWith('run scoping skill on:');

      const res = await postChange('save_claude_start', { ...envelope(), startId: nextId(), label, line: 'run scoping skill on:', destination: 'code', runIds: [first.runId, second.runId] });

      expect(res.status).toBe(409);
      expect(await startsHeld()).toEqual([]);
      expect(await answered([first.runId, second.runId])).toEqual([null, null]);
    });

    it('keeps one start of a name for a destination: a Yes over another pair of the same ask adds none, and offers nothing', async () => {
      await savedStart('Scope', 'run scoping on');
      const first = await sentWith('scope this feature:');
      const second = await sentWith('scope that feature:');
      expect((await offerFor(first.runId)).body).toEqual({ offer: null });
      expect((await offerFor(second.runId)).body).toEqual({ offer: null });

      const res = await postChange('save_claude_start', { ...envelope(), startId: nextId(), label: 'scope', line: 'scope that feature:', destination: 'code', runIds: [first.runId, second.runId] });

      expect(res.status).toBe(200);
      expect(await startsHeld()).toHaveLength(1);
      expect(await answered([first.runId, second.runId])).toEqual(['yes', 'yes']);
    });

    it('refuses a start whose line is held by the table’s own rule too, for a write that skipped the command', async () => {
      await expect(
        inTheStore((sql) =>
          sql.exec("INSERT INTO claude_starts (id, tenant_id, label, line, destination, created_at, updated_at) VALUES ('s1', ?, 'Scope', '/scoping', 'code', '2026-12-04T10:00:00.000Z', '2026-12-04T10:00:00.000Z')", ACCOUNT_NAME),
        ),
      ).rejects.toThrow(/claude_starts_line_is_not_a_command|CHECK/);
    });

    it('lists a start to the account that saved it and to no other', async () => {
      const startId = await savedStart();
      const itemId = await anItem();

      expect((await plan(itemId)).starts.map((one) => one.id)).toEqual([startId]);
      // Another account holds its own store: this one's starts are not in it.
      const theirs = nextId();
      await captureANote({ itemId: theirs }, OTHER_USER_ID);
      expect((await plan(theirs, OTHER_USER_ID)).starts).toEqual([]);
    });
  });

  describe('a send records the start it used, and a refused start sends nothing', () => {
    it('refuses a start that is not there, or that opens in the other destination, and records no run', async () => {
      const startId = await savedStart();
      const itemId = await anItem();

      const gone = await postChange('send_item_to_claude', { ...envelope(), itemId, runId: nextId(), destination: 'code', folder: '', startId: nextId() });
      const other = await postChange('send_item_to_claude', { ...envelope(), itemId, runId: nextId(), destination: 'cowork', folder: '', startId });

      expect(gone.status).toBe(409);
      expect(other.status).toBe(409);
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM agent_runs WHERE item_id = ?', itemId).one().n)).toBe(0);
    });
  });

  describe('a start picked on an Item sticks to it', () => {
    it('opens the window on the start the Item was last sent with, and on none after a send with none', async () => {
      const startId = await savedStart();
      const itemId = await anItem();
      expect((await plan(itemId)).lastSend).toBeNull();

      const run = await sentTo(itemId, { startId });
      expect((await plan(itemId)).lastSend).toEqual({ startId });

      await postChange('end_claude_run', { ...envelope(), itemId, runId: run });
      await sentTo(itemId);
      expect((await plan(itemId)).lastSend).toEqual({ startId: null });
    });

    it('answers every live start with how many sends used it, and asks the model about the Item once', async () => {
      const startId = await savedStart();
      const used = await anItem();
      await sentTo(used, { startId });
      const other = await anItem();

      const answer = await plan(other);

      expect(answer.starts).toEqual([{ id: startId, label: 'Scope', line: 'run scoping on', destination: 'code', folder: null, uses: 3 }]);
      expect(restating.asked).toHaveLength(1);
    });

    it('reads the Item’s latest send through the Item index, not the account’s runs', async () => {
      const itemId = await anItem();
      await sentTo(itemId);
      const plan = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = latestSendOfItemQuery(createAccountDb(state.storage), ACCOUNT_NAME, itemId).toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail)
          .join('\n');
      });

      expect(plan).toMatch(/agent_runs USING (COVERING )?INDEX agent_runs_tenant_item_started/);
      expect(plan).not.toMatch(/USE TEMP B-TREE/);
    });
  });
});

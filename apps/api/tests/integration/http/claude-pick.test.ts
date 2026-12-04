import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { sendPlanSchema, type CommandPayload } from '@cockpit/shared';
import { createAccountDb } from '../../../src/accounts/client.js';
import { startExamplesQuery } from '../../../src/accounts/repo.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, storeNamed } from '../seed.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';
import { aModelThatReads, captureANote, nextId, postChange, restating } from './note-cleanup.support.js';

/**
 * L2: Cockpit's pick of a start, and what a send and a changed line do to the starts ("Send to Claude: a saved
 * start has to be switched on by hand on every Item…", issue 2145, a child of issue 2109), through the real Worker
 * and the real store, with the model faked at the network boundary. Which start the real model picks is the contract
 * tier's (tests/contract/restate-an-item.v2.test.ts); here the model's answer is whatever the case says, and what
 * is proved is what Cockpit sends it, how it reads the answer, and what outranks it. The prompt, the order of the
 * toggles and the comparison of a changed line are pure (apps/api/tests/unit/ai/prompts/restate-an-item.v2.test.ts,
 * packages/shared/tests/unit/domain/claude-start.test.ts).
 */

aModelThatReads();

let realQueue: typeof env.ENRICHMENT;

beforeEach(async () => {
  // The queue is held at its binding, so no job reads a captured note and writes its own title over the one a case gave.
  realQueue = env.ENRICHMENT;
  env.ENRICHMENT = {
    send: async (_body: EnrichmentJob) => undefined,
    sendBatch: async () => {
      throw new Error('nothing here sends a batch');
    },
  } as unknown as typeof env.ENRICHMENT;
  await alsoWorkspaces();
});

afterEach(async () => {
  // What a change queues after it has answered still lands on the held binding, not the real one, which would run it after the store is gone.
  await new Promise((resolve) => setTimeout(resolve, 100));
  env.ENRICHMENT = realQueue;
});

let tick = 0;
/** Each change a minute after the last, so which came later is never in doubt. */
const issuedAt = () => new Date(Date.parse('2026-12-04T10:00:00.000Z') + ++tick * 60_000).toISOString();
const envelope = () => ({ commandId: nextId(), issuedAt: issuedAt(), workspaceId: WORKSPACE_ID });

async function anItem(message: string): Promise<string> {
  const itemId = nextId();
  await captureANote({ itemId, message });
  // The title a case reads back is the words it gave, not what the faked model made of them.
  await inTheStore((sql) => sql.exec('UPDATE items SET title = ? WHERE id = ?', message, itemId));
  return itemId;
}

type Send = Partial<Pick<CommandPayload<'send_item_to_claude'>, 'startId' | 'typedLine' | 'destination'>>;

async function sentTo(itemId: string, extra: Send = {}): Promise<string> {
  const runId = nextId();
  const res = await postChange('send_item_to_claude', { ...envelope(), itemId, runId, destination: 'code', folder: '', ...extra });
  expect(res.status).toBe(200);
  return runId;
}

/** A start kept the way a person gets one: two sends that typed the same line, then Yes. Its two Items are its first examples. */
async function savedStart(label: string, line: string, destination: 'code' | 'cowork' = 'code', items = [`${label} first`, `${label} second`]) {
  const startId = nextId();
  const runs: string[] = [];
  for (const message of items) runs.push(await sentTo(await anItem(message), { typedLine: line, destination }));
  const res = await postChange('save_claude_start', { ...envelope(), startId, label, line, destination, runIds: [runs[0]!, runs[1]!] });
  expect(res.status).toBe(200);
  return startId;
}

async function planFor(itemId: string) {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/items/${itemId}/send-plan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ attachmentIds: [] }),
  });
  expect(res.status).toBe(200);
  return sendPlanSchema.parse(await res.json());
}

const picking = (start: unknown, why = 'Same sort of item.') => {
  restating.answer = { start, why, language: 'English', restated: 'A restated item.' };
};

const startRow = (startId: string) => inTheStore((sql) => sql.exec<{ label: string; line: string; destination: string; updated_at: string }>('SELECT label, line, destination, updated_at FROM claude_starts WHERE id = ?', startId).one());

describe('Agents', () => {
  describe('Cockpit picks a start in the call that restates the Item, and reads only what it was offered', () => {
    it('offers the call nothing about a pick where no start is saved', async () => {
      const itemId = await anItem('Let a Filter panel show what is due next week');

      const plan = await planFor(itemId);

      expect(plan.pick).toBeNull();
      expect(restating.asked).toHaveLength(1);
      expect(restating.asked[0]!.system).not.toContain('Starts, by number');
      expect(restating.asked[0]!.item).not.toContain('Filed on');
    });

    it('offers the call each start of the account with where its Items were filed, and answers the one the model numbered with its reason', async () => {
      const panelId = nextId();
      expect((await postChange('add_panel', { ...envelope(), dashboardId: DASHBOARD_ID, panelId, name: 'Cockpit ideas', kind: 'items' })).status).toBe(200);
      const scope = await savedStart('Scope', 'run scoping on', 'code', ['Merge items idea', 'Timeline view idea']);
      const filed = await inTheStore((sql) => sql.exec<{ id: string }>("SELECT id FROM items WHERE title = 'Merge items idea'").one().id);
      expect((await postChange('add_item_to_panel', { ...envelope(), itemId: filed, panelId, order: [filed] })).status).toBe(200);
      const item = await anItem('Let a Filter panel show what is due next week');
      expect((await postChange('add_item_to_panel', { ...envelope(), itemId: item, panelId, order: [item, filed] })).status).toBe(200);
      picking('1', 'Its earlier items were ideas for this app.');

      const plan = await planFor(item);

      expect(plan.pick).toEqual({ startId: scope, why: 'Its earlier items were ideas for this app.' });
      const call = restating.asked[0]!;
      expect(call.system).toContain('1. "Scope", opens with "run scoping on". Used before on:');
      expect(call.system).toContain('"Merge items idea" on "Cockpit ideas"');
      expect(call.system).toContain('"Timeline view idea" on no panel');
      expect(call.item).toContain('Filed on: "Cockpit ideas"');
    });

    it.each([
      { situation: 'none', answer: 'none' },
      { situation: 'a number past the list', answer: '2' },
      { situation: 'an id the account holds', answer: '018f0000-0000-7000-8000-000000000001' },
      { situation: 'a start’s name', answer: 'Scope' },
      { situation: 'a number, not text', answer: 1.5 },
    ])('answers no pick where the model names $situation, and the words stand', async ({ answer }) => {
      await savedStart('Scope', 'run scoping on');
      const item = await anItem('Let a Filter panel show what is due next week');
      picking(answer);

      const plan = await planFor(item);

      expect(plan.pick).toBeNull();
      expect(plan.restated).toBe('A restated item.');
    });

    it('answers no pick where the model cannot be reached, and the starts all the same', async () => {
      const scope = await savedStart('Scope', 'run scoping on');
      const item = await anItem('Let a Filter panel show what is due next week');
      restating.fails = true;

      const plan = await planFor(item);

      expect(plan.pick).toBeNull();
      expect(plan.starts.map((one) => one.id)).toEqual([scope]);
    });

    it('offers only the starts that open in Code, since the window opens on Code', async () => {
      await savedStart('Write mail', 'write a mail on', 'cowork');
      const scope = await savedStart('Scope', 'run scoping on');
      const item = await anItem('Let a Filter panel show what is due next week');
      picking('1');

      const plan = await planFor(item);

      expect(restating.asked[0]!.system).not.toContain('Write mail');
      expect(plan.pick?.startId).toBe(scope);
    });

    it('offers no start the account deleted, and none at all where that leaves none', async () => {
      const scope = await savedStart('Scope', 'run scoping on');
      await inTheStore((sql) => sql.exec('UPDATE claude_starts SET deleted_at = ? WHERE id = ?', '2026-12-05T00:00:00.000Z', scope));
      const item = await anItem('Let a Filter panel show what is due next week');
      picking('1');

      const plan = await planFor(item);

      expect(plan.pick).toBeNull();
      expect(plan.starts).toEqual([]);
      expect(restating.asked[0]!.system).not.toContain('Starts, by number');
    });

    it('sends the eight latest Items of a start used on thirty, and none of the older ones', async () => {
      const scope = await savedStart('Scope', 'run scoping on', 'code', ['Item 0', 'Item 1']);
      for (let at = 2; at < 30; at += 1) await sentTo(await anItem(`Item ${at}`), { startId: scope });
      const item = await anItem('Let a Filter panel show what is due next week');
      picking('1');

      await planFor(item);

      const listed = restating.asked[0]!.system.split('\n').filter((line) => line.startsWith('   - '));
      expect(listed).toHaveLength(8);
      for (const at of [29, 28, 27, 26, 25, 24, 23, 22]) expect(listed.some((line) => line.includes(`"Item ${at}"`))).toBe(true);
      expect(listed.some((line) => line.includes('"Item 21"'))).toBe(false);
    });

    it('reads a start’s latest sends through the start index, in order and without sorting them', async () => {
      const scope = await savedStart('Scope', 'run scoping on');
      const plans = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = startExamplesQuery(createAccountDb(state.storage), ACCOUNT_NAME, scope, 'no-item').toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail)
          .join('\n');
      });

      expect(plans).toMatch(/agent_runs USING (COVERING )?INDEX agent_runs_tenant_start_started/);
      expect(plans).not.toMatch(/USE TEMP B-TREE/);
    });

    it('reads how many sends used each start through the same index, without reading the runs themselves', async () => {
      await savedStart('Scope', 'run scoping on');
      const plan = await inTheStore((sql) =>
        sql
          .exec<{ detail: string }>(
            "EXPLAIN QUERY PLAN SELECT start_id, count(*) FROM agent_runs WHERE tenant_id = ? AND start_id IS NOT NULL GROUP BY start_id",
            ACCOUNT_NAME,
          )
          .toArray()
          .map((row) => row.detail)
          .join('\n'),
      );

      expect(plan).toMatch(/agent_runs USING COVERING INDEX agent_runs_tenant_start_started/);
    });
  });

  describe('what a start was used on includes the two sends that made it, and the Item being sent is not its own example', () => {
    it('counts the two sends the offer was about as uses, and lists their Items as the start’s examples', async () => {
      const scope = await savedStart('Scope', 'run scoping on', 'code', ['First idea', 'Second idea']);
      const item = await anItem('Let a Filter panel show what is due next week');

      const plan = await planFor(item);

      expect(plan.starts).toEqual([{ id: scope, label: 'Scope', line: 'run scoping on', destination: 'code', folder: null, uses: 2 }]);
      const call = restating.asked[0]!.system;
      expect(call).toContain('"First idea"');
      expect(call).toContain('"Second idea"');
    });

    it('leaves the Item being sent out of its own start’s examples, and an Item sent twice with it is one example', async () => {
      const scope = await savedStart('Scope', 'run scoping on', 'code', ['First idea', 'Second idea']);
      const sentTwice = await anItem('Third idea');
      for (let times = 0; times < 2; times += 1) {
        await sentTo(sentTwice, { startId: scope });
        await inTheStore((sql) => sql.exec('UPDATE agent_runs SET ended_at = ? WHERE item_id = ? AND ended_at IS NULL', '2026-12-06T00:00:00.000Z', sentTwice));
      }

      const titles = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const db = createAccountDb(state.storage);
        return { all: startExamplesQuery(db, ACCOUNT_NAME, scope, 'no-item').all().map((row) => row.title), without: startExamplesQuery(db, ACCOUNT_NAME, scope, sentTwice).all().map((row) => row.title) };
      });

      expect(titles.without.some((title) => title.includes('Third idea'))).toBe(false);
      expect(titles.all.filter((title) => title.includes('Third idea'))).toHaveLength(2);
      const plan = await planFor(await anItem('Fourth idea'));
      expect(plan.starts[0]!.uses).toBe(4);
      expect(restating.asked[0]!.system.match(/"Third idea/g)).toHaveLength(1);
    });
  });

  describe('a start is only ever used by sends that opened where it opens', () => {
    it('leaves an earlier send of the same ask to the other destination as it was, and keeps the one that opened where the start does', async () => {
      const cowork = await sentTo(await anItem('Scope the invoice export'), { typedLine: 'run scoping on', destination: 'cowork' });
      const code = await sentTo(await anItem('Scope the reminders'), { typedLine: 'run scoping on', destination: 'code' });
      const startId = nextId();

      const res = await postChange('save_claude_start', { ...envelope(), startId, label: 'Scope', line: 'run scoping on', destination: 'code', runIds: [cowork, code] });

      expect(res.status).toBe(200);
      const used = await inTheStore((sql) => sql.exec<{ id: string; start_id: string | null }>('SELECT id, start_id FROM agent_runs WHERE id IN (?, ?)', cowork, code).toArray());
      expect(used.find((run) => run.id === cowork)!.start_id).toBeNull();
      expect(used.find((run) => run.id === code)!.start_id).toBe(startId);
    });
  });

  describe('a run of the retired Agents is no send to Claude', () => {
    it('leaves an Item whose only run had no destination as never sent, so Cockpit picks for it', async () => {
      const scope = await savedStart('Scope', 'run scoping on');
      const item = await anItem('A bug in the filter panel');
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage)
           VALUES (?, ?, ?, ?, '', 'working', '2026-12-01T00:00:00.000Z', NULL, 'on_it')`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          item,
        ),
      );
      picking('1');

      const plan = await planFor(item);

      expect(plan.lastSend).toBeNull();
      expect(plan.pick?.startId).toBe(scope);
    });
  });

  describe('a start chosen on an Item outranks Cockpit’s pick and teaches it', () => {
    it('opens on the start clicked on after Cockpit picked none, with the Item among its examples for the next Item', async () => {
      const scope = await savedStart('Scope', 'run scoping on', 'code', ['First idea', 'Second idea']);
      const item = await anItem('A bug in the filter panel');
      picking('none');
      expect((await planFor(item)).pick).toBeNull();
      await sentTo(item, { startId: scope });
      await inTheStore((sql) => sql.exec('UPDATE agent_runs SET ended_at = ? WHERE item_id = ?', '2026-12-06T00:00:00.000Z', item));
      restating.asked.length = 0;
      picking('none');

      const again = await planFor(item);

      expect(again.lastSend).toEqual({ startId: scope });
      expect(again.pick).toBeNull();
      // Asked nothing about a pick for an Item that was sent before.
      expect(restating.asked[0]!.system).not.toContain('Starts, by number');
      restating.asked.length = 0;
      const next = await anItem('Another bug in the filter panel');
      picking('1');

      const plan = await planFor(next);

      expect(plan.pick?.startId).toBe(scope);
      expect(restating.asked[0]!.system).toContain('"A bug in the filter panel');
    });

    it('opens on none after Cockpit picked a start and it was clicked off, whatever the model would pick now', async () => {
      const scope = await savedStart('Scope', 'run scoping on');
      const item = await anItem('A bug in the filter panel');
      picking('1');
      expect((await planFor(item)).pick?.startId).toBe(scope);
      await sentTo(item);
      await inTheStore((sql) => sql.exec('UPDATE agent_runs SET ended_at = ? WHERE item_id = ?', '2026-12-06T00:00:00.000Z', item));
      restating.asked.length = 0;
      picking('1');

      const again = await planFor(item);

      expect(again.lastSend).toEqual({ startId: null });
      expect(again.pick).toBeNull();
      expect(restating.asked[0]!.system).not.toContain('Starts, by number');
    });
  });

  describe('Change it replaces a start’s line, and nothing else', () => {
    it('keeps the start’s name and destination and takes the new line', async () => {
      const scope = await savedStart('Scope', 'run scoping on');

      const res = await postChange('save_claude_start', { ...envelope(), startId: scope, label: 'Scope', line: '  run scoping properly on  ', destination: 'code', runIds: [] });

      expect(res.status).toBe(200);
      expect(((await res.json()) as { applied: boolean }).applied).toBe(true);
      expect(await startRow(scope)).toMatchObject({ label: 'Scope', line: 'run scoping properly on', destination: 'code' });
      expect(await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM claude_starts').one().n)).toBe(1);
    });

    it('is one change where it is sent twice, the same line again or by a second tab', async () => {
      const scope = await savedStart('Scope', 'run scoping on');
      const change = { ...envelope(), startId: scope, label: 'Scope', line: 'run scoping properly on', destination: 'code' as const, runIds: [] };
      await postChange('save_claude_start', change);
      const stamp = (await startRow(scope)).updated_at;

      const replay = await postChange('save_claude_start', change);
      const other = await postChange('save_claude_start', { ...change, commandId: nextId(), issuedAt: issuedAt() });

      expect(((await replay.json()) as { applied: boolean }).applied).toBe(false);
      expect(((await other.json()) as { applied: boolean }).applied).toBe(false);
      expect((await startRow(scope)).updated_at).toBe(stamp);
    });

    it('does not name its destination or label from the request: the start keeps its own', async () => {
      const scope = await savedStart('Scope', 'run scoping on');

      await postChange('save_claude_start', { ...envelope(), startId: scope, label: 'Something else', line: 'run scoping properly on', destination: 'cowork', runIds: [] });

      expect(await startRow(scope)).toMatchObject({ label: 'Scope', line: 'run scoping properly on', destination: 'code' });
    });

    it.each([
      { situation: 'a start that is not there', line: 'run scoping properly on', says: /no longer there/, id: () => nextId() },
      { situation: 'a line that begins with a slash', line: '/scoping', says: /Claude’s app would change it/, id: null },
      { situation: 'a blank line', line: '   ', says: /needs words/, id: null },
    ])('refuses $situation and changes nothing', async ({ line, says, id }) => {
      const scope = await savedStart('Scope', 'run scoping on');

      const res = await postChange('save_claude_start', { ...envelope(), startId: id ? id() : scope, label: 'Scope', line, destination: 'code', runIds: [] });

      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(says);
      expect((await startRow(scope)).line).toBe('run scoping on');
    });

    it('is not undone by a Yes sent again later with the old line: that offer was answered once', async () => {
      const first = await sentTo(await anItem('One'), { typedLine: 'run scoping on' });
      const second = await sentTo(await anItem('Two'), { typedLine: 'run scoping on' });
      const scope = nextId();
      const yes = { ...envelope(), startId: scope, label: 'Scope', line: 'run scoping on', destination: 'code' as const, runIds: [first, second] };
      await postChange('save_claude_start', yes);
      await postChange('save_claude_start', { ...envelope(), startId: scope, label: 'Scope', line: 'run scoping properly on', destination: 'code', runIds: [] });

      const late = await postChange('save_claude_start', { ...yes, commandId: nextId() });

      expect(((await late.json()) as { applied: boolean }).applied).toBe(false);
      expect((await startRow(scope)).line).toBe('run scoping properly on');
    });
  });
});

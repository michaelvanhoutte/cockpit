import { beforeEach, afterEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import type { CommandName, CommandPayload } from '@cockpit/shared';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  TASK_TYPE_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inStoreAsItIs,
  seedRegister,
  signInAs,
  startFromEmpty,
} from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import { suggestionsFrom } from './note-cleanup.support.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';

/**
 * Integration level: a real store, a real queue, and the settling filing
 * arrives through the real Worker (`SELF.fetch`, via `asUser`) - the same
 * shape `note-cleanup.test.ts` already exercises for the classification
 * this refresh reuses. What is faked is the model, at the network boundary.
 *
 * "Re-propose the rest of the inbox the moment you file one" (issue 300):
 * `docs/routing-learning.md`'s inbox-open refresh (moment 3) is not built by
 * this and is not what fires below - what fires is a settle (moment 4).
 *
 * **Every captured note gets its own moment-2 classification call too** -
 * `enqueueCleanUp` fires on every `capture_item`, real queue and all - so the
 * model fake below answers *any* note it is asked about, not only the ones a
 * case cares about, and cases that care what a note's *own* first call
 * proposes decide the answer from the system prompt's own decision history
 * rather than from when in the test they happen to be asked: the history
 * only grows once a filing has genuinely settled, so a note asked about
 * before that has nothing in it to answer from, and a note asked about after
 * does - independent of which job happened to ask.
 */

const WS2 = 'ws-atlas';

/** A reading naming a panel, everything else held fixed since only `panel` is ever read here. */
const proposing = (panelId: string, reason = 'because', fit = 'clear'): typeof PROPOSES_NOTHING => ({
  language: 'English',
  title: 'A title',
  message: 'A message',
  readings: [] as unknown[],
  panel: { panelId, reason, fit },
});
/** A reading naming no panel - the common, welcome answer, and the default every note gets. */
const PROPOSES_NOTHING = {
  language: 'English',
  title: 'A title',
  message: 'A message',
  readings: [] as unknown[],
  panel: { panelId: '', reason: '', fit: '' },
};

type Answer = { says: typeof PROPOSES_NOTHING } | 'fails';
/**
 * `asked` is what the item arrived as: the whole captured note for a call
 * writing texts, and the note, title and description for a refresh's own
 * panel-only call - which `note` is read out of, so one `answerFor` covers
 * both kinds of call.
 */
let answerFor: (note: string, system: string, asked: string) => Answer | Promise<Answer> = () => ({ says: PROPOSES_NOTHING });
let asked: string[] = [];

function stubTheModel(): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.hostname !== 'api.anthropic.com') {
      throw new Error(`the suite tried to reach ${url.origin}`);
    }
    const sent = JSON.parse(
      input instanceof Request ? await input.clone().text() : String(init?.body ?? '{}'),
    ) as {
      system: string | { text: string }[];
      messages: { content: string }[];
      output_config: { format: { schema: { properties: Record<string, unknown> } } };
    };
    // A panel-only question goes as one string; a call writing texts as blocks, the fixed half first and cached
    // ("Enable prompt caching on the note-cleanup prompt", issue 584). Read here as the one text the model sees.
    const system = typeof sent.system === 'string' ? sent.system : sent.system.map((block) => block.text).join('\n\n');
    const content = sent.messages[0]!.content;
    // The question where a note could be filed is told apart by the answer it asks for.
    const panelOnly = 'panels' in sent.output_config.format.schema.properties;
    const note = panelOnly ? (JSON.parse(/^Captured note: (.*)$/m.exec(content)![1]!) as string) : content;
    asked.push(note);

    const answer = await answerFor(note, system, content);
    if (answer === 'fails') throw new Error('the model could not be reached');
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5',
      content: [{ type: 'text', text: JSON.stringify(panelOnly ? suggestionsFrom(answer.says) : answer.says) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
}

async function postChange<N extends CommandName>(name: N, payload: CommandPayload<N>) {
  return asUser(`http://cockpit.test/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-9000-${String(seq).padStart(12, '0')}`;
}

/**
 * A strictly increasing timestamp, one per call - `createdAt` is the client's
 * own `issuedAt` (`captureItem`, apps/api/src/domain/items.ts), so two
 * captures sharing one literal share one `created_at` too, and
 * `unfiledItemsInWorkspace`'s `ORDER BY created_at DESC` has nothing left to
 * break the tie by. Every case here that reasons about which candidate a
 * refresh reaches first needs that order to actually follow capture order.
 */
let issuedAtSeq = 0;
function nextIssuedAt(): string {
  issuedAtSeq += 1;
  return new Date(Date.parse('2026-09-10T10:00:00.000Z') + issuedAtSeq * 1000).toISOString();
}

async function captureANote(
  note: string,
  { workspaceId = WORKSPACE_ID, decided = true }: { workspaceId?: string; decided?: boolean } = {},
): Promise<string> {
  const itemId = nextId();
  const response = await postChange('capture_item', {
    commandId: nextId(),
    issuedAt: nextIssuedAt(),
    workspaceId,
    itemId,
    message: note,
    workspaceDecided: decided,
  });
  expect(response.status).toBe(200);
  return itemId;
}

async function aPanel(name: string, dashboardId = DASHBOARD_ID, workspaceId = WORKSPACE_ID): Promise<string> {
  const panelId = nextId();
  const response = await postChange('add_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-10T10:00:00.000Z',
    workspaceId,
    dashboardId,
    panelId,
    name,
    kind: 'items',
  });
  expect(response.status).toBe(200);
  return panelId;
}

async function moveOnto(itemId: string, panelId: string, workspaceId = WORKSPACE_ID): Promise<void> {
  const response = await postChange('move_item_to_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-10T10:00:01.000Z',
    workspaceId,
    itemId,
    panelId,
    order: [itemId],
  });
  expect(response.status).toBe(200);
}

async function fileOnto(itemId: string, panelId: string, workspaceId = WORKSPACE_ID): Promise<void> {
  const response = await postChange('add_item_to_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-10T10:00:01.000Z',
    workspaceId,
    itemId,
    panelId,
    order: [itemId],
  });
  expect(response.status).toBe(200);
}

async function moveToInbox(itemId: string, workspaceId = WORKSPACE_ID): Promise<void> {
  const response = await postChange('move_item_to_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-10T10:00:01.000Z',
    workspaceId,
    itemId,
    panelId: null,
    order: [],
  });
  expect(response.status).toBe(200);
}

async function fitOf(itemId: string): Promise<string | null> {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ filing_suggestions: string | null }>(
        'SELECT filing_suggestions FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  // How sure the list is of its first Panel, as the chip reads it: a Panel only fits how sure it is, the rest is the closest one.
  const listed = (JSON.parse(rows[0]?.filing_suggestions ?? '[]') as { kind: string; sureness: string }[]).find((one) => one.kind === 'panel');
  return listed ? (listed.sureness === 'sure' ? 'clear' : 'closest') : null;
}

async function routingOf(itemId: string): Promise<string | null> {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ filing_suggestions: string | null }>(
        'SELECT filing_suggestions FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  // The Panel the list names first: the proposed Panel columns are no longer written ("Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040).
  const listed = (JSON.parse(rows[0]?.filing_suggestions ?? '[]') as { kind: string; panelId?: string }[]).find((one) => one.kind === 'panel');
  return listed?.panelId ?? null;
}

type RewriteRow = {
  item_id: string;
  status: string;
  message: string | null;
  title_after: string | null;
  description_after: string | null;
  proposed_panel_id: string | null;
  proposed_panel_reason: string | null;
  looks_at: string | null;
  panel_before_id: string | null;
};

/** Every rewrite-history row in the account - read straight out of the store. */
async function historyRows(): Promise<RewriteRow[]> {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<RewriteRow>(
        `SELECT item_id, status, message, title_after, description_after, proposed_panel_id, proposed_panel_reason,
                looks_at, panel_before_id
         FROM rewrite_history WHERE tenant_id = ?`,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
}

/**
 * An unfiled item with a captured note, written directly with no
 * `capture_item` behind it - so no capture-time cleanup ever asks about it or
 * records a row for it, and whatever the model is asked and the history holds
 * afterwards is the refresh's alone.
 */
async function anUnfiledNote(note: string, proposedPanelId: string | null = null): Promise<string> {
  const itemId = nextId();
  await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql.exec(
      `INSERT INTO items
         (id, tenant_id, workspace_id, source, captured_message, title, description, status, unseen,
          filing_suggestions, created_at, updated_at)
       VALUES (?, ?, ?, 'internal', ?, ?, 'What it said before', 'to_process', 0, ?, ?, ?)`,
      itemId,
      ACCOUNT_NAME,
      WORKSPACE_ID,
      note,
      `Before: ${note}`,
      proposedPanelId === null
        ? null
        : JSON.stringify([{ kind: 'panel', panelId: proposedPanelId, category: null, reason: 'an earlier reason', sureness: 'sure' }]),
      nextIssuedAt(),
      nextIssuedAt(),
    ),
  );
  return itemId;
}

const aRefreshOf = (workspaceId: string): EnrichmentJob => ({
  kind: 're-propose-panels',
  accountName: ACCOUNT_NAME,
  workspaceId,
});

/** Waits for a refresh to have written this proposal - the completion signal every case waits on. */
async function untilRouted(itemId: string, panelId: string): Promise<void> {
  await vi.waitFor(async () => expect(await routingOf(itemId)).toBe(panelId), {
    timeout: 15_000,
    interval: 50,
  });
}

/**
 * Waits for the refresh a filing queued for `itemId` to have finished: its row
 * in What Cockpit changed, which a refresh writes before it asks the model and
 * settles after. The item can be routed earlier than that, by the clean-up its
 * own capture queued, and a case that then forgets what the model was asked
 * would otherwise forget a call of the refresh still to come.
 */
async function untilRefreshed(itemId: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql
          .exec<{ status: string }>(
            "SELECT status FROM rewrite_history WHERE item_id = ? AND looks_at = 'panel'",
            itemId,
          )
          .toArray(),
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.status !== 'pending')).toBe(true);
    },
    { timeout: 15_000, interval: 50 },
  );
}
/** A conservative stand-in for "nothing further happened": nothing left to wait for on purpose. */
async function aWhileLongerThanAJobWouldTake(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 300));
}

/** A queue batch of `jobs`, for driving a refresh through `handleQueue` directly. */
function batchOf(...jobs: EnrichmentJob[]) {
  const acked: string[] = [];
  const messages = jobs.map((job, index) => ({
    id: `message-${index + 1}`,
    timestamp: new Date(),
    body: job as unknown,
    attempts: 1,
    ack: () => acked.push(`message-${index + 1}`),
    retry: () => {},
  }));
  const batch = { queue: 'cockpit-enrichment', messages, ackAll: () => {}, retryAll: () => {} };
  return { batch: batch as unknown as Parameters<typeof handleQueue>[0], acked };
}

beforeEach(async () => {  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await alsoWorkspaces();
  answerFor = () => ({ says: PROPOSES_NOTHING });
  asked = [];
  env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
  await signInAs();
  stubTheModel();
});

afterEach(() => {
  env.ANTHROPIC_API_KEY = '';
  vi.unstubAllGlobals();
});

describe('Triage', () => {
  describe('a settled filing re-proposes the panel for every other unsettled item in its workspace', () => {
    it('moving an item onto a panel for the first time refreshes the rest of the Inbox', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
    });

    it('adding an item to a panel for the first time refreshes the rest of the Inbox, the same as a move', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const settling = await captureANote('call jan about the invoice');

      await fileOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
    });

    it('reads each item as it now stands, including a title somebody corrected', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      // Keyed on the corrected title alone, which the captured note never
      // carries - so only a refresh reading the item as it now stands can
      // route it.
      answerFor = (_note, _system, item) =>
        item.includes('Title: "Validate the Part 11 submission"')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('check the thing before friday');
      const retitled = await postChange('set_title', {
        commandId: nextId(),
        issuedAt: nextIssuedAt(),
        workspaceId: WORKSPACE_ID,
        itemId: waiting,
        title: 'Validate the Part 11 submission',
      });
      expect(retitled.status).toBe(200);
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
    });

    it('a reorganizing move of an already-filed item refreshes nothing', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      const another = await aPanel('Another panel');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const settled = await captureANote('call jan about the invoice');
      await moveOnto(settled, elsewhere);
      await untilRouted(waiting, compliance);
      await untilRefreshed(waiting);
      asked = [];

      await moveOnto(settled, another);

      await aWhileLongerThanAJobWouldTake();
      expect(asked).toEqual([]);
    });

    it('moving an item back to the Inbox refreshes nothing - it never settles a routing', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const settled = await captureANote('call jan about the invoice');
      await moveOnto(settled, elsewhere);
      await untilRouted(waiting, compliance);
      await untilRefreshed(waiting);
      asked = [];

      await moveToInbox(settled);

      await aWhileLongerThanAJobWouldTake();
      expect(asked).toEqual([]);
    });

    it('adding an already-filed item to a second panel refreshes nothing', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      const another = await aPanel('Another panel');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const settled = await captureANote('call jan about the invoice');
      await moveOnto(settled, elsewhere);
      await untilRouted(waiting, compliance);
      await untilRefreshed(waiting);
      asked = [];

      await fileOnto(settled, another);

      await aWhileLongerThanAJobWouldTake();
      expect(asked).toEqual([]);
    });
  });

  describe('a refresh only touches the workspace it was triggered from, and the items still undecided between all of them', () => {
    it('leaves an item of a different workspace untouched', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const unrelated = await captureANote('a note in the other workspace', { workspaceId: WS2 });
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
      await untilRefreshed(waiting);
      // The refresh's own record, not a count of model calls: the capture's
      // own jobs ask about `unrelated` too, and how often they do is theirs to
      // decide. A refresh reads the newest Item first (`nextIssuedAt`), and
      // `unrelated` is newer than `waiting`, so had it been picked up its row
      // would already be written once `waiting`'s has settled.
      expect((await historyRows()).filter((row) => row.item_id === unrelated && row.looks_at === 'panel')).toEqual([]);
      expect(await routingOf(unrelated)).toBeNull();
    });

    it('refreshes an item still undecided between workspaces, regardless of which workspace the settle happened in', async () => {
      const compliance = await aPanel('Compliance questions', `${WS2}-dashboard-1`, WS2);
      const elsewhere = await aPanel('Somewhere else');
      // Captured from Workspace 2's own context (its own Panels are what its
      // classification reads, matching moment 2 exactly - the same
      // `candidate.workspaceId` `reproposePanels` itself reads) - so nothing
      // about *what* it is asked differs between its own capture-time call
      // and a refresh's: Workspace 1's settle below never touches Workspace
      // 2's own history. What differs is *whether it is asked a second time
      // at all*, which is what this counts instead.
      let timesAsked = 0;
      answerFor = (note) => {
        if (note !== 'a note about validation') return { says: PROPOSES_NOTHING };
        timesAsked += 1;
        return timesAsked === 1 ? { says: PROPOSES_NOTHING } : { says: proposing(compliance, 'a compliance question') };
      };
      // Undecided, so it is still shown in Workspace 1's Inbox too ("Capture
      // something before you know which workspace it belongs to", issue 165)
      // - and is what this refresh, triggered there, has to pick up.
      const undecided = await captureANote('a note about validation', { workspaceId: WS2, decided: false });
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(undecided, compliance);
    });
  });

  describe('the honest edges', () => {
    it('a refresh with nothing left unsettled asks the model nothing', async () => {
      const elsewhere = await aPanel('Somewhere else');
      const settling = await captureANote('call jan about the invoice');
      // Its own clean-up and the question where it could be filed are calls too, and not the refresh's: both waited for first.
      await vi.waitFor(() => expect(asked).toEqual(['call jan about the invoice', 'call jan about the invoice']), { timeout: 15_000, interval: 25 });
      asked = [];

      await moveOnto(settling, elsewhere);

      await aWhileLongerThanAJobWouldTake();
      expect(asked).toEqual([]);
    });

    it("one item's failure during a refresh does not stop the rest from being reclassified", async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      // Fails only once the history mentions the settle below, so its own
      // capture-time classification (moment 2, asked before that exists)
      // succeeds cleanly - never entering the queue's own 60-second retry,
      // which would otherwise leave this case's background work still
      // running well after it returns and free to pollute the next case's
      // `asked`/`answerFor` (both closed over by the one stubbed `fetch`).
      answerFor = (note, system) => {
        if (note === 'a note that fails') return system.includes('Somewhere else') ? 'fails' : { says: PROPOSES_NOTHING };
        return note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      };
      await captureANote('a note that fails');
      const waiting = await captureANote('a note about validation');
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
      // `waiting` is the more recently captured of the two candidates, so a
      // refresh reaches it first and the failing item second - waited for
      // here too, so the whole refresh has actually finished (not merely
      // written what this case checks) before the next case starts.
      await vi.waitFor(
        async () => expect(asked.filter((note) => note === 'a note that fails').length).toBeGreaterThanOrEqual(2),
        { timeout: 15_000, interval: 50 },
      );
    });

    it('leaves an item with no captured note out of a refresh', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      // No captured note reaches the client route, so this writes one
      // directly - the same case `note-cleanup.test.ts` cannot drive through
      // the HTTP layer either, for the same reason.
      const bare = nextId();
      await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at)
           VALUES (?, ?, ?, 'internal', 'Typed by hand', 'to_process', 0, ?, ?)`,
          bare,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          '2026-09-10T10:00:00.000Z',
          '2026-09-10T10:00:00.000Z',
        ),
      );
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
      expect(await routingOf(bare)).toBeNull();
    });

    it('refreshes an item filed only on a since-deleted panel, rather than skipping it forever', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      const temporary = await aPanel('Temporary');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      // Settled once already, onto a Panel that is about to go - the same
      // "back in the Inbox" case `isItemFiled` itself carries a comment for:
      // a tombstoned Panel leaves its `panel_items` row untouched.
      await moveOnto(waiting, temporary);
      const deleteResponse = await postChange('delete_panel', {
        commandId: nextId(),
        issuedAt: '2026-09-10T10:00:02.000Z',
        workspaceId: WORKSPACE_ID,
        panelId: temporary,
      });
      expect(deleteResponse.status).toBe(200);
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await untilRouted(waiting, compliance);
    });

    it('withdraws a stale proposal without asking, once the item\'s workspace has no panel left to offer', async () => {
      const elsewhere = await aPanel('Somewhere else');
      // Atlas's one Panel goes, so an item still undecided there has nowhere
      // it could be proposed - while the proposal it already carries names
      // that very Panel. Both written directly: the app refuses to delete a
      // Workspace's last Panel, and the item has no capture behind it for the
      // reason the case below gives.
      const waiting = nextId();
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        sql.exec('UPDATE panels SET deleted_at = ? WHERE id = ?', nextIssuedAt(), `${WS2}-panel-1`);
        sql.exec(
          `INSERT INTO items
             (id, tenant_id, workspace_id, workspace_decided, source, captured_message, title, status, unseen,
              proposed_panel_id, proposed_panel_reason, created_at, updated_at)
           VALUES (?, ?, ?, 0, 'internal', ?, 'Typed by hand', 'to_process', 0, ?, 'because', ?, ?)`,
          waiting,
          ACCOUNT_NAME,
          WS2,
          'a note with nowhere left to go',
          `${WS2}-panel-1`,
          nextIssuedAt(),
          nextIssuedAt(),
        );
      });
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await vi.waitFor(async () => expect(await routingOf(waiting)).toBeNull(), { timeout: 15_000, interval: 50 });
      expect(asked).not.toContain('a note with nowhere left to go');
    });

    it('stores how sure a refreshed proposal is', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      answerFor = (note, system) =>
        note === 'a note about validation' && system.includes('Somewhere else')
          ? { says: proposing(compliance, 'a compliance question', 'closest') }
          : { says: PROPOSES_NOTHING };
      const waiting = await captureANote('a note about validation');
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);
      await untilRouted(waiting, compliance);
      expect(await fitOf(waiting)).toBe('closest');
    });

    it('withdraws a stale proposal once a refresh concludes nothing fits any more', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      // Written directly, with a proposal from an earlier round already
      // standing on it and no `capture_item` behind it at all - only the
      // refresh under test ever reads this item, so there is no capture-time
      // moment-2 job racing to withdraw the same proposal itself and leaving
      // the assertion below unable to tell which of the two did it.
      const waiting = nextId();
      await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec(
          `INSERT INTO items
             (id, tenant_id, workspace_id, source, captured_message, title, status, unseen,
              filing_suggestions, created_at, updated_at)
           VALUES (?, ?, ?, 'internal', ?, 'Typed by hand', 'to_process', 0, ?, ?, ?)`,
          waiting,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          'a note that will not fit any more',
          JSON.stringify([{ kind: 'panel', panelId: compliance, category: null, reason: 'a compliance question', sureness: 'likely' }]),
          nextIssuedAt(),
          nextIssuedAt(),
        ),
      );
      const settling = await captureANote('call jan about the invoice');

      await moveOnto(settling, elsewhere);

      await vi.waitFor(async () => expect(await routingOf(waiting)).toBeNull(), {
        timeout: 15_000,
        interval: 50,
      });
      // The withdrawal takes the fit with it.
      expect(await fitOf(waiting)).toBeNull();
    });
  });
});

/**
 * "Give reproposePanels the same rewrite-history logging reproposeTexts
 * already has" (issue 581). Driven through `handleQueue` with items written
 * directly, as "filing several items in quick succession" above is, so the
 * refresh is the only thing that ever asks the model or writes a row here.
 */
describe('Suggestions', () => {
  /**
   * One refresh over an item in every situation it can end in. The one it
   * cannot is the item going between the read and the write: items are only
   * ever tombstoned, and the history row queued for one refuses its hard
   * deletion, so the store cannot produce that case.
   */
  async function aRefreshOverEverySituation() {
    const compliance = await aPanel('Compliance questions');
    const temporary = await aPanel('Temporary');
    answerFor = async (note) => {
      switch (note) {
        case 'a note that fits a panel':
          return { says: proposing(compliance, 'a compliance question') };
        case 'a note the model makes nothing of':
          // Not a panel choice at all, so the answer is discarded.
          return { says: { ...PROPOSES_NOTHING, suggestions: 'none' } as unknown as typeof PROPOSES_NOTHING };
        case 'a note whose panel goes while it is read': {
          const deleted = await postChange('delete_panel', {
            commandId: nextId(),
            issuedAt: '2026-09-10T10:00:02.000Z',
            workspaceId: WORKSPACE_ID,
            panelId: temporary,
          });
          expect(deleted.status).toBe(200);
          return { says: proposing(temporary) };
        }
        case 'a note that fails':
          return 'fails';
        default:
          return { says: PROPOSES_NOTHING };
      }
    };
    const ids = {
      fits: await anUnfiledNote('a note that fits a panel'),
      madeNothingOf: await anUnfiledNote('a note the model makes nothing of'),
      nothingFits: await anUnfiledNote('a note nothing fits'),
      noLongerFits: await anUnfiledNote('a note whose panel no longer fits', compliance),
      panelGoes: await anUnfiledNote('a note whose panel goes while it is read'),
      fails: await anUnfiledNote('a note that fails'),
    };

    await handleQueue(batchOf(aRefreshOf(WORKSPACE_ID)).batch, env);

    return { compliance, ids };
  }

  describe('a refresh after a filing records what it proposed for every item it read', () => {
    it('keeps exactly one record for every item the refresh asks the model about', async () => {
      await aRefreshOverEverySituation();

      const rows = await historyRows();
      const recorded = rows.map((row) => row.item_id).sort();
      // Only this case's own notes: a job an earlier case queued can still be
      // asking about one of its own while this runs, under a loaded suite.
      const own = new Set([
        'a note that fits a panel',
        'a note the model makes nothing of',
        'a note nothing fits',
        'a note whose panel no longer fits',
        'a note whose panel goes while it is read',
        'a note that fails',
      ]);
      const askedAbout = [...new Set(asked)].filter((note) => own.has(note));
      expect(askedAbout).toHaveLength(6);
      expect(new Set(recorded).size).toBe(recorded.length);
      // Every item's note is asked about by the refresh and by nothing else,
      // so a call the refresh makes without recording it shows up here as
      // one more note asked about than there are records.
      expect(recorded).toHaveLength(askedAbout.length);
      expect(rows.every((row) => row.status !== 'pending')).toBe(true);
    });

    it('records each outcome, with the panel and its reason where one was proposed', async () => {
      const { compliance, ids } = await aRefreshOverEverySituation();
      const rows = await historyRows();
      const rowFor = (itemId: string) => rows.find((row) => row.item_id === itemId);

      const expected = [
        { situation: 'a panel fits', itemId: ids.fits, status: 'rewritten', panel: compliance, reason: 'a compliance question', message: /proposed a panel/ },
        // An answer out of schema is a failure, retried, since issue 2128; the note has no reading, so no Guess is stored.
        { situation: 'the model makes nothing of it', itemId: ids.madeNothingOf, status: 'failed', panel: null, reason: null, message: /the answer was not usable/ },
        { situation: 'nothing fits, and nothing did before', itemId: ids.nothingFits, status: 'left-as-is', panel: null, reason: null, message: /nothing fits/ },
        { situation: 'nothing fits any more', itemId: ids.noLongerFits, status: 'rewritten', panel: null, reason: null, message: /withdrew the panel proposed before/ },
        { situation: 'the panel goes while it is read', itemId: ids.panelGoes, status: 'left-as-is', panel: null, reason: null, message: /nothing fits/ },
        { situation: 'the model cannot be reached', itemId: ids.fails, status: 'failed', panel: null, reason: null, message: /./ },
      ];
      for (const { situation, itemId, status, panel, reason, message } of expected) {
        const row = rowFor(itemId);
        expect(row, situation).toBeDefined();
        expect({ situation, status: row!.status }).toEqual({ situation, status });
        expect({ situation, panel: row!.proposed_panel_id, reason: row!.proposed_panel_reason }).toEqual({ situation, panel, reason });
        expect(row!.message, situation).toMatch(message);
        // Only the panel is ever re-proposed here, never the two texts.
        expect({ situation, title: row!.title_after, description: row!.description_after }).toEqual({
          situation,
          title: null,
          description: null,
        });
      }
    });

    /**
     * "Rename Rewrite history to Smart refinements, and show each field's
     * change" (issue 614): whatever it ends in, a refresh looked at the
     * suggested panel alone, and started from the one the item had.
     */
    it('records that it looked at the suggested panel, and the one the item had, whatever it ends in', async () => {
      const { compliance, ids } = await aRefreshOverEverySituation();
      const rows = await historyRows();

      expect(
        Object.entries(ids).map(([situation, itemId]) => {
          const row = rows.find((one) => one.item_id === itemId)!;
          return { situation, looksAt: row.looks_at, panelBefore: row.panel_before_id };
        }),
      ).toEqual(
        Object.keys(ids).map((situation) => ({
          situation,
          looksAt: 'panel',
          panelBefore: situation === 'noLongerFits' ? compliance : null,
        })),
      );
    });

    it('records nothing where there was nothing to refresh', async () => {
      await aPanel('Compliance questions');

      await handleQueue(batchOf(aRefreshOf(WORKSPACE_ID)).batch, env);

      expect(asked).toEqual([]);
      expect(await historyRows()).toEqual([]);
    });

    it('records nothing, and asks nothing, where this environment has no API key', async () => {
      await aPanel('Compliance questions');
      await anUnfiledNote('a note nothing fits');
      env.ANTHROPIC_API_KEY = '';

      await handleQueue(batchOf(aRefreshOf(WORKSPACE_ID)).batch, env);

      expect(asked).toEqual([]);
      expect(await historyRows()).toEqual([]);
    });
  });

  describe('the suggested panel a refresh settles on is the one the item carries, never one it was refused', () => {
    it.each([
      { situation: 'one panel to another', proposes: 'other' as const, files: false, after: 'other' as const },
      { situation: 'the same panel suggested again', proposes: 'compliance' as const, files: false, after: 'compliance' as const },
      { situation: 'filed while the refresh was reading it', proposes: 'other' as const, files: true, after: 'compliance' as const },
    ])('$situation', async ({ proposes, files, after }) => {
      const panels = { compliance: await aPanel('Compliance questions'), other: await aPanel('Validation') };
      const filedOn = await aPanel('Somewhere else');
      const itemId = await anUnfiledNote('a note being refreshed', panels.compliance);
      answerFor = async (note) => {
        if (note === 'a note being refreshed' && files) await fileOnto(itemId, filedOn);
        return { says: proposing(panels[proposes]) };
      };

      await handleQueue(batchOf(aRefreshOf(WORKSPACE_ID)).batch, env);

      const row = (await historyRows()).find((one) => one.item_id === itemId)!;
      expect({ before: row.panel_before_id, after: row.proposed_panel_id }).toEqual({
        before: panels.compliance,
        after: panels[after],
      });
    });
  });
});

import { beforeEach, afterEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { ACCOUNT_WIDE, type CommandName, type CommandPayload } from '@cockpit/shared';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  OTHER_USER_ID,
  TASK_TYPE_ID,
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inStoreAsItIs,
  inTheStore,
  seedRegister,
  signInAs,
  startFromEmpty,
  storeNamed,
  taskTypeIn,
} from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import type { EnrichmentJob } from '../../../src/jobs/enrichment.js';

/**
 * Integration level: a real store, and the capture arrives through the real
 * Worker (`SELF.fetch`, via `asUser`), so the route, the write path, the queue
 * this Worker declares and its own consumer all run. What is faked is the one
 * horizontal dependency - the model, at the network boundary, exactly as the
 * issuer is faked for signing in (tests/integration/issuer.ts). Whether the
 * real model obeys the prompt is the contract tier's question
 * (tests/contract/clean-up-a-note.v25.test.ts).
 *
 * **The queue is real.** The pool runs this Worker's declared consumer, so a
 * capture really does put a message on a queue and the consumer really does
 * pick it up; the cases below wait for that rather than calling the job. The
 * two that cannot be reached that way - a job naming an item of another account,
 * and one naming an item that has gone - hand a message to `handleQueue`, which
 * is the same entry point the runtime calls.
 *
 * Naming: "command" and "queue" are the architecture's words and stay inside
 * these helpers, out of anything the runner prints.
 */

export const NOTE = 'part 11 audit trail q for validation protocol, who signs off eod';
export const A_READING = {
  language: 'English',
  title: 'Part 11 audit trail question for the validation protocol',
  message:
    'A question about the Part 11 audit trail, for the validation protocol. Needs to be clear by end of day who signs off on it; the note does not say who that is.',
  readings: [] as unknown[],
};

/** A second, different reading, so a case can tell "not rewritten" from "rewritten the same way". */
export const SOMETHING_ELSE = {
  language: 'English',
  title: 'Something else entirely',
  message: 'A completely different reading of the same note.',
  readings: [] as unknown[],
};

/**
 * A note that genuinely reads two ways ("Offer the other readings when a
 * captured note says two things", issue 297) - the POC's own proof, `call
 * jan`, though what is actually read here is `NOTE` above; the model's
 * answer, not the note it was asked about, is what a fake stands in for.
 */
export const AMBIGUOUS_NOTE = {
  language: 'English',
  title: 'Call Jan',
  message: 'Call Jan.',
  readings: [{ title: 'Call in January', message: '', meaning: "'jan' is short for January" }],
};

/** What the model does when it is asked. */
export type Answering =
  | { says: unknown }
  // Answers by what is being asked, for a case where one capture makes two different calls.
  | { by: (call: { system: string }) => unknown }
  | { text: string }
  | 'fails'
  | 'declines';

/** One block of a call's message where it carries images ("Capture: a captured chat screenshot is never seen by the reading", issue 2149). */
export type SentBlock = { type: 'text'; text: string } | { type: 'image'; source: { type: string; media_type: string; data: string } };

export const asked: {
  system: string;
  /** The words of the note; empty where the call carries images, whose blocks are in `content`. */
  note: string;
  /** The message exactly as sent: the note, or the images followed by it. */
  content: string | SentBlock[];
  blocks: { text: string; cache_control?: unknown }[];
  model: string;
}[] = [];

/**
 * The calls restating an Item for the send window ("Send to Claude: the prompt adds instructions nobody asked for…", issue 2143),
 * kept apart and answered apart: the cases about cleaning a note up count and read only their own calls. `answer` is what the model
 * writes; `fails` makes the call itself fail, as a model that cannot be reached does.
 */
export const restating: { asked: { system: string; item: string }[]; answer: unknown; fails: boolean } = {
  asked: [],
  answer: { language: 'English', restated: 'A restated item.' },
  fails: false,
};

/**
 * The calls naming what a send asked ("Send to Claude: a way of starting used on every send has to be typed every time…", issue
 * 2144), kept apart and answered apart for the same reason. `answer` is what the model writes, or a function of what it was
 * asked (the line quoted to it and the labels it was given); `fails` makes the call itself fail.
 */
export const labelling: { asked: { system: string; item: string }[]; answer: unknown | ((asked: string) => unknown); fails: boolean } = {
  asked: [],
  answer: { label: 'Scope' },
  fails: false,
};

/** Whether a call is a send's ask being named, by the sentence only that prompt carries. */
export const isALabel = (call: { system: string }) => call.system.includes('Name what they ask Claude to do in one word');

/**
 * The calls joining a Merge's description ("Faithful text", issue 2042), kept
 * apart and answered apart for the same reason. `answer` is what the model
 * writes; `fails` makes the call itself fail.
 */
export const merging: { asked: { system: string; item: string }[]; answer: unknown; fails: boolean } = {
  asked: [],
  answer: { language: 'English', description: 'A joined description.' },
  fails: false,
};

/** Whether a call is a merge being joined, by the sentence only that prompt carries. */
export const isAMerge = (call: { system: string }) => call.system.includes('Someone has merged several items into one');

/**
 * The calls tidying the description of an Item a Split made ("Split: the new Items keep their fragments exactly as cut…", issue
 * 2120), kept apart and answered apart for the same reason. `answer` is what the model writes; `fails` makes the call itself fail;
 * `during` runs while the call is out, as an edit or an Undo does in life.
 */
export const tidying: { asked: { system: string; item: string }[]; answer: unknown; fails: boolean; during: (() => Promise<unknown>) | null } = {
  asked: [],
  answer: { language: 'English', description: 'A tidied description.' },
  fails: false,
  during: null,
};

/** Whether a call is a description being tidied, by the sentence only that prompt carries. */
export const isATidy = (call: { system: string }) => call.system.includes('You tidy the description of one item');

/**
 * The calls rewriting the description of an Item from its form ("Item form: a description can't be rewritten once words were added
 * at its end…", issue 2160), kept apart and answered apart for the same reason. `stopReason` is how the model ended: `max_tokens` is an
 * answer cut off by the token limit.
 */
export const rewriting: {
  asked: { system: string; item: string }[];
  answer: unknown;
  fails: boolean;
  stopReason: string;
  during: (() => Promise<unknown>) | null;
} = {
  asked: [],
  answer: { language: 'English', description: 'A rewritten description.' },
  fails: false,
  stopReason: 'end_turn',
  during: null,
};

/** Whether a call is a description being rewritten, by the sentence only that prompt carries. */
export const isARewrite = (call: { system: string }) => call.system.includes('The person asks you to rewrite the description of one item');

/**
 * The calls proposing how to split an Item ("Brainstorming: a note holding
 * several ideas can't be taken apart", issue 1828), kept apart and answered
 * apart for the same reason. `answer` is what the model proposes; `fails` makes
 * the call itself fail, as a model that cannot be reached does.
 */
export const splitting: { asked: { system: string; item: string }[]; answer: unknown; fails: boolean } = {
  asked: [],
  answer: { language: 'English', items: [] },
  fails: false,
};

/** Whether a call is a split being proposed, by the sentence only that prompt carries. */
export const isASplit = (call: { system: string }) => call.system.includes('You propose where to cut it');

/** Whether a call is an Item being restated, by the sentence only that prompt carries. */
export const isARestate = (call: { system: string }) => call.system.includes("You restate the item's words more clearly");

/**
 * What happens between the note being sent and the answer coming back - which
 * is the only way to reach the window an edit can land in: a person typing
 * while the model is reading.
 */
export const reading: { during: ((call: { system: string }) => Promise<unknown>) | null } = { during: null };

/**
 * Puts a model on the network, and refuses every other address - so a case that
 * starts talking to the real internet says so instead of quietly costing money.
 */
export function theModelIs(answering: Answering): void {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    if (url.hostname !== 'api.anthropic.com') {
      throw new Error(`the suite tried to reach ${url.origin}`);
    }

    const sent = JSON.parse(
      input instanceof Request ? await input.clone().text() : String(init?.body ?? '{}'),
    ) as { model: string; system: { text: string; cache_control?: unknown }[]; messages: { content: string }[] };
    // Sent as blocks, the fixed half first and cached ("Enable prompt caching on the note-cleanup prompt", issue 584);
    // read here as the one text the model sees.
    const system = sent.system.map((block) => block.text).join('\n\n');
    if (isASplit({ system })) {
      splitting.asked.push({ system, item: sent.messages[0]!.content });
      if (splitting.fails) throw new Error('the model could not be reached');
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: JSON.stringify(splitting.answer) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (isARewrite({ system })) {
      rewriting.asked.push({ system, item: sent.messages[0]!.content });
      if (rewriting.during) await rewriting.during();
      if (rewriting.fails) throw new Error('the model could not be reached');
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: JSON.stringify(rewriting.answer) }],
        stop_reason: rewriting.stopReason,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (isATidy({ system })) {
      tidying.asked.push({ system, item: sent.messages[0]!.content });
      if (tidying.during) await tidying.during();
      if (tidying.fails) throw new Error('the model could not be reached');
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: JSON.stringify(tidying.answer) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (isAMerge({ system })) {
      merging.asked.push({ system, item: sent.messages[0]!.content });
      if (merging.fails) throw new Error('the model could not be reached');
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: JSON.stringify(merging.answer) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (isALabel({ system })) {
      const item = sent.messages[0]!.content;
      labelling.asked.push({ system, item });
      if (labelling.fails) throw new Error('the model could not be reached');
      const answer = typeof labelling.answer === 'function' ? (labelling.answer as (asked: string) => unknown)(item) : labelling.answer;
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: JSON.stringify(answer) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (isARestate({ system })) {
      restating.asked.push({ system, item: sent.messages[0]!.content });
      if (restating.fails) throw new Error('the model could not be reached');
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: sent.model,
        content: [{ type: 'text', text: JSON.stringify(restating.answer) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    // A string, or the images followed by the note: the one call that is sent images is the clean-up's.
    const content = sent.messages[0]!.content as string | SentBlock[];
    asked.push({ system, note: typeof content === 'string' ? content : '', content, blocks: sent.system, model: sent.model });

    if (reading.during) await reading.during({ system });

    if (answering === 'fails') throw new Error('the model could not be reached');
    return Response.json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5',
      content:
        answering === 'declines'
          ? []
          : [
              {
                type: 'text',
                text:
                  'text' in answering
                    ? answering.text
                    : JSON.stringify(
                        isASuggestion({ system })
                          ? suggestionsFrom('by' in answering ? answering.by({ system }) : answering.says)
                          : 'by' in answering
                            ? answering.by({ system })
                            : answering.says,
                      ),
              },
            ],
      stop_reason: answering === 'declines' ? 'refusal' : 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  });
}

export async function postChange<N extends CommandName>(name: N, payload: CommandPayload<N>, userId?: string) {
  return asUser(
    `http://cockpit.test/v1/commands/${name}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
    userId,
  );
}

let seq = 0;
export function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

export async function captureANote(
  overrides: Partial<CommandPayload<'capture_item'>> = {},
  userId?: string,
): Promise<string> {
  const itemId = overrides.itemId ?? nextId();
  const response = await postChange(
    'capture_item',
    {
      commandId: nextId(),
      issuedAt: '2026-09-09T10:00:00.000Z',
      workspaceId: WORKSPACE_ID,
      itemId,
      message: NOTE,
      ...overrides,
    },
    userId,
  );
  expect(response.status).toBe(200);
  return itemId;
}

/**
 * The two texts an item shows, read out of the store of the account that owns
 * it - which for the case about the boundary between accounts is the whole
 * point: reading somebody else's item out of *this* account's store would
 * answer "nothing" whether the job had written or not.
 */
export async function textsOf(itemId: string, accountName = ACCOUNT_NAME) {
  const rows = await inStoreAsItIs(accountName, (sql) =>
    sql
      .exec<{
        title: string;
        description: string | null;
        captured_message: string | null;
        readings: string | null;
        next_action: string | null;
      }>(
        'SELECT title, description, captured_message, readings, next_action FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        accountName,
      )
      .toArray(),
  );
  const row = rows[0];
  return row && { ...row, readings: row.readings ? JSON.parse(row.readings) : null };
}

/**
 * Waits for the note to have been read, which happens after the capture has
 * been answered and is what the whole feature is: capture never waits on it.
 */
export async function untilTheNoteHasBeenRead(itemId: string): Promise<void> {
  await vi.waitFor(
    async () => {
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    },
    { timeout: 15_000, interval: 50 },
  );
}

/**
 * Captures a fresh note against whatever fixture rows a case has already set
 * up, and waits for the read that follows - the shape every case in this file
 * that asserts on `asked[0].system` against pre-arranged evidence shares,
 * rather than each spelling out its own `asked = []`/`vi.waitFor` pair.
 */
export async function readAgain(): Promise<void> {
  asked.length = 0;
  await captureANote({ itemId: nextId() });
  await vi.waitFor(() => expect(asked.some(isACleanUp)).toBe(true), { timeout: 15_000, interval: 50 });
  // A refresh a filing queued earlier can still be asking the model about
  // where an item belongs; it is not the read this case asserts on.
  asked.splice(0, asked.length, ...asked.filter(isACleanUp));
}

/**
 * Waits for the suggestions that follow a clean-up to have been worked out for
 * a note ("Inbox filing suggestions: a waiting note only ever gets one Panel
 * proposed", issue 2037): the list is stored whole, an empty one too, so the
 * note carrying one is the sign. A call that stored nothing is not waited for.
 */
export async function untilTheNoteHasBeenSuggested(itemId: string, accountName = ACCOUNT_NAME): Promise<void> {
  await vi.waitFor(
    async () => {
      const rows = await inStoreAsItIs(accountName, (sql) =>
        sql
          .exec<{ filing_suggestions: string | null }>('SELECT filing_suggestions FROM items WHERE id = ? AND tenant_id = ?', itemId, accountName)
          .toArray(),
      );
      expect(rows[0]?.filing_suggestions ?? null).not.toBeNull();
    },
    { timeout: 15_000, interval: 50 },
  );
}

/** Waits for the note to have been read and then for its suggestions: what most cases that look at where it could be filed want. */
export async function untilTheNoteHasBeenReadAndSuggested(itemId: string): Promise<void> {
  await untilTheNoteHasBeenRead(itemId);
  await untilTheNoteHasBeenSuggested(itemId);
}

/** The first call that asked where a note could be filed, which carries the Panels, the filings and the open Items it was read against. */
export function theSuggestion(): (typeof asked)[number] {
  const call = asked.find(isASuggestion);
  if (!call) throw new Error('no call asked where a note could be filed');
  return call;
}

/**
 * Captures a note and waits until the call that asks where it could be filed
 * has been made, keeping only that call: the way a case that reads what the
 * model was sent for it gets it. A refresh a filing queued earlier can be
 * asking about other notes meanwhile; those are not it.
 */
export async function suggestAgain(): Promise<void> {
  asked.length = 0;
  await captureANote({ itemId: nextId() });
  await vi.waitFor(() => expect(asked.some((call) => isASuggestion(call) && call.note.includes(NOTE))).toBe(true), { timeout: 15_000, interval: 50 });
  asked.splice(0, asked.length, ...asked.filter((call) => isASuggestion(call) && call.note.includes(NOTE)));
}

/** Whether a call is a note being cleaned up, by the worked examples only that prompt carries. */
export const isACleanUp = (call: { system: string }) => call.system.includes('Examples.');

/** Whether a call is the read of which places a note's words mean, by the list of names only that prompt carries. */
export const isAPlaceRead = (call: { system: string }) => call.system.includes('Places:');

/** Whether a call is a Panel being chosen for an item, which is every call that is neither of the two above. */
export const isASuggestion = (call: { system: string }) => call.system.includes('You suggest where it could be filed');

/** The same, under the name the cases that count Panel choices read best with. */
export const isAPanelChoice = isASuggestion;

/**
 * What a suggestion call answers with (`suggest-a-filing.v3`: its Panels, then
 * the open Items), from what a case says the model does. A case says it as a
 * reading with a `panel` beside it - the Panel the model would name - or as `{
 * suggestions }`, one ranked list of every way, where it is about the list
 * itself; a Panel with no id, or no panel at all, is a model naming no Panel,
 * and `fit: 'closest'` is how unsure it is. Targets are given as ids, which the
 * reader takes as readily as the keys the prompt names them by. A case that
 * says `{ panels, items }` is passed on as it is.
 */
export function suggestionsFrom(answer: unknown): unknown {
  if (typeof answer === 'object' && answer !== null && 'panels' in answer) return answer;
  type Way = { kind: string; target: string; category?: string; reason: string; sureness: string };
  const asV2 = (ways: Way[]) => ({
    panels: ways.filter((one) => one.kind === 'panel').map(({ target, category, reason, sureness }) => ({ target, category: category ?? '', reason, sureness })),
    items: ways.filter((one) => one.kind !== 'panel').map(({ kind, target, reason, sureness }) => ({ kind, target, reason, sureness })),
  });
  if (typeof answer === 'object' && answer !== null && 'suggestions' in answer) {
    const { suggestions } = answer as { suggestions: unknown };
    // A list that is no list stays out of schema, as a case answering it means.
    return Array.isArray(suggestions) ? asV2(suggestions as Way[]) : { panels: suggestions, items: [] };
  }
  const named = answer as { panelId?: string; panel?: { panelId?: string; reason?: string; fit?: string } } | null;
  const panel = named?.panel ?? (named?.panelId === undefined ? undefined : (named as { panelId: string; reason?: string; fit?: string }));
  if (!panel?.panelId) return asV2([]);
  return asV2([{ kind: 'panel', target: panel.panelId, category: '', reason: panel.reason || 'a reason', sureness: panel.fit === 'closest' ? 'maybe' : 'sure' }]);
}

/** What `reading.during` runs: `meanwhile`, during the first call of the kind `which` picks out, and during no other. */
export function duringThe(
  which: (call: { system: string }) => boolean,
  meanwhile: () => Promise<unknown>,
): (call: { system: string }) => Promise<unknown> {
  let ran = false;
  return async (call) => {
    if (ran || !which(call)) return;
    ran = true;
    await meanwhile();
  };
}

/** The names the read of a note's place words answers with; each left out names nothing. */
export interface PlaceAnswer {
  workspace?: string;
  dashboard?: string;
  panels?: string[];
}

/**
 * The calls one capture naming a place makes ("File a capture on the panels
 * you name, read from the spoken path", issue 1116): the clean-up, which gives
 * the words, and the read of which names they mean - or, with `place` null, a
 * clean-up giving no words. `cleanUp` rides on the first, and `choosing`
 * answers a Panel choice for the workspace the item moved to.
 */
export function theModelReadsAPlace(
  place: PlaceAnswer | 'fails' | null,
  { cleanUp = {}, choosing = null }: { cleanUp?: object; choosing?: unknown } = {},
): void {
  theModelIs({
    by: (call) => {
      if (isACleanUp(call)) return { ...A_READING, ...cleanUp, ...(place === null ? {} : { place: 'the words saying where' }) };
      // What a case says the model names for the note is what the call that asks where it could be filed answers.
      if (!isAPlaceRead(call)) return choosing ?? cleanUp;
      if (place === 'fails') throw new Error('the model could not be reached');
      return { workspace: place?.workspace ?? '', dashboard: place?.dashboard ?? '', panels: place?.panels ?? [] };
    },
  });
}

/** The Panels an item is filed on, each with its place there, read straight out of the store. */
export async function panelsHolding(itemId: string): Promise<{ panelId: string; position: number }[]> {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ panel_id: string; position: number }>(
        'SELECT panel_id, position FROM panel_items WHERE item_id = ? AND tenant_id = ? ORDER BY panel_id',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  return rows.map((row) => ({ panelId: row.panel_id, position: row.position }));
}

/** The filing choices recorded for an item, read straight out of the store ("Inbox filing suggestions", issue 2038). */
export async function decisionsOn(itemId: string) {
  return inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ workspace_id: string; kind: string; chosen_panel_id: string; top_suggestion: string | null }>(
        'SELECT workspace_id, kind, chosen_panel_id, top_suggestion FROM filing_decisions WHERE item_id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
}

/** How each filing recorded for an item says it was made ("Inbox filing suggestions: a match can't tell a taken suggestion from your own choice", issue 2108). */
export async function howOn(itemId: string): Promise<(string | null)[]> {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql.exec<{ how: string | null }>('SELECT how FROM filing_decisions WHERE item_id = ? AND tenant_id = ?', itemId, ACCOUNT_NAME).toArray(),
  );
  return rows.map((row) => row.how);
}

/**
 * The routing Cockpit proposed for an item, read straight out of the store -
 * the panel half of "Propose where a captured note belongs, without filing it
 * there" (issue 298), beside `textsOf` above.
 */
export async function routingOf(itemId: string, accountName = ACCOUNT_NAME) {
  const rows = await inStoreAsItIs(accountName, (sql) =>
    sql
      .exec<{ filing_suggestions: string | null }>(
        'SELECT filing_suggestions FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        accountName,
      )
      .toArray(),
  );
  if (!rows[0]) return null;
  // The Panel the list names first: the proposed Panel columns are no longer written ("Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040).
  const listed = (JSON.parse(rows[0].filing_suggestions ?? '[]') as { kind: string; panelId?: string; reason: string }[]).find((one) => one.kind === 'panel');
  return { proposed_panel_id: listed?.panelId ?? null, proposed_panel_reason: listed?.reason ?? null };
}

/** What the proposed Panel columns hold, read straight out of the store: nothing writes them any more ("Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040). */
export async function proposalColumnsOf(itemId: string, accountName = ACCOUNT_NAME) {
  const rows = await inStoreAsItIs(accountName, (sql) =>
    sql
      .exec<{ proposed_panel_id: string | null; proposed_panel_reason: string | null; proposed_panel_fit: string | null }>(
        'SELECT proposed_panel_id, proposed_panel_reason, proposed_panel_fit FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        accountName,
      )
      .toArray(),
  );
  return rows[0] ?? null;
}

/**
 * The Panel an Item is proposed and how sure that is, as the Inbox reads them -
 * through its Workspace's snapshot ("Propose the closest Panel at capture, and
 * draw a less certain one dashed", issue 1107).
 */
export async function proposalShownFor(itemId: string, workspaceId = WORKSPACE_ID) {
  const response = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(response.status).toBe(200);
  const held = (await response.json()) as {
    items: { id: string; filingSuggestions?: { kind: string; panelId?: string; sureness: string }[] | null }[];
  };
  const item = held.items.find((one) => one.id === itemId);
  const top = item?.filingSuggestions?.find((one) => one.kind === 'panel');
  // How sure it is, as the chip reads it: a Panel only fits how sure it is, the rest is the closest one.
  return item && { proposedPanelId: top?.panelId ?? null, proposedPanelFit: top ? (top.sureness === 'sure' ? 'clear' : 'closest') : null };
}

/** An item's priority and when the person last made it their own, read straight out of the store. */
export async function priorityOf(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ priority: string | null; priority_set_at: string | null }>(
        'SELECT priority, priority_set_at FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  return rows[0] ?? null;
}

/** What Cockpit changed on one item, newest first, as its own tab reads it. */
export async function historyOf(
  itemId: string,
): Promise<
  {
    id: string;
    status: string;
    prioritySet: string | null;
    dueDateSet: string | null;
    workspaceSet: string | null;
    panelsFiledOn: string[];
  }[]
> {
  const response = await asUser(`http://cockpit.test/v1/items/${itemId}/rewrite-history`);
  expect(response.status).toBe(200);
  return (
    (await response.json()) as {
      entries: {
        id: string;
        status: string;
        prioritySet: string | null;
        dueDateSet: string | null;
        workspaceSet: string | null;
        panelsFiledOn: string[];
      }[];
    }
  ).entries;
}

/** An item's due date, whether the person made it theirs, and the time zone it was captured in, read straight out of the store. */
export async function dueDateOf(itemId: string, accountName = ACCOUNT_NAME) {
  const rows = await inStoreAsItIs(accountName, (sql) =>
    sql
      .exec<{
        due_date: string | null;
        due_date_set_at: string | null;
        due_date_chosen_at: string | null;
        captured_time_zone: string | null;
      }>(
        'SELECT due_date, due_date_set_at, due_date_chosen_at, captured_time_zone FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        accountName,
      )
      .toArray(),
  );
  return rows[0] ?? null;
}

/** The Workspace an item is in and whether anybody has said it belongs there, read straight out of the store. */
export async function workspaceOf(itemId: string) {
  const rows = await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql
      .exec<{ workspace_id: string; workspace_decided: number; updated_at: string }>(
        'SELECT workspace_id, workspace_decided, updated_at FROM items WHERE id = ? AND tenant_id = ?',
        itemId,
        ACCOUNT_NAME,
      )
      .toArray(),
  );
  const row = rows[0];
  return row && { workspaceId: row.workspace_id, decided: row.workspace_decided === 1, updatedAt: row.updated_at };
}

/** The ids of the items one Workspace's Inbox could draw - its snapshot, which both the Inbox and every Panel are drawn from. */
export async function itemsDrawnIn(workspaceId: string): Promise<string[]> {
  const response = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(response.status).toBe(200);
  const held = (await response.json()) as { items: { id: string }[]; filings: { itemId: string }[] };
  const filed = new Set(held.filings.map((filing) => filing.itemId));
  return held.items.filter((item) => !filed.has(item.id)).map((item) => item.id);
}

/** Waits for the reading that follows a capture to have been recorded as done, whatever it changed. */
export async function untilTheChangeIsRecorded(itemId: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const [entry] = await historyOf(itemId);
      expect(entry?.status).toMatch(/^(rewritten|left-as-is)$/);
    },
    { timeout: 15_000, interval: 50 },
  );
}

/** Whether an item is filed on any Panel at all - the Inbox is the absence of one. */
export async function isFiled(itemId: string, accountName = ACCOUNT_NAME): Promise<boolean> {
  const rows = await inStoreAsItIs(accountName, (sql) =>
    sql.exec('SELECT 1 FROM panel_items WHERE item_id = ? AND tenant_id = ?', itemId, accountName).toArray(),
  );
  return rows.length > 0;
}

export async function aPanel(name: string, kind: 'items' | 'filter' = 'items'): Promise<string> {
  const panelId = nextId();
  const response = await postChange('add_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:00.000Z',
    workspaceId: WORKSPACE_ID,
    dashboardId: DASHBOARD_ID,
    panelId,
    name,
    kind,
  });
  expect(response.status).toBe(200);
  return panelId;
}

/** A second Dashboard of the Workspace, so a Panel can be made on it too. */
export async function aDashboard(): Promise<string> {
  const dashboardId = nextId();
  const response = await postChange('add_dashboard', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:00.000Z',
    workspaceId: WORKSPACE_ID,
    dashboardId,
    panelId: nextId(),
    name: `Dashboard ${dashboardId}`,
  });
  expect(response.status).toBe(200);
  return dashboardId;
}

/** A Panel on a named Dashboard - unlike `aPanel`, not pinned to `DASHBOARD_ID`. */
export async function aPanelOn(dashboardId: string, name: string): Promise<string> {
  const panelId = nextId();
  const response = await postChange('add_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:00.000Z',
    workspaceId: WORKSPACE_ID,
    dashboardId,
    panelId,
    name,
    kind: 'items',
  });
  expect(response.status).toBe(200);
  return panelId;
}

export async function fileOnto(itemId: string, panelId: string): Promise<void> {
  const response = await postChange('add_item_to_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:01.000Z',
    workspaceId: WORKSPACE_ID,
    itemId,
    panelId,
    order: [itemId],
  });
  expect(response.status).toBe(200);
}

/**
 * Settles a routing, which is what writes a decision-history entry
 * ("Learn where notes belong from where you actually file them", issue 299) -
 * unlike `fileOnto` above, which is `add_item_to_panel` and writes none.
 */
export async function moveOnto(itemId: string, panelId: string, workspaceId = WORKSPACE_ID): Promise<void> {
  const response = await postChange('move_item_to_panel', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:01.000Z',
    workspaceId,
    itemId,
    panelId,
    order: [itemId],
  });
  expect(response.status).toBe(200);
}

/** Keeps a Panel out of proposals, or lets it back in. */
export async function neverPropose(panelId: string, neverPropose: boolean): Promise<void> {
  const response = await postChange('set_panel_never_propose', {
    commandId: nextId(),
    issuedAt: '2026-09-09T10:00:02.000Z',
    workspaceId: WORKSPACE_ID,
    panelId,
    neverPropose,
  });
  expect(response.status).toBe(200);
}

/** One message, shaped the way the runtime hands them over; `retried` hears the message asked for again. */
export function batchOf(job: EnrichmentJob, retried: () => void = () => {}) {
  const message = {
    id: 'message-1',
    timestamp: new Date(),
    body: job as unknown,
    attempts: 1,
    ack: () => {},
    retry: retried,
  };
  return {
    queue: 'cockpit-enrichment',
    messages: [message],
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as Parameters<typeof handleQueue>[0];
}

/** Registers, in the file that calls it, the setup every case here shares: a store, a key that proves nothing, and the model on the network. */
export function aModelThatReads(): void {
  beforeEach(async () => {
    await applyD1Migrations(env.DB, inject('migrations'));
    await startFromEmpty();
    await seedRegister();
    asked.length = 0;
    reading.during = null;
    restating.asked.length = 0;
    restating.answer = { language: 'English', restated: 'A restated item.' };
    restating.fails = false;
    labelling.asked.length = 0;
    labelling.answer = { label: 'Scope' };
    labelling.fails = false;
    merging.asked.length = 0;
    merging.answer = { language: 'English', description: 'A joined description.' };
    merging.fails = false;
    rewriting.asked.length = 0;
    rewriting.answer = { language: 'English', description: 'A rewritten description.' };
    rewriting.fails = false;
    rewriting.stopReason = 'end_turn';
    rewriting.during = null;
    tidying.asked.length = 0;
    tidying.answer = { language: 'English', description: 'A tidied description.' };
    tidying.fails = false;
    tidying.during = null;
    splitting.asked.length = 0;
    splitting.answer = { language: 'English', items: [] };
    splitting.fails = false;
    // The suite runs with no key at all (vitest.config.ts), which is what keeps
    // every other file's captures from reaching a model. This file is the one
    // that wants a reading, so it sets one - and the fake below is what the key
    // is spent against.
    env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
    // Signed in first, because signing in puts an issuer on the network and would
    // otherwise replace the model put there below.
    await signInAs();
    await signInAs(OTHER_USER_ID);
    theModelIs({ says: A_READING });
  });

  afterEach(() => {
    env.ANTHROPIC_API_KEY = '';
    vi.unstubAllGlobals();
  });
}

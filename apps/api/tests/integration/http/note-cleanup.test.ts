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
  keepingPanelOne,
  seedRegister,
  signInAs,
  startFromEmpty,
  storeNamed,
  taskTypeIn,
} from '../seed.js';
import { handleQueue } from '../../../src/jobs/index.js';
import {
  NOTE,
  A_READING,
  SOMETHING_ELSE,
  AMBIGUOUS_NOTE,
  type Answering,
  asked,
  reading,
  theModelIs,
  postChange,
  nextId,
  captureANote,
  textsOf,
  untilTheNoteHasBeenRead,
  readAgain,
  suggestAgain,
  theSuggestion,
  untilTheNoteHasBeenSuggested,
  untilTheNoteHasBeenReadAndSuggested,
  duringThe,
  isACleanUp,
  isASuggestion,
  routingOf,
  proposalShownFor,
  priorityOf,
  historyOf,
  dueDateOf,
  workspaceOf,
  itemsDrawnIn,
  untilTheChangeIsRecorded,
  isFiled,
  aPanel,
  aDashboard,
  aPanelOn,
  fileOnto,
  moveOnto,
  neverPropose,
  aModelThatReads,
  batchOf,
} from './note-cleanup.support.js';

aModelThatReads();

/** What the call asking where a note could be filed carries as the account's decision history, without the open Items beside it. */
function inTheHistory(): string {
  const { system } = theSuggestion();
  return system.slice(system.indexOf('Decision history'), system.indexOf('Open items nearest the note'));
}

/** Waits for a note to have been read as a given title, and then for its suggestions. */
async function untilReadAs(itemId: string, title: string): Promise<void> {
  await vi.waitFor(async () => expect((await textsOf(itemId))?.title).toBe(title), { timeout: 15_000, interval: 50 });
  await untilTheNoteHasBeenSuggested(itemId);
}

describe('Capture', () => {
  describe('a note you capture is read back and given a title and a message of its own', () => {
    it('replaces both texts with what was read, and keeps the note itself untouched', async () => {
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      const texts = await textsOf(itemId);
      expect(texts?.description).toBe(A_READING.message);
      expect(texts?.captured_message).toBe(NOTE);
    });

    it('is read whole, and read on its own rather than beside anybody else’s notes', async () => {
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      expect(asked).toHaveLength(1);
      expect(asked[0]!.note).toBe(NOTE);
      // The one thing sent besides the note is the prompt, which is a file in
      // the repository - so nothing of the account's other items can travel
      // with it (issue 296, "it may add nothing the note does not contain").
      expect(asked[0]!.system).toContain('You are part of Cockpit');
    });

    it('is read by Sonnet 5.5, with the rules cached and the day it was captured on after them, and nothing of where it could be filed', async () => {
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      const sent = asked[0]!;
      expect(sent.model).toBe('claude-sonnet-5-5');
      expect(sent.blocks).toHaveLength(2);
      expect(sent.blocks.map((block) => block.cache_control)).toEqual([{ type: 'ephemeral' }, undefined]);
      expect(sent.blocks[0]!.text).toContain('Examples.');
      expect(sent.blocks[1]!.text).toContain('Captured on');
      expect(sent.system).not.toContain('Decision history');
      expect(sent.system).not.toContain('Panels:');
    });

    it('reads a note that belongs to no workspace yet, like any other', async () => {
      const itemId = await captureANote({ workspaceDecided: false });

      await untilTheNoteHasBeenRead(itemId);

      expect((await textsOf(itemId))?.description).toBe(A_READING.message);
    });
  });

  /**
   * "Offer the other readings when a captured note says two things" (issue
   * 297): reporting none is the common case, proved by every fixture above
   * that reads `A_READING` and finds no readings on the row it wrote. What is
   * proved here is the rare case, and that it stops as soon as the texts are
   * somebody's own.
   */
  describe('a note that genuinely reads two ways offers the others beside the one written', () => {
    it('writes the other readings alongside the title and message it settled on', async () => {
      theModelIs({ says: AMBIGUOUS_NOTE });
      const itemId = await captureANote();

      await vi.waitFor(
        async () => {
          expect((await textsOf(itemId))?.title).toBe(AMBIGUOUS_NOTE.title);
        },
        { timeout: 15_000, interval: 50 },
      );

      const texts = await textsOf(itemId);
      expect(texts?.readings).toEqual([
        { title: 'Call in January', description: '', meaning: "'jan' is short for January" },
      ]);
    });

    it('offers nothing once you have already made the texts your own', async () => {
      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);
      await postChange('set_title', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        title: 'Mine',
      });
      theModelIs({ says: AMBIGUOUS_NOTE });

      await handleQueue(
        batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: nextId() }),
        env,
      );

      expect((await textsOf(itemId))?.readings).toBeNull();
    });
  });

  /**
   * "Item Next action: a captured note's next step stays buried in its text"
   * (issue 1791): the Next action rides on the same call and the same
   * proposal as the two texts, so it lands with them and is refused with them.
   */
  describe('a next step the note states is proposed as its Next action, with the texts', () => {
    const A_NEXT_STEP = { ...A_READING, nextAction: 'Confirm 4 Feb to Steven' };

    it('writes the title, the message and the Next action together', async () => {
      theModelIs({ says: A_NEXT_STEP });
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      const texts = await textsOf(itemId);
      expect(texts?.title).toBe(A_READING.title);
      expect(texts?.next_action).toBe('Confirm 4 Feb to Steven');
    });

    it('leaves the Next action empty where the note states none', async () => {
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      expect((await textsOf(itemId))?.next_action).toBeNull();
    });

    it('writes the texts and no Next action where the answer holds one of 201 characters', async () => {
      theModelIs({ says: { ...A_READING, nextAction: 'x'.repeat(201) } });
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      const texts = await textsOf(itemId);
      expect(texts?.title).toBe(A_READING.title);
      expect(texts?.next_action).toBeNull();
    });

    it('writes nothing of the reading, and leaves the Next action empty, once you have edited the title', async () => {
      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);
      await postChange('set_title', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        title: 'Mine',
      });
      theModelIs({ says: { ...SOMETHING_ELSE, nextAction: 'Ring Steven' } });

      await handleQueue(
        batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: nextId() }),
        env,
      );

      const texts = await textsOf(itemId);
      expect(texts?.title).toBe('Mine');
      expect(texts?.next_action).toBeNull();
    });
  });

  /**
   * "Propose where a captured note belongs, without filing it there" (issue
   * 298): the routing half of the same job, riding on the same model call as
   * the texts above.
   */
  describe('a note is proposed a panel, without being filed on it', () => {
    it('writes the proposal and leaves the item in the Inbox', async () => {
      const compliance = await aPanel('Compliance questions');
      theModelIs({ says: { ...A_READING, panel: { panelId: compliance, reason: 'a compliance question', fit: 'clear' } } });

      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);

      await vi.waitFor(
        async () => {
          expect((await routingOf(itemId))?.proposed_panel_id).toBe(compliance);
        },
        { timeout: 15_000, interval: 50 },
      );
      expect((await routingOf(itemId))?.proposed_panel_reason).toBe('a compliance question');
      expect(await isFiled(itemId)).toBe(false);
    });

    /**
     * "Propose the closest Panel at capture, and draw a less certain one
     * dashed" (issue 1107): how sure the proposal is, kept with it and read
     * back the way the Inbox reads it.
     */
    // Clear only where the notes like it sit there too, which a note with no reading has none of (issue 2128; `filing-suggestions.test.ts`).
    it.each([
      { situation: 'the closest match', said: 'closest', fit: 'closest' },
      { situation: 'clear, with nothing like it placed', said: 'clear', fit: 'closest' },
    ])('keeps a proposal said to be $situation as $fit', async ({ said, fit }) => {
      const compliance = await aPanel('Compliance questions');
      theModelIs({ says: { ...A_READING, panel: { panelId: compliance, reason: 'a compliance question', fit: said } } });

      const itemId = await captureANote();

      await vi.waitFor(
        async () => {
          expect(await proposalShownFor(itemId)).toEqual({ proposedPanelId: compliance, proposedPanelFit: fit });
        },
        { timeout: 15_000, interval: 50 },
      );
    });

    /**
     * "File a note on Panels from Capture, skipping the Inbox" (issue 1101): a
     * note filed at capture has been answered by the person, so the model is
     * not offered a Panel for it - and where it names one anyway, none is kept.
     */
    it('is not asked a panel for a note filed when it was captured, and keeps none for it', async () => {
      const filedOn = await aPanel('Falcon');
      const zebra = await aPanel('Zebra budget');
      theModelIs({ says: { ...A_READING, panel: { panelId: zebra, reason: 'a zebra question', fit: 'clear' } } });

      const itemId = await captureANote({ panelIds: [filedOn] });
      await untilTheNoteHasBeenRead(itemId);
      await untilTheChangeIsRecorded(itemId);
      // Run to its end here, so the case is not passing on the job not having got there yet.
      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId }), env);
      expect(asked.filter(isASuggestion)).toHaveLength(0);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
    });

    it('proposes nothing where the model names no panel - the common, right answer', async () => {
      // A Panel to offer, without which the model is never asked.
      await keepingPanelOne();
      theModelIs({ says: A_READING });

      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);
      await untilTheChangeIsRecorded(itemId);
      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId }), env);

      expect(asked.filter(isASuggestion).length).toBeGreaterThan(0);
      const routing = await routingOf(itemId);
      expect(routing?.proposed_panel_id).toBeNull();
      expect(routing?.proposed_panel_reason).toBeNull();
    });

    /**
     * "Never trust a panel id back": the schema's own `enum` should already
     * make this impossible against the real model, but the fake here answers
     * whatever it is told to, which is exactly what proves the check does not
     * depend on the model behaving - `readProposal`'s own validation is what
     * catches it, before the job ever tries to write anything.
     */
    it('never proposes a panel it did not itself offer', async () => {
      const foreign = nextId();
      // One Panel to offer, so there is a call for the model to answer wrongly.
      await aPanel('Compliance questions');
      theModelIs({ says: { ...A_READING, panel: { panelId: foreign, reason: 'not actually offered', fit: 'clear' } } });

      const itemId = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
    });

    /**
     * Settling a routing is filing it, so an item already on a Panel by the
     * time this write lands has already answered the question a proposal
     * asks - and the write refuses to disturb what is already true, the same
     * rule `command-service.ts`'s own comment states.
     */
    it('discards the proposal, and disturbs nothing, when the item was filed while the note was being read', async () => {
      const compliance = await aPanel('Compliance questions');
      const elsewhere = await aPanel('Somewhere else');
      // The first, automatic read proposes no panel - spent here so that the
      // manual second read below is the only one that ever tries to, and the
      // race is on that write and nothing else.
      const itemId = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(itemId);
      asked.length = 0;
      theModelIs({ says: { ...A_READING, panel: { panelId: compliance, reason: 'a compliance question', fit: 'clear' } } });
      reading.during = duringThe(isASuggestion, () => fileOnto(itemId, elsewhere));

      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId }), env);

      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
      expect(await isFiled(itemId)).toBe(true);
    });

    /**
     * The panel a routing proposal names is checked fresh, at the moment of
     * writing, against what is actually still true - not against the list the
     * prompt was built from - which is what catches one deleted in the window
     * between asking and this write landing.
     */
    it('discards the proposal when the panel it named was deleted while the note was being read', async () => {
      const compliance = await aPanel('Compliance questions');
      theModelIs({ says: { ...A_READING, panel: { panelId: compliance, reason: 'a compliance question', fit: 'clear' } } });
      reading.during = duringThe(isASuggestion, () =>
        postChange('delete_panel', {
          commandId: nextId(),
          issuedAt: '2026-09-09T10:00:01.000Z',
          workspaceId: WORKSPACE_ID,
          panelId: compliance,
        }),
      );

      const itemId = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
    });

    /**
     * `delete_workspace` tombstones the Workspace alone and leaves its
     * Dashboards and Panels untouched, so a Panel of a deleted Workspace would
     * otherwise still read as live to everything but this check.
     */
    it('discards the proposal when the item’s own workspace was deleted while the note was being read', async () => {
      const compliance = await aPanel('Compliance questions');
      theModelIs({ says: { ...A_READING, panel: { panelId: compliance, reason: 'a compliance question', fit: 'clear' } } });
      reading.during = duringThe(isASuggestion, () =>
        postChange('delete_workspace', {
          commandId: nextId(),
          issuedAt: '2026-09-09T10:00:01.000Z',
          workspaceId: WORKSPACE_ID,
        }),
      );

      const itemId = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
    });

    /**
     * The text cleanup this job already did has no dependency on the
     * Workspace at all (`propose_item_texts`'s own handler checks only the
     * Item) - so a Workspace gone *before* the Panels read even runs must not
     * hold that cleanup hostage to a read only the routing half needs.
     */
    it('still cleans up the note when the item’s own workspace had already been deleted', async () => {
      const compliance = await aPanel('Compliance questions');
      // The first, automatic read is spent with the workspace still live, so
      // the second - driven after the deletion - is the only one testing
      // this race.
      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);
      await postChange('delete_workspace', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
      });
      theModelIs({ says: { ...SOMETHING_ELSE, panel: { panelId: compliance, reason: 'a compliance question', fit: 'clear' } } });

      await handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: nextId() }), env);
      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId }), env);

      expect((await textsOf(itemId))?.title).toBe(SOMETHING_ELSE.title);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
    });

    it('offers only the panels that take items, never a Filter', async () => {
      await aPanel('Compliance questions');
      await aPanel('Reading list', 'filter');
      theModelIs({ says: A_READING });

      const itemId = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(theSuggestion().system).toContain('Compliance questions');
      expect(theSuggestion().system).not.toContain('Reading list');
    });
  });

  /**
   * "Keep a Panel out of proposals with Never propose" (issue 848). The clean-up
   * and the re-proposal take their panels from one read, so the clean-up's
   * prompt stands for both.
   */
  describe('a panel flagged Never propose is never proposed', () => {
    it('is left out of the panels a note is offered, and offered again once cleared', async () => {
      await aPanel('Compliance questions');
      const nextUp = await aPanel('Next up');
      await neverPropose(nextUp, true);

      await suggestAgain();
      expect(asked[0]!.system).toContain('Compliance questions');
      expect(asked[0]!.system).not.toContain('Next up');

      await neverPropose(nextUp, false);
      await suggestAgain();
      expect(asked[0]!.system).toContain('Next up');
    });

    /** Flagged while the note is being read, so the panel was offered and only the write can refuse it. */
    it('discards a proposal naming it, when it was flagged while the note was being read', async () => {
      const nextUp = await aPanel('Next up');
      // The first, automatic read proposes nothing; the second, run to its end
      // here, is the one whose write meets the flag.
      const itemId = await captureANote();
      await untilTheNoteHasBeenReadAndSuggested(itemId);
      asked.length = 0;
      theModelIs({ says: { ...A_READING, panel: { panelId: nextUp, reason: 'next in line', fit: 'clear' } } });
      reading.during = duringThe(isASuggestion, () => neverPropose(nextUp, true));

      await handleQueue(batchOf({ kind: 'suggest-filings', accountName: ACCOUNT_NAME, itemId }), env);

      expect(asked.filter(isASuggestion)).toHaveLength(1);
      expect((await routingOf(itemId))?.proposed_panel_id).toBeNull();
    });
  });

  /**
   * The suggestion call reads the open Items nearest the note, rendered into
   * the system prompt, which is as far as an integration test can reach into a
   * call whose ranking is a live model's judgment call. What it reads of where
   * other notes sit is `filing-suggestions.test.ts`'s.
   */
  describe('a proposal is asked with the open items nearest the note', () => {
    it('names another open item, with where it is', async () => {
      // A Panel to propose, without which nothing is asked.
      await keepingPanelOne();
      theModelIs({ says: SOMETHING_ELSE });
      const waiting = await captureANote({ message: 'still sitting in the inbox' });
      await untilReadAs(waiting, SOMETHING_ELSE.title);
      asked.length = 0;
      theModelIs({ says: A_READING });

      const itemId = await captureANote({ message: 'a second, unrelated note' });
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(theSuggestion().system).toContain(SOMETHING_ELSE.title);
      expect(theSuggestion().system).toContain('in the inbox');
      // Not the note itself - it is not "another" note to its own call, and it
      // is sent as the message being asked about, never as part of the system
      // prompt's own reading material.
      expect(theSuggestion().system).not.toContain('a second, unrelated note');
    });

    /**
     * An Item nobody has said the Workspace of yet shows in every Workspace's
     * Inbox at once ("Capture something before you know which workspace it
     * belongs to", issue 165) - so it is still "captured lately and not yet
     * filed" for a note being proposed in any of them, this one included.
     */
    it('names an undecided note as well, which waits in every workspace’s inbox', async () => {
      await keepingPanelOne();
      theModelIs({ says: SOMETHING_ELSE });
      const waiting = await captureANote({ message: 'where does this go', workspaceDecided: false });
      await untilReadAs(waiting, SOMETHING_ELSE.title);
      asked.length = 0;
      theModelIs({ says: A_READING });

      const itemId = await captureANote({ message: 'a second, unrelated note' });
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(theSuggestion().system).toContain(SOMETHING_ELSE.title);
    });

    it('names a filed note among the open items as what it is now, filed on a panel', async () => {
      const compliance = await aPanel('Compliance questions');
      const filed = await captureANote({ message: 'part 11 audit trail question' });
      await untilTheNoteHasBeenReadAndSuggested(filed);
      await moveOnto(filed, compliance);
      asked.length = 0;

      const itemId = await captureANote({ message: 'a second, unrelated note' });
      await untilTheNoteHasBeenReadAndSuggested(itemId);

      expect(theSuggestion().system).toContain('on Compliance questions');
    });
  });

  describe('capturing never waits on the reading and never fails because of it', () => {
    it.each([
      { situation: 'nothing was ever set up to read a note', key: '', model: null },
      { situation: 'the model could not be reached', key: 'a-key', model: 'fails' as const },
      { situation: 'the model declined the note', key: 'a-key', model: 'declines' as const },
      { situation: 'the answer was not an answer', key: 'a-key', model: { text: 'Here you go!' } },
      {
        situation: 'the proposed title was the whole note handed back',
        key: 'a-key',
        model: { says: { language: 'English', title: 'x'.repeat(201), message: 'A question.' } },
      },
    ])('succeeds and leaves the note named as it was typed when $situation', async ({ key, model }) => {
      env.ANTHROPIC_API_KEY = key;
      if (model) theModelIs(model);

      const itemId = await captureANote();

      // Answered already, and the note is still named as it was typed - which
      // is the whole of "capture never waits on it".
      expect((await textsOf(itemId))?.title).toBe(NOTE);

      // And then the reading is run to the end, so this is not passing on the
      // queue not having got there yet. Driven rather than waited for: waiting
      // out a negative is a sleep, and a sleep is how a case comes to pass for
      // a reason nobody chose.
      await handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: nextId() }), env);

      const texts = await textsOf(itemId);
      expect(texts?.title).toBe(NOTE);
      expect(texts?.description).toBeNull();
    });
  });

  /**
   * **Every case here reads the note once first and then has it read again.**
   * That is not a detour: at-least-once delivery guarantees a second reading
   * eventually, so "what happens the second time" is the real question - and it
   * is the only way to drive the job at a moment this test chooses, a capture
   * having already put a message on the queue of its own.
   */
  describe('a note you have renamed yourself is never rewritten', () => {
    /** The same note read again, which is what the queue will do by itself sooner or later. */
    const readAgain = (itemId: string) =>
      handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: nextId() }), env);

    it.each([
      { situation: 'the title', name: 'set_title' as const, field: { title: 'Mine' } },
      {
        situation: 'the description',
        name: 'set_description' as const,
        field: { description: 'Mine to write' },
      },
      { situation: 'the Next action', name: 'set_next_action' as const, field: { nextAction: 'Call Tom' } },
    ])('leaves both texts alone once you have edited $situation', async ({ name, field }) => {
      // Captured with a priority and a due date, so the texts are the last thing a reading could set.
      const itemId = await captureANote({ priority: 'normal', dueDate: '2026-09-30' });
      await untilTheNoteHasBeenRead(itemId);
      await postChange(name, {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        ...field,
      } as CommandPayload<typeof name>);
      asked.length = 0;
      theModelIs({ says: SOMETHING_ELSE });

      await readAgain(itemId);

      const texts = await textsOf(itemId);
      expect(texts?.title).toBe('title' in field ? 'Mine' : A_READING.title);
      expect(texts?.description).toBe(
        'description' in field ? 'Mine to write' : A_READING.message,
      );
      // And it was never even read a second time: the edit is visible to the
      // job before the model is called at all, so nothing is spent on an answer
      // that would only be refused.
      expect(asked).toHaveLength(0);
    });

    it.each([
      { situation: 'is read again for it where the day it was captured on is known', timeZone: 'Europe/Brussels', reads: 1, expected: '2026-09-11' },
      { situation: 'is never read again for it where no day is known to count from', timeZone: undefined, reads: 0, expected: null },
    ])('with only its due date open, $situation', async ({ timeZone, reads, expected }) => {
      // The priority is chosen, so the due date is all a reading could still set.
      const itemId = await captureANote({ priority: 'normal', ...(timeZone ? { timeZone } : {}) });
      await untilTheNoteHasBeenRead(itemId);
      await postChange('set_title', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        title: 'Mine',
      });
      asked.length = 0;
      theModelIs({ says: { ...SOMETHING_ELSE, dueDate: '2026-09-11' } });

      await readAgain(itemId);

      expect(asked.filter(isACleanUp)).toHaveLength(reads);
      expect((await dueDateOf(itemId))?.due_date).toBe(expected);
    });

    it('still sets the priority the note states once you have edited the title', async () => {
      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);
      await postChange('set_title', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        title: 'Mine',
      });
      theModelIs({ says: { ...SOMETHING_ELSE, priority: 'high' } });

      await readAgain(itemId);

      expect((await textsOf(itemId))?.title).toBe('Mine');
      expect((await priorityOf(itemId))?.priority).toBe('high');
    });

    /**
     * The window the job cannot see: the edit lands *after* the note has been
     * sent to be read and *before* the answer comes back, so the check the job
     * made was true when it made it. What refuses the write is the store, on the
     * row as it stands at the moment of writing.
     */
    it('leaves both texts alone when you rename it while Cockpit is still reading', async () => {
      const itemId = await captureANote();
      await untilTheNoteHasBeenRead(itemId);
      asked.length = 0;
      theModelIs({ says: SOMETHING_ELSE });
      reading.during = () =>
        postChange('set_title', {
          commandId: nextId(),
          issuedAt: '2026-09-09T10:00:02.000Z',
          workspaceId: WORKSPACE_ID,
          itemId,
          title: 'Typed while it was thinking',
        });

      await readAgain(itemId);

      expect(asked).toHaveLength(1);
      const texts = await textsOf(itemId);
      expect(texts?.title).toBe('Typed while it was thinking');
      expect(texts?.description).toBe(A_READING.message);
    });
  });

  /**
   * "Read a priority you say when you capture" (issue 1076). The model is
   * faked, so these prove what Cockpit does with the priority it is handed back,
   * not how well a note is read.
   */
  describe('a priority the note states is set on the item', () => {
    it.each([
      { situation: 'the note says it is high priority', says: 'high', expected: 'high' },
      { situation: 'the note says there is no rush', says: 'low', expected: 'low' },
      { situation: 'the note says nothing about its priority', says: undefined, expected: null },
      { situation: 'the answer names a priority Cockpit does not have', says: 'urgent', expected: null },
    ])('$situation', async ({ says, expected }) => {
      theModelIs({ says: { ...A_READING, ...(says === undefined ? {} : { priority: says }) } });

      const itemId = await captureANote();
      await untilTheChangeIsRecorded(itemId);

      expect((await priorityOf(itemId))?.priority).toBe(expected);
      // The texts beside it land whatever the priority was.
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    });
  });

  describe('a priority you choose yourself is never replaced by the one the note states', () => {
    const setPriority = (itemId: string, priority: 'low' | 'normal' | 'high' | null, issuedAt: string) =>
      postChange('set_priority', { commandId: nextId(), issuedAt, workspaceId: WORKSPACE_ID, itemId, priority });

    it.each([
      {
        situation: 'chosen in the Capture strip',
        capturedWith: 'normal' as const,
        meanwhile: null,
        expected: 'normal',
      },
      {
        situation: 'set to Low while Cockpit is still reading the note',
        capturedWith: undefined,
        meanwhile: (itemId: string) => setPriority(itemId, 'low', '2026-09-09T10:00:01.000Z'),
        expected: 'low',
      },
      {
        situation: 'set to High and cleared again while Cockpit is still reading the note',
        capturedWith: undefined,
        meanwhile: async (itemId: string) => {
          await setPriority(itemId, 'high', '2026-09-09T10:00:01.000Z');
          await setPriority(itemId, null, '2026-09-09T10:00:02.000Z');
        },
        expected: null,
      },
    ])('keeps a priority $situation', async ({ capturedWith, meanwhile, expected }) => {
      theModelIs({ says: { ...A_READING, priority: 'high' } });
      const itemId = nextId();
      if (meanwhile) reading.during = () => meanwhile(itemId);

      await captureANote({ itemId, ...(capturedWith ? { priority: capturedWith } : {}) });
      await untilTheChangeIsRecorded(itemId);

      expect((await priorityOf(itemId))?.priority).toBe(expected);
      // And the change list says nothing about a priority it did not set.
      expect((await historyOf(itemId))[0]?.prioritySet).toBeNull();
    });

    it('takes a change you made offline, sent after the note was read', async () => {
      theModelIs({ says: { ...A_READING, priority: 'high' } });
      const itemId = await captureANote();
      await untilTheChangeIsRecorded(itemId);
      expect((await priorityOf(itemId))?.priority).toBe('high');

      // Made a second after capturing, long before Cockpit read the note, and
      // only arriving now: Cockpit's reading did not make it look stale.
      const response = await setPriority(itemId, 'low', '2026-09-09T10:00:01.000Z');

      expect(((await response.json()) as { applied: boolean }).applied).toBe(true);
      expect((await priorityOf(itemId))?.priority).toBe('low');
    });

    it('sets the priority once when the same note is read twice', async () => {
      theModelIs({ says: { ...A_READING, priority: 'high' } });
      const itemId = await captureANote();
      await untilTheChangeIsRecorded(itemId);
      const [first] = await historyOf(itemId);

      await handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: first!.id }), env);

      expect((await priorityOf(itemId))?.priority).toBe('high');
      const history = await historyOf(itemId);
      expect(history).toHaveLength(1);
      expect(history[0]!.prioritySet).toBe('high');
    });

    it('still lists the priority it set when the same note is read again after you edit the title', async () => {
      theModelIs({ says: { ...A_READING, priority: 'high' } });
      const itemId = await captureANote();
      await untilTheChangeIsRecorded(itemId);
      const [first] = await historyOf(itemId);
      await postChange('set_title', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:01.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        title: 'Mine',
      });

      await handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: first!.id }), env);

      const [entry] = await historyOf(itemId);
      expect(entry?.status).toBe('rewritten');
      expect(entry?.prioritySet).toBe('high');
    });
  });

  describe('what Cockpit changed records the priority it set', () => {
    it('records the priority set on an item that had none', async () => {
      theModelIs({ says: { ...A_READING, priority: 'high' } });

      const itemId = await captureANote();
      await untilTheChangeIsRecorded(itemId);

      const [entry] = await historyOf(itemId);
      expect(entry?.status).toBe('rewritten');
      expect(entry?.prioritySet).toBe('high');
    });
  });

  /**
   * "Read a due date you say when you capture, on your own calendar" (issue
   * 1077). The model is faked, so these prove which day Cockpit tells it the
   * note was captured on and what it does with the date handed back - not how
   * well a note is read. Which calendar day an instant falls on in a zone is
   * `captureDay`'s, proved without a store (tests/unit/domain/capture-day.test.ts).
   */
  describe('a capture keeps the time zone it was made in', () => {
    it.each([
      { situation: 'a capture that carries its time zone', timeZone: 'Europe/Brussels', expected: 'Europe/Brussels' },
      { situation: 'a capture kept offline before captures carried one', timeZone: undefined, expected: null },
      { situation: 'a time zone this server does not know', timeZone: 'Mars/Olympus_Mons', expected: 'Mars/Olympus_Mons' },
    ])('$situation', async ({ timeZone, expected }) => {
      const itemId = await captureANote(timeZone === undefined ? {} : { timeZone });

      expect((await dueDateOf(itemId))?.captured_time_zone).toBe(expected);
    });

    it('refuses a capture whose time zone is not a time zone name, and keeps nothing', async () => {
      const itemId = nextId();
      const response = await postChange('capture_item', {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:00.000Z',
        workspaceId: WORKSPACE_ID,
        itemId,
        message: NOTE,
        timeZone: 'nine hours ahead',
      });

      expect(response.status).toBe(400);
      // The store is brought up to date first: nothing before this has opened it.
      expect(await inTheStore((sql) => sql.exec('SELECT id FROM items WHERE id = ?', itemId).toArray())).toEqual([]);
    });
  });

  describe('a note is read on the calendar it was captured on', () => {
    /** The day the model was told the note `message` was captured on. */
    const toldOf = (message: string) =>
      asked.find((call) => call.note === message && isACleanUp(call))?.system.match(/Captured on: [^\n]*/u)?.[0];

    it.each([
      {
        situation: 'its own time zone, ahead of UTC across midnight',
        earlier: [],
        own: 'Pacific/Auckland',
        told: 'Captured on: Thursday 2026-09-10',
      },
      {
        situation: 'the time zone of the latest capture that had one, where it has none',
        earlier: [
          { zone: 'America/New_York', at: '2026-09-09T09:00:00.000Z' },
          { zone: 'Pacific/Auckland', at: '2026-09-09T10:00:00.000Z' },
        ],
        own: undefined,
        told: 'Captured on: Thursday 2026-09-10',
      },
      {
        situation: 'an earlier capture’s readable time zone, where its own is one this server cannot read',
        earlier: [{ zone: 'Pacific/Auckland', at: '2026-09-09T10:00:00.000Z' }],
        own: 'Mars/Olympus_Mons',
        told: 'Captured on: Thursday 2026-09-10',
      },
      {
        situation: 'no day at all, where no capture of the account ever had a time zone',
        earlier: [],
        own: undefined,
        told: 'Captured on: (not known',
      },
    ])('by $situation', async ({ earlier, own, told }) => {
      for (const [index, { zone, at }] of earlier.entries()) {
        await captureANote({ issuedAt: at, timeZone: zone, message: `earlier note ${index}` });
      }
      const message = 'send anna the q3 numbers friday';

      await captureANote({ issuedAt: '2026-09-09T13:00:00.000Z', message, ...(own ? { timeZone: own } : {}) });

      await vi.waitFor(() => expect(toldOf(message)).toBeDefined(), { timeout: 15_000, interval: 50 });
      expect(toldOf(message)).toContain(told);
    });

    it('never reads a note on the time zone of another account’s capture', async () => {
      await captureANote({ workspaceId: WORKSPACE_ID, timeZone: 'Pacific/Auckland', message: 'theirs' }, OTHER_USER_ID);
      const message = 'mine, with no time zone';

      await captureANote({ issuedAt: '2026-09-09T13:00:00.000Z', message });

      await vi.waitFor(() => expect(toldOf(message)).toBeDefined(), { timeout: 15_000, interval: 50 });
      expect(toldOf(message)).toContain('Captured on: (not known');
    });

    it('still reads the priority, and sets no due date, where it has no day to count from', async () => {
      theModelIs({ says: { ...A_READING, priority: 'high', dueDate: '2026-09-11' } });

      const itemId = await captureANote();
      await untilTheChangeIsRecorded(itemId);

      expect((await priorityOf(itemId))?.priority).toBe('high');
      expect((await dueDateOf(itemId))?.due_date).toBeNull();
    });
  });

  describe('a due date the note states is set on the item', () => {
    it.each([
      { situation: 'the note names a day', says: '2026-09-11', expected: '2026-09-11' },
      { situation: 'the note names no day', says: undefined, expected: null },
      { situation: 'the answer gives something that is not a day', says: 'Friday', expected: null },
    ])('$situation', async ({ says, expected }) => {
      theModelIs({ says: { ...A_READING, ...(says === undefined ? {} : { dueDate: says }) } });

      const itemId = await captureANote({ timeZone: 'Europe/Brussels' });
      await untilTheChangeIsRecorded(itemId);

      const stored = await dueDateOf(itemId);
      expect(stored?.due_date).toBe(expected);
      // A date Cockpit read colours along from when it was read, and is not
      // yours: you can still set or clear it, and nothing blocks you.
      expect(stored?.due_date_set_at === null).toBe(expected === null);
      expect(stored?.due_date_chosen_at).toBeNull();
      expect((await textsOf(itemId))?.title).toBe(A_READING.title);
    });
  });

  describe('a due date you choose yourself is never replaced by the one the note states', () => {
    const setDueDate = (itemId: string, dueDate: string | null, issuedAt: string) =>
      postChange('set_due_date', { commandId: nextId(), issuedAt, workspaceId: WORKSPACE_ID, itemId, dueDate });

    it.each([
      {
        situation: 'keeps a due date chosen in the Capture strip',
        capturedWith: { dueDate: '2026-09-10' },
        meanwhile: null,
        expected: '2026-09-10',
      },
      {
        situation: 'keeps a due date cleared while Cockpit is still reading the note',
        capturedWith: {},
        meanwhile: async (itemId: string) => {
          await setDueDate(itemId, '2026-09-30', '2026-09-09T10:00:01.000Z');
          await setDueDate(itemId, null, '2026-09-09T10:00:02.000Z');
        },
        expected: null,
      },
      {
        situation: 'still sets the due date where you chose only the priority',
        capturedWith: { priority: 'normal' as const },
        meanwhile: null,
        expected: '2026-09-11',
      },
    ])('$situation', async ({ capturedWith, meanwhile, expected }) => {
      theModelIs({ says: { ...A_READING, priority: 'high', dueDate: '2026-09-11' } });
      const itemId = nextId();
      if (meanwhile) reading.during = () => meanwhile(itemId);

      await captureANote({ itemId, timeZone: 'Europe/Brussels', ...capturedWith });
      await untilTheChangeIsRecorded(itemId);

      expect((await dueDateOf(itemId))?.due_date).toBe(expected);
      expect((await historyOf(itemId))[0]?.dueDateSet).toBe(expected === '2026-09-11' ? '2026-09-11' : null);
    });
  });

  describe('what Cockpit changed records the due date it set', () => {
    it('records the due date set on an item that had none, once however often the note is read', async () => {
      theModelIs({ says: { ...A_READING, dueDate: '2026-09-11' } });
      const itemId = await captureANote({ timeZone: 'Europe/Brussels' });
      await untilTheChangeIsRecorded(itemId);
      const [first] = await historyOf(itemId);

      await handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: first!.id }), env);

      const history = await historyOf(itemId);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ status: 'rewritten', dueDateSet: '2026-09-11' });
    });
  });


  /**
   * "Merge into an Item: the merged words show only on the Details tab…" (issue 2159): a merge writes the merged
   * words at the end of the description, and its Undo finds them by building them again from the merged note. A
   * reading delivered again after the merge would otherwise write over the one, or change the other so Undo misses it.
   */
  describe('a note read again after a merge leaves the merged words where the merge wrote them', () => {
    const readAgain = (itemId: string) =>
      handleQueue(batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId, attemptId: nextId() }), env);

    async function merged(): Promise<{ into: string; note: string; described: string | null | undefined }> {
      const into = await captureANote();
      const note = await captureANote({ message: 'fix gutr b4 winter' });
      await untilTheNoteHasBeenRead(into);
      await untilTheNoteHasBeenRead(note);
      const merge = { commandId: nextId(), issuedAt: '2026-09-09T10:00:02.000Z', workspaceId: WORKSPACE_ID, itemId: into, into, originalIds: [into, note] };
      expect((await postChange('merge_items', merge)).status).toBe(200);
      theModelIs({ says: SOMETHING_ELSE });
      return { into, note, described: (await textsOf(into))?.description };
    }

    it('keeps the words at the end of the description of the Item merged into', async () => {
      const { into, described } = await merged();

      await readAgain(into);

      expect(described).toContain(`${A_READING.message}\n\n`);
      expect((await textsOf(into))?.description).toBe(described);
    });

    it('leaves the merged note as it was merged, so Undo still takes its words out', async () => {
      const { into, note } = await merged();

      await readAgain(note);
      const undo = { commandId: nextId(), issuedAt: '2026-09-09T10:00:03.000Z', workspaceId: WORKSPACE_ID, itemId: into, originalIds: [note] };
      expect((await postChange('unmerge_items', undo)).status).toBe(200);

      expect((await textsOf(note))?.title).toBe(A_READING.title);
      expect((await textsOf(into))?.description).toBe(A_READING.message);
    });
  });

  /**
   * The reading is Cockpit's own, so there is no way to ask for it from
   * outside. Held here rather than left to the comment on the command that says
   * so: the registry's own note says adding a command means adding it there and
   * writing its handler, "no other wiring", and somebody following that
   * mechanically would publish this one.
   */
  describe('the reading is Cockpit’s to do, and cannot be asked for from outside', () => {
    it.each([
      {
        situation: 'the texts it read',
        name: 'propose_item_texts' as const,
        reading: {
          title: 'Sent by hand',
          description: 'Written by hand, and marked as Cockpit’s to overwrite.',
          readings: [],
        },
      },
      { situation: 'a priority the note stated', name: 'propose_item_fields' as const, reading: { priority: 'high' } },
      {
        situation: 'a workspace the note named',
        name: 'propose_item_fields' as const,
        reading: { settleInWorkspaceId: '018f0000-0000-7000-8000-0000000000aa' },
      },
    ])('offers no address a signed-in browser could send $situation to', async ({ name, reading }) => {
      const response = await postChange(name, {
        commandId: nextId(),
        issuedAt: '2026-09-09T10:00:00.000Z',
        workspaceId: WORKSPACE_ID,
        itemId: await captureANote(),
        ...reading,
      } as CommandPayload<typeof name>);

      expect(response.status).toBe(404);
    });
  });

  describe('a note is only ever read for the account it was captured in', () => {
    it('does nothing for an item of another account, and never reads it', async () => {
      const theirs = await captureANote(
        { workspaceId: WORKSPACE_ID },
        OTHER_USER_ID,
      );
      // Their own note is read by their own job first, so what follows is the
      // only reading left to account for.
      await vi.waitFor(
        async () => {
          expect((await textsOf(theirs, OTHER_ACCOUNT_NAME))?.title).toBe(A_READING.title);
        },
        { timeout: 15_000, interval: 50 },
      );
      asked.length = 0;
      theModelIs({ says: SOMETHING_ELSE });

      await handleQueue(
        batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId: theirs, attemptId: nextId() }),
        env,
      );

      expect(asked).toHaveLength(0);
      // Their note is untouched by a job naming this account: the read inside
      // the store matched no row, so there was nothing to read or write.
      expect((await textsOf(theirs, OTHER_ACCOUNT_NAME))?.title).toBe(A_READING.title);
    });

    it('does nothing for an item that is no longer there', async () => {
      await handleQueue(
        batchOf({ kind: 'clean-up-a-note', accountName: ACCOUNT_NAME, itemId: nextId(), attemptId: nextId() }),
        env,
      );

      expect(asked).toHaveLength(0);
    });
  });
});

/**
 * "Learn how you write from the titles you correct" (issue 394): what this
 * account has corrected before is read for every note it captures, whichever
 * Workspace made the correction and whichever Workspace is reading it now -
 * unlike the routing history above, which is read one Workspace at a time.
 */
describe('Triage', () => {
  describe('a note is read against every correction this account has made in the last 30 days, in any workspace', () => {
    it('reaches a note captured in a different workspace', async () => {
      await alsoWorkspaces();
      const corrected = await captureANote();
      await untilTheNoteHasBeenRead(corrected);
      expect(
        (
          await postChange('set_title', {
            commandId: nextId(),
            // From the clock, since only the last 30 days' corrections are read.
            issuedAt: new Date().toISOString(),
            workspaceId: WORKSPACE_ID,
            itemId: corrected,
            title: 'My own way of saying it',
          })
        ).status,
      ).toBe(200);

      asked.length = 0;
      await captureANote({ workspaceId: 'ws-atlas', itemId: nextId() });
      await vi.waitFor(() => expect(asked.some(isACleanUp)).toBe(true), { timeout: 15_000, interval: 50 });

      expect(asked.find(isACleanUp)!.system).toContain('My own way of saying it');
    });

    it('never surfaces a correction made in another account', async () => {
      const theirs = await captureANote(
        { workspaceId: WORKSPACE_ID },
        OTHER_USER_ID,
      );
      await vi.waitFor(
        async () => {
          expect((await textsOf(theirs, OTHER_ACCOUNT_NAME))?.title).toBe(A_READING.title);
        },
        { timeout: 15_000, interval: 50 },
      );
      expect(
        (
          await postChange(
            'set_title',
            {
              commandId: nextId(),
              issuedAt: '2026-09-09T10:00:02.000Z',
              workspaceId: WORKSPACE_ID,
              itemId: theirs,
              title: 'Their own way of saying it',
            },
            OTHER_USER_ID,
          )
        ).status,
      ).toBe(200);

      asked.length = 0;
      await captureANote();
      await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0), { timeout: 15_000, interval: 50 });

      expect(asked[0]!.system).not.toContain('Their own way of saying it');
    });

    it('says nothing, rather than a placeholder, for an account with no corrections yet', async () => {
      const itemId = await captureANote();

      await untilTheNoteHasBeenRead(itemId);

      expect(asked[0]!.system).not.toContain('Corrections');
    });

    /**
     * Whether a proposal counts as having "stood" turns on whether it has
     * actually been acted on - filed, dismissed or completed - not on
     * whether it merely exists ("Learn how you write from the titles you
     * correct", issue 394; `docs/text-learning.md`, "The rules"). Three filed
     * ones, not one, so the count clears the floor of 3 below which "what
     * stood" is omitted entirely ("Cap the text-learning prompt to the last
     * 30 days, and drop rules and pinned examples as inputs", issue 451).
     */
    it('counts a filed proposal as having stood, and a still-unfiled one in neither direction', async () => {
      for (let i = 0; i < 3; i += 1) {
        const filedId = await captureANote({ itemId: nextId() });
        await untilTheNoteHasBeenRead(filedId);
        const panelId = await aPanel(`Somewhere ${i}`);
        await moveOnto(filedId, panelId);
      }

      const untouchedId = await captureANote({ itemId: nextId() });
      await untilTheNoteHasBeenRead(untouchedId);

      await readAgain();

      // The three filed ones counted and none was corrected; the still-unfiled
      // one would have shown up in this ratio too had it counted.
      expect(asked[0]!.system).toContain('0 of 3 proposed texts were corrected');
    });
  });

  /**
   * "Cap the text-learning prompt to the last 30 days, and drop rules and
   * pinned examples as inputs" (issue 451): both evidence sections read
   * through `store.ts`'s `textLearningContext`, which is what an integration
   * test can reach - the render itself is `note-cleanup.test.ts`'s sibling
   * describes above, and the floor-of-3 arithmetic is `deriveWhatStoodForPrompt`'s
   * own unit tests (tests/unit/domain/text-corrections.test.ts).
   *
   * Written by row rather than through a real correction or a real
   * enrichment pass, for the same reason `aSettledDecision` (this file's
   * sibling describe below) writes by row: what is under test is the query's
   * window, not the write path, which is covered elsewhere.
   */
  describe('the corrections and what stood a proposal reads are bounded to the last 30 days', () => {
    const NOW = Date.now();
    /** Strictly inside the 30-day window at `n` days old, strictly outside it past 30. */
    function daysAgo(n: number): string {
      return new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();
    }

    async function aCorrection(recordedAt: string, capturedMessage: string, settledTitle: string): Promise<void> {
      const itemId = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at)
           VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?)`,
          itemId,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          settledTitle,
          recordedAt,
          recordedAt,
        );
        sql.exec(
          `INSERT INTO text_corrections
             (item_id, tenant_id, captured_message, proposed_title, settled_title, recorded_at, updated_at)
           VALUES (?, ?, ?, 'Proposed', ?, ?, ?)`,
          itemId,
          ACCOUNT_NAME,
          capturedMessage,
          settledTitle,
          recordedAt,
          recordedAt,
        );
      });
    }

    /** A judgeable, acted-on Item whose texts stood - `completed_at` is what makes it `actedOn`. */
    async function aStoodItem(textsProposedAt: string, title: string): Promise<void> {
      const itemId = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO items
             (id, tenant_id, workspace_id, source, title, status, unseen, texts_proposed_at, completed_at,
              created_at, updated_at)
           VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?, ?)`,
          itemId,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          title,
          textsProposedAt,
          textsProposedAt,
          textsProposedAt,
          textsProposedAt,
        );
      });
    }

    /**
     * An Item Cockpit proposed for outside the window, corrected inside it -
     * the case a review of this issue found: windowing `promptCorrections`
     * and `promptStood` on two different fields let such an Item show up
     * under "Corrections" while the ratio directly beneath it read "0 of N
     * proposed texts were corrected", disagreeing with the correction the
     * prompt had just shown.
     */
    async function aStaleProposalCorrectedRecently(
      textsProposedAt: string,
      recordedAt: string,
      settledTitle: string,
    ): Promise<void> {
      const itemId = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO items
             (id, tenant_id, workspace_id, source, title, status, unseen, texts_proposed_at, created_at, updated_at)
           VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?)`,
          itemId,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          settledTitle,
          textsProposedAt,
          textsProposedAt,
          recordedAt,
        );
        sql.exec(
          `INSERT INTO text_corrections
             (item_id, tenant_id, captured_message, proposed_title, settled_title, recorded_at, updated_at)
           VALUES (?, ?, 'a stale note', 'Proposed', ?, ?, ?)`,
          itemId,
          ACCOUNT_NAME,
          settledTitle,
          recordedAt,
          recordedAt,
        );
      });
    }

    it('includes a correction from inside the window, with no minimum count needed', async () => {
      await aCorrection(daysAgo(29), 'a recent note', 'Correction from inside the window');
      await readAgain();

      expect(asked[0]!.system).toContain('Correction from inside the window');
    });

    it('excludes a correction from outside the window', async () => {
      await aCorrection(daysAgo(31), 'an old note', 'Correction from outside the window');
      await readAgain();

      expect(asked[0]!.system).not.toContain('Correction from outside the window');
    });

    /**
     * The floor-of-3 arithmetic itself, for every count either side of it, is
     * unit-tested directly against `deriveWhatStoodForPrompt`
     * (tests/unit/domain/text-corrections.test.ts) - this is the one case
     * that level cannot reach: that a real capture, through the real store
     * and a real cutoff, ends up with "What stood" in the prompt it actually
     * sends.
     */
    it('includes what stood once 3 have stood in the window', async () => {
      await aStoodItem(daysAgo(5), 'stood-one');
      await aStoodItem(daysAgo(5), 'stood-two');
      await aStoodItem(daysAgo(5), 'stood-three');
      await readAgain();

      expect(asked[0]!.system).toContain('What stood');
      expect(asked[0]!.system).toContain('0 of 3 proposed texts were corrected');
    });

    it('never counts an unchanged title from outside the window, even toward the floor', async () => {
      await aStoodItem(daysAgo(5), 'stood-one');
      await aStoodItem(daysAgo(5), 'stood-two');
      await aStoodItem(daysAgo(31), 'stood-outside-the-window');
      await readAgain();

      // Only the two in-window Items count, one short of the floor of 3.
      expect(asked[0]!.system).not.toContain('What stood');
    });

    it('counts a text proposed outside the window but corrected inside it toward what stood, not neither total', async () => {
      await aStoodItem(daysAgo(5), 'stood-one');
      await aStoodItem(daysAgo(5), 'stood-two');
      await aStoodItem(daysAgo(5), 'stood-three');
      await aStaleProposalCorrectedRecently(daysAgo(60), daysAgo(5), 'Corrected long after being proposed');
      await readAgain();

      expect(asked[0]!.system).toContain('Corrected long after being proposed');
      // Four in-window Items now: three stood, one corrected - never "0 of 3".
      expect(asked[0]!.system).toContain('1 of 4 proposed texts were corrected');
    });
  });
});

import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import {
  PHONE,
  PHONE_STEP_NAMES,
  showsOnlyItsInstruction,
  stepAfter,
  whatToMark,
  whereTheCardSits,
  type PhoneStepName,
} from '../../../src/tour/whatThePhoneTourAsks';
import { startTourTrip, takeTourTrip } from '../../../src/tour/theStart';
import {
  READ_WAIT_MS,
  freshCtx,
  notice,
  savePosition,
  savedPosition,
  startsByItself,
  type Ctx,
  type Look,
  type Memory,
  type Screen,
} from '../../../src/tour/whatTheTourAsks';

/**
 * F1: what each step of the first run on a phone asks and how it tells it is done, and that it is
 * the same guide as the tour on a computer ("Getting started on a phone: mail cannot be connected
 * there and nothing explains Capture or the Inbox…", issue 2193). Every check is a question put to
 * the Workspace the tab holds and a clock, so each case is a copy and a time in, an answer out.
 * Where the card sits against the keyboard, the Undo bar and a window is layout, which needs a
 * browser: `tests/e2e/getting-started.test.ts`.
 */

const T0 = 1_800_000_000_000;
const quiet: Screen = { settingsOpen: false, groupShown: false, inInbox: () => false };

function anItem(id: string, over: Record<string, unknown> = {}) {
  return { id, title: id, source: 'internal', textsProposedAt: null, nextAction: null, dueDate: null, priority: null, completedAt: null, ...over };
}
const aMail = (id: string) => anItem(id, { source: 'gmail' });

function held(parts: { items?: unknown[]; panels?: unknown[]; filings?: unknown[] }): WorkspaceSnapshot {
  return { items: [], panels: [], filings: [], children: [], ...parts } as unknown as WorkspaceSnapshot;
}

/** A first run begun on an account holding one Panel and whatever it had in its Inbox. */
function startedOn(base: WorkspaceSnapshot): Ctx {
  const ctx = freshCtx(T0);
  ctx.baseItems = new Set(base.items.map((item) => item.id));
  ctx.basePanels = new Set(base.panels.map((panel) => panel.id));
  return ctx;
}

const step = (name: PhoneStepName) => PHONE.find((one) => one.name === name)!;
const look = (ctx: Ctx, snap: WorkspaceSnapshot, now = T0, screen: Screen = quiet): Look => ({ ctx, snap, now, screen });

/** What the first run makes of the Workspace at `now` while on `on`: it notices, then asks the step. */
function asks(on: PhoneStepName, ctx: Ctx, snap: WorkspaceSnapshot, now = T0, screen: Screen = quiet) {
  notice(snap, ctx, 'capture', now, screen);
  return step(on).done!(look(ctx, snap, now, screen));
}

const BEFORE = held({ panels: [{ id: 'p1', name: 'Panel 1', kind: 'items', workspaceId: 'ws' }] });

function aMemory(): Memory {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

describe('Onboarding', () => {
  describe('the first run on a phone is the same guide as the tour on a computer', () => {
    it.each([
      { situation: 'no core row, on a phone', guides: [], starts: true },
      { situation: 'finished on a computer, then opened on a phone', guides: [{ name: 'core', how: 'finished', settledAt: 'x' }], starts: false },
      { situation: 'finished on a phone, then opened on a computer', guides: [{ name: 'core', how: 'skipped', settledAt: 'x' }], starts: false },
    ])('$situation: starts is $starts', ({ guides, starts }) => {
      expect(startsByItself({ guides, guest: false, rememberedHere: false })).toBe(starts);
    });

    it('keeps its place under the key the tour on a computer keeps its own, by the names of its own steps', () => {
      const session = aMemory();
      const ctx = startedOn(BEFORE);
      ctx.mailConnector = 'gmail';
      ctx.mailMark = 'star';
      savePosition(session, 'acct', 'ws', { step: 'mail', replayed: false, ctx });

      const back = savedPosition<PhoneStepName>(session, 'acct', 'ws', T0 + 5_000, PHONE_STEP_NAMES);

      expect(back?.step).toBe('mail');
      expect(back?.ctx.mailConnector).toBe('gmail');
      expect(back?.ctx.mailMark).toBe('star');
    });

    it('starts again at Welcome from a step only the tour on a computer has', () => {
      const session = aMemory();
      savePosition(session, 'acct', 'ws', { step: 'where', replayed: false, ctx: startedOn(BEFORE) });

      expect(savedPosition<PhoneStepName>(session, 'acct', 'ws', T0, PHONE_STEP_NAMES)?.step).toBe('welcome');
    });
  });

  describe('each phone step moves on when it is done', () => {
    it('is passed over by Not now, which leaves out the step about mail arriving', () => {
      const ctx = startedOn(BEFORE);
      ctx.skipMail = true;

      expect(stepAfter('mail', look(ctx, BEFORE))).toBe('capture');
    });

    it('is not done on the mail step until a connection is made, and is not Settings that says so', () => {
      const ctx = startedOn(BEFORE);

      expect(step('mail').done!(look(ctx, BEFORE, T0, { ...quiet, settingsOpen: true }))).toBe(false);
      expect(step('mail').done!(look(ctx, BEFORE))).toBe(false);
      expect(stepAfter('mail', look(ctx, BEFORE))).toBe('capture');

      ctx.mailConnector = 'gmail';
      expect(step('mail').done!(look(ctx, BEFORE))).toBe(true);
      expect(stepAfter('mail', look(ctx, BEFORE))).toBe('arriving');
    });

    it.each([
      { connector: 'gmail', follows: 'star', says: 'Gmail is connected. Star a mail in Gmail and it turns up here within a few minutes. Finish it here and the star comes off there.' },
      { connector: 'outlook', follows: 'flag', says: 'Outlook is connected. Flag a mail in Outlook and it turns up here within a few minutes. Finish it here and the flag comes off there.' },
      { connector: 'gmail', follows: 'label', says: 'Gmail is connected. Label a mail Cockpit in Gmail and it turns up here within a few minutes. Finish it here and the label comes off there.' },
      { connector: 'outlook', follows: 'category', says: 'Outlook is connected. Give a mail the category Cockpit in Outlook and it turns up here within a few minutes. Finish it here and the category comes off there.' },
      { connector: 'gmail', follows: null, says: 'Gmail is connected. Mark a mail in Gmail and it turns up here within a few minutes. Finish it here and the mark comes off there.' },
    ])('says what to mark in $connector when it follows $follows', ({ connector, follows, says }) => {
      expect(whatToMark(connector, follows)).toBe(says);
    });

    it('has Next at once on the step after connecting, with nothing to wait for, and says the mail has come once it has', () => {
      const ctx = startedOn(BEFORE);
      ctx.mailConnector = 'gmail';
      ctx.mailMark = 'star';

      expect(step('arriving').done).toBeUndefined();
      expect(step('arriving').body(look(ctx, BEFORE, T0 + 1_000))).toContain('Star a mail in Gmail');

      const after = held({ ...BEFORE, items: [aMail('mail-1')] });
      notice(after, ctx, 'capture', T0 + 2_000, quiet);
      expect(ctx.mailIds).toEqual(['mail-1']);
      expect(step('arriving').body(look(ctx, after))).toContain('This came from your mail');
      expect(step('arriving').at(look(ctx, after))).toContain('mail-1');
    });

    it('is passed over where no connection was made', () => {
      expect(step('arriving').skip!(look(startedOn(BEFORE), BEFORE))).toBe(true);
    });

    it('is done with the note written, and takes no mail for it', () => {
      const ctx = startedOn(BEFORE);
      const withMail = held({ ...BEFORE, items: [aMail('mail-1')] });
      expect(asks('capture', ctx, withMail)).toBe(false);

      const written = held({ ...BEFORE, items: [aMail('mail-1'), anItem('note-1')] });
      expect(asks('capture', ctx, written)).toBe(true);
      expect(ctx.newItemId).toBe('note-1');
    });

    it('takes a note that was in the Inbox before the first run for nobody’s own', () => {
      const old = held({ ...BEFORE, items: [anItem('welcome-note')] });
      const ctx = startedOn(old);

      expect(asks('capture', ctx, old)).toBe(false);
    });

    it('is done with the reading in, or after 20 seconds without it, saying it is slow', () => {
      const ctx = startedOn(BEFORE);
      const written = held({ ...BEFORE, items: [anItem('note-1')] });
      notice(written, ctx, 'capture', T0, quiet);

      expect(step('reading').done!(look(ctx, written, T0 + READ_WAIT_MS))).toBe(false);
      const read = held({ ...BEFORE, items: [anItem('note-1', { textsProposedAt: '2026-12-07T10:00:00Z', title: 'Dinner with Steven' })] });
      expect(step('reading').done!(look(ctx, read, T0 + 1_000))).toBe(true);
      expect(ctx.readTimedOut).toBe(false);
      expect(step('reading').done!(look(ctx, written, T0 + READ_WAIT_MS + 1))).toBe(true);
      expect(ctx.readTimedOut).toBe(true);
      expect(step('sense').body(look(ctx, written))).toContain('taking longer than usual');
    });

    it('is done when the note leaves the Inbox: dismissed to the left, filed to the right', () => {
      const ctx = startedOn(BEFORE);
      const there = held({ ...BEFORE, items: [anItem('note-1')] });
      notice(there, ctx, 'capture', T0, quiet);
      expect(step('swipe').done!(look(ctx, there))).toBe(false);

      const dismissed = held({ ...BEFORE, items: [anItem('note-1', { completedAt: '2026-12-07T10:00:00Z' })] });
      expect(step('swipe').done!(look(ctx, dismissed))).toBe(true);

      const filed = held({ ...BEFORE, items: [anItem('note-1')], filings: [{ itemId: 'note-1', panelId: 'p1' }] });
      expect(step('swipe').done!(look(ctx, filed))).toBe(true);
    });

    it('asks only for the swipe left on an account with no Panel to file on, as a new one starts', () => {
      const ctx = startedOn(held({}));
      expect(step('swipe').action!(look(ctx, held({ items: [anItem('note-1')] })))).toBe(
        'Swipe the row left if it’s not for you. Swiping right puts it on a Panel, once you have one.',
      );
      expect(step('swipe').action!(look(ctx, held({ panels: [{ id: 'f', name: 'Due', kind: 'filter', workspaceId: 'ws' }] })))).toContain('Swipe the row left');
      expect(step('swipe').action!(look(ctx, BEFORE))).toBe('Swipe the row right to put it somewhere, or left if it’s not for you.');
    });

    it('is not done at the swipe before a note was written', () => {
      expect(step('swipe').done!(look(startedOn(BEFORE), BEFORE))).toBe(false);
    });

    it('ends on what a computer adds, with Let’s go and nothing after it', () => {
      expect(PHONE_STEP_NAMES[PHONE_STEP_NAMES.length - 1]).toBe('end');
      expect(step('end').done).toBeUndefined();
      expect(step('end').body(look(startedOn(BEFORE), BEFORE))).toContain('Open Cockpit on a computer with the same account');
    });
  });

  describe('the card keeps to its instruction while text is typed, and goes where it clears what it points at', () => {
    it.each([
      { situation: 'text typed in the box', input: { focused: true, at: 'textarea', typed: 'dinner' }, expected: true },
      { situation: 'the box focused and empty, the keyboard up', input: { focused: true, at: 'textarea', typed: '' }, expected: true },
      { situation: 'text typed and the box blurred, a finger going down on Capture', input: { focused: false, at: 'textarea', typed: 'dinner' }, expected: true },
      { situation: 'the box empty and not focused', input: { focused: false, at: 'textarea', typed: '' }, expected: false },
      { situation: 'text typed in a box the step does not point at', input: { focused: true, at: 'li', typed: 'dinner' }, expected: false },
    ])('$situation: shows only its instruction is $expected', ({ input, expected }) => {
      expect(showsOnlyItsInstruction(input)).toBe(expected);
    });

    it.each([
      { situation: 'nothing to point at', input: { pointsAtTop: null, pointsAtHeight: 0, typing: false, viewport: 800 }, expected: 'foot' },
      { situation: 'a row near the top', input: { pointsAtTop: 120, pointsAtHeight: 60, typing: false, viewport: 800 }, expected: 'foot' },
      { situation: 'a row down the screen', input: { pointsAtTop: 600, pointsAtHeight: 60, typing: false, viewport: 800 }, expected: 'top' },
      { situation: 'typing, whatever it points at', input: { pointsAtTop: 120, pointsAtHeight: 60, typing: true, viewport: 800 }, expected: 'top' },
    ])('$situation: sits at the $expected', ({ input, expected }) => {
      expect(whereTheCardSits(input)).toBe(expected);
    });
  });

  describe('the trip out to a mail sign-in is told from one Settings starts', () => {
    it('is taken once, by whatever comes back from it', () => {
      const session = aMemory();
      startTourTrip(session, { connectorId: 'gmail', choice: 'star', at: T0 });

      expect(takeTourTrip(session, T0 + 60_000)).toEqual({ connectorId: 'gmail', choice: 'star', at: T0 });
      expect(takeTourTrip(session, T0 + 60_000)).toBeNull();
    });

    it('is forgotten when it is not come back from within half an hour, so a later connect from Settings stays in Settings', () => {
      const session = aMemory();
      startTourTrip(session, { connectorId: 'outlook', choice: 'flag', at: T0 });

      expect(takeTourTrip(session, T0 + 31 * 60_000)).toBeNull();
    });

    it('is nothing where none was started, or what was kept is not a trip', () => {
      const session = aMemory();
      expect(takeTourTrip(session, T0)).toBeNull();
      session.setItem('cockpit-tour-trip', '{"connectorId":4}');
      expect(takeTourTrip(session, T0)).toBeNull();
    });
  });
});

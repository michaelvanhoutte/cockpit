import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import {
  CORE,
  MAIL_WAIT_MS,
  READ_WAIT_MS,
  freshCtx,
  clearPendingSettle,
  guestRemember,
  keepPendingSettle,
  pendingSettle,
  whatTheMarkerAsks,
  guestRemembers,
  notice,
  savePosition,
  savedPosition,
  startsByItself,
  stepAfter,
  whatTheEndSends,
  closesAtWelcome,
  type Ctx,
  type Look,
  type Memory,
  type Screen,
  type StepName,
} from '../../../src/tour/whatTheTourAsks';

/**
 * F1: what each step of the core tour asks, how it tells it is done, and what the tour keeps
 * between visits ("Getting started: a new account on a computer is left to read the written
 * guide…", issue 2192). Every check is a question put to the Workspace the tab holds and a
 * clock, so each case is a copy and a time in, an answer out. That the bubble is drawn beside a
 * window is `tests/e2e/getting-started.test.ts`: layout needs a browser.
 */

const T0 = 1_800_000_000_000;
const SINCE_THE_START = (ms: number) => T0 + ms;

const quiet: Screen = { settingsOpen: false, groupShown: false, inInbox: () => false };

function anItem(id: string, over: Record<string, unknown> = {}) {
  return { id, title: id, source: 'internal', textsProposedAt: null, nextAction: null, dueDate: null, priority: null, ...over };
}
const aPanel = (id: string, name: string, kind = 'items') => ({ id, name, kind, workspaceId: 'ws' });
const aFiling = (itemId: string, panelId: string) => ({ itemId, panelId });

function held(parts: { items?: unknown[]; panels?: unknown[]; filings?: unknown[] }): WorkspaceSnapshot {
  return { items: [], panels: [], filings: [], children: [], ...parts } as unknown as WorkspaceSnapshot;
}

/** A tour begun on an account holding what `base` holds: Panel 1 where it is `BEFORE`, an account offered the tour again from ?. */
function startedOn(base: WorkspaceSnapshot): Ctx {
  const ctx = freshCtx(T0);
  ctx.baseItems = new Set(base.items.map((item) => item.id));
  ctx.basePanels = new Set(base.panels.map((panel) => panel.id));
  return ctx;
}

const step = (name: StepName) => CORE.find((one) => one.name === name)!;
const look = (ctx: Ctx, snap: WorkspaceSnapshot, now = T0, screen: Screen = quiet): Look => ({ ctx, snap, now, screen });

/** What the tour makes of the Workspace at `now` while on `on`: it notices, then asks the step. */
function asks(on: StepName, ctx: Ctx, snap: WorkspaceSnapshot, now = T0, screen: Screen = quiet) {
  notice(snap, ctx, on, now, screen);
  return step(on).done!(look(ctx, snap, now, screen));
}

const PANEL_1 = aPanel('p1', 'Panel 1');
const HOME = aPanel('home', 'Home');
const BEFORE = held({ panels: [PANEL_1] });

describe('Onboarding', () => {
  describe('the core tour starts by itself exactly where its account has not settled it', () => {
    it.each([
      { situation: 'no core row', input: { guides: [], guest: false, rememberedHere: false }, expected: true },
      {
        situation: 'core finished',
        input: { guides: [{ name: 'core', how: 'finished', settledAt: 'x' }], guest: false, rememberedHere: false },
        expected: false,
      },
      {
        situation: 'core skipped',
        input: { guides: [{ name: 'core', how: 'skipped', settledAt: 'x' }], guest: false, rememberedHere: false },
        expected: false,
      },
      {
        situation: 'an account somebody had already used',
        input: { guides: [{ name: 'core', how: 'existing', settledAt: 'x' }], guest: false, rememberedHere: false },
        expected: false,
      },
      { situation: 'a copy that says nothing either way', input: { guides: undefined, guest: false, rememberedHere: false }, expected: false },
      { situation: 'the guest, nothing remembered in this browser', input: { guides: [], guest: true, rememberedHere: false }, expected: true },
      { situation: 'the guest, finished in this browser', input: { guides: [], guest: true, rememberedHere: true }, expected: false },
    ])('$situation: starts is $expected', ({ input, expected }) => {
      expect(startsByItself(input)).toBe(expected);
    });

    it('starts nothing where this device holds a finish the server has not been told of', () => {
      expect(startsByItself({ guides: [], guest: false, rememberedHere: false, settlePending: true })).toBe(false);
      expect(startsByItself({ guides: [], guest: false, rememberedHere: false, settlePending: false })).toBe(true);
    });

    it('keeps a finish or skip on the device by account, and reads nothing it did not write', () => {
      const local = aMemory();
      expect(pendingSettle(local, 'acct')).toBeNull();
      keepPendingSettle(local, 'acct', { how: 'skipped', at: 'T' });
      expect(pendingSettle(local, 'acct')).toEqual({ how: 'skipped', at: 'T' });
      expect(pendingSettle(local, 'someone else')).toBeNull();
      local.setItem('cockpit-tour-settle:acct', '{"how":"existing","at":"T"}');
      expect(pendingSettle(local, 'acct')).toBeNull();
      keepPendingSettle(local, 'acct', { how: 'finished', at: 'T' });
      clearPendingSettle(local, 'acct');
      expect(pendingSettle(local, 'acct')).toBeNull();
    });

    it.each([
      { situation: 'no marker', guides: [], pending: null, offline: false, expected: null },
      { situation: 'a copy that says nothing of guides', guides: undefined, pending: { how: 'finished', at: 'T' }, offline: false, expected: null },
      { situation: 'a marker and no core row, online', guides: [], pending: { how: 'finished', at: 'T' }, offline: false, expected: 'send' },
      { situation: 'a marker and no core row, offline', guides: [], pending: { how: 'finished', at: 'T' }, offline: true, expected: null },
      {
        situation: 'a marker and a core row',
        guides: [{ name: 'core', how: 'finished', settledAt: 'x' }],
        pending: { how: 'finished', at: 'T' },
        offline: false,
        expected: 'clear',
      },
    ] as const)('what the marker asks with $situation is $expected', ({ guides, pending, offline, expected }) => {
      expect(whatTheMarkerAsks({ guides: guides as never, pending: pending as never, offline })).toBe(expected);
    });

    it('remembers a guest tour in the browser and nothing else', () => {
      const local = aMemory();
      expect(guestRemembers(local)).toBe(false);
      guestRemember(local, 'skipped');
      expect(guestRemembers(local)).toBe(true);
    });
  });

  describe('each step moves on when the person has done what it asks, and not before', () => {
    it('goes on from + Panel once a new Panel of Items appears, and not for a Filter', () => {
      const ctx = startedOn(BEFORE);
      expect(asks('panel', ctx, BEFORE)).toBe(false);
      expect(asks('panel', ctx, held({ panels: [PANEL_1, aPanel('f', 'Due', 'filter')] }))).toBe(false);
      expect(asks('panel', ctx, held({ panels: [PANEL_1, HOME] }))).toBe(true);
      expect(ctx.panelName).toBe('Home');
    });

    it('goes on from Capture for a note of their own, and takes no mail for the note', () => {
      const ctx = startedOn(BEFORE);
      const mail = anItem('m1', { source: 'gmail' });
      expect(asks('capture', ctx, held({ panels: [PANEL_1], items: [mail] }))).toBe(false);
      expect(ctx.mailIds).toEqual(['m1']);
      // A note saved over MCP, a clipped page and a chat message are no mail either.
      for (const source of ['mcp', 'web', 'chat-teams']) asks('capture', ctx, held({ panels: [PANEL_1], items: [mail, anItem(`x-${source}`, { source })] }));
      expect(ctx.mailIds).toEqual(['m1']);
      expect(asks('capture', ctx, held({ panels: [PANEL_1], items: [mail, anItem('n1')] }))).toBe(true);
      expect(ctx.newItemId).toBe('n1');
    });

    it('goes on from the reading when it lands, or after 20 seconds', () => {
      const ctx = startedOn(BEFORE);
      ctx.newItemId = 'n1';
      const unread = held({ panels: [PANEL_1], items: [anItem('n1')] });
      expect(asks('reading', ctx, unread, SINCE_THE_START(READ_WAIT_MS))).toBe(false);
      expect(asks('reading', ctx, unread, SINCE_THE_START(READ_WAIT_MS + 1))).toBe(true);
      expect(ctx.readTimedOut).toBe(true);

      const quick = startedOn(BEFORE);
      quick.newItemId = 'n1';
      const read = held({ panels: [PANEL_1], items: [anItem('n1', { title: 'Dinner with Steven', textsProposedAt: 'x', priority: 'high' })] });
      expect(asks('reading', quick, read, SINCE_THE_START(1000))).toBe(true);
      expect(quick.readTimedOut).toBe(false);
      expect(step('sense').body(look(quick, read))).toContain('Title: “Dinner with Steven”');
      expect(step('sense').body(look(ctx, unread))).toContain('taking longer than usual');
    });

    it('goes on from "for Home" when that note is filed on Home, and asks to drag it after 20 seconds', () => {
      const ctx = startedOn(BEFORE);
      ctx.newItemId = 'n1';
      ctx.newPanelId = 'home';
      const second = held({ panels: [PANEL_1, HOME], items: [anItem('n1'), anItem('n2')] });
      expect(asks('where', ctx, second, SINCE_THE_START(1000))).toBe(false);
      expect(ctx.secondItemId).toBe('n2');
      expect(step('where').action!(look(ctx, second, SINCE_THE_START(2000)))).toBeNull();

      const slowNow = SINCE_THE_START(1000 + READ_WAIT_MS + 1);
      expect(step('where').action!(look(ctx, second, slowNow))).toBe('Drag it onto Home yourself.');
      expect(step('where').also!(look(ctx, second, slowNow))).toBe('[data-panel-cell="home"]');

      const filed = held({ panels: [PANEL_1, HOME], items: [anItem('n1'), anItem('n2')], filings: [aFiling('n2', 'home')] });
      expect(asks('where', ctx, filed, SINCE_THE_START(3000))).toBe(true);
    });

    it('takes a note written before the second was asked for as the person’s own', () => {
      const ctx = startedOn(BEFORE);
      ctx.newPanelId = 'home';
      notice(held({ panels: [PANEL_1, HOME], items: [anItem('n1'), anItem('own')] }), ctx, 'capture', T0, quiet);
      expect(ctx.newItemId).toBe('n1');
      expect(ctx.secondItemId).toBeNull();
      notice(held({ panels: [PANEL_1, HOME], items: [anItem('n1'), anItem('own'), anItem('n2')] }), ctx, 'where', T0, quiet);
      expect(ctx.secondItemId).toBe('n2');
    });

    it('goes on from Also show on… once the note is on a second Panel', () => {
      const ctx = startedOn(BEFORE);
      ctx.newPanelId = 'home';
      ctx.secondItemId = 'n2';
      const onHome = held({ panels: [PANEL_1, HOME], items: [anItem('n2')], filings: [aFiling('n2', 'home')] });
      expect(asks('also', ctx, onHome)).toBe(false);
      expect(ctx.otherPanelName).toBe('Panel 1');
      const onBoth = held({ panels: [PANEL_1, HOME], items: [anItem('n2')], filings: [aFiling('n2', 'home'), aFiling('n2', 'p1')] });
      expect(asks('also', ctx, onBoth)).toBe(true);
    });

    it('passes the mail steps when the person says Not now, and the end says how mail arrives', () => {
      const ctx = startedOn(BEFORE);
      ctx.skipMail = true;
      expect(asks('mail', ctx, BEFORE)).toBe(true);
      expect(stepAfter('mail', look(ctx, BEFORE))).toBe('end');
      expect(step('end').body(look(ctx, BEFORE))).toContain('Your mail isn’t in yet');
    });

    it('goes on from connecting mail when Settings has been opened and closed', () => {
      const ctx = startedOn(BEFORE);
      expect(asks('mail', ctx, BEFORE, T0, { ...quiet, settingsOpen: true })).toBe(false);
      expect(asks('mail', ctx, BEFORE, T0, quiet)).toBe(true);
      expect(stepAfter('mail', look(ctx, BEFORE))).toBe('sorted');
    });

    it('goes on from the sorted mail when one is filed, and ends after 30 seconds with no mail', () => {
      const ctx = startedOn(BEFORE);
      const arrived = held({ panels: [PANEL_1], items: [anItem('m1', { source: 'gmail' })] });
      expect(asks('sorted', ctx, arrived, SINCE_THE_START(1000))).toBe(false);
      const filed = held({ panels: [PANEL_1], items: [anItem('m1', { source: 'gmail' })], filings: [aFiling('m1', 'p1')] });
      expect(asks('sorted', ctx, filed, SINCE_THE_START(2000))).toBe(true);

      const none = startedOn(BEFORE);
      expect(asks('sorted', none, BEFORE, SINCE_THE_START(MAIL_WAIT_MS))).toBe(false);
      expect(asks('sorted', none, BEFORE, SINCE_THE_START(MAIL_WAIT_MS + 1))).toBe(true);
      expect(none.noMail).toBe(true);
      expect(step('end').body(look(none, BEFORE))).toContain('Your mail isn’t in yet');
    });
  });

  /**
   * A new account starts with no Panel ("Getting started: a new account opens on an empty Panel 1 it did not make…",
   * issue 2206), so the tour asks for two, and the account that still holds Panel 1 is the replay from ?.
   */
  describe('the tour makes the first Panel, then a second, and Also show on… names the second', () => {
    const BIRTHDAYS = aPanel('birthdays', 'Birthdays');
    const NOTHING = held({});

    it('asks for Home where there is no Panel at all, and goes on once it exists', () => {
      const ctx = startedOn(NOTHING);
      expect(asks('panel', ctx, NOTHING)).toBe(false);
      expect(step('panel').action!(look(ctx, NOTHING))).toBe('Press + Panel and call it Home.');
      expect(asks('panel', ctx, held({ panels: [HOME] }))).toBe(true);
      expect(stepAfter('panel', look(ctx, held({ panels: [HOME] })))).toBe('second');
    });

    it('then asks for Birthdays, and goes on once a second Panel of items exists', () => {
      const ctx = startedOn(NOTHING);
      notice(held({ panels: [HOME] }), ctx, 'panel', T0, quiet);
      expect(asks('second', ctx, held({ panels: [HOME] }))).toBe(false);
      expect(step('second').action!(look(ctx, held({ panels: [HOME] })))).toBe('Press + Panel and call it Birthdays.');
      expect(step('second').action!(look(ctx, held({ panels: [HOME] })), true)).toBe('Call it Birthdays and press Add.');
      expect(asks('second', ctx, held({ panels: [HOME, aPanel('f', 'Due', 'filter')] }))).toBe(false);
      expect(asks('second', ctx, held({ panels: [HOME, BIRTHDAYS] }))).toBe(true);
      expect(stepAfter('second', look(ctx, held({ panels: [HOME, BIRTHDAYS] })))).toBe('capture');
    });

    it('names the second Panel at Also show on…, never Panel 1', () => {
      const ctx = startedOn(NOTHING);
      expect(ctx.otherPanelName).toBe('Birthdays');
      notice(held({ panels: [HOME] }), ctx, 'panel', T0, quiet);
      ctx.secondItemId = 'n2';
      const both = held({ panels: [HOME, aPanel('mine', 'Gifts')], items: [anItem('n2')], filings: [aFiling('n2', 'home')] });
      expect(asks('also', ctx, both)).toBe(false);
      expect(step('also').action!(look(ctx, both))).toBe('Open its ⋮ menu, choose Place › Also show on…, and pick Gifts.');
      expect(asks('also', ctx, held({ ...both, filings: [aFiling('n2', 'home'), aFiling('n2', 'mine')] }))).toBe(true);
    });

    it('has the second Panel step done by Panel 1 on an account that still holds it, offered the tour again from ?', () => {
      const ctx = startedOn(BEFORE);
      notice(held({ panels: [PANEL_1, HOME] }), ctx, 'panel', T0, quiet);
      expect(asks('second', ctx, held({ panels: [PANEL_1, HOME] }))).toBe(true);
      expect(ctx.otherPanelName).toBe('Panel 1');
    });
  });

  describe('the tour keeps its place across leaving the page', () => {
    it('comes back on the mail step with what it had noticed', () => {
      const session = aMemory();
      const ctx = startedOn(BEFORE);
      ctx.newPanelId = 'home';
      ctx.mailIds = ['m1'];
      savePosition(session, 'acct', 'ws1', { step: 'mail', replayed: false, ctx });
      const back = savedPosition(session, 'acct', 'ws1', T0 + 5000)!;
      expect(back.step).toBe('mail');
      expect(back.ctx.newPanelId).toBe('home');
      expect(back.ctx.mailIds).toEqual(['m1']);
      expect(back.ctx.basePanels.has('p1')).toBe(true);
      expect(back.ctx.since).toBe(T0 + 5000);
      expect(savedPosition(session, 'someone else', 'ws1', T0)).toBeNull();
      // Another Workspace holds other items and Panels: what was noticed on the first means nothing there.
      expect(savedPosition(session, 'acct', 'ws2', T0)).toBeNull();
    });

    it('starts again at Welcome when a deploy removed the saved step', () => {
      const session = aMemory();
      session.setItem(
        'cockpit-tour:acct',
        JSON.stringify({ workspaceId: 'ws1', step: 'a-step-that-was-removed', replayed: false, ctx: { ...freshCtx(T0), baseItems: ['x'], basePanels: [], newPanelId: 'home' } }),
      );
      const back = savedPosition(session, 'acct', 'ws1', T0)!;
      expect(back.step).toBe('welcome');
      expect(back.ctx.newPanelId).toBeNull();
    });
  });

  describe('finishing or skipping settles the guide once and takes away only the practice notes', () => {
    it('settles with how it ended, and dismisses the notes the tour made that are still there', () => {
      const ctx = startedOn(BEFORE);
      ctx.newItemId = 'n1';
      ctx.secondItemId = 'n2';
      const snap = held({ items: [anItem('n1'), anItem('n2'), anItem('m1', { source: 'gmail' })] });
      expect(whatTheEndSends(ctx, snap, 'finished')).toEqual({ settle: { name: 'core', how: 'finished' }, dismiss: ['n1', 'n2'] });
      ctx.secondItemId = null;
      expect(whatTheEndSends(ctx, held({ items: [anItem('n1')] }), 'skipped')).toEqual({
        settle: { name: 'core', how: 'skipped' },
        dismiss: ['n1'],
      });
      expect(whatTheEndSends(ctx, held({ items: [] }), 'skipped').dismiss).toEqual([]);
    });
  });

  describe('two tabs of one new account', () => {
    it.each([
      { situation: 'the other tab settles it while this one is at Welcome', input: { step: 'welcome', replayed: false }, expected: true },
      { situation: 'the other tab settles it while this one is past Welcome', input: { step: 'capture', replayed: false }, expected: false },
      { situation: 'the tour was offered again from ? on a settled account', input: { step: 'welcome', replayed: true }, expected: false },
    ] as const)('$situation: closes is $expected', ({ input, expected }) => {
      const settled = [{ name: 'core', how: 'finished', settledAt: 'x' }];
      expect(closesAtWelcome({ ...input, guides: settled })).toBe(expected);
      expect(closesAtWelcome({ ...input, guides: [] })).toBe(false);
    });
  });
});

function aMemory(): Memory {
  const kept = new Map<string, string>();
  return {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  };
}

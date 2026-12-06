// POC: the first run on a phone. Throwaway - no tests, no docs.
// Mail first, then one note of your own, then clearing it the phone's way, then what a computer adds.
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { uuidv7 } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useSendCommand } from '../api/queries';
import { forgetWhatJustHappened } from '../undo';
import { useWorkspaces } from '../api/useWorkspaces';
import { READ_WAIT_MS, Ring, inbox, rowOf, useRect, whatItRead, type Snap } from './Tour';

interface Ctx {
  baseItems: string[];
  /** The note you wrote yourself, never an Item your mail brought. */
  newItemId: string | null;
  /** What your mail brought in since the tour began. */
  mailIds: string[];
  since: number;
  readTimedOut: boolean;
  /** Settings was opened from the mail step: closing it again moves on. */
  settingsSeen: boolean;
}

interface Step {
  title: string;
  icon: string;
  /** What it points at; null for a card with nothing to point at. */
  at: (ctx: Ctx) => string | null;
  /** The page the step happens on, gone to when it opens. */
  page?: (workspaceId: string) => string;
  body: (ctx: Ctx, snap: Snap | undefined) => string;
  action?: (ctx: Ctx) => string | null;
  /** The step's own button, in place of Next. */
  button?: { label: string; run: 'connections' };
  /** A second, quieter way on. */
  later?: string;
  done?: (snap: Snap, ctx: Ctx) => boolean;
  /** Once done, wait for Next rather than moving on: there is something to look at. */
  then?: boolean;
  /** Left out where it has nothing to show (no mail was connected). */
  skip?: (ctx: Ctx) => boolean;
}


const settingsOpen = () => document.querySelector('nav[aria-label="Settings"]') !== null;

const STEPS: Step[] = [
  {
    title: 'Welcome to Cockpit', icon: '👋',
    at: () => null,
    body: () =>
      'Your mail, your chats, your head: what you have to do is everywhere, and something slips. Cockpit puts it in one list and sorts it for you.\n\nTwo minutes: bring your mail in, write down one thing, and clear it.',
  },
  {
    title: 'Bring your mail in', icon: '📬',
    at: () => null,
    body: () =>
      'Star a mail in Gmail, or flag it in Outlook, and it turns up in Cockpit as something to do. Finish it here and the star comes off there.\n\nYou only do this once.',
    button: { label: 'Connect Gmail or Outlook', run: 'connections' },
    later: 'Not now',
    done: (_snap, ctx) => ctx.settingsSeen && !settingsOpen(),
  },
  {
    title: 'Your mail, in Cockpit', icon: '📥',
    at: (ctx) => rowOf(ctx.mailIds[0] ?? null),
    page: (ws) => `/w/${ws}/inbox`,
    skip: (ctx) => !ctx.settingsSeen,
    body: (ctx) =>
      ctx.mailIds.length
        ? `${ctx.mailIds.length === 1 ? 'This came' : `These ${ctx.mailIds.length} came`} from your mail. From now on, every mail you mark turns up here by itself. Finish one here and the mark comes off in your mailbox.`
        : 'Your marked mail is on its way. It turns up here within a few minutes, by itself, from now on.',
    done: (_snap, ctx) => ctx.mailIds.length > 0 || Date.now() - ctx.since > 15_000,
    then: true,
  },
  {
    title: 'Write down one thing', icon: '✍️',
    at: () => 'textarea',
    page: () => '/capture',
    body: () => 'This is where anything in your head goes, the moment you think of it. Write it the way you’d text yourself.',
    action: () => 'Type “dinner w steven fri, confirm, urgent” and press Capture.',
    done: (_snap, ctx) => ctx.newItemId !== null,
  },
  {
    title: 'Cockpit is reading it', icon: '✨',
    at: (ctx) => rowOf(ctx.newItemId),
    page: (ws) => `/w/${ws}/inbox`,
    body: () => 'It’s in your Inbox. Cockpit is reading what you wrote and rewriting it so it still makes sense in two weeks.',
    done: (snap, ctx) => {
      if (snap.items.find((it) => it.id === ctx.newItemId)?.textsProposedAt) return true;
      if (Date.now() - ctx.since > READ_WAIT_MS) {
        ctx.readTimedOut = true;
        return true;
      }
      return false;
    },
  },
  {
    title: 'It makes sense of it', icon: '💡',
    at: (ctx) => rowOf(ctx.newItemId),
    body: (ctx, snap) =>
      ctx.readTimedOut
        ? 'The reading is taking longer than usual. The row updates by itself when it lands: a clear title, the next step, the day and the priority you mentioned.'
        : `${whatItRead(snap?.items.find((it) => it.id === ctx.newItemId))}\n\nIt only uses what you wrote: it never makes up a date or a step.`,
  },
  {
    title: 'Clear it', icon: '👉',
    at: (ctx) => rowOf(ctx.newItemId),
    body: () => 'Everything waits in the Inbox until you decide what it is, your mail included.',
    action: () => 'Swipe the row right to put it somewhere, or left if it’s not for you.',
    done: (snap, ctx) => !inbox(snap).some((item) => item.id === ctx.newItemId),
  },
  {
    title: 'More on a computer', icon: '💻',
    at: () => null,
    body: () =>
      'Open Cockpit on a computer with the same account and you also get boards, whiteboards, merging two items, dragging things around, and sending an item to Claude.\n\nEverything you do here is already there.',
  },
];

const fresh = (): Ctx => ({ baseItems: [], newItemId: null, mailIds: [], since: Date.now(), readTimedOut: false, settingsSeen: false });

function restore(STATE: string): { index: number; ctx: Ctx } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STATE) ?? 'null') as { index: number; ctx: Ctx } | null;
    // Over a fresh one, so a copy saved by an older version still has every field.
    if (saved) return { index: saved.index, ctx: { ...fresh(), ...saved.ctx } };
  } catch {
    // A broken copy starts over.
  }
  return { index: 0, ctx: fresh() };
}

export function PhoneTour({ workspaceId, account, openConnections }: { workspaceId: string | undefined; account: string; openConnections: () => void }) {
  // Remembered per account, as the real thing would be on the account itself.
  const KEY = `poc-phone-tour:${account}`;
  const STATE = `poc-phone-tour-state:${account}`;
  const { data: workspaces } = useWorkspaces();
  const ws = workspaceId ?? workspaces?.workspaces[0]?.id;
  const { data } = useSnapshot(ws ?? '');
  const navigate = useNavigate();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const [on, setOn] = useState(() => !localStorage.getItem(KEY));
  // Kept across the trip out to Google or Microsoft, which reloads the page.
  const start = useRef(restore(STATE));
  const [index, setIndex] = useState(start.current.index);
  const ctx = useRef<Ctx>(start.current.ctx);
  const [, setTick] = useState(0);
  const [celebrate, setCelebrate] = useState(false);
  const advancing = useRef(false);
  const step = on ? STEPS[index] : undefined;

  useEffect(() => {
    if (on) sessionStorage.setItem(STATE, JSON.stringify({ index, ctx: ctx.current }));
  });

  // The tour replaces the written guide on a new account (POC: cleared here, as the desk tour does).
  const send = useSendCommand();
  const cleared = useRef(false);
  useEffect(() => {
    if (!data || !on || !ws || cleared.current) return;
    cleared.current = true;
    const guide = data.panels.find((panel) => panel.name === 'Getting started');
    const ids = new Set(guide ? data.filings.filter((f) => f.panelId === guide.id).map((f) => f.itemId) : []);
    for (const item of data.items) if (item.title.startsWith('This is your Inbox')) ids.add(item.id);
    const stamp = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: ws });
    for (const itemId of ids) void send({ name: 'set_dismissed', payload: { ...stamp(), itemId, dismissed: true } } as never);
    if (guide) void send({ name: 'delete_panel', payload: { ...stamp(), panelId: guide.id } } as never);
    window.setTimeout(forgetWhatJustHappened, 800);
  }, [data, on, ws, send]);

  // The baseline is what was there before the tour.
  useEffect(() => {
    if (data && on && index === 0) ctx.current.baseItems = data.items.map((item) => item.id);
  }, [data, on, index]);

  // Each step opens on its own page, and its clock starts there.
  useEffect(() => {
    ctx.current.since = Date.now();
    const page = step?.page && ws ? step.page(ws) : null;
    if (page && path !== page) void navigate({ to: page });
    // Only when the step changes: going elsewhere mid-step is yours to do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, on]);

  // A clock: steps that wait on time, and the Undo bar coming and going, redraw the card.
  useEffect(() => {
    if (!step) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 500);
    return () => window.clearInterval(id);
  }, [step]);

  useEffect(() => {
    if (!data || !step) return;
    const c = ctx.current;
    if (settingsOpen()) c.settingsSeen = true;
    for (const item of inbox(data)) {
      if (c.baseItems.includes(item.id)) continue;
      if (item.source === 'internal') c.newItemId ??= item.id;
      else if (!c.mailIds.includes(item.id)) c.mailIds.push(item.id);
    }
    if (step.skip?.(c)) {
      setIndex((i) => i + 1);
      return;
    }
    if (!step.done || step.then) return;
    if (!advancing.current && step.done(data, c)) {
      advancing.current = true;
      setCelebrate(true);
      window.setTimeout(() => {
        setCelebrate(false);
        advancing.current = false;
        setIndex((i) => i + 1);
      }, 900);
    }
  });

  const selector = step ? step.at(ctx.current) : null;
  const rect = useRect(selector);
  useEffect(() => {
    if (!selector) return;
    const id = window.setTimeout(() => document.querySelector(selector)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 300);
    return () => window.clearTimeout(id);
  }, [selector]);

  // Typing: the keyboard takes the lower half of the screen, so the card shrinks to its instruction at the top.
  const [focused, setTyping] = useState(false);
  // Only on the step that has you type: Capture puts the cursor in its box on its own.
  const typing =
    focused && selector === 'textarea' && (document.querySelector('textarea')?.value ?? '') !== '';
  useEffect(() => {
    const check = () => {
      const el = document.activeElement;
      setTyping(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === 'text'));
    };
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', () => window.setTimeout(check, 0));
    return () => document.removeEventListener('focusin', check);
  }, []);

  // A finger on the screen: the row slides and shows Cockpit's own File… or Dismiss under it, which the mark would cover.
  const [touching, setTouching] = useState(false);
  useEffect(() => {
    const down = (event: PointerEvent) => event.pointerType === 'touch' && setTouching(true);
    const up = () => setTouching(false);
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    return () => {
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
    };
  }, []);

  if (!step || !ws) return null;
  // A window open over the page (Settings, an item, the file sheet) is what you are looking at.
  const covered = document.querySelector('[role="dialog"]') !== null;
  if (covered) return null;

  const end = () => {
    localStorage.setItem(KEY, 'done');
    sessionStorage.removeItem(STATE);
    setOn(false);
  };
  const last = index === STEPS.length - 1;
  // A step with something to look at once it is done: Next appears then.
  const ready = Boolean(step.then && data && step.done?.(data, ctx.current));
  const action = step.action?.(ctx.current) ?? null;
  const counted = STEPS.length - 2;
  const centred = !selector;
  // Cockpit's Undo bar at the foot of the screen: the card sits on top of it, never over it.
  const toast = [...document.querySelectorAll('[role="status"]')].find((el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.top > window.innerHeight / 2;
  });
  const undoBar = toast ? window.innerHeight - toast.getBoundingClientRect().top + 8 : 0;
  // At the foot of the screen, unless what it points at is down there.
  const atTop = typing || (rect !== null && rect.top + rect.height / 2 > window.innerHeight * 0.45);

  return (
    <>
      <style>{`
        @keyframes poc-phone-up { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: none; } }
        @keyframes poc-tour-breathe { 0%, 100% { border-color: var(--color-accent-soft); } 50% { border-color: color-mix(in srgb, var(--color-accent-soft) 35%, transparent); } }
        @keyframes poc-tour-shimmer { from { background-position: -200% 0; } to { background-position: 200% 0; } }
        @keyframes poc-tour-tick { 0% { transform: scale(.4); opacity: 0; } 60% { transform: scale(1.15); opacity: 1; } 100% { transform: scale(1); } }
      `}</style>
      {rect && !typing && !touching && <Ring rect={rect} />}
      {centred && <div aria-hidden className="fixed inset-0 bg-scrim/40" style={{ zIndex: 29 }} />}
      <div
        key={index}
        role="region"
        aria-live="polite"
        aria-label={step.title}
        className="fixed rounded-2xl bg-surface text-[15px] text-ink"
        style={{
          left: 12,
          right: 12,
          ...(atTop ? { top: 'calc(var(--edge-top, 0px) + 8px)' } : { bottom: Math.max(12, undoBar) }),
          zIndex: 30,
          border: '1px solid color-mix(in srgb, var(--color-accent) 55%, transparent)',
          boxShadow:
            '0 18px 50px -12px rgb(0 0 0 / .6), 0 0 0 4px color-mix(in srgb, var(--color-accent) 18%, transparent), 0 0 40px -8px color-mix(in srgb, var(--color-accent) 70%, transparent)',
          animation: 'poc-phone-up .28s cubic-bezier(.2,.9,.3,1.2) backwards',
        }}
      >
        <div
          className="flex items-center gap-3 rounded-t-2xl px-4 py-3 text-white"
          style={{ background: 'linear-gradient(135deg, var(--color-accent) 0%, var(--color-accent-deep) 60%, #3f3772 100%)' }}
        >
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/15 text-lg"
            style={celebrate ? { animation: 'poc-tour-tick .45s ease-out both' } : undefined}
          >
            {celebrate ? '✓' : step.icon}
          </span>
          <div className="min-w-0 flex-1">
            <strong className="block text-base leading-tight">{celebrate ? 'Nice, that’s it' : step.title}</strong>
            {index >= 1 && index <= counted && (
              <span className="mt-1.5 flex gap-1" aria-label={`Step ${index} of ${counted}`}>
                {Array.from({ length: counted }, (_, i) => (
                  <span
                    key={i}
                    className="h-1.5 rounded-full"
                    style={{ width: i + 1 === index ? 18 : 6, background: i + 1 <= index ? 'white' : 'rgb(255 255 255 / .3)' }}
                  />
                ))}
              </span>
            )}
          </div>
          {!last && (
            <button type="button" className="self-start text-xs text-white/80" onClick={end}>
              Skip
            </button>
          )}
        </div>
        <div className="px-4 pt-3 pb-4">
          {!typing && <p className="mb-3 whitespace-pre-line leading-relaxed">{step.body(ctx.current, data)}</p>}
          {action && !celebrate && (
            <p
              className="mb-3 rounded-lg px-3 py-2 font-semibold"
              style={{ background: 'color-mix(in srgb, var(--color-accent) 16%, transparent)', borderLeft: '3px solid var(--color-accent)' }}
            >
              <span className="text-accent-deep">Your turn: </span>
              {action}
            </p>
          )}
          {step.done && !ready && !action && !step.button && !celebrate && (
            <div
              aria-hidden
              className="mb-3 h-1.5 rounded-full"
              style={{
                background:
                  'linear-gradient(90deg, transparent, var(--color-accent-soft), transparent) 0 0 / 200% 100%, color-mix(in srgb, var(--color-accent) 15%, transparent)',
                animation: 'poc-tour-shimmer 1.4s linear infinite',
              }}
            />
          )}
          {step.button && !celebrate && (
            <button
              type="button"
              className="mb-2 w-full rounded-xl bg-accent py-3 font-semibold text-white shadow-md"
              // Counted as seen only once Settings is on screen, which is fetched the first time it opens.
              onClick={openConnections}
            >
              {step.button.label}
            </button>
          )}
          {step.later && !celebrate && (
            <button type="button" className="w-full py-2 text-sm text-ink-soft" onClick={() => setIndex(index + 1)}>
              {step.later}
            </button>
          )}
          {(!step.done || ready) && (
            <button
              type="button"
              className="w-full rounded-xl bg-accent py-3 font-semibold text-white shadow-md"
              onClick={() => (last ? end() : setIndex(index + 1))}
            >
              {last ? 'Let’s go' : index === 0 ? 'Show me →' : 'Next →'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

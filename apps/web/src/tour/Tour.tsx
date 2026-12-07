import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ACCOUNT_WIDE, CORE_GUIDE, uuidv7 } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useSendCommand } from '../api/queries';
import { forgetWhatJustHappened } from '../undo';
import {
  CORE,
  STEP_NAMES,
  clearPendingSettle,
  closesAtWelcome,
  forgetPosition,
  freshCtx,
  guestRemember,
  guestRemembers,
  keepPendingSettle,
  notice,
  pendingSettle,
  savePosition,
  savedPosition,
  startsByItself,
  stepAfter,
  stepAt,
  whatTheEndSends,
  type Ctx,
  type Look,
  type Screen,
  type StepName,
  whatTheMarkerAsks,
} from './whatTheTourAsks';
import { useStanding } from '../offline';

/**
 * The core tour on a computer ("Getting started: a new account on a computer is
 * left to read the written guide…", issue 2192), reproducing the approved proof
 * of concept (branch `poc/tour-walkthrough`): each step is finished by doing it,
 * and the bubble that asks moves clear of a window the step opens.
 *
 * What each step asks and how it tells it is done is `whatTheTourAsks.ts`, on the
 * Workspace the tab holds; this is the drawing, the clock that moves a waiting
 * step on, and what finishing sends. **It starts only where the account has
 * not settled the core guide**, and a phone is not drawn one here: the phone's
 * first run is its own change (`Layout.tsx` mounts this only where there is
 * room for the Inbox).
 */

/** The strip at the foot of the screen where Cockpit shows its Undo bar, which a bubble keeps clear of. */
const UNDO_BAR = 80;

/** Closes the Capture window, which stays open after a note is sent so the next can follow: a note noticed is the step's end. */
function closeCapture() {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

/** What only the page can say, read off it. */
function readScreen(): Screen {
  return {
    settingsOpen: document.querySelector('nav[aria-label="Settings"]') !== null,
    groupShown: groupHeader() !== null,
    inInbox: (id) => document.querySelector(`.well-inbox li[data-item-row][data-item-id="${id}"]`) !== null,
  };
}

/** The Inbox's first group of mail Cockpit proposes for one Panel ("→ Dashboard ▸ Home · 2"). */
function groupHeader(): Element | null {
  return [...document.querySelectorAll('.well-inbox li > h4')].find((h) => h.textContent?.trim().startsWith('→')) ?? null;
}

export function find(selector: string | null): Element | null {
  if (!selector) return null;
  if (selector === 'group:') return groupHeader();
  if (selector.startsWith('text:')) {
    const label = selector.slice(5);
    return [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) ?? null;
  }
  return document.querySelector(selector);
}

export function useRect(selector: string | null) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!selector) {
      setRect(null);
      return;
    }
    const tick = () => setRect(find(selector)?.getBoundingClientRect() ?? null);
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [selector]);
  return rect;
}

export function Tour({
  workspaceId,
  account,
  guest,
  openConnections,
}: {
  workspaceId: string;
  account: string;
  /** The shared guest account, whose tours are remembered in this browser and never settled on the server. */
  guest: boolean;
  openConnections: () => void;
}) {
  const { data } = useSnapshot(workspaceId);
  const send = useSendCommand();
  // Where the tour is survives leaving the page: connecting mail goes to Google's or Microsoft's sign-in and back.
  const saved = useMemo(() => savedPosition(sessionStorage, account, workspaceId, Date.now()), [account, workspaceId]);
  const [running, setRunning] = useState(saved !== null);
  const [step, setStep] = useState<StepName>(saved?.step ?? 'welcome');
  const replayed = useRef(saved?.replayed ?? false);
  const ctx = useRef<Ctx>(saved?.ctx ?? freshCtx(Date.now()));
  /** This mounting has ended a tour: the settle is on its way, and whatever the copy says meanwhile starts nothing. */
  const ended = useRef(false);
  const [menu, setMenu] = useState(false);
  const [, setTick] = useState(0);
  const [celebrate, setCelebrate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const advancing = useRef(false);
  /** The moment of "done" before the next step: cleared when the tour ends or goes, so a stale step is never written. */
  const moving = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      // Both together: a timer cleared with its guard left up would never be set again (React runs a mount's cleanup and
      // effects twice in development).
      window.clearTimeout(moving.current);
      advancing.current = false;
    },
    [],
  );
  useEffect(() => {
    const start = () => setDragging(true);
    const stop = () => setDragging(false);
    // Caught on the way down, since a drop handler may stop the event, and a dragged row that moved to another list is
    // gone from the page by the time its `dragend` fires, so that event never reaches the document. The pointer moving
    // again is the last word: no pointer events arrive while a drag is on.
    document.addEventListener('dragstart', start);
    document.addEventListener('dragend', stop, true);
    document.addEventListener('drop', stop, true);
    document.addEventListener('pointermove', stop, true);
    return () => {
      document.removeEventListener('dragstart', start);
      document.removeEventListener('dragend', stop, true);
      document.removeEventListener('drop', stop, true);
      document.removeEventListener('pointermove', stop, true);
    };
  }, []);

  const begin = (again: boolean) => {
    ctx.current = freshCtx(Date.now());
    replayed.current = again;
    window.clearTimeout(moving.current);
    advancing.current = false;
    setStep('welcome');
    setRunning(true);
  };

  // A tour that starts by itself: where the account has not settled the core guide.
  const guides = data?.guides;
  useEffect(() => {
    if (running || ended.current || !data) return;
    if (startsByItself({
        guides,
        guest,
        rememberedHere: guestRemembers(localStorage),
        settlePending: pendingSettle(localStorage, account) !== null,
      })) begin(false);
    // begin only writes this component's own state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, data !== undefined, guides, guest]);

  // A finish or skip the server has not been told of (it was made offline, or the send was lost) is sent once the app is
  // online and the copy holds no core row, and the marker goes once the copy has one. One attempt per mount and per
  // change of standing, never per render: a refused send is drawn back, which changes the copy again. A signed-in account only; the
  // guest settles nothing on the server.
  const offline = useStanding();
  const isOff = offline.found || offline.chosen;
  const attempted = useRef(false);
  // The copy shows the core row the moment a settle is sent, which says nothing yet of the server having it: after a send
  // from this mount, only its answer takes the marker away.
  const sendSettle = (how: 'finished' | 'skipped', issuedAt = new Date().toISOString()) => {
    attempted.current = true;
    send({ name: 'settle_guide', payload: { commandId: uuidv7(), issuedAt, workspaceId: ACCOUNT_WIDE, name: CORE_GUIDE, how } })
      .then(() => clearPendingSettle(localStorage, account))
      .catch(() => {});
  };
  useEffect(() => {
    attempted.current = false;
  }, [isOff]);
  useEffect(() => {
    if (guest) return;
    const pending = pendingSettle(localStorage, account);
    const asks = whatTheMarkerAsks({ guides, pending, offline: isOff });
    if (asks === 'clear') {
      if (!attempted.current) clearPendingSettle(localStorage, account);
    } else if (asks === 'send' && pending && !attempted.current) sendSettle(pending.how, pending.at);
    // send is the hook's stable callback; what moves this is the copy and the standing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guides, isOff, guest, account]);

  // Another tab settled it while this one was still at Welcome: nothing to walk.
  useEffect(() => {
    if (!running || !closesAtWelcome({ step, replayed: replayed.current, guides })) return;
    ended.current = true;
    setRunning(false);
  }, [running, step, guides]);

  const current = running ? CORE[stepAt(step)]! : null;

  useEffect(() => {
    if (!running) {
      forgetPosition(sessionStorage, account);
      return;
    }
    savePosition(sessionStorage, account, workspaceId, { step, replayed: replayed.current, ctx: ctx.current });
  });

  // A tour's baseline is what was there when it started.
  useEffect(() => {
    if (!data || !running || step !== 'welcome') return;
    ctx.current.baseItems = new Set(data.items.map((item) => item.id));
    ctx.current.basePanels = new Set(data.panels.map((panel) => panel.id));
  }, [running, step, data]);

  useEffect(() => {
    ctx.current.since = Date.now();
  }, [step, running]);

  // A clock, so a step that waits on time (the reading) moves on without new data, and the bubble follows a window opening.
  useEffect(() => {
    if (!current?.done) return;
    const id = window.setInterval(() => setTick((t) => t + 1), 250);
    return () => window.clearInterval(id);
  }, [current]);

  // Notices what the person made, and moves on by itself once they have done the step. Every render, since what it reads is
  // the page as well as the copy; the guards below keep it from moving twice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!data || !current) return;
    const now = Date.now();
    const screen = readScreen();
    const notes = [ctx.current.newItemId, ctx.current.secondItemId];
    notice(data, ctx.current, step, now, screen);
    // Only on the steps that have the person write a note, so a later note elsewhere never closes a draft.
    if ((step === 'capture' || step === 'where') && (notes[0] !== ctx.current.newItemId || notes[1] !== ctx.current.secondItemId)) closeCapture();
    if (!current.done || advancing.current) return;
    const look: Look = { ctx: ctx.current, snap: data, now, screen };
    if (current.done(look)) {
      // A moment of "done" before the next step, so the person sees it counted.
      advancing.current = true;
      setCelebrate(true);
      moving.current = window.setTimeout(() => {
        setCelebrate(false);
        advancing.current = false;
        setStep((from) => stepAfter(from, { ctx: ctx.current, snap: data, now: Date.now(), screen: readScreen() }));
      }, 900);
    }
  });

  const look: Look = { ctx: ctx.current, snap: data, now: Date.now(), screen: readScreen() };
  const selector = current ? current.at(look) : null;
  const one = useRect(selector);
  const alsoSelector = current?.also?.(look) ?? null;
  const other = useRect(alsoSelector);
  // The bubble keeps clear of everything the step has you touch.
  const rect = useMemo(() => {
    if (!one || !other) return one;
    const left = Math.min(one.left, other.left);
    const top = Math.min(one.top, other.top);
    return new DOMRect(left, top, Math.max(one.right, other.right) - left, Math.max(one.bottom, other.bottom) - top);
  }, [one, other]);

  /**
   * Finishing or skipping: the tour closes and the practice notes leave at once, and the guide and a dismissal per note go
   * as one burst, read once after. Filed mail stays where it was filed. The guest account settles nothing on the server.
   */
  const end = (how: 'finished' | 'skipped') => {
    const sends = whatTheEndSends(ctx.current, data, how);
    const stamp = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString() });
    const quietly = (sent: Promise<unknown>) => void sent.catch(() => {});
    if (guest) guestRemember(localStorage, how);
    else if (!data?.guides?.some((guide) => guide.name === CORE_GUIDE)) {
      // Kept on the device before it is sent, for a send that fails offline (see the effect above).
      keepPendingSettle(localStorage, account, { how, at: stamp().issuedAt });
      sendSettle(sends.settle.how);
    }
    for (const itemId of sends.dismiss) {
      quietly(send({ name: 'set_dismissed', payload: { ...stamp(), workspaceId, itemId, dismissed: true } }));
    }
    forgetWhatJustHappened();
    window.clearTimeout(moving.current);
    advancing.current = false;
    setCelebrate(false);
    ended.current = true;
    setRunning(false);
    setStep('welcome');
  };

  // Brings what a step points at into view when the step opens: a row can land at the foot of a long Inbox.
  useEffect(() => {
    if (!selector) return;
    const id = window.setTimeout(() => {
      const target = find(alsoSelector) ?? find(selector);
      target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 150);
    return () => window.clearTimeout(id);
  }, [selector, alsoSelector]);

  // Keeps the whole bubble on screen: below what it points at, else above, else beside it.
  const bubble = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(200);
  // Every render, since the words change; it sets only when the height did.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const h = bubble.current?.offsetHeight;
    if (h && h !== height) setHeight(h);
  });
  const inInbox = Boolean(find(selector)?.closest('.well-inbox'));
  // A menu open on the page (Cockpit's Child or Merge choice, a row's ⋮) is what you read; the rings step back.
  const menuOpen = typeof document !== 'undefined' && document.querySelector('[role="menu"]') !== null;
  // A window the step itself has you open (Capture, + Panel): the bubble moves clear of it and keeps only what to do, so the
  // example you are asked to type stays readable while you type it.
  const opened = current?.action?.(look)
    ? ([...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((el) => !el.closest('[data-tour]')) ?? null)
    : null;
  // Settings is where the mail step's own button sends you, and it is too wide to leave room beside it: the bubble waits
  // until it closes, which is what moves the tour on.
  const inSettings = Boolean(current?.cta) && look.screen.settingsOpen;
  const openedRect = opened?.getBoundingClientRect() ?? null;
  const centred = !rect && !openedRect;
  const width = centred ? 440 : 360;
  const place = useMemo((): { style: CSSProperties; caret: CSSProperties | null } => {
    if (openedRect) {
      const margin = 12;
      const w = Math.min(width, window.innerWidth - 2 * margin);
      const top = Math.max(margin, Math.min(openedRect.top, window.innerHeight - height - margin));
      // Beside the window, narrowed to the wider side if need be: only the instruction is left in it.
      const right = window.innerWidth - openedRect.right - 2 * margin;
      const leftRoom = openedRect.left - 2 * margin;
      const side = Math.min(w, Math.max(right, leftRoom));
      if (side >= 240)
        return right >= leftRoom
          ? { style: { left: openedRect.right + margin, top, width: side }, caret: null }
          : { style: { left: openedRect.left - margin - side, top, width: side }, caret: null };
      const left = Math.min(Math.max(openedRect.left, margin), window.innerWidth - w - margin);
      if (openedRect.top - margin - height >= margin) return { style: { left, top: openedRect.top - margin - height }, caret: null };
      if (openedRect.bottom + margin + height <= window.innerHeight) return { style: { left, top: openedRect.bottom + margin }, caret: null };
      // No room anywhere: over the window's top edge, where its title is, not its text box.
      return { style: { left, top: margin }, caret: null };
    }
    if (!rect) return { style: { left: '50%', top: '42%', transform: 'translate(-50%, -50%)' }, caret: null };
    const margin = 16;
    // Room for a ring's label, which sits to the right of what it marks.
    const gap = current?.atLabel?.(look) || current?.alsoLabel?.(look) ? 120 : 16;
    const onScreen = rect.bottom > 0 && rect.top < window.innerHeight;
    // A row in the Inbox column: beside the column, level with the row, so the list stays readable.
    // Measured from the row alone, so a drop target far across the dashboard does not push it over the Inbox; kept only if it clears that target.
    if (inInbox && one && one.right + gap + width + margin < window.innerWidth) {
      const top = Math.max(margin, Math.min(one.top + one.height / 2 - height / 2, window.innerHeight - height - UNDO_BAR));
      const left = one.right + gap;
      const hits = other && !(left + width < other.left || left > other.right || top + height < other.top || top > other.bottom);
      const caretY = Math.min(Math.max(one.top + one.height / 2 - top - 8, 16), height - 32);
      if (!hits) return { style: { left, top }, caret: { left: -8, top: caretY, borderRightColor: 'var(--color-surface)' } };
    }
    const left = Math.min(Math.max(rect.left, margin), window.innerWidth - width - margin);
    const caretX = Math.min(Math.max(rect.left + Math.min(rect.width / 2, 40) - left - 8, 16), width - 32);
    if (onScreen && rect.bottom + gap + height + UNDO_BAR < window.innerHeight)
      return { style: { left, top: rect.bottom + gap }, caret: { top: -8, left: caretX, borderBottomColor: 'var(--color-accent)' } };
    if (onScreen && rect.top - gap - height > margin && rect.top < window.innerHeight)
      return { style: { left, top: rect.top - gap - height }, caret: { bottom: -8, left: caretX, borderTopColor: 'var(--color-surface)' } };
    // Whatever it points at, the bubble itself stays inside the screen.
    const top = Math.max(margin, Math.min(Math.max(rect.top, margin), window.innerHeight - height - UNDO_BAR));
    const caretY = Math.min(Math.max(rect.top + rect.height / 2 - top - 8, 16), height - 32);
    if (rect.right + gap + width + margin < window.innerWidth)
      return { style: { left: rect.right + gap, top }, caret: { left: -8, top: caretY, borderRightColor: 'var(--color-surface)' } };
    return { style: { left: Math.max(rect.left - gap - width, margin), top }, caret: { right: -8, top: caretY, borderLeftColor: 'var(--color-surface)' } };
    // `look` and the open window's edges are read fresh each render; the edges are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rect, one, other, height, width, current, inInbox, openedRect?.left, openedRect?.top, openedRect?.right, openedRect?.bottom]);

  const action = current?.action?.(look, Boolean(opened)) ?? null;
  // The tour opens on what it is for and closes on where it left you, neither counted as a step.
  const counted = CORE.length - 2;
  const number = stepAt(step);
  const last = step === STEP_NAMES[STEP_NAMES.length - 1];

  return (
    <>
      <button
        type="button"
        aria-label="Tours"
        onClick={() => setMenu((m) => !m)}
        className="pointer-events-auto fixed bottom-4 right-4 z-floating h-9 w-9 rounded-full bg-accent text-sm font-semibold text-white shadow-lg"
      >
        ?
      </button>
      {menu && (
        <div className="pointer-events-auto fixed bottom-16 right-4 z-floating min-w-56 rounded-md border border-shade/10 bg-surface p-1 text-sm text-ink shadow-lg">
          <button
            type="button"
            className="block w-full rounded px-3 py-2 text-left hover:bg-shade/5"
            onClick={() => {
              begin(true);
              setMenu(false);
            }}
          >
            Getting started · 2 min
          </button>
        </div>
      )}
      <style>{`
        @keyframes tour-pop { from { opacity: 0; transform: translateY(6px) scale(.96); } to { opacity: 1; transform: none; } }
        @keyframes tour-pop-centre { from { opacity: 0; transform: translate(-50%, -46%) scale(.94); } to { opacity: 1; transform: translate(-50%, -50%); } }
        @keyframes tour-breathe { 0%, 100% { border-color: var(--color-accent-soft); } 50% { border-color: color-mix(in srgb, var(--color-accent-soft) 35%, transparent); } }
        @keyframes tour-tick { 0% { transform: scale(.4); opacity: 0; } 60% { transform: scale(1.15); opacity: 1; } 100% { transform: scale(1); } }
        @keyframes tour-shimmer { from { background-position: -200% 0; } to { background-position: 200% 0; } }
      `}</style>
      {/* While you drag, the tour steps back: Cockpit's own fade, ring and "Child or merge" label are what you read. */}
      {current && other && !dragging && !menuOpen && !opened && <Ring rect={other} label={current.alsoLabel?.(look)} />}
      {current && one && !dragging && !menuOpen && !opened && <Ring rect={one} label={current.atLabel?.(look)} />}
      {current && !inSettings && (
        <div
          key={step}
          ref={bubble}
          data-tour
          // Not a dialog: Cockpit turns its single-key shortcuts off while one is open, and the tour asks for C.
          role="region"
          aria-live="polite"
          aria-label={current.title}
          // A press on the bubble is not a press outside the window beside it, which would close that window.
          onPointerDown={(event) => event.stopPropagation()}
          className="fixed max-w-[calc(100vw-2rem)] rounded-xl bg-surface text-sm text-ink"
          style={{
            width,
            ...place.style,
            // Above an open window: what it explains is in that window.
            zIndex: opened ? 60 : 30,
            // Faded and let through while you drag, so it hides nothing you might drop on; otherwise pressable over a
            // window that has locked the page.
            opacity: dragging ? 0.25 : 1,
            pointerEvents: dragging ? 'none' : 'auto',
            transition: 'opacity .15s',
            border: '1px solid color-mix(in srgb, var(--color-accent) 55%, transparent)',
            boxShadow:
              '0 18px 50px -12px color-mix(in srgb, black 55%, transparent), 0 0 0 4px color-mix(in srgb, var(--color-accent) 18%, transparent), 0 0 40px -8px color-mix(in srgb, var(--color-accent) 70%, transparent)',
            // `backwards`, not `both`: a held end state would override the fade while you drag.
            animation: `${centred ? 'tour-pop-centre' : 'tour-pop'} .28s cubic-bezier(.2,.9,.3,1.2) backwards`,
          }}
        >
          {place.caret && <span aria-hidden className="absolute h-0 w-0" style={{ border: '8px solid transparent', ...place.caret }} />}
          <div
            className={`flex items-center gap-3 rounded-t-xl text-white ${centred ? 'px-5 py-4' : 'px-4 py-3'}`}
            style={{ background: 'linear-gradient(135deg, var(--color-accent) 0%, var(--color-accent-deep) 60%, color-mix(in srgb, var(--color-accent) 55%, black) 100%)' }}
          >
            <span
              aria-hidden
              className={`flex shrink-0 items-center justify-center rounded-full bg-white/15 ${centred ? 'h-12 w-12 text-2xl' : 'h-9 w-9 text-lg'}`}
              style={celebrate ? { animation: 'tour-tick .45s ease-out both' } : undefined}
            >
              {celebrate ? '✓' : current.icon}
            </span>
            <div className="min-w-0 flex-1">
              <strong className={`block leading-tight ${centred ? 'text-lg' : 'text-base'}`}>{celebrate ? 'Nice, that’s it' : current.title}</strong>
              {number >= 1 && number <= counted && (
                <span className="mt-1.5 flex gap-1" aria-label={`Step ${number} of ${counted}`}>
                  {Array.from({ length: counted }, (_, i) => (
                    <span
                      key={i}
                      className="h-1.5 rounded-full transition-all"
                      style={{
                        width: i + 1 === number ? 18 : 6,
                        background: i + 1 <= number ? 'white' : 'color-mix(in srgb, white 30%, transparent)',
                      }}
                    />
                  ))}
                </span>
              )}
            </div>
          </div>
          <div className={centred ? 'px-5 pt-4 pb-4 text-[15px]' : 'px-4 pt-3 pb-3'}>
            {/* The words scroll inside a bubble taller than the screen; its buttons below stay in view. */}
            <div className="overflow-y-auto" style={{ maxHeight: 'calc(100vh - 190px)' }}>
              {!opened && <p className="mb-3 whitespace-pre-line leading-relaxed">{current.body(look)}</p>}
              {action && !celebrate && (
                <p
                  className="mb-3 flex gap-2.5 rounded-lg px-3 py-2 font-semibold"
                  style={{
                    background: 'color-mix(in srgb, var(--color-accent) 16%, transparent)',
                    borderLeft: '3px solid var(--color-accent)',
                  }}
                >
                  <span className="relative mt-1 flex h-2.5 w-2.5 shrink-0" aria-hidden>
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
                  </span>
                  <span>
                    <span className="text-accent-deep">Your turn: </span>
                    {action}
                  </span>
                </p>
              )}
              {current.done && !action && !celebrate && (
                <div
                  aria-hidden
                  className="mb-3 h-1.5 rounded-full"
                  style={{
                    background:
                      'linear-gradient(90deg, transparent, var(--color-accent-soft), transparent) 0 0 / 200% 100%, color-mix(in srgb, var(--color-accent) 15%, transparent)',
                    animation: 'tour-shimmer 1.4s linear infinite',
                  }}
                />
              )}
            </div>
            <div className="flex items-center justify-between">
              {last ? (
                <span />
              ) : (
                <button type="button" className="text-xs text-ink-soft hover:underline" onClick={() => end('skipped')}>
                  Skip tour
                </button>
              )}
              {current.cta && !celebrate && (
                <span className="flex items-center gap-3">
                  <button
                    type="button"
                    className="text-sm text-ink-soft hover:underline"
                    onClick={() => {
                      ctx.current.skipMail = true;
                      setTick((t) => t + 1);
                    }}
                  >
                    Not now
                  </button>
                  <button
                    type="button"
                    className={`rounded-lg bg-accent font-semibold text-white shadow-md hover:bg-accent-hover ${centred ? 'px-5 py-2 text-[15px]' : 'px-4 py-1.5'}`}
                    onClick={openConnections}
                  >
                    {current.cta}
                  </button>
                </span>
              )}
              {!current.done && (
                <button
                  type="button"
                  className={`rounded-lg bg-accent font-semibold text-white shadow-md hover:bg-accent-hover ${centred ? 'px-5 py-2 text-[15px]' : 'px-4 py-1.5'}`}
                  onClick={() => (last ? end('finished') : setStep(STEP_NAMES[stepAt(step) + 1]!))}
                >
                  {last ? 'Let’s go' : number === 0 ? 'Show me →' : 'Next →'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The tour's mark on something a step has you touch: dashed and inside its edges, so two neighbouring rows stay two
 * marks and it never reads as Cockpit's own solid drop ring. Its label sits to its right, off the rows around it.
 */
export function Ring({ rect, label }: { rect: DOMRect; label?: string | undefined }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed rounded-md"
      style={{
        zIndex: 30, // z-floating: menus share it and open later on the page, so they draw over the tour
        left: rect.left + 2,
        top: rect.top + 2,
        width: rect.width - 4,
        height: rect.height - 4,
        border: '2px dashed var(--color-accent-soft)',
        background: 'color-mix(in srgb, var(--color-accent) 10%, transparent)',
        animation: 'tour-breathe 1.6s ease-in-out infinite',
      }}
    >
      {/* Beside what it marks; inside it where there is no room on the right (a Panel at the dashboard's edge). */}
      {label && (
        <span
          className="absolute top-1/2 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold text-white shadow"
          style={
            rect.right + 150 < window.innerWidth
              ? { left: 'calc(100% + 10px)', transform: 'translateY(-50%)', background: 'var(--color-accent)' }
              : { left: '50%', transform: 'translate(-50%, -50%)', background: 'var(--color-accent)' }
          }
        >
          {rect.right + 150 < window.innerWidth ? `← ${label}` : label}
        </span>
      )}
    </div>
  );
}

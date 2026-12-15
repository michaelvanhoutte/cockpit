/**
 * The machine's own clock and timers, taken before any test can replace them.
 * Cloudflare keeps time for its queue, its alarms and its key store outside the
 * Worker, so a test's fake timers never reach them.
 */
const { setTimeout: startTimer, clearTimeout: stopTimer, setImmediate: startImmediate } = globalThis;

export const realNow: () => number = Date.now.bind(Date);

/** The longest wait one timer takes; a longer one is waited out in parts. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** A wait that can be called off. */
export interface Timer {
  cancel(): void;
}

/** Runs `work` once `ms` have passed, without keeping the process alive for it. */
export function afterMs(ms: number, work: () => void): Timer {
  const due = realNow() + Math.max(0, ms);
  let timer: ReturnType<typeof startTimer>;
  const wait = () => {
    const left = due - realNow();
    timer = left > LONGEST_TIMER_MS ? startTimer(wait, LONGEST_TIMER_MS) : startTimer(work, Math.max(0, left));
    timer.unref();
  };
  wait();
  return { cancel: () => stopTimer(timer) };
}

/**
 * Lets everything already waiting on this turn run first. Nothing Cloudflare
 * answers with arrives in the turn that asked, so every call into the stand-in
 * waits for one of these.
 */
export function nextTurn(): Promise<void> {
  return new Promise((resolve) => startImmediate(resolve));
}

/** The same, for work nobody waits on. */
export function onNextTurn(work: () => void): void {
  startImmediate(work);
}

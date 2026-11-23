/** The window a caller's calls are counted over: a minute. */
const WINDOW_MS = 60_000;

/** The window the codes an account asks for are counted over: an hour (issue 1335). */
export const CODE_WINDOW_MS = 3_600_000;

/**
 * How many `create_item` calls one grant is admitted for in a minute, refused ones included: well above anything a person asking Claude does, and a ceiling on
 * what a runaway loop can write before somebody notices.
 */
export const APP_CAPTURES_PER_MINUTE = 60;

/**
 * How many `find_items` calls one grant is admitted for in a minute, and in a
 * UTC day ("Find items in Cockpit by text and condition, over MCP", issue
 * 1242): each reads the Items in scope, so the day's limit is what keeps one
 * looping agent from spending the free plan's Durable Object row allowance,
 * past which every account request answers 503.
 */
export const FINDS_PER_MINUTE = 10;
export const FINDS_PER_DAY = 500;

/** What is kept of one grant's `find_items` calls: those of the last minute, and how many today. */
export interface FindCalls {
  minute: number[];
  /** The UTC day `today` counts, as `2026-10-19`. */
  day: string;
  today: number;
}

/**
 * Whether a grant may find now, and the count to keep. **Only an admitted call
 * is counted**: a refused one reads nothing, so it spends neither the day's
 * allowance nor the minute's. The day is asked first, because waiting a minute
 * does not help a grant whose day is spent.
 *
 * Kept apart from capture's count (`admittedCalls` over `APP_CAPTURES_PER_MINUTE`),
 * so sixty captures in a minute leave a find answering.
 */
export function admittedFind(
  earlier: FindCalls | undefined,
  now: number,
): { answer: 'admitted' | 'too-many-this-minute' | 'too-many-today'; calls: FindCalls } {
  const day = new Date(now).toISOString().slice(0, 10);
  const spentToday = earlier && earlier.day === day ? earlier.today : 0;
  const minute = earlier?.minute ?? [];
  if (spentToday >= FINDS_PER_DAY) return { answer: 'too-many-today', calls: { minute, day, today: spentToday } };
  const admitted = admittedCalls(minute, now, FINDS_PER_MINUTE);
  if (!admitted) return { answer: 'too-many-this-minute', calls: { minute, day, today: spentToday } };
  return { answer: 'admitted', calls: { minute: admitted, day, today: spentToday + 1 } };
}

/**
 * How many transcriptions one account is held to in a minute, refused ones
 * included ("Hold each account to 20 transcriptions a minute", issue 1043): far
 * above one person's dictation, and a ceiling on what the public guest account
 * on production - shared by every visitor - can draw from the shared Workers AI
 * allowance by looping requests.
 */
export const TRANSCRIPTIONS_PER_MINUTE = 20;

/**
 * How many offers to remember one account is asked for in a minute, refused
 * ones included ("Remember an edit as a sentence you confirm", issue 1163):
 * each is a call to the model, and ten is far above a person editing sends by
 * hand.
 */
export const REMEMBER_OFFERS_PER_MINUTE = 10;

/**
 * How many sentences one account may press Remember on in a minute, refused
 * ones included (issue 1163): each one queues up to twenty proposals again.
 */
export const SENTENCES_REMEMBERED_PER_MINUTE = 10;

/**
 * `admittedCalls` (below), except that a call refused as one too many is counted too:
 * the window then stays full for as long as the caller keeps asking, which is
 * what holds a loop off. `calls` is the count to keep either way.
 */
export function countedCalls(
  earlier: readonly number[],
  now: number,
  limit: number,
): { admitted: boolean; calls: number[] } {
  const admitted = admittedCalls(earlier, now, limit);
  if (admitted) return { admitted: true, calls: admitted };
  // Only the newest `limit` can decide the next answer, so the rest are dropped: a flood does not grow the count.
  return { admitted: false, calls: [...earlier.filter((at) => now - at < WINDOW_MS), now].slice(-limit) };
}

/**
 * The calls a caller has been admitted for in the last minute, with this one
 * added - or null where it is one too many, leaving the count as it was.
 * Generic rate counting, kept with the store that holds the counts.
 */
export function admittedCalls(
  earlier: readonly number[],
  now: number,
  limit: number,
  windowMs: number = WINDOW_MS,
): number[] | null {
  const recent = earlier.filter((at) => now - at < windowMs);
  return recent.length >= limit ? null : [...recent, now];
}

/**
 * How many calls to the model the guest account may spend in a UTC day, shared
 * by everybody who opens it ("Guest demo: the guest never calls the model, so
 * capture looks like a plain list: let it, capped at 300 calls a day across all
 * guests", issue 1971). Claude's calls and the Workers AI reading count alike.
 */
export const GUEST_MODEL_CALLS_PER_DAY = 300;

/** What is kept of the guest's day: the UTC day `count` counts, as `2026-10-19`, and the calls admitted in it. */
export interface GuestModelCalls {
  day: string;
  count: number;
}

/**
 * Whether the guest may make one more call to the model now, and the count to
 * keep. **Only an admitted call is counted**, so a refused one leaves the day
 * as it was. The first call of a new UTC day starts the count again at 1.
 */
export function admittedGuestCall(
  earlier: GuestModelCalls | undefined,
  now: number,
): { admitted: boolean; calls: GuestModelCalls } {
  const asked = new Date(now).toISOString().slice(0, 10);
  // **The stored day never moves backwards**: a call stamped before it (arriving out of order) counts against the stored day, so the day's cap stays exact.
  const day = earlier && earlier.day > asked ? earlier.day : asked;
  const spent = earlier && earlier.day === day ? earlier.count : 0;
  if (spent >= GUEST_MODEL_CALLS_PER_DAY) return { admitted: false, calls: { day, count: spent } };
  return { admitted: true, calls: { day, count: spent + 1 } };
}

/**
 * The count to keep once an admitted call has failed, or null where there is
 * nothing to give back: `now` is the time the call was *admitted*, and the
 * count is of another UTC day than that one (the day moved on, or the call
 * counted against a later stored day), or is already none.
 */
export function givenBackGuestCall(earlier: GuestModelCalls | undefined, now: number): GuestModelCalls | null {
  const day = new Date(now).toISOString().slice(0, 10);
  if (!earlier || earlier.day !== day || earlier.count <= 0) return null;
  return { day, count: earlier.count - 1 };
}

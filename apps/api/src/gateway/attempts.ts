/**
 * The gateway every paid provider call goes through ("Record every paid
 * provider call through one gateway", issue 902): it makes the attempts, owns
 * the retry, and hands one record per settled attempt to a recorder.
 *
 * Nothing here names a provider, a binding or D1, so it is proved at L1 with
 * the recorder, the clock and the wait injected; `ai/index.ts` supplies
 * Claude's own policy and `record.ts` the recorder that writes D1.
 */

/** What a call was for and who it was for - the same on every attempt at it. */
export interface CallAbout {
  /** What was asked: `clean-up-a-note`, `suggest-a-filing`. */
  operation: string;
  /** The prompt file the call was built from, e.g. `clean-up-a-note.v11`. */
  promptVersion: string | null;
  /** What started it (`Trigger`), or `null` for a job queued before it was carried. */
  triggeredBy: Trigger | null;
  accountName: string;
  itemId: string | null;
  provider: string;
  model: string;
  paidBy: PaidBy;
}

/**
 * What started a call, as the record names it. A connector's own captures
 * name it by its id (`connector:teams`), so one added later is named without
 * a change here.
 */
export type Trigger =
  | 'captured-in-app'
  | 'dictated-in-app'
  /** Draft with Claude was pressed on Email… or Reply… (issue 1730). */
  | 'draft-asked-in-app'
  | 'mcp'
  | 'panel-settled'
  /** An Item's words or filing changed (issue 1161). */
  | 'item-changed'
  /** Send to Claude was opened on an Item, so its words are restated for the window ("Send to Claude: the prompt adds instructions nobody asked for…", issue 2143). */
  | 'send-window-opened'
  /** Send to Claude opened Claude with a line typed above the Item's words, which is named by what it asks ("Send to Claude: a way of starting used on every send has to be typed every time…", issue 2144). */
  | 'send-window-sent'
  /** Retired with the sentences to remember (issue 2143): only records from before, and a job queued before, carry it. */
  | 'edit-sent-to-claude'
  /** Retired with the sentences to remember (issue 2143): only records from before, and a job queued before, carry it. */
  | 'sentence-remembered'
  /** A Merge's description was asked for ("Faithful text", issue 2042). */
  | 'story-changed'
  /** Split was opened, or its Items were made: the proposal for its cards and the clean-up of each new Item ("Brainstorming: a note holding several ideas can't be taken apart", issue 1828). */
  | 'split-in-app'
  | 'backfill'
  /** A replay of the filing suggestion on a note already filed, run by `pnpm filings:score` against a local Worker ("Inbox filing suggestions: there is no way to tell how often the suggestion is right", issue 2107). */
  | 'filing-scored'
  | 'agent-started'
  | 'connection-test'
  /** A message was sent in the assistant's chat (issue 2406). */
  | 'assistant-chat'
  /** The morning's reading digest asked to split a newsletter or choose its stories (issue 2446). */
  | 'reading-digest'
  /** A call the contract tier made to check the model, not a call made for anyone (issue 1459). */
  | 'contract-run'
  | `connector:${string}`;

/**
 * Whose money a call spent. A provider added later adds its own kind here, and
 * `scripts/lib/usage.mjs` the words the export gives it.
 */
export type PaidBy =
  | {
      kind: 'cockpit-anthropic-key';
      /** The Anthropic workspace the key is scoped to, where one is configured. */
      account: string | null;
      /** The key's last 4 characters, as the Console shows them - never more. */
      keyEnding: string;
    }
  /** Cockpit's own Workers AI binding, billed to Cockpit's Cloudflare account. */
  | { kind: 'cloudflare-workers-ai'; account: null; keyEnding: null }
  /** The person's own Claude plan, spent by firing the routine named here. */
  | { kind: 'claude-plan'; account: string; keyEnding: null };

/** The four counts a provider reports, each `null` where it reports none. */
export interface Tokens {
  tokensIn: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  tokensOut: number | null;
}

export type Outcome = { outcome: 'ok' } | { outcome: 'error'; status: number | null } | { outcome: 'timed-out' };

/** One settled attempt. Never the prompt, the answer, or a whole key. */
export type AttemptRecord = CallAbout &
  Outcome &
  Tokens & {
    /** When the attempt started, ISO-8601. */
    at: string;
    durationMs: number;
  };

export type Recorder = (record: AttemptRecord) => Promise<void>;

/** How one provider's failures are read: which are worth a second attempt, and after how long. */
export interface RetryPolicy {
  /** Further attempts after the first. */
  retries: number;
  /** What a failed attempt's record says. */
  outcomeOf(error: unknown): Outcome;
  /** Whether a failed attempt is worth another, and how many milliseconds to wait first; `null` where it is not. */
  retryAfter(error: unknown, attempt: number): number | null;
  /** What a failed attempt had used, where that can be told: a streamed call that broke off midway. */
  usedBy?(error: unknown): Tokens | null;
}

export interface Around {
  record: Recorder;
  /** Milliseconds, for the duration; only differences are used. */
  clock: () => number;
  /** The time the attempt started, for its record. */
  now: () => Date;
  wait: (ms: number) => Promise<void>;
}

/**
 * The real clock, the real wait and the given recorder - what every caller
 * outside a test hands `callThrough`.
 */
export function inRealTime(record: Recorder): Around {
  return {
    record,
    clock: () => Date.now(),
    now: () => new Date(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** For a provider whose calls are never repeated: one attempt, whatever happens. */
export const NEVER_RETRIED: Pick<RetryPolicy, 'retries' | 'retryAfter'> = {
  retries: 0,
  retryAfter: () => null,
};

const NO_TOKENS: Tokens = { tokensIn: null, cacheRead: null, cacheWrite: null, tokensOut: null };

/**
 * Makes `attempt` until one succeeds or the policy declines another, recording
 * each, and answers the value or throws the last failure.
 *
 * **Recording never costs the call.** A recorder that throws is logged and the
 * call goes on: the record is kept beside the work, and a note that was
 * cleaned up must not be redone, or left undone, because its record was lost.
 */
export async function callThrough<T>(
  about: CallAbout,
  attempt: () => Promise<{ value: T; tokens: Tokens | null }>,
  policy: RetryPolicy,
  around: Around,
): Promise<T> {
  for (let tried = 0; ; tried += 1) {
    const at = around.now().toISOString();
    const started = around.clock();
    try {
      const { value, tokens } = await attempt();
      await recordSafely(around.record, {
        ...about,
        outcome: 'ok',
        ...(tokens ?? NO_TOKENS),
        at,
        durationMs: around.clock() - started,
      });
      return value;
    } catch (error) {
      await recordSafely(around.record, {
        ...about,
        ...policy.outcomeOf(error),
        ...(policy.usedBy?.(error) ?? NO_TOKENS),
        at,
        durationMs: around.clock() - started,
      });
      const delay = tried < policy.retries ? policy.retryAfter(error, tried + 1) : null;
      if (delay === null) throw error;
      await around.wait(delay);
    }
  }
}

async function recordSafely(record: Recorder, row: AttemptRecord): Promise<void> {
  try {
    await record(row);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `a ${row.operation} call was not recorded: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
  }
}

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ACCOUNT_WIDE, FOLLOW_UP_DAYS, MOST_FOLLOW_UP_DAYS, REPLY_DAYS, dayOf, daysOnFrom, uuidv7 } from '@cockpit/shared';
import { changes } from '../api/changes';
import { snapshotQuery, useSendCommand, whyNotDone } from '../api/queries';
import { weekdayDayLabel } from '../dateFormat';
import { DEADLINE_PILLS } from '../dueDate';
import { useUndo } from '../undo';
import { SettingsPanel } from './SettingsPanel';
import { daysTyped, replyDaysTyped } from './WaitForReply';

/**
 * Settings › Follow-ups ("Choose in Settings how many days to wait for a reply",
 * issue 1465): the number *Wait for reply…* starts on, and the days a reply
 * gives you to answer it (issue 1952), both kept on the account.
 * Read off the given Workspace's held copy, which every Workspace's carries, and
 * saved on Enter, on leaving the box or on closing Settings; a change that has
 * not been read back yet is drawn at once. A refusal that comes back once
 * Settings has closed is said by the undo bar.
 */
export default function ManageFollowUps({
  workspaceId,
  pageHoldsIt,
}: {
  workspaceId: string | undefined;
  /** The open Workspace's page reads that Workspace itself, so the section never re-reads a copy the page holds. */
  pageHoldsIt: boolean;
}) {
  const { data: held } = useQuery({
    ...snapshotQuery(workspaceId ?? ''),
    enabled: workspaceId !== undefined,
    // Read only where the tab holds no copy, or one marked out of date.
    ...(pageHoldsIt ? { staleTime: Infinity } : {}),
    // With this tab's changes drawn over it, so Settings reopened before a number is read back shows the one chosen.
    select: (snapshot) => {
      const drawn = changes.drawnOver(snapshot);
      return { followUpDays: drawn.followUpDays, replyDays: drawn.replyDays };
    },
  });
  const wait = useDaysKept({
    saved: held?.followUpDays ?? FOLLOW_UP_DAYS,
    typedAs: daysTyped,
    command: 'set_follow_up_days',
    notSaved: (days) => `Waiting ${days} days for a reply was not saved.`,
  });
  // "Waiting for reply: ending a wait… leaves the wrong due date" (issue 1952).
  const reply = useDaysKept({
    saved: held?.replyDays ?? REPLY_DAYS,
    typedAs: replyDaysTyped,
    command: 'set_reply_days',
    notSaved: (days) => `Answering a reply within ${days} days was not saved.`,
  });
  const shown = wait.shown;

  const today = dayOf(new Date());

  return (
    <section>
      <h3 className="text-base font-semibold">Follow-ups</h3>
      <p className="mt-1 text-sm text-ink-soft">
        When you have answered someone and are waiting for them, choose{' '}
        <span className="font-medium text-ink-strong">Wait for reply…</span> on the Item. It stays where it is, and gets
        a due date so it comes back to you if they never answer.
      </p>

      <SettingsPanel name="How long to wait" hint="Yours, the same on every device you sign in on.">
        <DaysLine kept={wait} before="Give it a due date" after="days after you set it" label="Days after you set it" least={1} />
        <DaysLine
          kept={reply}
          before="Answer a reply within"
          after="days"
          label="Days to answer a reply"
          least={0}
          className="mt-2"
        />

        <p className="mt-4 text-xs font-medium text-ink-soft">Set today, it looks like this:</p>
        <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-shade/10 bg-field px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-sm text-ink-strong">Reply from Jan about the audit trail</span>
          <span className="shrink-0 rounded-full bg-shade/10 px-1.5 py-0.5 text-[11px] font-medium leading-none text-ink-soft">
            Waiting since {weekdayDayLabel(today)}
          </span>
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none ${shown <= 2 ? DEADLINE_PILLS.near : DEADLINE_PILLS.week}`}
          >
            Due {weekdayDayLabel(daysOnFrom(today, shown))}
          </span>
        </div>
        <p className="mt-2 text-xs text-ink-faint">
          If nobody has replied by then, the date turns red like any overdue Item. When you stop waiting, or they reply
          in a conversation Cockpit follows, the Item is due the second number of days from that day, 0 being the same
          day. Changing either number here leaves due dates already given as they are.
        </p>
      </SettingsPanel>

      <p className="mt-4 text-xs text-ink-faint">
        It counts for every Item you set to Waiting for reply, and for mail you Cc or Bcc to your Cockpit alias in
        Outlook. To wait a different time for one Item, change its due date on the Item.
      </p>
    </section>
  );
}

/** One number kept on the account: what it reads, what is typed, and the save. */
interface DaysKept {
  shown: number;
  typed: string;
  refused: boolean;
  failed: string | null;
  type: (typed: string) => void;
  commit: () => void;
}

/**
 * A Follow-ups number, saved on Enter, on leaving the box or on closing
 * Settings; a change not read back yet is drawn at once, and what the account
 * holds wins once it is read, here or from another device, unless typed in. A
 * refusal that comes back once Settings has closed is said by the undo bar.
 */
function useDaysKept({
  saved,
  typedAs,
  command,
  notSaved,
}: {
  saved: number;
  typedAs: (typed: string) => number | null;
  command: 'set_follow_up_days' | 'set_reply_days';
  notSaved: (days: number) => string;
}): DaysKept {
  const kept = useRef(saved);
  kept.current = saved;
  const offerToUndo = useUndo();
  // Whether Settings is still open, since it may close before a refusal comes back.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  /** A number sent and not yet read back. */
  const [chosen, setChosen] = useState<number | null>(null);
  const shown = chosen ?? saved;
  const [typed, setTyped] = useState(String(shown));
  const [failed, setFailed] = useState<string | null>(null);
  /** The box holds something typed since it last showed what is kept, so only that is ever sent. */
  const edited = useRef(false);
  const send = useSendCommand();

  // What the account holds wins once it is read, here or from another device; the box follows unless typed in.
  useEffect(() => {
    setChosen(null);
    if (!edited.current) setTyped(String(saved));
  }, [saved]);

  const days = typedAs(typed);

  const commit = () => {
    if (!edited.current || days === null) return;
    edited.current = false;
    if (days === shown) return;
    setChosen(days);
    setFailed(null);
    send({
      name: command,
      payload: { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: ACCOUNT_WIDE, days },
    }).catch((failure: unknown) => {
      if (!open.current) return offerToUndo({ what: `${notSaved(days)} ${whyNotDone(failure)}` });
      // The box goes back to what is kept, unless typed in since, and follows it again.
      setChosen(null);
      if (!edited.current) setTyped(String(kept.current));
      setFailed(`Not saved. ${whyNotDone(failure)}`);
    });
  };

  // Closing Settings with Escape removes the box without a blur, so what it holds is saved as it goes.
  const commitOnClose = useRef(commit);
  useEffect(() => {
    commitOnClose.current = commit;
  });
  useEffect(() => () => commitOnClose.current(), []);

  return {
    shown,
    typed,
    refused: days === null,
    failed,
    type: (value) => {
      edited.current = true;
      setTyped(value);
    },
    commit,
  };
}

/** One line of Follow-ups: the words either side of its box, and what it refuses. */
function DaysLine({
  kept,
  before,
  after,
  label,
  least,
  className = '',
}: {
  kept: DaysKept;
  before: string;
  after: string;
  label: string;
  least: number;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>{before}</span>
        <input
          type="number"
          inputMode="numeric"
          min={least}
          max={MOST_FOLLOW_UP_DAYS}
          step={1}
          value={kept.typed}
          onChange={(event) => kept.type(event.target.value)}
          onBlur={kept.commit}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            kept.commit();
          }}
          aria-label={label}
          aria-invalid={kept.refused}
          className="w-16 rounded-md border border-shade/20 bg-field px-2 py-1 text-right text-sm text-ink-strong focus:border-accent focus:outline-none"
        />
        <span>{after}</span>
        {kept.refused && (
          <span role="alert" className="text-over-ink">
            Use a whole number from {least} to {MOST_FOLLOW_UP_DAYS}.
          </span>
        )}
      </div>
      {kept.failed && (
        <p role="alert" className="mt-2 text-sm text-over-ink">
          {kept.failed}
        </p>
      )}
    </div>
  );
}

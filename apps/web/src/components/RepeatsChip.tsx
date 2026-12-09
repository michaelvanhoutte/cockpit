import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  MOST_MONTH_DAY,
  anchorFor,
  choiceOf,
  dayOf,
  dueDayFor,
  nextRepeatDay,
  sameChoice,
  scheduleRefusal,
  type MonthDay,
  type RepeatChoice,
  type RepeatFrequency,
} from '@cockpit/shared';
import { weekdayDayLabel, weekdayDayYearLabel } from '../dateFormat';
import { dueDateLabel } from '../dueDate';
import { LIT_BUTTON, QUIET_BUTTON, STRIP_BUTTON } from './StripChoices';

/**
 * The Repeats chip on the Item form's line, beside Due ("Repeating Items: the Repeats box shows a due date you can’t set there…", issue 2287; first made by "Recurring items: there is no way to make an Item repeat
 * from the Item itself", issue 2234). Its box asks how often first, then the day within that period, and works this
 * one's due date out from them, so the date is always on the schedule. Once the Item repeats the chip is its only date
 * control. A choice is reported, never written here: the form writes it by its usual rule, at once docked and on Save
 * otherwise.
 */

const FREQUENCIES: readonly [RepeatFrequency, string][] = [
  ['daily', 'Daily'],
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'],
  ['yearly', 'Yearly'],
];

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Monday first, as a week is read here. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const QUARTER_MONTHS = ['1st month (Jan, Apr, Jul, Oct)', '2nd month (Feb, May, Aug, Nov)', '3rd month (Mar, Jun, Sep, Dec)'];

/** What the box reports for a schedule it has worked out: how often, the day it counts from and this one's due date. */
export interface RepeatChosen {
  frequency: RepeatFrequency;
  anchorOn: string;
  dueDate: string;
}

export interface RepeatsChoice {
  /** How often the Item repeats as the form holds it, or null for an Item that does not. */
  frequency: RepeatFrequency | null;
  /** The Item's due date as the form holds it. */
  dueDate: string | null;
  /** The day the schedule counts from where it has one (a repeating Item's), which the box reads its rule back from. */
  anchorOn: string | null;
  /** Repeats it by this schedule, or stops it with null (which keeps the date as a plain due date). */
  onRepeat: (repeat: RepeatChosen | null) => void;
}

/** What the chip says once the Item repeats: *↻ Every Fri · 18 Dec 2026*, *↻ Quarterly · 31 Dec 2026*. */
export function repeatsLabel(frequency: RepeatFrequency, dueDate: string | null): string {
  const name =
    frequency === 'weekly' && dueDate !== null
      ? `Every ${WEEKDAY_SHORT[choiceOf('weekly', dueDate).weekday]}`
      : FREQUENCIES.find(([value]) => value === frequency)![1];
  const date = dueDateLabel(dueDate);
  return `↻ ${name}${date ? ` · ${date}` : ''}`;
}

/** A day as the box says it: with its year where that is not this year's. */
const sayDay = (day: string, today: string) => (day.slice(0, 4) === today.slice(0, 4) ? weekdayDayLabel(day) : weekdayDayYearLabel(day));

/** A weekday button: seven share the box's width, so they may shrink and carry no padding (`STRIP_BUTTON` would not let them). */
const DAY_BUTTON =
  'inline-flex min-h-9 min-w-0 flex-1 items-center justify-center rounded-md border text-sm disabled:opacity-50 sm:min-h-0 sm:py-0.5 sm:text-xs';

const FIELD =
  'h-9 rounded-md border border-shade/10 bg-field px-2 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40';

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
}

function MonthDayPicker({ value, onChange }: { value: MonthDay; onChange: (day: MonthDay) => void }) {
  return (
    <select
      aria-label="Day of the month"
      value={String(value)}
      onChange={(e) => onChange(e.target.value === 'last' ? 'last' : Number(e.target.value))}
      className={FIELD}
    >
      {Array.from({ length: MOST_MONTH_DAY }, (_, i) => i + 1).map((n) => (
        <option key={n} value={n}>
          the {ordinal(n)}
        </option>
      ))}
      <option value="last">the last day</option>
    </select>
  );
}

export function RepeatsChip({
  frequency: held,
  dueDate: dueDateHeld,
  anchorOn,
  onRepeat,
  disabled,
  className,
  arrow = true,
}: RepeatsChoice & {
  disabled: boolean;
  /** How the chip is drawn where the line is not the desk's (a phone's chips). */
  className?: ((set: boolean) => string) | undefined;
  arrow?: boolean;
}) {
  const today = dayOf(new Date());
  const dueDate = dueDateHeld ?? null;
  const running = held !== null;
  const [open, setOpen] = useState(false);
  /**
   * The rule the box opened on, so a Save that changes nothing keeps the day the schedule counts from and the date this one is
   * due. A schedule's own rule is read from the day it counts from; where that does not put the held due date on the schedule
   * (a wait for a reply moved the date), the rule is the one the due date itself carries, which is what the chip says.
   */
  const opened = (): RepeatChoice => {
    if (!running) return choiceOf('weekly', dueDate ?? today);
    const fits = anchorOn !== null && (dueDate === null || scheduleRefusal(held, anchorOn, dueDate) === null);
    return choiceOf(held, (fits ? anchorOn : null) ?? dueDate ?? today);
  };
  const [rule, setRule] = useState<RepeatChoice>(opened);
  const change = (patch: Partial<RepeatChoice>) => setRule({ ...rule, ...patch });

  // A rule left as it was keeps the held date, overdue or not: "never before today" is for a rule that changed.
  const unchanged = running && sameChoice(rule, opened());
  const due = unchanged && dueDate !== null ? dueDate : dueDayFor(rule, dueDate, today);
  const keepsAnchor = unchanged && anchorOn !== null && scheduleRefusal(rule.frequency, anchorOn, due) === null;
  const counts = keepsAnchor ? anchorOn : anchorFor(rule, due);
  const next = nextRepeatDay({ frequency: rule.frequency, anchorOn: counts }, due, today);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(opening) => {
        // Opened on the rule this one's due date sits on: its schedule, or weekly where it has none.
        if (opening) setRule(opened());
        setOpen(opening);
      }}
    >
      <Popover.Trigger
        disabled={disabled}
        className={className ? className(running) : `${STRIP_BUTTON} gap-1 ${running ? LIT_BUTTON : QUIET_BUTTON}`}
      >
        {running ? (
          repeatsLabel(held, dueDate)
        ) : (
          <>
            <span aria-hidden="true">↻</span> Repeats
          </>
        )}
        {arrow && <span aria-hidden="true">▾</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-floating flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-lg border border-shade/10 bg-surface p-3 text-sm text-ink shadow-lg"
        >
          <select
            aria-label="How often"
            value={rule.frequency}
            onChange={(e) => change({ frequency: e.target.value as RepeatFrequency })}
            className={`${FIELD} w-full`}
          >
            {FREQUENCIES.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>

          {rule.frequency === 'weekly' && (
            <div role="radiogroup" aria-label="On" className="flex gap-1">
              {WEEK.map((weekday) => (
                <button
                  key={weekday}
                  type="button"
                  role="radio"
                  aria-checked={rule.weekday === weekday}
                  onClick={() => change({ weekday })}
                  className={`${DAY_BUTTON} ${rule.weekday === weekday ? LIT_BUTTON : QUIET_BUTTON}`}
                >
                  {WEEKDAY_SHORT[weekday]}
                </button>
              ))}
            </div>
          )}
          {rule.frequency === 'monthly' && (
            <label className="flex items-center gap-2">
              <span className="text-ink-faint">On</span>
              <MonthDayPicker value={rule.monthDay} onChange={(monthDay) => change({ monthDay })} />
            </label>
          )}
          {rule.frequency === 'quarterly' && (
            <div className="flex flex-col gap-2">
              <label className="flex items-center gap-2">
                <span className="w-6 text-ink-faint">On</span>
                <MonthDayPicker value={rule.monthDay} onChange={(monthDay) => change({ monthDay })} />
              </label>
              <label className="flex items-center gap-2">
                <span className="w-6 text-ink-faint">of</span>
                <select
                  aria-label="Month of the quarter"
                  value={rule.quarterMonth}
                  onChange={(e) => change({ quarterMonth: Number(e.target.value) })}
                  className={`${FIELD} flex-1`}
                >
                  {QUARTER_MONTHS.map((name, i) => (
                    <option key={name} value={i}>
                      the {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {rule.frequency === 'yearly' && (
            <label className="flex items-center gap-2">
              <span className="text-ink-faint">On</span>
              <MonthDayPicker value={rule.monthDay} onChange={(monthDay) => change({ monthDay })} />
              <span className="text-ink-faint">of</span>
              <select aria-label="Month" value={rule.month} onChange={(e) => change({ month: Number(e.target.value) })} className={FIELD}>
                {MONTHS.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <p className="text-ink-soft">
            This one is due <span className="font-medium text-ink">{sayDay(due, today)}</span>, the next {sayDay(next, today)}.
          </p>

          <div className="flex items-center gap-2">
            {running && (
              <button
                type="button"
                onClick={() => {
                  onRepeat(null);
                  setOpen(false);
                }}
                className="text-over-ink underline-offset-2 hover:underline"
              >
                Stop repeating
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onRepeat({ frequency: rule.frequency, anchorOn: counts, dueDate: due });
                setOpen(false);
              }}
              className="milled ml-auto rounded-md bg-accent px-3 py-1 font-medium text-on-accent hover:bg-accent-hover"
            >
              {running ? 'Save' : 'Repeat'}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

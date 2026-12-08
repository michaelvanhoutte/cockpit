import { recurringTitle, type RepeatRule } from '@cockpit/shared';

/**
 * A repeating Item's row mark, among its title marks; its hover reads
 * *Recurring weekly on Monday*. Nothing for an Item that does not repeat.
 */
export function RecurringMark({ rule }: { rule: RepeatRule | null | undefined }) {
  if (!rule) return null;
  const label = recurringTitle(rule);
  return (
    <span className="shrink-0 text-ink-faint" title={label} aria-label={label} role="img">
      ↻
    </span>
  );
}

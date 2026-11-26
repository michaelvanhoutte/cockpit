import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  DEFAULT_FILTER_SORT,
  SORT_DIRECTIONS,
  SORT_FIELDS,
  OFFERED_SORT_FIELDS,
  panelGathers,
  sortOf,
  type Panel,
  type PanelSort,
  type SortCriterion,
  type SortDirection,
} from '@cockpit/shared';
import { MenuContent, menuItemClass } from './Menu';
import { Segmented } from './Segmented';
import { SORT_DIRECTION_MEANS, SORT_FIELD_LABELS, directionFor } from '../sorting';

/** Manual is the order you set; Sorted is the rows below. */
type Mode = 'manual' | 'sorted';

const MODE_LABELS: Record<Mode, string> = {
  manual: 'Manual',
  sorted: 'Sorted',
};

const DIRECTION_LABELS: Record<SortDirection, string> = {
  asc: 'Ascending',
  desc: 'Descending',
};

/**
 * What the Sort tab holds: Manual or Sorted, and the rows kept while Manual is
 * chosen, so flipping to Manual and back leaves them as they were until Save
 * ("Sort a panel of items by the fields you choose", issue 526).
 */
export interface SortState {
  mode: Mode;
  rows: readonly SortCriterion[];
}

/**
 * How the tab opens. A Filter nobody has sorted opens on what it goes by and
 * has no Manual to go back to ("Choose how a Filter's rows are sorted", issue
 * 527).
 */
export function sortAtOpen(panel: Panel): SortState {
  const sort = panelGathers(panel) ? (sortOf(panel) ?? DEFAULT_FILTER_SORT) : sortOf(panel);
  return sort === null ? { mode: 'manual', rows: [] } : { mode: 'sorted', rows: sort };
}

/** What Save would send: the rows, or null for Manual. */
export function sortOfState(state: SortState): PanelSort | null {
  return state.mode === 'sorted' ? (state.rows as PanelSort) : null;
}

/** Whether two states would be saved as the same sort. */
export function sameSort(a: SortState, b: SortState): boolean {
  const [one, other] = [sortOfState(a), sortOfState(b)];
  if (one === null || other === null) return one === other;
  return one.length === other.length && one.every((row, at) => row.field === other[at]!.field && row.direction === other[at]!.direction);
}

/** Why the tab cannot be saved as it is, or null: a sort by nothing is Manual, and the switch is where that is said. */
export function sortProblem(state: SortState): string | null {
  return state.mode === 'sorted' && state.rows.length === 0 ? 'Choose what to sort by.' : null;
}

/**
 * *Sort* in Panel settings: how a Panel of items or a Filter draws its rows,
 * moved from the question it used to be asked in. **Sorted always has a row
 * once it has one**: the last row offers no Remove.
 */
export function PanelSortSection({
  state,
  canBeManual,
  onChange,
}: {
  state: SortState;
  /** False for a Filter, whose rows are gathered rather than filed: there is no order of its own to go back to. */
  canBeManual: boolean;
  onChange: (next: SortState) => void;
}) {
  const { rows } = state;
  const sorted = state.mode === 'sorted';
  /**
   * The fields without a row yet - what *+ Then by…* offers, so none is offered twice. A Panel of items shows categories
   * from its header instead, so Category is a criterion only on a Filter, which draws no headings (issue 2017).
   */
  const available = (canBeManual ? OFFERED_SORT_FIELDS : SORT_FIELDS).filter((field) => !rows.some((row) => row.field === field));

  const setRows = (next: readonly SortCriterion[]) => onChange({ ...state, rows: next });
  const change = (at: number, row: SortCriterion) => setRows(rows.map((was, index) => (index === at ? row : was)));
  const swap = (at: number, with_: number) => {
    const next = [...rows];
    [next[at], next[with_]] = [next[with_]!, next[at]!];
    setRows(next);
  };

  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-ink-soft">
        {sorted
          ? `By the first of these, then the next wherever two tie, then ${canBeManual ? 'the order you set' : 'oldest first'}.`
          : 'In the order you set, by dragging.'}
      </p>
      {canBeManual && (
        <Segmented
          label="Manual or sorted"
          name="sort-mode"
          className="self-start"
          options={(['manual', 'sorted'] as const).map((value) => ({ value, label: MODE_LABELS[value] }))}
          value={state.mode}
          onChange={(mode) => onChange({ ...state, mode })}
        />
      )}
      {sorted && (
        <>
          {rows.length === 0 ? (
            <p className="text-ink-faint">Choose what to sort by.</p>
          ) : (
            <ol className="flex flex-col gap-2">
              {rows.map((row, at) => {
                const label = SORT_FIELD_LABELS[row.field];
                return (
                  <li key={row.field} className="flex flex-wrap items-center gap-2 rounded-md border border-shade/10 p-2.5">
                    <span className="min-w-20 text-ink-soft">{at === 0 ? label : `then ${label}`}</span>
                    <Segmented
                      label={`${label} direction`}
                      name={`sort-direction-${row.field}`}
                      options={SORT_DIRECTIONS.map((value) => ({
                        value,
                        label: DIRECTION_LABELS[value],
                        hint: SORT_DIRECTION_MEANS[row.field][value],
                      }))}
                      value={row.direction}
                      onChange={(direction) => change(at, { ...row, direction })}
                    />
                    <span className="ml-auto flex items-center">
                      <RowButton label={`Move ${label} up`} disabled={at === 0} onClick={() => swap(at, at - 1)}>
                        ↑
                      </RowButton>
                      <RowButton label={`Move ${label} down`} disabled={at === rows.length - 1} onClick={() => swap(at, at + 1)}>
                        ↓
                      </RowButton>
                      {rows.length > 1 && (
                        <RowButton label={`Remove ${label}`} onClick={() => setRows(rows.filter((_, index) => index !== at))}>
                          Remove
                        </RowButton>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}

          {available.length > 0 && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                type="button"
                className="self-start rounded-md border border-shade/10 px-3 py-1.5 text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
              >
                {rows.length === 0 ? '+ Sort by…' : '+ Then by…'}
              </DropdownMenu.Trigger>
              <MenuContent>
                {available.map((field) => (
                  <DropdownMenu.Item
                    key={field}
                    className={menuItemClass}
                    onSelect={() => setRows([...rows, { field, direction: directionFor(field) }])}
                  >
                    {SORT_FIELD_LABELS[field]}
                  </DropdownMenu.Item>
                ))}
              </MenuContent>
            </DropdownMenu.Root>
          )}
        </>
      )}
    </div>
  );
}

function RowButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-md px-2 py-1 text-sm text-ink-faint hover:bg-accent-tint hover:text-accent-deep disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

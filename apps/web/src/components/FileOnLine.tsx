import { Suspense, lazy, useState } from 'react';
import type { MostUsedPanel, Workspace } from '@cockpit/shared';
import type { FileOnOption } from '../fileOn';
import { useFilingConflict } from '../filingConflict';

/** The search is a separate file, fetched on first focus (issue 1101). */
const FileOnSearch = lazy(() => import('./FileOnSearch'));

/** A Panel chosen to file the capture on. */
export interface FiledOn {
  panelId: string;
  name: string;
  workspaceId: string;
}

const FIELD =
  'min-h-9 w-full rounded-md border border-shade/10 bg-field px-3 text-sm placeholder:text-ink-faint focus:border-accent focus:outline-none sm:min-h-0 sm:py-1 sm:text-[13px]';

/**
 * Capture's *File on* line: a chip for each Panel chosen, and a type-ahead to
 * add another ("File a note on Panels from Capture, skipping the Inbox", issue
 * 1101). Nothing chosen means the Inbox, which the line says.
 *
 * **Only the placeholder is drawn until it is first focused**, which is what
 * fetches the search, so Capture opens without paying for it. A click on it opens the list
 * at once; reaching it by Tab only fetches the search, and the list opens on a
 * click or a typed character, as it does after a pick.
 */
export function FileOnLine({
  where,
  from,
  workspaces,
  filed,
  disabled,
  onAdd,
  onRemove,
  inTheItemForm = false,
  labelled,
  offered = [],
}: {
  /** The Workspace chosen, or null for *Any workspace*. */
  where: string | null;
  /** The Workspace Capture was opened from, for a Panel made under *Any workspace*. */
  from: string | null;
  workspaces: readonly Workspace[];
  filed: readonly FiledOn[];
  disabled: boolean;
  onAdd: (option: FileOnOption) => void;
  onRemove: (panelId: string) => void;
  /** Drawn as the Item form's *On panels* field, under its description, in place of Capture's line (issue 1106). */
  inTheItemForm?: boolean;
  /** The label to draw in place of the default: the Recurring items form's *Files on* ("Make, change and delete recurring items from the Recurring items modal", issue 1449). */
  labelled?: string;
  /**
   * The most-used Panels offered as buttons under the field, ranked
   * (`mostUsedPanels.ts`); none draws no row. A button puts its Panel on the
   * line as `onAdd` does, or takes it off as `onRemove` does where it is there.
   * Under *Any workspace* (`where` null) each adds a dot in its Workspace's colour.
   */
  offered?: readonly MostUsedPanel[];
}) {
  /** Set once the search is wanted: whether its list is to be open, which a click asks for even where focus already loaded it. */
  const [armed, setArmed] = useState<{ opened: boolean } | null>(null);
  /** A click asks for the list open, over a search that focus alone loaded closed; never while disabled, which a pointer can still press. */
  const openIt = () => {
    if (!disabled) setArmed({ opened: true });
  };
  const placeholder = filed.length === 0 ? 'Inbox — or find a Panel…' : 'Add another Panel…';
  const label = labelled ?? (inTheItemForm ? 'On panels' : 'File on');
  // Two chosen Panels that follow different stage lists cannot both be had: said under the line, and held against Keep or Save by the form.
  const conflict = useFilingConflict(filed);
  return (
    <div
      className={
        inTheItemForm
          ? 'flex flex-col gap-1'
          : 'order-4 mt-3 flex flex-col gap-1.5 sm:order-none sm:flex-row sm:flex-wrap sm:items-start sm:gap-2'
      }
    >
      <span
        aria-hidden="true"
        className={
          inTheItemForm
            ? 'text-xs font-semibold uppercase tracking-wide text-ink-faint'
            : 'text-[11px] font-semibold tracking-[0.11em] text-ink-faint uppercase sm:w-[74px] sm:shrink-0 sm:pt-1 sm:text-xs'
        }
      >
        {label}
      </span>
      <div className="flex min-w-0 flex-col gap-1.5 sm:flex-1">
        <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-start gap-1.5">
          {filed.map((one) => (
            <span
              key={one.panelId}
              className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full border border-accent bg-accent-tint pl-3 pr-1 text-sm font-medium text-accent-deep sm:min-h-0 sm:py-[1px] sm:pl-2.5 sm:text-[13px]"
            >
              {one.name}
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRemove(one.panelId)}
                aria-label={inTheItemForm ? `Remove from ${one.name}` : `Do not file on ${one.name}`}
                title={inTheItemForm ? 'Remove from this Panel' : 'Do not file on this Panel'}
                className="flex size-6 items-center justify-center rounded-full text-ink-soft hover:bg-accent-soft/40 disabled:opacity-50"
              >
                ✕
              </button>
            </span>
          ))}
          {armed ? (
            <Suspense
              fallback={
                <input
                  readOnly
                  disabled={disabled}
                  onClick={openIt}
                  aria-label="Find a Panel to file on"
                  placeholder="Find a Panel…"
                  className={FIELD}
                />
              }
            >
              <FileOnSearch
                where={where}
                from={from}
                workspaces={workspaces}
                chosen={filed.map((one) => one.panelId)}
                instantly={inTheItemForm}
                onPick={onAdd}
                opened={armed.opened}
                disabled={disabled}
                closedPlaceholder={placeholder}
              />
            </Suspense>
          ) : (
            <input
              readOnly
              disabled={disabled}
              onFocus={() => setArmed((was) => was ?? { opened: false })}
              // A mouse press arms before the focus does, which would swap this field away ahead of the click; a touch that scrolls fires none.
              onMouseDown={openIt}
              onClick={openIt}
              aria-label="Find a Panel to file on"
              placeholder={placeholder}
              className={`${FIELD} sm:w-72`}
            />
          )}
        </div>
        {conflict && (
          <p role="alert" className="text-sm text-over-ink">
            {conflict}
          </p>
        )}
        {offered.length > 0 && (
          <div role="group" aria-label="Most used Panels" className="grid grid-cols-3 gap-1.5">
            {offered.map((panel) => {
              const lit = filed.some((one) => one.panelId === panel.panelId);
              const workspace = workspaces.find((one) => one.id === panel.workspaceId);
              // Under Any workspace the buttons span Workspaces: each shows its own by its colour and names it in its label and title.
              const dot = where === null ? workspace?.color : undefined;
              const path = `${where === null && workspace ? `${workspace.name} ▸ ` : ''}${panel.dashboardName} ▸ ${panel.panelName}`;
              return (
                <button
                  key={panel.panelId}
                  type="button"
                  disabled={disabled}
                  aria-pressed={lit}
                  aria-label={path}
                  title={path}
                  onClick={() =>
                    lit
                      ? onRemove(panel.panelId)
                      : onAdd({
                          panelId: panel.panelId,
                          name: panel.panelName,
                          dashboardName: panel.dashboardName,
                          workspaceId: panel.workspaceId,
                          workspaceName: workspace?.name ?? '',
                        })
                  }
                  className={`flex min-h-12 min-w-0 flex-col items-stretch justify-center rounded-md border px-2.5 py-1.5 text-left disabled:opacity-50 sm:min-h-0 sm:px-2 sm:py-1 ${
                    lit
                      ? 'border-accent bg-accent-tint text-accent-deep'
                      : 'border-shade/10 bg-field text-ink hover:border-accent hover:bg-accent-tint'
                  }`}
                >
                  <span className={`flex min-w-0 items-center gap-1 text-xs sm:text-[10.5px] ${lit ? 'text-accent' : 'text-ink-faint'}`}>
                    {dot && (
                      <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: dot }} />
                    )}
                    <span className="truncate">{panel.dashboardName}</span>
                  </span>
                  <span className="truncate text-sm sm:text-[13px]">{panel.panelName}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

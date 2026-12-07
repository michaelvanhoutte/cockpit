import { filingsThatFile, itemsInTheInbox } from '@cockpit/shared';
import { useSnapshot } from '../api/useSnapshot';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { ConceptDrawing } from './ConceptDrawing';

/**
 * A Dashboard with no Panel says what to do next, and at a desk draws how Cockpit is organised under it, lit on Panels
 * ("Getting started: a new account's empty Inbox and board say nothing about what to do…", issue 2239). What it asks
 * depends on whether a note already waits in this Workspace's Inbox. A phone has the text and the button only.
 *
 * *+ Add a Panel* presses the Dashboard bar's own *+ Panel*, whose window is the one place a Panel is made (its kind
 * is asked there), rather than a second way to make one. The bar's button is locked while a Dashboard filter is on, so this
 * one is too, saying why as the bar's does.
 */
export function EmptyDashboard({ workspaceId, filtered = false }: { workspaceId: string; filtered?: boolean }) {
  const { data } = useSnapshot(workspaceId);
  const desk = useRoomForTheInbox();
  const waiting = data ? itemsInTheInbox(data.items, filingsThatFile(data.filings, data.panels), data.children).length > 0 : false;
  const addPanel = () =>
    (Array.from(document.querySelectorAll('button')).find((button) => button.textContent?.trim() === '+ Panel') as HTMLButtonElement | undefined)?.click();
  return (
    <section className="well mx-auto flex max-w-4xl flex-col px-6 py-8 text-center">
      <div className="text-[17px] font-semibold text-ink">{waiting ? 'Make a Panel for your note' : 'This Dashboard has no Panels yet'}</div>
      <p className="mx-auto max-w-lg pt-1.5 text-sm text-ink-soft">
        {waiting
          ? 'One for each kind of thing you look after, like Home or a project. Then drag the note from the Inbox onto it.'
          : 'Make one for each kind of thing you look after, like Home or a project.'}
      </p>
      <button
        type="button"
        onClick={addPanel}
        disabled={filtered}
        title={filtered ? 'Clear the dashboard filter to add a panel' : undefined}
        className="mx-auto mt-4 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-on-accent enabled:hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
        + Add a Panel
      </button>
      {desk && (
        <>
          <div className="mt-6 border-t border-shade/10 pt-4 text-left text-xs font-semibold uppercase tracking-[0.12em] text-ink-faint">
            How Cockpit is organised · click a level
          </div>
          <ConceptDrawing start="panel" />
        </>
      )}
    </section>
  );
}

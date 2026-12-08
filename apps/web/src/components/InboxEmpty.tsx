import type { ReactNode } from 'react';
import { useSnapshot } from '../api/useSnapshot';
import { useConnect } from '../settingsOpener';

/**
 * What an empty Inbox says, every time it is empty ("Getting started: a new account's empty Inbox and board say nothing
 * about what to do…", issue 2239): it names every kind of thing that lands here, so it does not read as a mail client, and
 * gives the two ways to fill it. Right after a new account's first filing it says *Filed* instead (`useFirstFiled`).
 * Everything is drawn from the held Workspace, and waits on nothing.
 */
function Source({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex flex-col items-center gap-1.5 text-xs text-ink-soft">
      <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-accent-tint text-accent-deep">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          {children}
        </svg>
      </span>
      {label}
    </span>
  );
}

/** Opens Capture as the `C` key does: the key's own listener (pages/Layout.tsx) chooses the window at a desk or the page on a phone. */
function openCapture(from: HTMLElement) {
  from.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true }));
}

/**
 * Once the Inbox holds something, the way to connect mail or Teams stays as one quiet line at its foot, for as long as
 * this Workspace has nothing connected, mail or chat. A copy that does not say is not read as nothing connected.
 */
export function ConnectLine({ workspaceId }: { workspaceId: string }) {
  const { data } = useSnapshot(workspaceId);
  const connect = useConnect();
  if (data?.hasConnection !== false || !connect) return null;
  return (
    <div className="border-t border-shade/10 px-4 py-2.5 text-sm">
      <button type="button" onClick={() => connect(workspaceId)} className="font-medium text-accent-deep hover:underline">
        + Connect mail or Teams
      </button>
    </div>
  );
}

const CAPTURE_BUTTON = 'mt-5 inline-flex items-center gap-2 rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-on-accent hover:bg-accent-hover';

export default function InboxEmpty({ workspaceId, filed }: { workspaceId: string; filed: boolean }) {
  const connect = useConnect();
  const { data } = useSnapshot(workspaceId);
  // Offered only while the Workspace says it has no connection; a held copy that does not say draws none.
  const connectButton = connect && data?.hasConnection === false && (
    <button type="button" onClick={() => connect(workspaceId)} className="mt-2.5 text-sm text-accent-deep hover:underline">
      Connect mail or Teams
    </button>
  );
  if (filed)
    return (
      <span className="flex flex-col items-center px-2 pt-6 pb-4 text-center">
        <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-accent-tint text-accent-deep">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12 5 5 9-10" />
          </svg>
        </span>
        <span className="pt-4 text-[15px] font-semibold text-ink">Filed</span>
        <span className="max-w-60 pt-1.5 text-sm text-ink-soft">
          Next time, Cockpit suggests where a note goes, from where you filed similar ones. You check it and accept.
        </span>
        <button type="button" onClick={(event) => openCapture(event.currentTarget)} className={CAPTURE_BUTTON}>
          Capture another
          <kbd className="rounded bg-white/20 px-1.5 text-xs font-normal">C</kbd>
        </button>
        {connectButton}
      </span>
    );
  return (
    <span className="flex flex-col items-center px-2 pt-6 pb-4 text-center">
      <span className="flex gap-5">
        <Source label="Mail">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3 7 9 6 9-6" />
        </Source>
        <Source label="Chats">
          <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12z" />
        </Source>
        <Source label="Notes">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
        </Source>
      </span>
      <span className="pt-5 text-[15px] font-semibold text-ink">Everything that needs you lands here</span>
      <span className="max-w-60 pt-1.5 text-sm text-ink-soft">
        Mail, chats and notes, in one list. Cockpit reads each one and suggests where it goes.
      </span>
      <button type="button" onClick={(event) => openCapture(event.currentTarget)} className={CAPTURE_BUTTON}>
        Capture a note
        <kbd className="rounded bg-white/20 px-1.5 text-xs font-normal">C</kbd>
      </button>
      {connectButton}
    </span>
  );
}

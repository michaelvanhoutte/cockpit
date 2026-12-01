import { useEffect, useRef, useSyncExternalStore } from 'react';
import * as Dialog from '@radix-ui/react-dialog';

/**
 * The warning *Write…* gives on an Item that already follows an email ("Mail
 * follow-up: Write… isn't offered on an Item that already follows an email",
 * issue 2072), since a new email takes that one's place: **Reply instead**,
 * **Write a new email** or Cancel (focused). One question at a time, held here so
 * the click (`emailFromItem`) can wait on the answer.
 */
export type ReplaceAnswer = 'new' | 'reply' | null;

interface Asking {
  id: number;
  label: string;
  withWhom: string | null;
  answer: (choice: ReplaceAnswer) => void;
}

let asking: Asking | null = null;
let asked = 0;
const listeners = new Set<() => void>();

function changed(next: Asking | null): void {
  asking = next;
  for (const listen of listeners) listen();
}

export function askToReplace(label: string, withWhom: string | null): Promise<ReplaceAnswer> {
  asking?.answer(null);
  return new Promise((resolve) => {
    asked += 1;
    const question: Asking = {
      id: asked,
      label,
      withWhom,
      answer: (choice) => {
        if (asking === question) changed(null);
        resolve(choice);
      },
    };
    changed(question);
  });
}

export function ReplaceAsk() {
  const question = useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    () => asking,
  );
  const cancel = useRef<HTMLButtonElement>(null);
  // A box taken away cannot be answered: its click would wait forever.
  useEffect(() => () => asking?.answer(null), []);
  if (!question) return null;
  return (
    <Dialog.Root key={question.id} open onOpenChange={(open) => !open && question.answer(null)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-floating bg-scrim/30" />
        <Dialog.Content
          aria-describedby={undefined}
          // Cancel is focused, but a tick later: the menu this was chosen from hands focus back to its button as it closes, which would take it.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            setTimeout(() => cancel.current?.focus(), 0);
          }}
          className="fixed z-floating left-1/2 top-[calc(1rem_+_var(--edge-top))] w-[min(35rem,calc(100vw-2rem))] -translate-x-1/2 rounded-lg border border-shade/10 bg-surface p-5 shadow-lg md:top-1/2 md:-translate-y-1/2"
        >
          <p className="truncate pb-3 text-sm text-ink-soft">{question.label}</p>
          <Dialog.Title className="text-base font-semibold">Write a new email?</Dialog.Title>
          <p className="mt-2 text-sm text-ink">
            This item already follows {question.withWhom ? `your email with ${question.withWhom}` : 'an email'}. A new email takes its place, and the
            item stops following that one.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2 pt-5">
            <button
              ref={cancel}
              type="button"
              onClick={() => question.answer(null)}
              className="mr-auto shrink-0 rounded-md px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => question.answer('reply')}
              className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
            >
              Reply instead
            </button>
            <button
              type="button"
              onClick={() => question.answer('new')}
              className="milled shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
            >
              Write a new email
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

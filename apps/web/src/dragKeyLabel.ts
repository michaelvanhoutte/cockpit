import { useSyncExternalStore } from 'react';

/**
 * The label at the pointer while a held key changes what letting go does ("Show what a held Shift or Ctrl does as a
 * row is dragged", issue 2030). Held here, outside React, because the places that take a drop (a Panel's list, a board's
 * column, a row) are many and the label is one.
 *
 * **Each place that takes a drag says what letting go does on every `dragover`**, which a browser repeats while the
 * pointer is still, so a key pressed or released over it is read without the pointer moving. A drag over a place that
 * says nothing shows nothing: the shell's `DragKeyLabel` clears it as each `dragover` begins, and where the drag ends.
 */
export interface DragKeyLabelShown {
  text: string;
  x: number;
  y: number;
}

let shown: DragKeyLabelShown | null = null;
const listeners = new Set<() => void>();
let waiting = false;

/**
 * Read once the event that changed it has been through every handler, so a label cleared as a `dragover` begins and
 * said again by the place it is over is one draw, not two.
 */
function tell() {
  if (waiting) return;
  waiting = true;
  setTimeout(() => {
    waiting = false;
    for (const listener of listeners) listener();
  }, 0);
}

/** Says what letting go does here; null where no key changes it. */
export function sayWhatLettingGoDoes(text: string | null, at: { clientX: number; clientY: number }): void {
  const place = (n: number) => (Number.isFinite(n) ? n : 0);
  shown = text === null ? null : { text, x: place(at.clientX), y: place(at.clientY) };
  tell();
}

/** Takes the label away. */
export function forgetWhatLettingGoDoes(): void {
  if (shown === null) return;
  shown = null;
  tell();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useDragKeyLabel(): DragKeyLabelShown | null {
  return useSyncExternalStore(
    subscribe,
    () => shown,
    () => null,
  );
}

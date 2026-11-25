import { useSyncExternalStore } from 'react';

/**
 * "Putting Offsite inside Categorie: Natuur clears its stage Beslist." ("One flow
 * per Item: children on a board look as if they follow its stages", issue
 * 1993): asked before a change that would clear Items' stages, where the change
 * has no question of its own to carry the line. Held here, outside React, so the
 * one question is open whichever screen made the change; the dialog itself is a
 * chunk of its own (`components/StageLossQuestion.tsx`). **Continue** answers
 * true, **Cancel** false, and nothing is sent on false.
 */
let open: { sentence: string; answer: (continued: boolean) => void } | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** Asks, answering whether to go on. A question already open is answered *Cancel*, so one change at a time is asked about. */
export function askAboutStages(sentence: string): Promise<boolean> {
  open?.answer(false);
  return new Promise((resolve) => {
    open = { sentence, answer: resolve };
    tell();
  });
}

/** The person's answer to the question open now. */
export function answerAboutStages(continued: boolean): void {
  const was = open;
  if (!was) return;
  open = null;
  tell();
  was.answer(continued);
}

/** The sentence of the question open now, if any. */
export function useStageQuestion(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open?.sentence ?? null,
    () => open?.sentence ?? null,
  );
}

/** Runs `go` at once where nothing is lost, else once *Continue* is pressed; nothing at all on *Cancel*. */
export function afterAsking(sentence: string | null, go: () => void): void {
  if (sentence === null) return go();
  void askAboutStages(sentence).then((continued) => {
    if (continued) go();
  });
}

/** For tests: forgets any question. */
export function forgetStageQuestion(): void {
  open = null;
  tell();
}

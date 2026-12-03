import { useRef } from 'react';
import { uuidv7, type CapturedFile, type Priority } from '@cockpit/shared';
import { CommandRefused } from './api/client';
import { useDockedItem } from './itemForm';
import { useCommand } from './api/queries';
import { deviceTimeZone } from './deviceTimeZone';
import type { FollowedEmail } from './captureOutbox';

/**
 * Capturing a note - the one piece of choreography behind every front door in
 * the app.
 *
 * **Here rather than in the form that runs it**, because that form is drawn in
 * two places - the Capture page (pages/CapturePage.tsx) and the window over the
 * screen you are on (components/CaptureWindow.tsx). What they send has to be
 * the same answer.
 *
 * **Sent at once, and refused offline.** The Capture form keeps a note in the
 * outbox instead (`captureOutboxSender.tsx`) and comes here only where that
 * cannot be written.
 *
 * **It names no Type**: a capture carries none, and the server refuses one
 * ("Capture without a Type, at every front door", issue 1067).
 */

/** What is being captured, once the surface has read it off the screen. */
export interface WhatToCapture {
  /** The note, already trimmed; empty only where `files` names the files that follow (issue 2148). */
  message: string;
  /** The files that follow the note, uploaded under these ids once it has landed. */
  files?: CapturedFile[];
  /** The workspace it is captured against - where it belongs, or came from. */
  workspaceId: string;
  /**
   * Whether that workspace is where this *belongs* or only where it was
   * captured from ("Capture something before you know which workspace it
   * belongs to", issue 165).
   */
  decided: boolean;
  /** Set by the Capture form's strip ("Set a priority and a due date while capturing", issue 611); left out by every other surface, which captures with neither. */
  priority?: Priority;
  /** A calendar day, `YYYY-MM-DD`, with the same provenance as `priority`. */
  dueDate?: string;
  /** The Panels *File on* chose, filed on as the Item is made (issue 1101). */
  panelIds?: readonly string[];
  /** The Item it goes inside, and the category and column status a heading's + gave it (issue 2088). */
  parentId?: string;
  category?: string;
  started?: boolean;
  stageId?: string;
  /** The email the note follows, picked in Capture's *Follow an email…* (issue 2075). */
  follows?: FollowedEmail;
  /** A title the note is given and keeps, for Capture's *Write…* on an empty note, which the sent email's subject then replaces (issue 2075). */
  title?: string;
}

/** What the surface is told, as the capture goes. */
export interface CaptureAnswers {
  /**
   * The moment the capture is asked for, which is when the box empties.
   *
   * Called *before* the answer rather than after it: capture must not wait on
   * the network (architecture, "Performance budgets"), so the box is cleared
   * on the way out and put back by `refused` if it has to be.
   */
  asking?: () => void;
  /** It landed, with the id it was given. */
  captured?: (itemId: string) => void;
  /** It did not, and this is what to say. */
  refused: (why: string) => void;
}

/**
 * How long ago something happened, in the one or two characters a list of what
 * you have just captured has room for: seconds read as *now*, and everything
 * else is the largest whole unit it has passed.
 *
 * Takes the elapsed milliseconds rather than a time and a clock, which is what
 * keeps it a calculation: nothing here reads `Date.now()`.
 */
export function howLongAgo(millis: number): string {
  const seconds = Math.max(0, Math.floor(millis / 1000));
  if (seconds < 60) return 'now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

const wentWrong = (error: unknown) =>
  error instanceof CommandRefused ? error.message : 'That did not reach the server. Try again.';

/**
 * `ask` captures; `busy` is true while the request is out, so a button can say
 * so.
 */
export function useCapture(): {
  ask: (what: WhatToCapture, answers: CaptureAnswers) => void;
  busy: boolean;
} {
  const command = useCommand();
  const dock = useDockedItem();
  // Read when the answer arrives, not when it was asked for: a dock closed in
  // between is not one to move.
  const dockNow = useRef(dock);
  dockNow.current = dock;

  const ask = (what: WhatToCapture, answers: CaptureAnswers) => {
    answers.asking?.();
    const itemId = uuidv7();
    const timeZone = deviceTimeZone();
    command.mutate(
      {
        name: 'capture_item',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: what.workspaceId,
          itemId,
          message: what.message,
          ...(what.files && what.files.length > 0 ? { files: what.files } : {}),
          // Sent only when it is false, so every front door that captures
          // into a named workspace reads exactly as it did before this
          // landed.
          ...(what.decided ? {} : { workspaceDecided: false }),
          // Likewise only where one was chosen, so a capture that chose
          // neither carries neither.
          ...(what.priority ? { priority: what.priority } : {}),
          ...(what.dueDate ? { dueDate: what.dueDate } : {}),
          ...(what.panelIds && what.panelIds.length > 0 ? { panelIds: [...what.panelIds] } : {}),
          ...(what.parentId ? { parentId: what.parentId } : {}),
          ...(what.category ? { category: what.category } : {}),
          ...(what.started ? { started: true } : {}),
          ...(what.stageId ? { stageId: what.stageId } : {}),
          ...(what.follows ? { follows: what.follows } : {}),
          ...(what.title ? { title: what.title, titleKept: true } : {}),
          // The calendar a due date the note states is read on (issue 1077).
          ...(timeZone ? { timeZone } : {}),
        },
      },
      {
        onSuccess: () => {
          // With a form docked open, it moves to what was just captured ("Let
          // the item's form dock to the side of the screen instead of opening
          // as a dialog", issue 481), leaving the keyboard in the capture box.
          if (dockNow.current.openId !== null) dockNow.current.show(itemId, { keepFocus: true });
          answers.captured?.(itemId);
        },
        /**
         * **The note goes back in the box**, which is the other half of
         * emptying it before the answer comes. A workspace deleted in another
         * tab is enough to produce one, and the note used to go with it in
         * silence.
         */
        onError: (error) => answers.refused(wentWrong(error)),
      },
    );
  };

  return { ask, busy: command.isPending };
}

/**
 * Who decides the Dashboard's scroll when going to a result hides the column
 * ("Going to a Find result or a Panel always ends with it on screen", issue
 * 2390): going hides the column, which widens the Dashboard, and the row-holding
 * rule (`useHoldingARow.ts`) would put the row you were on back and cancel the
 * scroll going asks for.
 *
 * **Going says it is going, and where the scroll is to end** (`aim`: scrolls
 * there at once, and says whether it moved anything). The hold takes that for
 * the one width change the hiding makes, and keeps aiming for as long as the
 * Panels are dealing their rows, so the end is right for the layout that is
 * left. Every other width change is held as before.
 *
 * **It lapses**, the width never changing (the column already narrow, the
 * Dashboard another one) being no reason for a later width change to go
 * unheld.
 */
export type Aim = () => boolean;

/** How long going waits for the width to change, in milliseconds. */
const GOING_MS = 800;

let going: { at: number; aim: Aim | null } | null = null;

/** Going to a result has begun; `aim` is its scroll where it is already known. */
export function startGoing(aim: Aim | null = null): void {
  going = { at: Date.now(), aim };
}

/** Where the scroll going asked for ends, said once the board has drawn the row or Panel; ignored where nothing is going. */
export function aimGoing(aim: Aim): void {
  if (going && Date.now() - going.at <= GOING_MS) going.aim = aim;
}

/** Takes going off, as the width change it was for arrives; its aim, or null where none was said. Undefined where nothing is going. */
export function takeGoing(): { aim: Aim | null } | undefined {
  const now = going;
  going = null;
  return now && Date.now() - now.at <= GOING_MS ? { aim: now.aim } : undefined;
}

/**
 * Which stories the choice is shown where more wait than it can take ("Reading digest: it reads only newsletters: add sites by pasting
 * their address…", issue 2452, decision 8). Pure.
 *
 * **The sources take turns**: the newest story of each, then the next of each, and so on until the room is full, so a place that posts
 * a hundred a day cannot push a newsletter's one out. The stories left over are the choice's to pass over, as on issue 2441. Where
 * everything fits, everything is shown and the order is the one given.
 */

/** Stories newest first, as the store reads them; each names its source. */
export function takeTurns<T extends { sourceId: string }>(newestFirst: readonly T[], room: number): T[] {
  if (newestFirst.length <= room) return [...newestFirst];
  const bySource = new Map<string, T[]>();
  for (const story of newestFirst) {
    const held = bySource.get(story.sourceId);
    if (held) held.push(story);
    else bySource.set(story.sourceId, [story]);
  }
  // The sources in the order of their newest story, so the round starts with whoever posted last.
  const queues = [...bySource.values()];
  const taken = new Set<T>();
  for (let round = 0; taken.size < room; round += 1) {
    let any = false;
    for (const queue of queues) {
      const story = queue[round];
      if (story === undefined) continue;
      any = true;
      taken.add(story);
      if (taken.size === room) break;
    }
    if (!any) break;
  }
  // Shown as they were read: newest first.
  return newestFirst.filter((story) => taken.has(story));
}

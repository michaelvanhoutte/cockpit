import type { Workspace } from '@cockpit/shared';
import type { Account } from '../accounts/index.js';
import type { FoundPage } from '../domain/item-search.js';
import { readFind, refusePanel } from './find-items.js';

/**
 * One search of the account's Items, read against its Workspaces as they are
 * now: what a connected app's `find_items` and the assistant's share. How often
 * each may ask, and how the page is told back, is the caller's.
 */
export async function searchItems(
  account: Account,
  args: unknown,
  now: Date,
): Promise<{ refusal: string } | { found: FoundPage; workspaces: Workspace[] }> {
  const workspaces = await account.workspaces();
  const read = readFind(args, workspaces, now);
  if (!read.ok) return { refusal: read.refusal };
  const found = await account.findItems(read.search);
  if ('noSuchPanel' in found) return { refusal: refusePanel(read.search, found, workspaces) };
  return { found, workspaces };
}

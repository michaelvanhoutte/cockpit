import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/**
 * Opens one submenu of the open row menu (Place ▸, Children ▸, Email ▸, Status ▸) the way a keyboard does, and says what
 * it holds, each entry's text in order. The row menu must already be open.
 */
export async function openSubmenu(user: UserEvent, group: string | RegExp): Promise<HTMLElement[]> {
  const before = new Set(screen.getAllByRole('menuitem'));
  const trigger = await screen.findByRole('menuitem', { name: typeof group === 'string' ? new RegExp(`^${group}`) : group });
  trigger.focus();
  await user.keyboard('{ArrowRight}');
  await waitFor(() => {
    if (screen.getAllByRole('menuitem').every((entry) => before.has(entry))) throw new Error(`${String(group)} has not opened`);
  });
  return screen.getAllByRole('menuitem').filter((entry) => !before.has(entry));
}

/** The text of each entry a submenu holds, in order. */
export async function submenuEntries(user: UserEvent, group: string | RegExp): Promise<string[]> {
  return (await openSubmenu(user, group)).map((entry) => entry.textContent ?? '');
}

/** Opens a submenu of the open row menu and chooses one of its entries. */
export async function chooseFromSubmenu(user: UserEvent, group: string | RegExp, entry: string): Promise<void> {
  const held = await openSubmenu(user, group);
  const wanted = held.find((one) => one.textContent === entry);
  if (!wanted) throw new Error(`${String(group)} holds ${held.map((one) => one.textContent).join(', ')}, not ${entry}`);
  await user.click(wanted);
}

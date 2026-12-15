import { expect } from 'vitest';
import type { App } from './app.js';
import type { AccountStorage } from './account-storage.js';

/**
 * A new account's first opening runs every account change there has ever been,
 * which would cost every test more with each one added. So the real code opens an
 * account once per test file and every later first opening starts from a copy of
 * it, which holds the record that each change has run.
 *
 * **Never written by hand**, so it cannot fall behind the changes.
 */

/**
 * Test files whose subject is the opening itself, or that count or time what it
 * does, so every account in them is opened by running the changes. Named here
 * rather than in each file, so the files stay the same on both routes.
 */
export const OPENS_EMPTY_ACCOUNTS: readonly string[] = [
  'tests/integration/accounts/aged-store.test.ts',
  'tests/integration/accounts/backup.test.ts',
  'tests/integration/accounts/getting-started.test.ts',
  'tests/integration/accounts/restore.test.ts',
];

let copiesHandedOut = 0;

/** How many first openings in this test file started from a copy. */
export const readyMadeAccountsUsed = (): number => copiesHandedOut;

export class ReadyMadeAccounts {
  readonly #copies = new Map<string, Uint8Array>();
  readonly #app: App;
  /** Opens an account of this name from nothing, with the real code, and answers its store. */
  readonly #openFromNothing: (name: string) => AccountStorage | null;
  readonly #opening: RegExp;

  constructor(app: App, openFromNothing: (name: string) => AccountStorage | null) {
    this.#app = app;
    this.#openFromNothing = openFromNothing;
    this.#opening = new RegExp(`^\\s*CREATE TABLE IF NOT EXISTS ${app.changeLedger}\\b`);
  }

  /** Fills an empty store where `sql` is how an account's first opening starts; leaves it empty for any other statement. */
  fill(name: string, sql: string, storage: AccountStorage): void {
    if (!this.#opening.test(sql) || this.#app.neverReadyMade.has(name) || opensEmptyAccounts()) return;
    const copy = this.#copies.get(name) ?? this.#make(name);
    if (!copy) return;
    storage.become(copy);
    copiesHandedOut += 1;
  }

  #make(name: string): Uint8Array | null {
    // An account that will not open is left to fail where the test opens it.
    const copy = this.#openFromNothing(name)?.copy() ?? null;
    if (copy) this.#copies.set(name, copy);
    return copy;
  }
}

function opensEmptyAccounts(): boolean {
  const file = expect.getState().testPath?.replaceAll('\\', '/') ?? '';
  return OPENS_EMPTY_ACCOUNTS.some((one) => file.endsWith(`/apps/api/${one}`));
}

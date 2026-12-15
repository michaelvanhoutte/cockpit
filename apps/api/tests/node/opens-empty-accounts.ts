/**
 * Test files whose subject is the opening itself, or that count or time what it
 * does, so every account in them is opened by running the changes rather than
 * from a ready-made copy (`ready-made-account.ts`). Named here rather than in
 * each file, so the files stay the same on both routes.
 */
export const OPENS_EMPTY_ACCOUNTS: readonly string[] = [
  'tests/integration/accounts/aged-store.test.ts',
  'tests/integration/accounts/backup.test.ts',
  'tests/integration/accounts/getting-started.test.ts',
  'tests/integration/accounts/restore.test.ts',
];

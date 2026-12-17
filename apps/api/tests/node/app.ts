import type { ExecutionContext, MessageBatch } from '@cloudflare/workers-types';
import type { Env } from '../../src/env.js';

/** The Worker's own entry, as the tests drive it, with what the ready-made account needs to know of the app. */
export interface App {
  readonly worker: {
    fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response;
    queue(batch: MessageBatch<unknown>, env: Env, ctx: ExecutionContext): Promise<void> | void;
  };
  readonly AccountStore: new (ctx: never, env: never) => object;
  readonly ReplyRunner: new (ctx: never, env: never) => object;
  /** The table recording which account changes have run, whose making is how an account's first opening starts. */
  readonly changeLedger: string;
  /** Accounts whose first opening also writes outside their own store, so a copy of one would be missing that. */
  readonly neverReadyMade: ReadonlySet<string>;
}

let loading: Promise<App> | null = null;

/** The app, loaded once per test file. Nothing is loaded for a file that asks for nothing of it, which is most unit tests. */
export function loadApp(): Promise<App> {
  loading ??= load();
  return loading;
}

async function load(): Promise<App> {
  const [entry, { CHANGE_LEDGER }, { GUEST_ACCOUNT_NAME }, { PROBE_NAME }] = await Promise.all([
    import('../../src/worker.js'),
    import('../../src/accounts/backup.js'),
    import('../../src/accounts/new-user.js'),
    import('../../src/accounts/probe.js'),
  ]);
  return {
    worker: entry.default as unknown as App['worker'],
    AccountStore: entry.AccountStore as unknown as App['AccountStore'],
    ReplyRunner: entry.ReplyRunner as unknown as App['ReplyRunner'],
    changeLedger: CHANGE_LEDGER,
    neverReadyMade: new Set([GUEST_ACCOUNT_NAME, PROBE_NAME]),
  };
}

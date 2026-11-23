import type { Env } from '../env.js';
import { openAccount, type Account } from '../accounts/index.js';
import { GUEST_ACCOUNT_NAME } from '../accounts/new-user.js';

/**
 * What a refused guest call is recorded as, where a row says why ("Guest demo:
 * the guest never calls the model…", issue 1971). It reaches What Cockpit
 * changed and the logs, and nothing the guest sees on the capture itself.
 */
export const GUEST_CALLS_SPENT = "the guest account's model calls for today are spent";

/** The same, where the count could not be read, so an outage is not recorded as a spent day. */
export const GUEST_COUNT_UNREADABLE = "the guest account's call count could not be read";

/** What asking for one paid call answers: go ahead, or why not. */
export type Admission =
  | {
      admitted: true;
      /**
       * Makes the call, and gives it back to the day's count if it throws, so a
       * call that failed and is delivered again spends the day once, not twice.
       */
      run: <T>(call: () => Promise<T>) => Promise<T>;
    }
  | { admitted: false; why: string };

/** An admission that counts nothing: a signed-in account's, and a call that costs nothing. */
export const NOT_COUNTED: Admission = { admitted: true, run: (call) => call() };

/**
 * Asks to make one call to the model now: always yes for a signed-in account,
 * and for the guest only while its UTC day's 300 calls across every guest are
 * not spent. **Asked once per call, before it is made**, so the gateway's own
 * retries of that call are never counted again.
 *
 * Refuses when the guest's store cannot be reached, so an outage never spends
 * a call nobody counted.
 */
export async function admitCall(
  env: Env,
  accountName: string,
  account?: Pick<Account, 'guestModelCallArrived' | 'guestModelCallFailed'>,
): Promise<Admission> {
  if (accountName !== GUEST_ACCOUNT_NAME) return NOT_COUNTED;
  let store: Pick<Account, 'guestModelCallArrived' | 'guestModelCallFailed'>;
  try {
    store = account ?? (await openAccount(env, accountName));
    if ((await store.guestModelCallArrived(new Date().toISOString())) !== 'admitted') return { admitted: false, why: GUEST_CALLS_SPENT };
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `a guest model call was not admitted, its store could not be asked: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
    return { admitted: false, why: GUEST_COUNT_UNREADABLE };
  }
  return {
    admitted: true,
    run: async (call) => {
      try {
        return await call();
      } catch (error) {
        // A refund that cannot be made costs the day one call, never the failure being reported.
        await store.guestModelCallFailed(new Date().toISOString()).catch(() => {});
        throw error;
      }
    },
  };
}

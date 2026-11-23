import type { Env } from '../env.js';
import { openAccount, type Account } from '../accounts/index.js';
import { GUEST_ACCOUNT_NAME } from '../accounts/new-user.js';

/**
 * What a refused guest call is recorded as, where a row says why ("Guest demo:
 * the guest never calls the model…", issue 1971). It names the day's spent
 * calls to whoever reads What Cockpit changed, and never to the guest.
 */
export const GUEST_CALLS_SPENT = "the guest account's model calls for today are spent";

/**
 * Whether this account may make one call to the model now: always, for a
 * signed-in account, and for the guest only while its UTC day's 300 calls
 * across every guest are not spent. **Asked once per call, before it is made**,
 * so the gateway's own retries of that call are never counted again.
 *
 * Refuses when the guest's store cannot be reached, so an outage never spends
 * a call nobody counted.
 */
export async function mayCallTheModel(env: Env, accountName: string, account?: Pick<Account, 'guestModelCallArrived'>): Promise<boolean> {
  if (accountName !== GUEST_ACCOUNT_NAME) return true;
  try {
    const store = account ?? (await openAccount(env, accountName));
    return (await store.guestModelCallArrived(new Date().toISOString())) === 'admitted';
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: `a guest model call was not admitted, its store could not be asked: ${error instanceof Error ? error.message : String(error)}`,
      }),
    );
    return false;
  }
}

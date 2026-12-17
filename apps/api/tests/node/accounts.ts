import { createHash, randomBytes } from 'node:crypto';
import type { DurableObjectId, DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types';
import { AccountStorage } from './account-storage.js';
import { loadApp, type App } from './app.js';
import { crossing, thrownAcross } from './crossing.js';
import { keepRunning } from './execution-context.js';
import { ReadyMadeAccounts } from './ready-made-account.js';
import { afterMs, nextTurn } from './real-time.js';
import { onlyOptions, unsupported } from './unsupported.js';

/** An object's id, which Cloudflare derives from the name it is asked for by. */
class AccountId implements DurableObjectId {
  readonly name?: string;
  readonly #id: string;

  constructor(id: string, name?: string) {
    this.#id = id;
    if (name !== undefined) this.name = name;
  }

  static of(name: string): AccountId {
    return new AccountId(createHash('sha256').update(name).digest('hex'), name);
  }

  toString(): string {
    return this.#id;
  }

  equals(other: DurableObjectId): boolean {
    return other.toString() === this.#id;
  }
}

/** The class an object is made from: the account's store, or its reply runner. */
type ObjectKind = App['AccountStore'];

type Instance = Record<string, unknown> & { alarm?: (info: unknown) => Promise<void> | void };

/** How often a failing alarm is tried again, waiting twice as long each time from two seconds. */
const ALARM_RETRIES = 6;

/** One account: its storage, which lasts as long as the test file, and the object over it, which can be let go and made again. */
class AccountObject {
  readonly storage: AccountStorage;
  readonly state: DurableObjectState;
  readonly id: AccountId;
  readonly #make: () => Instance;
  #instance: Instance | null = null;

  constructor(id: AccountId, kind: ObjectKind, env: object, beforeFirst: (sql: string, storage: AccountStorage) => void) {
    this.id = id;
    this.storage = new AccountStorage({ beforeFirst, whenDue: () => keepRunning(this.#goOff()) });
    const state = {
      id,
      storage: this.storage.asCloudflare(),
      waitUntil: keepRunning,
      props: {},
      blockConcurrencyWhile: unsupported('DurableObjectState.blockConcurrencyWhile'),
      acceptWebSocket: unsupported('DurableObjectState.acceptWebSocket'),
      abort: unsupported('DurableObjectState.abort'),
    };
    this.state = state as unknown as DurableObjectState;
    this.#make = () => new kind(this.state as never, env as never) as Instance;
  }

  get instance(): Instance {
    this.#instance ??= this.#make();
    return this.#instance;
  }

  /** Drops the object and keeps its storage, so the next call finds one that remembers nothing. */
  letGo(): void {
    this.#instance = null;
    this.storage.reopen();
  }

  /**
   * One call on the object. It starts in a turn of its own, which is what keeps
   * a second call out while the first waits on its own storage: those waits all
   * end within the turn. A wait on anything else lets the next call in, on both
   * routes.
   */
  async event<T>(work: (instance: Instance) => T | Promise<T>): Promise<T> {
    await nextTurn();
    try {
      return await work(this.instance);
    } finally {
      this.#settle();
    }
  }

  #settle(): void {
    try {
      this.storage.settle();
    } catch (error) {
      this.letGo();
      throw thrownAcross(error);
    }
  }

  async #goOff(retryCount = 0, scheduledTime = this.storage.takeAlarm()): Promise<void> {
    if (scheduledTime === null) return;
    try {
      await this.event((instance) => instance.alarm?.({ scheduledTime, retryCount, isRetry: retryCount > 0 }));
    } catch (error) {
      console.error('an alarm failed:', error);
      if (retryCount >= ALARM_RETRIES) return;
      afterMs(1000 * 2 ** (retryCount + 1), () => {
        // One set since stands in this one's place.
        void this.storage.getAlarm().then((at) => {
          if (at === null) keepRunning(this.#goOff(retryCount + 1, scheduledTime));
        });
      });
    }
  }

  /** Runs the alarm now where one is set, whenever it was set for. */
  async runAlarm(): Promise<boolean> {
    return this.event(async (instance) => {
      if (this.storage.takeAlarm() === null) return false;
      await instance.alarm?.(undefined);
      return true;
    });
  }
}

/** Every object of one kind a test file has touched, and the binding they are reached through. */
export class Accounts {
  readonly #objects = new Map<string, AccountObject>();
  readonly #stubs = new WeakMap<object, AccountId>();
  readonly #env: object;
  readonly #of: 'AccountStore' | 'ReplyRunner';
  #readyMade: ReadyMadeAccounts | null = null;

  constructor(env: object, of: 'AccountStore' | 'ReplyRunner' = 'AccountStore') {
    this.#env = env;
    this.#of = of;
  }

  async object(id: AccountId): Promise<AccountObject> {
    const app = await loadApp();
    this.#readyMade ??= new ReadyMadeAccounts(app, (name) => openFromNothing(app, this.#env, name));
    const known = this.#objects.get(String(id));
    if (known) return known;
    const object = new AccountObject(id, app[this.#of], this.#env, (sql, storage) => {
      if (id.name !== undefined && this.#of === 'AccountStore') this.#readyMade?.fill(id.name, sql, storage);
    });
    this.#objects.set(String(id), object);
    return object;
  }

  holds(stub: object): boolean {
    return this.#stubs.has(stub);
  }

  behind(stub: object): Promise<AccountObject> {
    const id = this.#stubs.get(stub);
    if (!id) throw new TypeError("parameter 1 is not of type 'DurableObjectStub'.");
    return this.object(id);
  }

  letAllGo(): void {
    for (const object of this.#objects.values()) object.letGo();
  }

  readonly namespace = {
    idFromName: (name: string) => AccountId.of(name),
    idFromString: (id: string) => new AccountId(id),
    newUniqueId: () => new AccountId(randomBytes(32).toString('hex')),
    get: (id: AccountId, options?: object) => {
      onlyOptions('DurableObjectNamespace.get', options, []);
      return this.#stub(id);
    },
    getByName: (name: string, options?: object) => {
      onlyOptions('DurableObjectNamespace.getByName', options, []);
      return this.#stub(AccountId.of(name));
    },
    jurisdiction: unsupported('DurableObjectNamespace.jurisdiction'),
  } as unknown as DurableObjectNamespace;

  /** What the app holds of an account: every name on it is a call to the object's own method of that name. */
  #stub(id: AccountId): object {
    const calls = new Map<string, (...values: unknown[]) => Promise<unknown>>();
    const call = (method: string) => {
      const known = calls.get(method);
      if (known) return known;
      const made = (...values: unknown[]) => {
        // Copied before anything else runs, so a change the caller makes next is not sent.
        const sent = values.map(crossing);
        return this.object(id).then((object) => callAcross(object, method, sent));
      };
      calls.set(method, made);
      return made;
    };
    const stub = new Proxy({ id, name: id.name } as Record<string, unknown>, {
      get: (held, name) => {
        // `then` would make a stub look like something to wait for.
        if (typeof name === 'symbol' || name === 'then') return undefined;
        if (name === 'fetch') return unsupported('DurableObjectStub.fetch');
        return name in held ? held[name] : call(name);
      },
    });
    this.#stubs.set(stub, id);
    return stub;
  }
}

async function callAcross(object: AccountObject, method: string, values: unknown[]): Promise<unknown> {
  const from = { durableObjectId: String(object.id) };
  return object.event(async (instance) => {
    try {
      return crossing(await methodOf(instance, method).apply(instance, values));
    } catch (error) {
      throw thrownAcross(error, from);
    }
  });
}

/** A method the object's class declares; what only the instance holds is out of reach, as it is on Cloudflare. */
function methodOf(instance: Instance, name: string): (...values: unknown[]) => unknown {
  const declared: unknown = name in Object.getPrototypeOf(instance) ? instance[name] : undefined;
  if (Object.hasOwn(instance, name)) throw new TypeError(`The RPC receiver's prototype does not implement ${JSON.stringify(name)}, but the receiver instance does.`);
  if (typeof declared !== 'function') throw new TypeError(`The RPC receiver does not implement ${JSON.stringify(name)}.`);
  return declared as (...values: unknown[]) => unknown;
}

/**
 * A new account's store as the real code leaves it, opened apart from any test's.
 * Null where it would not open.
 */
export function openFromNothing(app: App, env: object, name: string): AccountStorage | null {
  const object = new AccountObject(AccountId.of(name), app.AccountStore, env, () => {});
  const { workspaces } = object.instance;
  if (typeof workspaces !== 'function') throw new Error('the account store has no `workspaces` to open an account by');
  const opened = workspaces.call(object.instance, name) as { status: string };
  return opened.status === 'ok' ? object.storage : null;
}

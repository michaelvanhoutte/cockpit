import type { KVNamespace } from '@cloudflare/workers-types';
import { pageOf } from './files.js';
import { nextTurn, realNow } from './real-time.js';
import { onlyOptions, unsupported } from './unsupported.js';

interface Entry {
  readonly value: string;
  readonly metadata: unknown;
  /** In seconds since 1970, as the key store counts. */
  readonly expiration: number | undefined;
}

const LONGEST_KEY_BYTES = 512;
const SHORTEST_LIFE_S = 60;
const MOST_LISTED = 1000;

const refused = (status: number, why: string, verb = 'PUT') => new Error(`KV ${verb} failed: ${status} ${why}`);
const nowInSeconds = () => Math.floor(realNow() / 1000);

function checkKey(key: string): void {
  if (key === '') throw new TypeError('Key name cannot be empty.');
  if (key === '.' || key === '..') throw new TypeError(`"${key}" is not allowed as a key name.`);
  const length = Buffer.byteLength(key);
  if (length > LONGEST_KEY_BYTES) throw refused(414, `UTF-8 encoded length of ${length} exceeds key length limit of ${LONGEST_KEY_BYTES}.`);
}

interface PutOptions {
  readonly expiration?: number;
  readonly expirationTtl?: number;
  readonly metadata?: unknown;
}

/** When an entry goes, refused where it is sooner than the key store can do. */
function expirationOf({ expiration, expirationTtl }: PutOptions): number | undefined {
  if (expirationTtl !== undefined) {
    const life = Math.trunc(expirationTtl);
    if (!(life > 0)) throw refused(400, `Invalid expiration_ttl of ${life}. Please specify integer greater than 0.`);
    if (life < SHORTEST_LIFE_S) throw refused(400, `Invalid expiration_ttl of ${life}. Expiration TTL must be at least ${SHORTEST_LIFE_S}.`);
    return nowInSeconds() + life;
  }
  if (expiration === undefined) return undefined;
  const at = Math.trunc(expiration);
  if (!(at > nowInSeconds())) throw refused(400, `Invalid expiration of ${at}. Please specify integer greater than the current number of seconds since the UNIX epoch.`);
  if (at < nowInSeconds() + SHORTEST_LIFE_S) throw refused(400, `Invalid expiration of ${at}. Expiration times must be at least ${SHORTEST_LIFE_S} seconds in the future.`);
  return at;
}

/** The key store: short texts by key, each gone by itself when its time is up. */
export function keyStore(): KVNamespace {
  const entries = new Map<string, Entry>();

  const live = (key: string): Entry | undefined => {
    const entry = entries.get(key);
    if (entry?.expiration === undefined || entry.expiration > nowInSeconds()) return entry;
    entries.delete(key);
    return undefined;
  };

  const read = async (key: string, how?: string | { type?: string }) => {
    if (typeof key !== 'string') unsupported('KVNamespace.get of several keys')();
    if (typeof how === 'object') onlyOptions('KVNamespace.get', how, ['type']);
    checkKey(key);
    const type = (typeof how === 'string' ? how : how?.type) ?? 'text';
    if (type !== 'text' && type !== 'json') unsupported(`KVNamespace.get as ${type}`)();
    await nextTurn();
    const entry = live(key);
    const value: unknown = entry === undefined ? null : type === 'json' ? JSON.parse(entry.value) : entry.value;
    return { value, metadata: entry?.metadata ?? null, cacheStatus: null };
  };

  const store = {
    get: async (key: string, how?: string | { type?: string }) => (await read(key, how)).value,
    getWithMetadata: read,
    put: async (key: string, value: unknown, options: PutOptions = {}) => {
      onlyOptions('KVNamespace.put', options, ['expiration', 'expirationTtl', 'metadata']);
      checkKey(key);
      if (value instanceof ArrayBuffer || ArrayBuffer.isView(value) || value instanceof ReadableStream) unsupported('KVNamespace.put of anything but text')();
      if (typeof value === 'object') throw new TypeError('KV put() accepts only strings, ArrayBuffers, ArrayBufferViews, and ReadableStreams as values.');
      const metadata: unknown = options.metadata === undefined ? null : JSON.parse(JSON.stringify(options.metadata));
      await nextTurn();
      entries.set(key, { value: String(value), metadata, expiration: expirationOf(options) });
    },
    delete: async (key: string) => {
      checkKey(key);
      await nextTurn();
      entries.delete(key);
    },
    list: async (options: { prefix?: string | null; limit?: number; cursor?: string | null } = {}) => {
      onlyOptions('KVNamespace.list', options, ['prefix', 'limit', 'cursor']);
      const limit = options.limit ?? MOST_LISTED;
      if (limit > MOST_LISTED) throw refused(400, `Invalid key_count_limit of ${limit}. Please specify an integer less than ${MOST_LISTED}.`, 'GET');
      await nextTurn();
      const { page, cursor } = pageOf([...entries.keys()].filter(live), options, limit);
      return {
        keys: page.map((name) => {
          const { expiration, metadata } = entries.get(name)!;
          return { name, ...(expiration === undefined ? {} : { expiration }), ...(metadata === null ? {} : { metadata }) };
        }),
        list_complete: cursor === undefined,
        ...(cursor === undefined ? {} : { cursor }),
        cacheStatus: null,
      };
    },
  };
  return store as unknown as KVNamespace;
}

import { createHash, randomUUID } from 'node:crypto';
import type { R2Bucket, R2HTTPMetadata } from '@cloudflare/workers-types';
import { bytesOf, lengthOf, streamOf } from './body-length.js';
import { nextTurn, realNow } from './real-time.js';
import { onlyOptions, unsupported } from './unsupported.js';

interface Stored {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly httpMetadata: R2HTTPMetadata;
  readonly customMetadata: Record<string, string>;
  readonly etag: string;
  readonly version: string;
  readonly uploaded: number;
}

/** The headers a stored file keeps, by the name file storage has for each. */
const HEADER_OF = {
  contentType: 'content-type',
  contentLanguage: 'content-language',
  contentDisposition: 'content-disposition',
  contentEncoding: 'content-encoding',
  cacheControl: 'cache-control',
} as const;
const HTTP_METADATA = [...(Object.keys(HEADER_OF) as (keyof typeof HEADER_OF)[]), 'cacheExpiry'] as const;

const LONGEST_KEY_BYTES = 1024;
const MOST_LISTED = 1000;

const NOT_A_BODY = "Failed to execute 'put' on 'R2Bucket': parameter 2 is not of type 'JsReadableStream or ArrayBuffer or ArrayBufferView or string or Blob'.";
const UNKNOWN_LENGTH = 'Provided readable stream must have a known length (request/response body or readable half of FixedLengthStream)';

async function bytesToStore(value: unknown): Promise<Uint8Array<ArrayBuffer>> {
  if (value === null || value === undefined) return new Uint8Array();
  if (typeof value === 'string') return bytesToStore(new TextEncoder().encode(value));
  // Copied at once, so a caller that reuses its bytes does not change what was stored.
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return copy;
  }
  if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  if (value instanceof ReadableStream) {
    if (lengthOf(value) === undefined) throw new TypeError(UNKNOWN_LENGTH);
    return bytesOf(value as ReadableStream<Uint8Array>);
  }
  throw new TypeError(NOT_A_BODY);
}

/** What is known of a file without its bytes. A listing leaves both kinds of metadata empty, as Cloudflare does unless asked for them. */
function described(key: string, stored: Stored, { listed = false } = {}) {
  const kept = listed ? {} : stored.httpMetadata;
  const httpMetadata = Object.fromEntries(HTTP_METADATA.map((name) => [name, kept[name]])) as R2HTTPMetadata;
  return {
    key,
    size: stored.bytes.byteLength,
    etag: stored.etag,
    httpEtag: `"${stored.etag}"`,
    version: stored.version,
    uploaded: new Date(stored.uploaded),
    httpMetadata,
    customMetadata: listed ? {} : { ...stored.customMetadata },
    storageClass: '',
    range: undefined,
    writeHttpMetadata: (headers: Headers) => {
      for (const [name, header] of Object.entries(HEADER_OF)) {
        const value = httpMetadata[name as keyof typeof HEADER_OF];
        if (value !== undefined) headers.set(header, value);
      }
    },
  };
}

/** A file with its bytes, which can be read once, as any body can. */
function withBytes(key: string, stored: Stored) {
  const body = streamOf(stored.bytes);
  const answer = new Response(body);
  return {
    ...described(key, stored),
    body,
    get bodyUsed() {
      return answer.bodyUsed;
    },
    arrayBuffer: () => answer.arrayBuffer(),
    text: () => answer.text(),
    json: () => answer.json(),
    blob: () => answer.blob(),
    bytes: () => answer.bytes(),
  };
}

interface PutOptions {
  readonly httpMetadata?: R2HTTPMetadata | Headers;
  readonly customMetadata?: Record<string, string>;
}

/** File storage: every account's attachments in one bucket, by key. */
export function files(): R2Bucket {
  const held = new Map<string, Stored>();
  const bucket = {
    put: async (key: string, value: unknown, options: PutOptions = {}) => {
      onlyOptions('R2Bucket.put', options, ['httpMetadata', 'customMetadata']);
      const { httpMetadata = {}, customMetadata = {} } = options;
      if (httpMetadata instanceof Headers) return unsupported('R2Bucket.put with metadata from Headers')();
      const bytes = await bytesToStore(value);
      await nextTurn();
      if (Buffer.byteLength(key) > LONGEST_KEY_BYTES) throw new Error('put: The specified object name is not valid. (10020)');
      const stored: Stored = {
        bytes,
        httpMetadata: { ...httpMetadata },
        customMetadata: { ...customMetadata },
        etag: createHash('md5').update(bytes).digest('hex'),
        version: randomUUID(),
        uploaded: realNow(),
      };
      held.set(key, stored);
      return described(key, stored);
    },
    get: async (key: string, options?: object) => {
      onlyOptions('R2Bucket.get', options, []);
      await nextTurn();
      const stored = held.get(key);
      return stored ? withBytes(key, stored) : null;
    },
    head: async (key: string) => {
      await nextTurn();
      const stored = held.get(key);
      return stored ? described(key, stored) : null;
    },
    delete: async (keys: string | string[]) => {
      await nextTurn();
      for (const key of [keys].flat()) held.delete(key);
    },
    list: async (options: { prefix?: string; cursor?: string; limit?: number } = {}) => {
      onlyOptions('R2Bucket.list', options, ['prefix', 'cursor', 'limit']);
      await nextTurn();
      const { page, cursor } = pageOf(held.keys(), options, Math.min(options.limit ?? MOST_LISTED, MOST_LISTED));
      return {
        objects: page.map((key) => described(key, held.get(key)!, { listed: true })),
        delimitedPrefixes: [],
        truncated: cursor !== undefined,
        ...(cursor === undefined ? {} : { cursor }),
      };
    },
    createMultipartUpload: unsupported('R2Bucket.createMultipartUpload'),
    resumeMultipartUpload: unsupported('R2Bucket.resumeMultipartUpload'),
  };
  return bucket as unknown as R2Bucket;
}

/** One page of keys in order, and where the next one starts if there is one. The key store lists the same way. */
export function pageOf(keys: Iterable<string>, { prefix, cursor }: { prefix?: string | null; cursor?: string | null }, limit: number): { page: string[]; cursor?: string } {
  const after = cursor ? Buffer.from(cursor, 'base64').toString() : null;
  const matching = [...keys].filter((key) => key.startsWith(prefix ?? '') && (after === null || key > after)).sort();
  const page = matching.slice(0, limit);
  return matching.length > limit ? { page, cursor: Buffer.from(page.at(-1)!).toString('base64') } : { page };
}

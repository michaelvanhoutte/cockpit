/**
 * How long a body is, for the streams whose length is known. Cloudflare knows it
 * of any body that is not somebody's own stream, and file storage takes no
 * other; Node's streams say nothing of theirs.
 */
const lengths = new WeakMap<object, number>();

export function knowLength(body: ReadableStream<Uint8Array> | null, bytes: number): void {
  if (body) lengths.set(body, bytes);
}

export const lengthOf = (body: object): number | undefined => lengths.get(body);

/** Bytes as a stream of known length. */
export function streamOf(bytes: Uint8Array<ArrayBuffer>): ReadableStream<Uint8Array> {
  const stream = new Blob([bytes]).stream();
  knowLength(stream, bytes.byteLength);
  return stream;
}

/** Everything a stream holds. */
export async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

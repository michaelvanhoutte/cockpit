/**
 * A value on its way in or out of an account's store, which Cloudflare copies:
 * neither side can reach the other's, and what cannot be copied is refused where
 * it is sent.
 */
export function crossing<T>(value: T): T {
  return copyOf(value, new Map()) as T;
}

/** The built-in errors, which arrive as themselves. Any other class arrives as a plain `Error` still carrying its name and its own fields. */
const BUILT_IN_ERRORS = [TypeError, RangeError, SyntaxError, ReferenceError, EvalError, URIError] as const;

const cannotCross = (what: string) => new DOMException(`Could not serialize object of type "${what}". This type does not support serialization.`, 'DataCloneError');

function copyOf(value: unknown, seen: Map<object, unknown>): unknown {
  if (typeof value === 'symbol') throw new DOMException(`${String(value)} could not be cloned.`, 'DataCloneError');
  // Cloudflare would hand the other side a way to call it. Nothing here sends one, so one is a mistake until the stand-in learns to.
  if (typeof value === 'function') throw cannotCross('Function');
  if (typeof value !== 'object' || value === null) return value;

  const already = seen.get(value);
  if (already) return already;
  const kept = <C extends object>(copy: C): C => {
    seen.set(value, copy);
    return copy;
  };

  if (Array.isArray(value)) {
    const copy: unknown[] = kept(new Array(value.length));
    value.forEach((one, at) => (copy[at] = copyOf(one, seen)));
    return copy;
  }
  if (value instanceof Error) return errorCrossing(value, seen, kept);
  if (value instanceof Map) {
    const copy = kept(new Map<unknown, unknown>());
    for (const [key, one] of value) copy.set(copyOf(key, seen), copyOf(one, seen));
    return copy;
  }
  if (value instanceof Set) {
    const copy = kept(new Set<unknown>());
    for (const one of value) copy.add(copyOf(one, seen));
    return copy;
  }
  if (value instanceof Date || value instanceof RegExp || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return kept(structuredClone(value));
  // Handed over rather than copied, and only a stream of bytes crosses.
  if (value instanceof ReadableStream) return kept(bytesOnly(value));
  if (Object.getPrototypeOf(value) !== Object.prototype) {
    throw cannotCross((value.constructor as { name?: string } | undefined)?.name || 'Object');
  }
  const copy: Record<string, unknown> = kept({});
  for (const [key, one] of Object.entries(value)) copy[key] = copyOf(one, seen);
  return copy;
}

/** A stream of anything but bytes is refused as Cloudflare refuses it, which a reader that asks for bytes tells. */
function bytesOnly(stream: ReadableStream): ReadableStream {
  try {
    stream.getReader({ mode: 'byob' }).releaseLock();
  } catch {
    throw new TypeError('This ReadableStream did not come from a byte stream, so it cannot be sent.');
  }
  return stream;
}

function errorCrossing(error: Error, seen: Map<object, unknown>, kept: <C extends object>(copy: C) => C): Error {
  if (error instanceof DOMException) return kept(new DOMException(error.message, error.name));
  const BuiltIn = BUILT_IN_ERRORS.find((one) => error instanceof one) ?? Error;
  const copy = kept(new BuiltIn(error.message));
  if (error.stack !== undefined) Object.defineProperty(copy, 'stack', { value: error.stack, configurable: true, writable: true });
  if ('cause' in error) Object.defineProperty(copy, 'cause', { value: copyOf(error.cause, seen), configurable: true, writable: true });
  for (const [key, one] of Object.entries(error)) {
    if (key !== 'cause' && key !== 'stack') Object.assign(copy, { [key]: copyOf(one, seen) });
  }
  return copy;
}

/**
 * Something thrown on the far side, as the caller catches it: an `Error` whatever
 * was thrown, marked `remote`, and no longer an instance of the app's own class.
 */
export function thrownAcross(thrown: unknown, more: Record<string, unknown> = {}): Error {
  return Object.assign(thrown instanceof Error ? crossing(thrown) : new Error(String(thrown)), more, { remote: true });
}

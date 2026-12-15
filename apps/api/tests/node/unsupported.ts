/** A part of Cloudflare the stand-in does not imitate, which says so by name rather than answering with nothing. */
export function unsupported(name: string): () => never {
  return () => {
    throw new Error(`${name} is not part of the stand-in for Cloudflare in apps/api/tests/node. Add it there, with a case in tests/integration/accounts/stand-in.test.ts that passes on both routes.`);
  };
}

/** Throws where `options` holds one the stand-in does not act on, so an option is never ignored without a word. */
export function onlyOptions(name: string, options: object | undefined | null, known: readonly string[]): void {
  for (const [key, value] of Object.entries(options ?? {})) {
    if (value !== undefined && !known.includes(key)) unsupported(`${name}'s option "${key}"`)();
  }
}

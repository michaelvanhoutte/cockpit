import type { Plugin } from 'vite';

/** The Vite plugin a Vitest configuration lists, `plugins: [setAsidePlugin()]`: it skips the tests on the set-aside list. */
export function setAsidePlugin(options?: { list?: string }): Plugin;

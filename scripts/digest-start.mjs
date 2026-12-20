//
// The I/O around scripts/lib/digest-start.mjs, for `pnpm digest:start`.
//
// Usage:
//   pnpm digest:start --user newsletters@example.com
//   pnpm digest:start --user newsletters@example.com --workspace Work
//
// Starts the morning digest now, for every Workspace of that person with a digest on, or the one named, through the same start the
// account's timer uses. Run it against the local Worker (`pnpm dev`), which answers only where its stand-in switch is set; Cockpit
// never sends a deployed environment here. The digest then runs in the background: the page and the Panel show it.
//

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { addressOf } from './lib/backup.mjs';
import { readArguments, readAnswer, lines, startDigests } from './lib/digest-start.mjs';
import { readConfig, resolveSubdomain, resolveToken } from './lib/operator-config.mjs';
import { isLinkedWorktree, portsFor } from './lib/ports.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let args;
try {
  args = readArguments(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}

  pnpm digest:start --user <address> [--workspace <name>]`);
  process.exit(2);
}

let secret;
let base;
try {
  const config = readConfig(root);
  secret = resolveToken('local', { config, env: process.env });
  const local = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
  base = addressOf('local', { subdomain: resolveSubdomain({ config, env: process.env }), apiPort: local.devApi });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

/** One call to the Worker, or the reason it did not happen. */
async function ask(method, path) {
  let status = 0;
  let body = '';
  try {
    const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${secret}` } });
    status = response.status;
    body = await response.text();
  } catch {
    // Nothing answered: `readAnswer` says so.
  }
  if (status !== 200) throw new Error(readAnswer({ status, body }, { 403: (why) => `refused: ${why}` }));
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${base}${path} answered 200 with something that is not JSON - is another server on that port?`);
  }
}

console.log(`Starting the digest of ${args.user}${args.workspace ? ` in ${args.workspace}` : ''} against the local Worker at ${base}.`);
try {
  for (const line of lines(await startDigests({ ask, args }))) console.log(line);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

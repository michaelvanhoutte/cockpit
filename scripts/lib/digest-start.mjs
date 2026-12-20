//
// What `pnpm digest:start` decides, with the asking injected: which flags it was given, what it asks, and what it says of the answer.
//
// It starts the morning digest at once, for every Workspace of one person with a digest on, or the one named ("Reading digest:
// nothing reads the newsletters you added…", issue 2446). The local Worker answers only where its stand-in switch is set, so this
// reaches no deployed environment; the Worker goes through the same start the account's timer does.
//

import { readAnswer, readFlags } from './operator.mjs';

/** What the command was asked to do. */
export function readArguments(argv) {
  const args = readFlags(argv, { takes: { '--user': 'user', '--workspace': 'workspace' } });
  if (!args.user) throw new Error('--user says whose digest to start, by the address they sign in with');
  return { user: args.user, workspace: args.workspace };
}

/** The path the Worker answers at. */
export function startPath({ user, workspace }) {
  const query = new URLSearchParams({ user });
  if (workspace) query.set('workspace', workspace);
  return `/v1/operator/digest/start?${query.toString()}`;
}

/** What each digest's start came to, one line each. */
export function lines(answer) {
  return answer.digests.map((one) => (one.started ? `${one.workspace}: started` : `${one.workspace}: not started: ${one.why}`));
}

/** Asks the Worker to start the digests and says what became of each. Throws the reason where nothing was started. */
export async function startDigests({ ask, args }) {
  const answer = await ask('POST', startPath(args));
  if (!answer || !Array.isArray(answer.digests)) {
    throw new Error('the answer was not a list of digests - is something in front of this Worker?');
  }
  return answer;
}

export { readAnswer };

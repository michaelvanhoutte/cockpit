//
// Everything `pnpm filings:score` decides, with the asking injected - the same
// shape as duplicates-backfill.mjs beside it.
//
// It replays the filing suggestion the checkout holds on the notes an account
// filed out of the Inbox most recently, and scores the answers against where
// each note sits now ("Inbox filing suggestions: there is no way to tell how
// often the suggestion is right", issue 2107). The local Worker does the
// replaying (apps/api/src/jobs/score-filings.ts) and writes nothing to the
// account; this module picks the notes, asks in batches, scores and writes the
// report.
//

import { readAnswer, readFlags } from './operator.mjs';

/** The notes a run scores unless told otherwise, and the most it may be told. */
export const NOTES_BY_DEFAULT = 100;
export const MOST_NOTES = 500;

/** The most notes one request replays: the route's bound (`NOTES_PER_REQUEST`, apps/api/src/jobs/score-filings.ts). */
export const NOTES_PER_REQUEST = 10;

/** Where the route family for one account is. */
export function scoringPath(user) {
  return `/v1/operator/scoring/accounts/${encodeURIComponent(user)}`;
}

/** What the command was asked to do; a count over the most is refused here, before any request. */
export function readArguments(argv) {
  const args = readFlags(argv, { takes: { '--user': 'user', '--count': 'count' } });
  if (!args.user) throw new Error('--user says which account to score');
  let count = NOTES_BY_DEFAULT;
  if (args.count !== undefined) {
    if (!/^\d+$/.test(args.count) || Number(args.count) < 1) {
      throw new Error(`--count takes a whole number of notes, and ${args.count} is not one`);
    }
    count = Number(args.count);
    if (count > MOST_NOTES) {
      throw new Error(`--count takes at most ${MOST_NOTES} notes, and ${args.count} is more than that`);
    }
  }
  return { user: args.user, count };
}

/** The notes cut into the groups one request may carry. */
export function batchesOf(ids, size = NOTES_PER_REQUEST) {
  const batches = [];
  for (let from = 0; from < ids.length; from += size) batches.push(ids.slice(from, from + size));
  return batches;
}

/**
 * Lists the notes to score, then replays them a batch at a time.
 *
 * `ask(method, path, body)` makes one request and answers the parsed body or
 * throws the reason it did not. **A request that fails after the first stops
 * the run** and says how many notes were left, so the report covers what was
 * done rather than being lost; one that fails before any note is done has
 * nothing to report and throws.
 */
export async function scoreRun({ ask, user, count, say = () => {} }) {
  const listed = await ask('GET', `${scoringPath(user)}/notes?count=${count}`);
  if (!listed || !Array.isArray(listed.notes)) {
    throw new Error('listing the notes got an answer that is not a list - is something in front of this Worker?');
  }
  const ids = listed.notes.map((note) => note.itemId);
  const run = { asked: count, found: ids.length, results: [], left: 0, stoppedBecause: null };
  if (ids.length === 0) return run;

  const batches = batchesOf(ids);
  for (const batch of batches) {
    let answer;
    try {
      answer = await ask('POST', `${scoringPath(user)}/replay`, { noteIds: batch });
      if (!answer || !Array.isArray(answer.notes)) throw new Error('an answer that is not a batch of notes');
    } catch (error) {
      // Nothing was done yet: a refusal of the first batch is the command's to report, not a report with nothing in it.
      if (run.results.length === 0) throw error;
      run.stoppedBecause = error.message;
      run.left = ids.length - run.results.length;
      return run;
    }
    run.results.push(...answer.notes);
    say(`  scored ${run.results.length} of ${ids.length}`);
  }
  return run;
}

// --- language ---------------------------------------------------------------

const DUTCH = new Set(
  'de het een en van dat niet ik je op te voor met zijn aan er maar ook om als dan nog wel naar bij uit mijn wat hoe kan moet geen deze die wij hebben worden nodig graag over nu weer zou ze hij'.split(' '),
);
const ENGLISH = new Set(
  'the a an and to that not you on for with are at it but also if then still from my what how can must no this those have be need please about now again would she he'.split(' '),
);

/**
 * Dutch, English or unsure, from the common words of a note: a note's language
 * is not stored, and a model call to name it would double a run's cost.
 *
 * **Unsure** below three words or where fewer than two common words are found
 * of the winning language, or where the two tie, rather than a guess that would
 * put a short note in a split it says nothing about.
 */
export function guessLanguage(text) {
  const words = text.toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  if (words.length < 3) return 'unsure';
  const dutch = words.filter((word) => DUTCH.has(word)).length;
  const english = words.filter((word) => ENGLISH.has(word)).length;
  if (Math.max(dutch, english) < 2 || dutch === english) return 'unsure';
  return dutch > english ? 'Dutch' : 'English';
}

// --- scoring ----------------------------------------------------------------

/** The kinds of miss, in the order the report lists them. */
export const MISS_KINDS = Object.freeze([
  ['item-for-panel', 'an Item suggested where a Panel was chosen'],
  ['panel-for-item', 'a Panel suggested where an Item was chosen'],
  ['wrong-panel', 'the wrong Panel'],
  ['wrong-item', 'the wrong Item, or the right Item the wrong way'],
  ['nothing', 'nothing suggested'],
]);

/**
 * What one replayed note scored.
 *
 * **A suggestion is a hit when it is of the kind of where the note sits now and
 * names where it sits**: a Panel holding it, an Item it is inside, or the Item
 * it was merged into. A child suggestion for the Item it was merged into is a
 * miss, as `followedTheSuggestion` reads a filing (apps/api/src/domain/filing-decisions.ts).
 * **A note not scored is never a miss**: the model failing, or the note sitting
 * nowhere now, says nothing about the suggestion.
 */
export function judge(note) {
  if (note.status !== 'scored') return { scored: false, why: note.why };
  const { panels, inside, mergedInto } = note.sitsNow;
  if (panels.length === 0 && inside.length === 0 && !mergedInto) {
    return { scored: false, why: 'the note sits nowhere a suggestion could name now (no Panel that takes proposals, no Item), so there is no answer to score against' };
  }
  const hits = (one) =>
    one.kind === 'panel'
      ? panels.some((panel) => panel.id === one.targetId)
      : one.kind === 'parent'
        ? inside.some((item) => item.id === one.targetId)
        : mergedInto?.id === one.targetId;
  const [top] = note.suggestions;
  if (!top) return { scored: true, suggested: false, missKind: 'nothing', hit1: false, hit3: false };
  const hit1 = hits(top);
  const hit3 = note.suggestions.slice(0, 3).some(hits);
  const onAPanel = panels.length > 0;
  const missKind = hit1
    ? null
    : top.kind === 'panel'
      ? onAPanel
        ? 'wrong-panel'
        : 'panel-for-item'
      : onAPanel
        ? 'item-for-panel'
        : 'wrong-item';
  return { scored: true, suggested: true, hit1, hit3, missKind, sureness: top.sureness };
}

/** `hits` of `of`, as a share. */
function share(hits, of) {
  return of === 0 ? 'none to count' : `${hits}/${of} (${Math.round((hits / of) * 100)}%)`;
}

function rates(judged) {
  const counted = judged.filter((one) => one.judgement.suggested);
  return `top-1 ${share(counted.filter((one) => one.judgement.hit1).length, counted.length)}, top-3 ${share(counted.filter((one) => one.judgement.hit3).length, counted.length)}`;
}

function splitBy(judged, keyOf, order) {
  const groups = new Map();
  for (const one of judged.filter((each) => each.judgement.suggested)) {
    const key = keyOf(one);
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  const keys = order ? order.filter((key) => groups.has(key)) : [...groups.keys()].sort();
  return keys.map((key) => `  ${key}: ${rates(groups.get(key))}`);
}

/**
 * How often the suggestion was taken, out of the filings where it is known
 * ("Inbox filing suggestions: a match can't tell a taken suggestion from your
 * own choice", issue 2108): a filing says `suggestion` (Enter, the chip or a
 * suggestion in File…), `chosen` (browsed to, dragged, Move to…) or `named`
 * (in the note at capture), and `null` or absent where it was not said.
 *
 * **Unknown is its own line, never in the share**, and where every filing is
 * unknown no share is given, since nothing is known to take a share of.
 */
export function howLines(notes) {
  const counts = { suggestion: 0, chosen: 0, named: 0, unknown: 0 };
  for (const note of notes) counts[note.how === 'suggestion' || note.how === 'chosen' || note.how === 'named' ? note.how : 'unknown'] += 1;
  const known = counts.suggestion + counts.chosen + counts.named;
  return [
    known === 0
      ? 'How the filings were made: cannot tell yet, none of them says.'
      : `Took the suggestion: ${share(counts.suggestion, known)} of the ${known} filings where it is known (${counts.suggestion} took it, ${counts.chosen} chose by hand, ${counts.named} named it in the note).`,
    `Unknown how it was made: ${counts.unknown}, filed before this was kept or by a client that does not say.`,
  ];
}

/**
 * How the lookup alone would have done, the Panels where the notes most like
 * each one sat ranked by their vote ("Inbox filing suggestions: the suggestion
 * ignores where similar notes sit…", issue 2128), over the same notes as the
 * rates above. Nothing where the replay carried no ranking, as an older
 * Worker's does not.
 */
export function lookupLines(scored) {
  const counted = scored.filter((one) => one.judgement.suggested && Array.isArray(one.note.lookup));
  if (counted.length === 0) return [];
  const onIt = (one, vote) => one.note.sitsNow.panels.some((panel) => panel.id === vote.targetId);
  const first = counted.filter((one) => one.note.lookup[0] && onIt(one, one.note.lookup[0])).length;
  const three = counted.filter((one) => one.note.lookup.slice(0, 3).some((vote) => onIt(one, vote))).length;
  return [`The lookup alone (where the most similar notes sat): top-1 ${share(first, counted.length)}, top-3 ${share(three, counted.length)}`];
}

/** A Workspace's name, with the start of its id where another Workspace of the same name was scored. */
function workspaceKey(judged) {
  const idsByName = new Map();
  for (const { note } of judged) idsByName.set(note.workspace, new Set([...(idsByName.get(note.workspace) ?? []), note.workspaceId]));
  return ({ note }) => (idsByName.get(note.workspace).size > 1 ? `${note.workspace} (${note.workspaceId.slice(-6)})` : note.workspace);
}

function shown(text, most = 140) {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= most ? one : `${one.slice(0, most)}…`;
}

function whereItWent({ panels, inside, mergedInto }) {
  return [
    ...panels.map((panel) => `Panel "${panel.name}"`),
    ...inside.map((item) => `inside "${item.title}"`),
    ...(mergedInto ? [`merged into "${mergedInto.title}"`] : []),
  ].join(', ');
}

/**
 * The report a run prints and keeps: top-1 and top-3, the notes that got no
 * suggestion, hit rates split by sureness, Workspace and language, every miss
 * grouped by kind, the notes not scored and why.
 *
 * **Said beside the numbers: a few points between two runs of 100 is noise**,
 * since the model does not answer the same note the same way twice.
 */
export function buildReport({ user, commit, when, run }) {
  const judged = run.results.map((note) => ({ note, judgement: judge(note) }));
  const scored = judged.filter((one) => one.judgement.scored);
  const notScored = judged.filter((one) => !one.judgement.scored);
  const withNone = scored.filter((one) => !one.judgement.suggested);
  const lines = [
    `Filing suggestion score for ${user}`,
    `Commit ${commit}, run at ${when}`,
    '',
    run.found === run.asked
      ? `Asked for the last ${run.asked} first filings.`
      : `Asked for the last ${run.asked} first filings; the account has ${run.found}.`,
    `Scored ${scored.length}, not scored ${notScored.length + run.left}` +
      (run.left > 0 ? ` (${run.left} of them never reached, below)` : '') +
      '.',
    `No suggestion for ${withNone.length} of the ${scored.length} scored, left out of the rates below.`,
    '',
    `All: ${rates(scored)}`,
    ...lookupLines(scored),
    ...howLines(scored.map((one) => one.note)),
    'A few points between two runs of 100 is noise: the model does not answer the same note the same way twice, and 100 notes is a small sample.',
    'The replay runs the step the live job runs. It reads where every note sat at the moment of the filing, rebuilt from the command log, and offers only the Panels made by then; Panel names, Never propose, Item texts and meanings are read as they are now, so it is a little kinder than the day itself. A failed call is not scored, where the live job would show the lookup\'s Guesses and ask again. Notes the clean-up filed on a Panel the note named are counted like any other, and suggestions the app would drop before showing (a merge with a note from a source) are scored as the step gave them.',
  ];
  if (run.stoppedBecause !== null) {
    lines.push('', `THE RUN STOPPED: ${run.stoppedBecause}`, `${run.left} note${run.left === 1 ? '' : 's'} left unscored; the numbers cover the rest.`);
  }
  if (scored.length > 0) {
    lines.push('', 'By sureness of the top suggestion', ...splitBy(scored, (one) => one.judgement.sureness, ['sure', 'likely', 'maybe']));
    lines.push('', 'By Workspace', ...splitBy(scored, workspaceKey(scored)), `  all: ${rates(scored)}`);
    lines.push('', 'By note language (guessed from common words)', ...splitBy(scored, (one) => guessLanguage(one.note.note), ['Dutch', 'English', 'unsure']));
  }

  const misses = scored.filter((one) => one.judgement.missKind !== null);
  lines.push('', `Misses: ${misses.length}`);
  for (const [kind, label] of MISS_KINDS) {
    const these = misses.filter((one) => one.judgement.missKind === kind);
    if (these.length === 0) continue;
    lines.push('', `${label} (${these.length})`);
    for (const { note, judgement } of these) {
      const [top] = note.suggestions;
      const suggested = top ? `${top.kind === 'panel' ? 'Panel' : top.kind === 'parent' ? 'inside' : 'merge into'} "${top.targetName}" (${top.sureness})` : 'nothing';
      lines.push(
        `- "${shown(note.note)}" [${note.workspace}]`,
        `    suggested: ${suggested}${judgement.hit3 ? ', a lower suggestion matched' : ''}`,
        `    went to: ${whereItWent(note.sitsNow)}`,
      );
    }
  }

  if (notScored.length > 0) {
    lines.push('', `Not scored (${notScored.length}), never counted as misses`);
    for (const { note, judgement } of notScored) lines.push(`- ${note.itemId}: ${judgement.why}`);
  }
  return `${lines.join('\n')}\n`;
}

// --- the kept report ----------------------------------------------------------

/** Where reports are kept, gitignored: they hold note texts. */
export const REPORT_FOLDER = 'filing-score-reports';

/**
 * The file a run writes: the time and the commit scored, and a number where a
 * file of that name exists already, so a second run in the same minute leaves
 * the first untouched.
 */
export function nextReportName({ existing, commit, now }) {
  const stamp = `${now.toISOString().slice(0, 16).replace(':', '')}Z`;
  const base = `${stamp}-${commit}`;
  const taken = new Set(existing);
  if (!taken.has(`${base}.txt`)) return `${base}.txt`;
  for (let next = 2; ; next += 1) {
    if (!taken.has(`${base}-${next}.txt`)) return `${base}-${next}.txt`;
  }
}

/** One refusal's meaning for this command's own statuses. */
export function readRefusal(answer) {
  return readAnswer(answer, {
    403: (why) => `refused: ${why} (point this at the local Worker, \`pnpm dev\`)`,
    409: (why) => `refused: ${why}`,
  });
}

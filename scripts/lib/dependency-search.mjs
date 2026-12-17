//
// The search for the packages that break CI in the nightly dependency fixes
// ("Find the package that breaks CI, leave it out and list it", issue 2421; the
// design is in the parent issue "Security fixes for dependencies wait for a
// manual merge...", under Decisions: split on a draft). Pure: the units to try
// and a CI function that answers for a set go in, what to keep and what to
// leave out comes out; nothing here reads the network or the clock.
//
// A unit is the packages that must move together (a fix, its companions, a
// raised parent). The set is halved: with `good` the units already shown green
// and `rest` the units not yet settled, `good + rest` is known red, and the
// first unit of `rest` that turns `good + a prefix of rest` red is found by
// halving the prefix. That unit is at fault. What came before it is good, and
// what came after is checked next, by one more round if the budget allows and
// otherwise by the clean pull request's own CI.
//
// Rounds: one fault among n units takes ceil(log2 n) rounds, and one more to
// check the rest when it has any; every further fault takes the same again over
// what is left. The night as a whole is cut at MOST_ROUNDS by `budget`, which
// the caller works out from the rounds it already used.
//
// Two units that fail only together: the later one is found at fault, the
// earlier one stays in, and the clean set is green. The design accepted losing
// both; this loses one and keeps a green set.
//

/** The most rounds of CI one night uses, the first pull request's and the clean one's included. */
export const MOST_ROUNDS = 8;

/**
 * @typedef {{ answer: 'green' | 'red' | 'none', runUrl?: string }} Answer `none` is a round that gave no answer (cancelled, never ended, timed out, missing): it never blames a package
 */

/**
 * @param {{
 *   units: string[],
 *   ci: (set: string[]) => Promise<Answer>,
 *   budget: number,
 *   red: { runUrl?: string },
 * }} input `units` in a fixed order; `red` is the run that showed the whole set red; `budget` is how many rounds this search may use
 * @returns {Promise<{
 *   keep: string[],
 *   proven: boolean,
 *   bad: { id: string, runUrl?: string }[],
 *   unsettled: string[],
 *   trials: number,
 *   stopped: null | 'rounds' | 'no-answer',
 * }>} `keep` is the clean set; `proven` is true where a round of CI already showed exactly that set green
 */
export async function searchAtFault({ units, ci, budget, red }) {
  const good = [];
  const bad = [];
  let rest = [...units];
  let known = red;
  let trials = 0;
  let stopped = null;
  let proven = true; // the empty set is the main branch, which was green

  const ask = async (set) => {
    if (trials >= budget) {
      stopped = 'rounds';
      return null;
    }
    trials += 1;
    const result = await ci(set);
    if (result.answer === 'none') stopped = 'no-answer';
    return result;
  };

  while (rest.length > 0 && !stopped) {
    if (rest.length === 1) {
      bad.push({ id: rest[0], runUrl: known?.runUrl });
      rest = [];
      break;
    }
    // good + rest[0..lo) is green, good + rest[0..hi) is red.
    let lo = 0;
    let hi = rest.length;
    let hiRun = known;
    while (hi - lo > 1 && !stopped) {
      const mid = Math.floor((lo + hi) / 2);
      const result = await ask([...good, ...rest.slice(0, mid)]);
      if (result === null || stopped) break;
      if (result.answer === 'green') {
        lo = mid;
        proven = true;
      } else {
        hi = mid;
        hiRun = result;
      }
    }
    if (stopped) {
      // The first lo units are shown good; the others are not settled.
      good.push(...rest.slice(0, lo));
      rest = rest.slice(lo);
      break;
    }
    good.push(...rest.slice(0, lo));
    bad.push({ id: rest[lo], runUrl: hiRun?.runUrl });
    rest = rest.slice(lo + 1);
    if (rest.length === 0) break;
    if (trials >= budget) {
      // No round left to check the rest: it goes into the clean set, and that pull request's own CI is the check.
      proven = false;
      break;
    }
    const checked = await ask([...good, ...rest]);
    if (checked === null || stopped) break;
    if (checked.answer === 'green') {
      good.push(...rest);
      rest = [];
      proven = true;
    } else known = checked;
  }

  if (stopped === null && rest.length > 0) {
    // Out of rounds with the rest assumed good.
    good.push(...rest);
    rest = [];
  }
  return { keep: good, proven, bad, unsettled: rest, trials, stopped };
}

/** The most rounds a search of `units` can use with no limit, for the one fault in each pass that halving finds: log2 of what is left, plus one to check the rest. */
export function worstTrials(units, faults) {
  let left = units;
  let total = 0;
  for (let fault = 0; fault < faults && left > 0; fault += 1) {
    total += Math.ceil(Math.log2(Math.max(left, 1)));
    left -= 1;
    if (left > 0) total += 1;
  }
  return total;
}

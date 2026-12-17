import limitFile from './test-time-limit.json';

/** The limit on test time, from the one file it is written in. */
export const LIMIT = {
  typicalMinutes: limitFile.typicalMinutes,
  maximumMinutes: limitFile.maximumMinutes,
  rounds: limitFile.rounds,
  countFrom: limitFile.countFrom,
};

/** How many of the newest rounds are read; the last ten counted ones are always among them. */
export const ROUNDS_READ = 200;

/** A round pushed again before it ended, or within this long after, was replaced by the newer push. */
const REPLACED_WITHIN_MS = 30_000;

/** A round whose `Test` and `E2E (F3)` checks ran less than this together ran no tests (documentation only). */
const NO_TESTS_UNDER_MS = 3 * 60_000;

/** The checks whose running time says whether a round ran tests. */
export const TEST_CHECKS = ['Test', 'E2E (F3)'];

/** A stored round: when it was pushed and ended, how long it took, and the running time of its test checks (null where none was recorded). */
export interface TestRound {
  pull: number;
  pushedAt: number;
  endedAt: number;
  ms: number;
  testMs: number | null;
}

export interface TestTime {
  limit: typeof LIMIT;
  /** Rounds counted, out of the newest ROUNDS_READ stored. */
  counted: number;
  /** Null with fewer rounds than the limit asks for. */
  middleMs: number | null;
  slowestButOneMs: number | null;
  middleOver: boolean;
  slowestButOneOver: boolean;
  /** When the newest window of rounds within both limits ended; null if none was. */
  lastUnder: string | null;
  /** When the oldest round of the last ten was pushed; null with fewer than ten. */
  oldestPushedAt: string | null;
}

/** The middle value, the middle pair averaged on an even count; `sorted` is ascending. */
const middleOf = (sorted: number[]) => {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

interface Window {
  middleMs: number;
  slowestButOneMs: number;
  middleOver: boolean;
  slowestButOneOver: boolean;
}

function windowOf(rounds: TestRound[], limit: typeof LIMIT): Window {
  const sorted = rounds.map((r) => r.ms).sort((a, b) => a - b);
  const middleMs = middleOf(sorted);
  const slowestButOneMs = sorted[sorted.length - 2]!;
  return { middleMs, slowestButOneMs, middleOver: middleMs > limit.typicalMinutes * 60_000, slowestButOneOver: slowestButOneMs > limit.maximumMinutes * 60_000 };
}

/** The rounds that count, oldest ending first: pushed from `countFrom`, not replaced by a newer push of the same pull request, and not one that ran no tests. */
export function countedRounds(rounds: TestRound[], limit = LIMIT): TestRound[] {
  const from = Date.parse(limit.countFrom);
  const ofPull = new Map<number, TestRound[]>();
  for (const r of rounds) ofPull.set(r.pull, [...(ofPull.get(r.pull) ?? []), r]);
  const replaced = new Set<TestRound>();
  for (const own of ofPull.values()) {
    own.sort((a, b) => a.pushedAt - b.pushedAt);
    own.forEach((r, i) => {
      const next = own[i + 1];
      if (next && next.pushedAt < r.endedAt + REPLACED_WITHIN_MS) replaced.add(r);
    });
  }
  return rounds
    .filter((r) => r.pushedAt >= from && !replaced.has(r) && !(r.testMs !== null && r.testMs < NO_TESTS_UNDER_MS))
    .sort((a, b) => a.endedAt - b.endedAt);
}

/** The test time against the limit, from every stored round the read returned. */
export function testTimeOf(rounds: TestRound[], limit = LIMIT): TestTime {
  const counted = countedRounds(rounds, limit);
  const answer: TestTime = {
    limit,
    counted: counted.length,
    middleMs: null,
    slowestButOneMs: null,
    middleOver: false,
    slowestButOneOver: false,
    lastUnder: null,
    oldestPushedAt: null,
  };
  if (counted.length < limit.rounds) return answer;

  const last = counted.slice(-limit.rounds);
  Object.assign(answer, windowOf(last, limit), { oldestPushedAt: new Date(Math.min(...last.map((r) => r.pushedAt))).toISOString() });
  for (let end = counted.length; end >= limit.rounds; end -= 1) {
    const w = windowOf(counted.slice(end - limit.rounds, end), limit);
    if (!w.middleOver && !w.slowestButOneOver) {
      answer.lastUnder = new Date(counted[end - 1]!.endedAt).toISOString();
      break;
    }
  }
  return answer;
}

/** Whether either figure is over its limit. */
export const isOver = (t: TestTime) => t.middleOver || t.slowestButOneOver;

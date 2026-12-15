import { createExecutionContext, env, SELF, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/worker';
import { slot } from './series-colours';
import { cyclePull, emptyTheDatabase, merged, send, sendPulls, spend, theTrendPage, withPrices } from './support';

beforeEach(async () => {
  await emptyTheDatabase();
  await withPrices();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-14T12:00:00Z') });
});
afterEach(() => vi.useRealTimers());

const MIN = 60_000;

/** A pull request merged at `mergedAt` whose local checks took `kinds` minutes (code review, security review, tests, browser pass) and CI `ci`. */
const harness = (number: number, mergedAt: string, kinds: [number, number, number, number], ci: number, over: Record<string, unknown> = {}) => {
  const [code, security, test, browser] = kinds.map((m) => m * MIN) as [number, number, number, number];
  return cyclePull(number, {
    mergedAt,
    localMs: code + security + test + browser,
    localParts: { 'code-review': code, 'security-review': security, test, browser },
    ciMs: ci * MIN,
    ...over,
  });
};
/** A pull request with no session record, so no writing or local time. */
const unrecorded = (number: number, mergedAt: string) => cyclePull(number, { mergedAt, recorded: false, codingMs: null, localMs: null, localReviews: null });

const panel = (html: string, id: string) => new RegExp(`<section class="panel" aria-labelledby="${id}">(.*?)</section>`, 's').exec(html)?.[1] ?? '';
const timePanel = (html: string) => panel(html, 'harness-time');
/** What each point of each line says on pointing: "Total · 10 Oct · 30m" read as [line, day, time]. */
const points = (html: string) => [...timePanel(html).matchAll(/<circle [^>]*><title>(.*?)<\/title>/g)].map((m) => m[1]!.split(' · ') as [string, string, string]);
const pointsOf = (html: string, line: string) => points(html).filter(([name]) => name === line).map(([, day, time]) => [day, time]);
const lineKeys = (html: string) => [...timePanel(html).matchAll(/<g data-line="([^"]*)">(.*?)<\/g>/gs)].map(([, key, body]) => ({ key: key!, dashed: /<polyline[^>]*stroke-dasharray/.test(body!), stroke: /<polyline[^>]*stroke="([^"]*)"/.exec(body!)?.[1] }));
const switchOf = (html: string) => /<span class="lines-switch"[^>]*aria-label="Time in the harness shows">(.*?)<\/span>/s.exec(html)?.[1] ?? '';
const links = (html: string) => [...switchOf(html).matchAll(/<a href="([^"]*)"( aria-current="true")?>([^<]*)<\/a>/g)].map(([, href, current, text]) => ({ text, href: href!, current: current !== undefined }));
const wordsOf = (html: string) => /<span class="trend-words">(.*?)<\/span>/.exec(timePanel(html))?.[1] ?? null;
const params = (href: string) => new URL(href, 'https://monitor.test').searchParams.toString();

async function viewWith(query: string, over: Record<string, unknown> = {}, db: unknown = env.DB) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(`https://monitor.test/harness-trend${query}`), { ...env, DB: db, ...over } as typeof env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe('Harness Monitor', () => {
  describe('Time in the harness draws the middle pull request of each day, from what Cycle time counts as harness time', () => {
    it('each day draws the median of the pull requests merged on it, a day with no merge is a gap, and the Belgian day decides the day', async () => {
      await sendPulls([
        harness(1, '2026-10-10T08:00:00Z', [5, 3, 10, 2], 10),
        harness(2, '2026-10-10T14:00:00Z', [10, 6, 20, 4], 20),
        // 23:30 UTC on the 12th is half past one on the 13th in Belgium.
        harness(3, '2026-10-12T23:30:00Z', [5, 5, 5, 5], 20),
      ]);

      const html = await theTrendPage('?period=7d');

      expect(pointsOf(html, 'Total')).toEqual([
        ['10 Oct 2026', '45m'],
        ['13 Oct 2026', '40m'],
      ]);
      // Nothing merged on the days between, so the two points are not joined.
      expect(timePanel(html)).not.toContain('<polyline');
    });

    it('a pull request with no session record, and a feature branch landing on main, are left out', async () => {
      await sendPulls([harness(1, '2026-10-10T08:00:00Z', [5, 3, 10, 2], 10), unrecorded(2, '2026-10-10T09:00:00Z'), harness(3, '2026-10-10T10:00:00Z', [30, 30, 30, 30], 60, { landing: true })]);

      expect(pointsOf(await theTrendPage('?period=7d'), 'Total')).toEqual([['10 Oct 2026', '30m']]);
    });

    it('over 90 days and all time a point is a week from Monday', async () => {
      await sendPulls([harness(1, '2026-10-06T08:00:00Z', [5, 3, 10, 2], 10), harness(2, '2026-10-13T08:00:00Z', [10, 6, 20, 4], 20)]);

      for (const period of ['90d', 'all']) {
        expect(points(await theTrendPage(`?period=${period}`)).map(([name, day, time]) => [name, day, time])).toEqual([
          ['Total', 'week of 5 Oct 2026', '30m'],
          ['Total', 'week of 12 Oct 2026', '1h 00m'],
        ]);
      }
    });

    it('draws the trend line and its change in words', async () => {
      await sendPulls([harness(1, '2026-10-10T08:00:00Z', [5, 3, 10, 2], 10), harness(2, '2026-10-12T08:00:00Z', [10, 6, 20, 4], 20)]);

      const html = await theTrendPage('?period=7d');

      expect(wordsOf(html)).toBe('Trending up 100% over the last 7 days');
      expect(timePanel(html)).toContain('data-trend');
    });

    it('with nothing in the period the panel says so, with no trend words and no line', async () => {
      await sendPulls([unrecorded(1, '2026-10-10T08:00:00Z')]);

      const html = await theTrendPage('?period=7d');

      expect(timePanel(html)).toContain('Nothing to chart in this period.');
      expect(wordsOf(html)).toBeNull();
      expect(timePanel(html)).not.toContain('data-trend');
    });

    it('the same pull request reads the same harness time on Cycle time and on Harness trend', async () => {
      await sendPulls([harness(1, '2026-10-13T08:00:00Z', [5, 3, 10, 2], 17)]);

      const trend = await theTrendPage('?period=7d');
      const cycle = await (await SELF.fetch('https://monitor.test/cycle-time')).text();

      expect(pointsOf(trend, 'Total')).toEqual([['13 Oct 2026', '37m']]);
      expect(cycle).toContain('harness 37m');
    });

    it('is read in the one batch the page already sends, however many pull requests the record holds', async () => {
      const many = Array.from({ length: 40 }, (_, i) => harness(i + 1, `2026-10-${String(1 + (i % 12)).padStart(2, '0')}T08:00:00Z`, [5, 3, 10, 2], 10));
      await sendPulls(many);
      let batches = 0;
      let statements = 0;
      let prepared = 0;
      const counting = new Proxy(env.DB, {
        get(target, key) {
          const value = Reflect.get(target, key, target);
          if (key === 'prepare') return (sql: string) => (prepared++, target.prepare(sql));
          if (key === 'batch') return (list: unknown[]) => (batches++, (statements += list.length), target.batch(list as never));
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });

      const response = await viewWith('?period=all', {}, counting);

      expect(response.status).toBe(200);
      expect([batches, statements, prepared]).toEqual([1, 5, 5]);
    });
  });

  describe('By part draws each part of the harness time as its own median beside the total', () => {
    beforeEach(() => sendPulls([harness(1, '2026-10-10T08:00:00Z', [5, 3, 10, 2], 10), harness(2, '2026-10-10T14:00:00Z', [9, 5, 20, 4], 12), unrecorded(3, '2026-10-10T15:00:00Z'), harness(4, '2026-10-11T08:00:00Z', [5, 3, 10, 2], 10)]));

    it('Total is the one solid line; By part is the dashed total and five lines in the steps’ colours', async () => {
      expect(lineKeys(await theTrendPage('?period=7d'))).toEqual([{ key: 'total', dashed: false, stroke: 'var(--ink-strong)' }]);

      expect(lineKeys(await theTrendPage('?period=7d&time=part'))).toEqual([
        { key: 'total', dashed: true, stroke: 'var(--ink-strong)' },
        { key: 'code-review', dashed: false, stroke: slot(4) },
        { key: 'security-review', dashed: false, stroke: slot(3) },
        { key: 'test', dashed: false, stroke: slot(2) },
        { key: 'browser', dashed: false, stroke: slot(5) },
        { key: 'ci', dashed: false, stroke: slot(6) },
      ]);
    });

    it('each part reads its own median, which need not add up to the total', async () => {
      const html = await theTrendPage('?period=7d&time=part');

      expect(points(html).filter(([, day]) => day === '10 Oct 2026').map(([name, , time]) => [name, time])).toEqual([
        ['Total', '40m'],
        ['Code review', '7m'],
        ['Security review', '4m'],
        ['Tests', '15m'],
        ['Browser pass', '3m'],
        ['CI rounds', '11m'],
      ]);
    });

    it('a pull request stored with its local time but not its kinds is in Total and in no part', async () => {
      await sendPulls([cyclePull(5, { mergedAt: '2026-10-12T08:00:00Z', localMs: 300_000, ciMs: 300_000 })]);

      const html = await theTrendPage('?period=7d&time=part');

      expect(pointsOf(html, 'Total').map(([day]) => day)).toContain('12 Oct 2026');
      expect(points(html).filter(([name, day]) => name !== 'Total' && day === '12 Oct 2026')).toEqual([]);
    });

    it('an unknown value in the address draws Total', async () => {
      expect(lineKeys(await theTrendPage('?period=7d&time=everything')).map((l) => l.key)).toEqual(['total']);
    });
  });

  describe('the two switches on Harness trend each keep the other’s choice, the period and the filters', () => {
    it('the time chart’s links keep the cost chart’s choice, the period and every filter', async () => {
      const html = await theTrendPage('?period=90d&engineer=alice&model=claude-opus-4-8&who=main&lines=total&time=part');

      const [total, part] = links(html);

      expect(links(html).map((l) => [l.text, l.current])).toEqual([['Total', false], ['By part', true]]);
      expect(params(total!.href)).toBe('period=90d&engineer=alice&model=claude-opus-4-8&who=main&lines=total');
      expect(params(part!.href)).toBe('period=90d&engineer=alice&model=claude-opus-4-8&who=main&lines=total&time=part');
    });

    it('the cost chart’s links keep the time chart’s choice', async () => {
      const html = await theTrendPage('?period=90d&time=part');
      const costSwitch = /<span class="lines-switch"[^>]*aria-label="Cost per 1,000 lines changed shows">(.*?)<\/span>/s.exec(html)![1]!;
      const hrefs = [...costSwitch.matchAll(/<a href="([^"]*)"/g)].map((m) => params(m[1]!));

      expect(hrefs).toEqual(['period=90d&lines=total&time=part', 'period=90d&time=part']);
    });

    it('changing the period or a filter while on By part stays on By part, and Total carries nothing extra', async () => {
      const form = (html: string) => /<form class="sentence-form".*?<\/form>/s.exec(html)![0];

      expect(form(await theTrendPage('?time=part'))).toContain('<input type="hidden" name="time" value="part">');
      expect(form(await theTrendPage())).not.toContain('name="time"');
    });

    it('Total and By part for the same period are each their own cached page', async () => {
      await sendPulls([harness(1, '2026-10-10T08:00:00Z', [5, 3, 10, 2], 10)]);
      const cached = { PAGE_CACHE_SECONDS: '300' };
      const total = await (await viewWith('?period=90d', cached)).text();

      const part = await (await viewWith('?period=90d&time=part', cached)).text();

      expect(total).not.toContain('data-line="security-review"');
      expect(part).toContain('data-line="security-review"');
      expect(await (await viewWith('?period=90d&time=part&junk=1', cached)).text()).toBe(part);
    });
  });

  describe('only the period and the engineer narrow Time in the harness', () => {
    beforeEach(async () => {
      await sendPulls([harness(1, '2026-10-10T08:00:00Z', [5, 3, 10, 2], 10), harness(2, '2026-10-10T09:00:00Z', [20, 10, 20, 10], 40), harness(3, '2026-10-11T09:00:00Z', [5, 5, 5, 5], 20)]);
      await send([spend('a', 2, { time: '2026-10-10T07:00:00Z', branch: 'b/1' }), spend('b', 4, { time: '2026-10-10T08:00:00Z', branch: 'b/2' })]);
      await merged(1, '2026-10-10T08:00:00Z', 500, 'alice');
      await merged(2, '2026-10-10T09:00:00Z', 500, 'bob');
      // A second branch of the same pull request, which must not count it twice.
      await env.DB.prepare(
        `INSERT INTO branch_links (branch, pr_number, title, state, merged_at, issue_number, engineer, pr_updated_at, linked_at)
         VALUES ('b/1-again', 1, 'T', 'MERGED', '2026-10-10T08:00:00Z', NULL, 'alice', '2026-10-10T08:00:00Z', 0)`,
      ).run();
    });

    it('an engineer chosen keeps only their pull requests, one pull request with two linked branches counted once', async () => {
      expect(pointsOf(await theTrendPage('?period=7d&engineer=alice'), 'Total')).toEqual([['10 Oct 2026', '30m']]);
      expect(pointsOf(await theTrendPage('?period=7d&engineer=bob'), 'Total')).toEqual([['10 Oct 2026', '1h 40m']]);
    });

    it('Unattributed keeps only the pull requests no link claims', async () => {
      expect(pointsOf(await theTrendPage('?period=7d&engineer=~unattributed'), 'Total')).toEqual([['11 Oct 2026', '40m']]);
    });

    it.each([['category=building'], ['model=claude-opus-4-8'], ['who=subagents']])('the %s filter leaves the chart as it was while the cost chart narrows', async (filter) => {
      const plain = await theTrendPage('?period=7d');
      const narrowed = await theTrendPage(`?period=7d&${filter}`);

      const chart = (html: string) => /<svg.*?<\/svg>/s.exec(timePanel(html))![0];
      expect(chart(narrowed)).toBe(chart(plain));
      expect(panel(narrowed, 'cost-per-line')).not.toBe(panel(plain, 'cost-per-line'));
    });

    it('its explanation says which filters narrow it', async () => {
      const explanation = /<div id="x-harness-time" popover="manual" class="explain-pop">.*?<\/div>/s.exec(await theTrendPage())![0].replace(/<[^>]+>/g, '');

      expect(explanation).toContain('Only the period and the Engineer filter narrow it; Phase, Model and Requests');
    });
  });
});

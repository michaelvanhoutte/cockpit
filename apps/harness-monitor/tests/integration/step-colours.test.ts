import { beforeEach, describe, expect, it, vi } from 'vitest';
import { linked, pullRequest } from './github-support';
import { GREY, panelOf, slot, swatches } from './series-colours';
import { costRows, emptyTheDatabase, merged, pullRequestFigures, send, spend, theExport, thePage, thePullRequest, theTrendPage, whereItWent, withPrices } from './support';

beforeEach(async () => {
  await emptyTheDatabase();
  await withPrices();
});

const TEAL = slot(4);

/** One day of every phase at $1, $2, $3 and so on in the order given, with CI reviews apart from Code review. */
const everyPhase = () =>
  send([
    spend('a', 1, { branch: 'b/10', category: 'process-review' }),
    spend('b', 2, { branch: 'b/10', category: 'scoping-planning' }),
    spend('c', 3, { branch: 'b/10', category: 'building' }),
    spend('d', 4, { branch: 'b/10', category: 'local-code-review' }),
    spend('e', 5, { branch: 'b/10', category: 'local-security-review' }),
    spend('f', 6, { branch: 'b/10', category: 'after-push' }),
    spend('g', 7, { branch: 'b/10', category: 'ci-reviews' }),
    spend('h', 8, { branch: 'b/10', category: 'outside-process' }),
    spend('i', 9, { branch: 'b/10', category: 'building', time: '2026-09-20T12:00:00Z' }),
  ]);

/** A per-day chart's lines: key, stroke and the title of the first point. */
const linesOf = (html: string, chart: string) =>
  [...panelOf(html, chart).matchAll(/<g data-line="([^"]*)"><polyline [^>]*stroke="([^"]*)"[^>]*\/>(?:(?:<a [^>]*>)?<circle [^>]*><title>(.*?)<\/title>)?/g)].map((m) => [m[1]!, m[2]!, m[3] ?? '']);

describe('Harness Monitor', () => {
  describe('a step has one colour on every page that draws it', () => {
    it('Claude Code costs by phase draws each phase in its step’s colour: the bar, its key, each row’s bar and the per-day lines', async () => {
      await everyPhase();
      await linked(pullRequest({ number: 10, title: 'All of it', headRefName: 'b/10' }));
      const steps = [
        ['Process review', slot(8)],
        ['Scoping & planning', slot(7)],
        ['Building', slot(1)],
        ['Code review', TEAL],
        ['Local security review', slot(3)],
        ['After push', slot(6)],
        ['Outside the process', GREY],
        ['Unphased', GREY],
      ];

      const html = await thePage('?period=all&group=day');

      expect(swatches(panelOf(html, 'where'))).toEqual(steps);
      expect(linesOf(html, 'perday').filter(([key]) => key !== 'total').map(([key]) => key)).toEqual(['process-review', 'scoping-planning', 'building', 'local-code-review', 'local-security-review', 'after-push', 'outside-process', 'unphased']);
      expect(linesOf(html, 'perday').filter(([key]) => key !== 'total').map(([, stroke]) => stroke)).toEqual(steps.map(([, colour]) => colour));
      const prRow = costRows(await thePage('?period=all'))[0]!;
      expect(prRow.colours).toBe('Process review $1.00 · Scoping & planning $2.00 · Building $3.00 · Code review $11.00 · Local security review $5.00 · After push $6.00 · Outside the process $8.00 · Unphased $9.00');
    });

    it('Harness trend’s cost chart draws the same phases in the same colours, CI reviews inside Code review', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-14T12:00:00Z') });
      // Two weeks, so each line is a drawn segment rather than a lone dot.
      for (const [i, day] of ['2026-10-06', '2026-10-13'].entries()) {
        await send([
          spend(`a${i}`, 2, { time: `${day}T10:00:00Z`, branch: `b/${i + 1}`, sessionId: `s${i}` }),
          spend(`b${i}`, 1, { time: `${day}T10:30:00Z`, branch: `b/${i + 1}`, sessionId: `s${i}`, category: 'local-code-review' }),
          spend(`c${i}`, 3, { time: `${day}T11:00:00Z`, branch: `b/${i + 1}`, sessionId: `s${i}`, category: 'ci-reviews' }),
          spend(`d${i}`, 1, { time: `${day}T11:30:00Z`, branch: `b/${i + 1}`, sessionId: `s${i}`, category: 'local-security-review' }),
        ]);
        await merged(i + 1, `${day}T12:00:00Z`, 1000);
      }

      const html = await theTrendPage('?period=all');
      vi.useRealTimers();
      const panel = panelOf(html, 'cost-per-line');
      const lines = [...panel.matchAll(/<g data-line="([^"]*)"><polyline [^>]*stroke="([^"]*)"/g)].map((m) => [m[1], m[2]]);

      expect(lines).toEqual([
        ['total', 'var(--ink-strong)'],
        ['building', slot(1)],
        ['local-code-review', TEAL],
        ['local-security-review', slot(3)],
      ]);
      // The $1 and the $3 of reviews on 1,000 lines, drawn as one Code review line of $4.00.
      expect(panel).toContain('Code review');
      expect(panel).toContain('$4.00');
      expect(panel).not.toContain('CI reviews');
    });

    it('a pull request’s own page draws CI reviews in Code review’s teal, still as its own phase', async () => {
      await send([spend('a', 2, { branch: 'b/10', category: 'ci-reviews' }), spend('b', 1, { branch: 'b/10', category: 'local-code-review' })]);
      await linked(pullRequest({ number: 10, title: 'Reviewed', headRefName: 'b/10' }));

      const html = await (await thePullRequest(10, '?period=all')).text();

      expect(pullRequestFigures(html).categories.filter((c) => c.amount !== '$0.00').map((c) => [c.name, c.amount])).toEqual([['Local code review', '$1.00'], ['CI reviews', '$2.00']]);
      const named = [...html.matchAll(/<div class="cat-name"><span class="swatch" style="background:([^"]*)" aria-hidden="true"><\/span>(.*?)<\/div>/g)].map((m) => [m[2], m[1]]);
      expect(named.filter(([name]) => name === 'Local code review' || name === 'CI reviews')).toEqual([['Local code review', TEAL], ['CI reviews', TEAL]]);
    });

    it('colouring by engineer or model is unchanged', async () => {
      await send([spend('a', 2, { branch: 'b/10' })]);
      await linked(pullRequest({ number: 10, title: 'Mine', headRefName: 'b/10' }));

      const bar = whereItWent(await thePage('?period=all&split=model'));

      expect(bar.bar).toBe('claude-sonnet-5 $2.00');
      expect(swatches(panelOf(await thePage('?period=all&split=model'), 'where'))).toEqual([['claude-sonnet-5', slot(1)]]);
    });
  });

  describe('CI reviews counts inside Code review wherever phases are drawn, and nowhere else', () => {
    it('one Code review series holds the sum, in the bar, its key and each row', async () => {
      await send([spend('a', 4, { branch: 'b/10', category: 'local-code-review' }), spend('b', 3, { branch: 'b/10', category: 'ci-reviews' })]);
      await linked(pullRequest({ number: 10, title: 'Reviewed', headRefName: 'b/10' }));

      const html = await thePage('?period=all');

      expect(whereItWent(html).bar).toBe('Process review $0.00, Scoping & planning $0.00, Building $0.00, Code review $7.00, Local security review $0.00, After push $0.00, Outside the process $0.00');
      expect(costRows(html)[0]!.colours).toBe('Code review $7.00');
    });

    it('with only CI reviews, Code review shows its amount', async () => {
      await send([spend('a', 3, { branch: 'b/10', category: 'ci-reviews' })]);
      await linked(pullRequest({ number: 10, title: 'Reviewed', headRefName: 'b/10' }));

      const html = await thePage('?period=all');

      expect(whereItWent(html).bar).toContain('Code review $3.00');
      expect(costRows(html)[0]!.colours).toBe('Code review $3.00');
    });

    it('the Phase filter still offers both, choosing CI reviews leaves Code review, and the export names the stored phase', async () => {
      await send([spend('a', 4, { branch: 'b/10', category: 'local-code-review' }), spend('b', 3, { branch: 'b/10', category: 'ci-reviews' })]);
      await linked(pullRequest({ number: 10, title: 'Reviewed', headRefName: 'b/10' }));

      const html = await thePage('?period=all&category=ci-reviews');
      const offered = [...(/<select[^>]*name="category".*?<\/select>/s.exec(await thePage('?period=all'))?.[0] ?? '').matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);

      expect(offered).toEqual(expect.arrayContaining(['local-code-review', 'ci-reviews']));
      expect(whereItWent(html).bar).toBe('Code review $3.00');
      const exported = await theExport('?period=all');
      expect(exported.rows.map((r) => r[exported.header.indexOf('category')]).sort()).toEqual(['ci-reviews', 'local-code-review']);
    });
  });

  describe('the greys stack last and keep their own names', () => {
    it('Unphased is not listed in a period that holds none; Outside the process is last', async () => {
      await send([spend('a', 2, { branch: 'b/10', category: 'building' }), spend('b', 1, { branch: 'b/10', category: 'outside-process' })]);
      await linked(pullRequest({ number: 10, title: 'Out', headRefName: 'b/10' }));

      const names = swatches(panelOf(await thePage('?period=all'), 'where')).map(([name]) => name);

      expect(names).not.toContain('Unphased');
      expect(names.at(-1)).toBe('Outside the process');
    });
  });
});


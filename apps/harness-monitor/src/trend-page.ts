import { HARNESS_PARTS, PERIODS, type Period, type TrendPage, trendQueryString, type TrendView } from './costs';
import { hm } from './cycle-time-report';
import { LEAD_MORE, WHAT } from './costs-explain';
import { EXPLAIN_SCRIPT, EXPLAIN_STYLE, explain, lead, type Explanation } from './explain';
import { inline, questionOf, sentenceForm, shell } from './look';
import { STEP, VIOLET } from './palette';
import { compact, COLOURS, dollars, number, onlyFilters, PERIOD_WORDS, trendChart, trendOf, trendWords } from './page';
import { section } from './report';
import { type Category } from './validate';

/** The Harness trend page's controls: the period, then the costs page's "Only" filters, each narrowing the charts as it does there. */
function controls(page: TrendPage): string {
  const periods = (Object.keys(PERIODS) as Period[]).map((p): [string, string] => [p, PERIOD_WORDS[p]]);
  // Changing the period or a filter reloads the page, so the cost chart's view rides along in the form.
  const hidden = (page.view.lines === 'total' ? '<input type="hidden" name="lines" value="total">' : '') + (page.view.time === 'part' ? '<input type="hidden" name="time" value="part">' : '');
  return sentenceForm('/harness-trend', `Show the trend over ${inline('period', 'Period', periods, page.query.period)}`, onlyFilters(page), [], hidden);
}

/** A Total / By … switch: two links that keep the period, every filter and the other chart's view, the current one marked. */
function switchOf(label: string, query: TrendPage['query'], current: boolean, to: [TrendView, TrendView], names: [string, string]): string {
  const link = (text: string, at: TrendView, on: boolean) => `<a href="/harness-trend${trendQueryString(query, at)}"${on ? ' aria-current="true"' : ''}>${text}</a>`;
  return `<span class="lines-switch" role="group" aria-label="${label} shows">${link(names[0], to[0], current)}${link(names[1], to[1], !current)}</span>`;
}

/** The cost chart's switch, Total / By phase. */
function linesSwitch({ query, view }: TrendPage, total: boolean): string {
  return switchOf('Cost per 1,000 lines changed', query, total, [{ ...view, lines: 'total' }, { ...view, lines: 'phase' }], ['Total', 'By phase']);
}

/** The time chart's switch, Total / By part. */
function timeSwitch({ query, view }: TrendPage): string {
  return switchOf('Time in the harness', query, view.time === 'total', [{ ...view, time: 'total' }, { ...view, time: 'part' }], ['Total', 'By part']);
}

/** One panel per chart: its title and explanation on the band, then the trend's words and any `extra` beside them. */
function panel(id: string, title: string, what: Explanation, words: string, chart: string, extra = ''): string {
  const aside = (words === '' ? '' : `<span class="trend-words">${words}</span>`) + extra;
  return section(id, title, aside, `<div class="well pad">${chart}</div>`, 'panel', explain(id, title, what));
}

/** Each part of time in the harness in its step's one colour. */
const PART_COLOUR = { 'code-review': STEP.codeReview, 'security-review': STEP.securityReview, test: STEP.tests, browser: STEP.browserPass, ci: STEP.ci } as const;

/** Time in the harness, starting context, pull request size and cost per 1,000 lines changed, each a panel with its trend line and the line's change in words. */
function charts(page: TrendPage): string {
  const { trends: t } = page;
  const { period, category } = page.query;
  // One phase chosen leaves the chart a single line, so there is nothing to switch.
  const total = page.view.lines === 'total' && category === null;
  const ink = VIOLET;
  // Phase lines sit beside the total, which the fit follows; with one phase chosen it follows that phase.
  const costKey = category ?? 'total';
  // Each fit is worked out once, so the words and the line drawn can never disagree.
  const fits = {
    startingContext: trendOf(t.startingContext),
    prSize: trendOf(t.prSize),
    costPerLine: trendOf(t.costPerThousandLines.find((l) => l.key === costKey)?.values ?? []),
  };
  const byPart = page.view.time === 'part';
  const harnessFit = trendOf(t.harnessTime.total);
  return [
    panel(
      'harness-time',
      'Time in the harness, a pull request',
      WHAT.harnessTime,
      trendWords(harnessFit, period),
      trendChart(t, {
        id: 'harness-time',
        title: 'Time in the harness, a pull request',
        what: WHAT.harnessTime,
        bare: true,
        fit: harnessFit,
        // Dashed means "the median of the total" while the parts sit beside it; alone, the total is solid.
        lines: [
          { key: 'total', label: 'Total', values: t.harnessTime.total, colour: 'var(--ink-strong)', dash: byPart },
          ...(byPart ? t.harnessTime.parts.map((l) => ({ ...l, colour: PART_COLOUR[l.key as (typeof HARNESS_PARTS)[number][0]] })) : []),
        ],
        value: hm,
        axis: hm,
      }),
      timeSwitch(page),
    ),
    panel(
      'starting-context',
      'Starting context',
      WHAT.startingContext,
      trendWords(fits.startingContext, period),
      trendChart(t, {
        id: 'starting-context',
        title: 'Starting context',
        what: WHAT.startingContext,
        bare: true,
        fit: fits.startingContext,
        lines: [{ key: 'starting-context', label: 'Starting context', values: t.startingContext, colour: ink }],
        value: (n) => `${number(n)} tokens`,
        axis: compact,
      }),
    ),
    panel(
      'pull-request-size',
      'Pull request size',
      WHAT.prSize,
      trendWords(fits.prSize, period),
      trendChart(t, {
        id: 'pull-request-size',
        title: 'Pull request size',
        what: WHAT.prSize,
        bare: true,
        fit: fits.prSize,
        lines: [{ key: 'pull-request-size', label: 'Lines changed', values: t.prSize, colour: ink }],
        value: (n) => `${number(n)} lines`,
        axis: compact,
      }),
    ),
    panel(
      'cost-per-line',
      'Cost per 1,000 lines changed',
      WHAT.costPerLine,
      trendWords(fits.costPerLine, period),
      trendChart(t, {
        id: 'cost-per-line',
        title: 'Cost per 1,000 lines changed',
        what: WHAT.costPerLine,
        bare: true,
        fit: fits.costPerLine,
        // Dashed means "the sum" while phase lines sit beside it; alone, the total is solid.
        lines: t.costPerThousandLines.filter((l) => !total || l.key === 'total').map((l) => (l.key === 'total' ? { ...l, colour: 'var(--ink-strong)', dash: !total } : { ...l, colour: COLOURS[l.key as Category] })),
        value: dollars,
        axis: dollars,
      }),
      category === null ? linesSwitch(page, total) : '',
    ),
  ].join('\n');
}

/** The public page: whether the same work is getting dearer. Counts and dollars only. */
export function renderTrendPage(page: TrendPage, now = Date.now()): string {
  const body = ['<h1 class="sr-only">Harness trend</h1>', lead(questionOf('harness-trend'), LEAD_MORE), charts(page), EXPLAIN_SCRIPT].join('\n');
  return shell({ current: 'harness-trend', controls: controls(page), body, style: EXPLAIN_STYLE + SWITCH_STYLE }, now);
}

const SWITCH_STYLE = `.trend-words{color:var(--trend-ink);font-weight:600;font-size:13px;white-space:nowrap}
.lines-switch{margin-left:auto;padding-left:12px;display:inline-flex;flex-shrink:0}
.lines-switch a{padding:3px 10px;border:1px solid color-mix(in srgb,var(--shade) 24%,transparent);font-size:12px;color:var(--ink-soft);text-decoration:none;white-space:nowrap}
.lines-switch a:first-child{border-radius:var(--radius-sm) 0 0 var(--radius-sm)}
.lines-switch a:last-child{margin-left:-1px;border-radius:0 var(--radius-sm) var(--radius-sm) 0}
.lines-switch a:hover{color:var(--ink-strong)}
.lines-switch a[aria-current]{background:var(--bar);border-color:var(--bar);color:var(--chrome-ink);font-weight:600}
.lines-switch a:focus-visible{outline:2px solid var(--accent-deep);outline-offset:2px}`;

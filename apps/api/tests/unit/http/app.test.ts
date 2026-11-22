import { describe, expect, it } from 'vitest';
import app, { worthReporting } from '../../../src/http/app.js';

/**
 * Unit level, because none of this needs a real dependency to be proved.
 *
 * For the reporting rule it is also the *only* level it can be proved at. The
 * obvious test — hold a stream open, drop the listener, assert nothing was
 * reported — was written first and thrown away: it passed identically with the
 * handler, without the handler, and with the handler's guard removed. Under the
 * test runner, cancelling a reader does not tear down the work in flight the way
 * a real listener leaving does under `wrangler dev`, so the error never arose
 * and the test could not fail. It read as coverage while proving nothing.
 *
 * That the teardown reaches the decision at all is workerd's behaviour, and is
 * verified by running the app: before this, a `wrangler dev` session logged
 * twelve `Uncaught Error: Network connection lost` from ordinary closed tabs.
 */
describe('Offline', () => {
  describe('closing the app while it is listening for changes is not an error', () => {
    const situations = [
      { situation: 'the listener has gone away', aborted: true, closed: false, reported: false },
      { situation: 'the stream has already ended', aborted: false, closed: true, reported: false },
      {
        situation: 'something went wrong while someone was still listening',
        aborted: false,
        closed: false,
        reported: true,
      },
    ];

    it.each(situations)('$situation', ({ aborted, closed, reported }) => {
      expect(worthReporting({ aborted, closed })).toBe(reported);
    });
  });
});

/**
 * Unit level, because building the description reads only the routes' own
 * schemas; `/v1/openapi.json` answers with exactly this document.
 */
describe('Across the app', () => {
  it('the description of every request the API answers can be built, the refused fields included', () => {
    const document = app.getOpenAPI31Document({ openapi: '3.1.0', info: { title: 'Cockpit API', version: '0.0.0' } });

    expect(Object.keys(document.paths ?? {})).toContain('/v1/commands/set_panel_settings');
  });
});

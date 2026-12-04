import { describe, expect, it } from 'vitest';
import { SERVER_INSTRUCTIONS } from '../../../src/mcp/create-item.js';
import { readReport, reportRunTool } from '../../../src/mcp/report-run.js';

/**
 * L1: how a report on a sent Run is read, and what the tool tells the app
 * ("Follow on the row what Claude reports back", issue 1160; "Send to Claude: a
 * finished or dropped task never reaches the Item", issue 2142). Whose Run it
 * may touch, and what it writes, is tests/integration/http/report-by-conversation.test.ts's.
 */

const RUN = '018f0000-0000-7000-9000-000000000001';
const CONVERSATION = '4b7b0c5e-3f0e-4a58-9d57-6f1e0c1f6a10';

describe('Agents', () => {
  describe('a report is read before anything is stored', () => {
    it('keeps a stage, both links and a note that are safe', () => {
      expect(
        readReport({
          run: RUN,
          stage: 'ready',
          session_url: 'https://claude.ai/code/session_01',
          result_url: 'https://example.com/draft',
          note: 'Two drafts',
        }),
      ).toEqual({
        ok: true,
        runId: RUN,
        conversationId: null,
        stage: 'ready',
        sessionUrl: 'https://claude.ai/code/session_01',
        resultUrl: 'https://example.com/draft',
        note: 'Two drafts',
      });
    });

    it.each([
      { situation: 'a run id that is no id', args: { run: 'the-run', stage: 'on_it' }, names: 'run id' },
      { situation: 'a conversation id that is no id', args: { session: 'my-session', stage: 'done' }, names: 'CLAUDE_CODE_SESSION_ID' },
      { situation: 'a stage Cockpit does not take', args: { run: RUN, stage: 'sent' }, names: '"on_it", "ready", "needs_you", "done", "dropped"' },
      { situation: 'a session link off claude.ai', args: { run: RUN, stage: 'on_it', session_url: 'https://example.com/s' }, names: 'claude.ai' },
      { situation: 'a desktop id that is not local_ and an id', args: { run: RUN, stage: 'on_it', desktop: 'session_01' }, names: 'CLAUDE_CODE_HOST_SESSION_ID' },
      { situation: 'a folder that is relative', args: { run: RUN, stage: 'on_it', folder: 'repos\\cockpit' }, names: 'absolute path' },
      { situation: 'a folder with a line break at its end', args: { run: RUN, stage: 'on_it', folder: 'C:\\GitHub\\Cockpit\n' }, names: 'no control, invisible' },
      { situation: 'a folder with a null byte in it', args: { run: RUN, stage: 'on_it', folder: '/home/me\u0000/x' }, names: 'no control, invisible' },
      { situation: 'a folder over 1,000 characters', args: { run: RUN, stage: 'on_it', folder: '/' + 'a'.repeat(1_000) }, names: '1,000' },
      { situation: 'a network share', args: { run: RUN, stage: 'on_it', folder: '\\\\evil.example\\x\\Cockpit' }, names: 'not a network share' },
      { situation: 'a folder that is not text', args: { run: RUN, stage: 'on_it', folder: 42 }, names: 'absolute path' },
      { situation: 'a result link that is a file', args: { run: RUN, stage: 'ready', result_url: 'file:///etc/passwd' }, names: 'https' },
      { situation: 'a result link that is javascript', args: { run: RUN, stage: 'ready', result_url: 'javascript:alert(1)' }, names: 'https' },
      { situation: 'a result link that is plain http', args: { run: RUN, stage: 'ready', result_url: 'http://example.com/x' }, names: 'https' },
      { situation: 'a link over 2,048 characters', args: { run: RUN, stage: 'ready', result_url: 'https://example.com/' + 'a'.repeat(2_048) }, names: '2,048' },
      { situation: 'a note over 1,000 characters', args: { run: RUN, stage: 'ready', note: 'n'.repeat(1_001) }, names: '1,000' },
      { situation: 'an outcome on a stage that is not Dropped', args: { session: CONVERSATION, stage: 'done', outcome: 'not_doing' }, names: 'stage "dropped"' },
      { situation: 'an ending without not_doing', args: { session: CONVERSATION, stage: 'dropped', ending: 'Cancelled' }, names: 'outcome "not_doing"' },
    ])('refuses $situation, saying what would do', ({ args, names }) => {
      const read = readReport(args);

      expect(read).toMatchObject({ ok: false, refusal: expect.stringContaining(names) });
    });

    it('refuses a report naming neither the run nor the conversation, naming both', () => {
      expect(readReport({ stage: 'on_it' })).toMatchObject({
        ok: false,
        refusal: expect.stringMatching(/session.*run/),
      });
    });

    it('keeps the first report’s run, conversation and the desktop address that opens the session', () => {
      expect(readReport({ run: RUN, session: CONVERSATION.toUpperCase(), desktop: 'local_8d2c-41ab', stage: 'on_it' })).toEqual({
        ok: true,
        runId: RUN,
        conversationId: CONVERSATION,
        stage: 'on_it',
        sessionUrl: 'claude://claude.ai/epitaxy/local_8d2c-41ab',
      });
    });

    it.each([
      { situation: 'a Windows drive', folder: 'C:\\GitHub\\Cockpit\\.claude\\worktrees\\x' },
      { situation: 'a POSIX path', folder: ' /home/me/cockpit ' },
    ])('keeps the folder of the first report: $situation', ({ folder }) => {
      expect(readReport({ run: RUN, stage: 'on_it', folder })).toMatchObject({ ok: true, folder: folder.trim() });
    });

    it('reads no folder of a later stage, and refuses nothing for one', () => {
      expect(readReport({ session: CONVERSATION, stage: 'done', folder: '.' })).toEqual({ ok: true, runId: null, conversationId: CONVERSATION, stage: 'done' });
    });

    it('takes a blank folder as none', () => {
      expect(readReport({ run: RUN, stage: 'on_it', folder: '  ' })).toEqual({ ok: true, runId: RUN, conversationId: null, stage: 'on_it' });
    });

    it('takes a later report with the conversation alone', () => {
      expect(readReport({ session: CONVERSATION, stage: 'done' })).toEqual({
        ok: true,
        runId: null,
        conversationId: CONVERSATION,
        stage: 'done',
      });
    });

    it('keeps what a dropped task was dropped for', () => {
      expect(readReport({ session: CONVERSATION, stage: 'dropped', outcome: 'not_doing', ending: ' Cancelled ' })).toMatchObject({
        ok: true,
        outcome: 'not_doing',
        ending: 'Cancelled',
      });
    });
  });

  describe('a Needs you report must say what Claude is asking', () => {
    it.each([
      { situation: 'no note', args: { run: RUN, stage: 'needs_you' }, accepted: false },
      { situation: 'a blank note', args: { run: RUN, stage: 'needs_you', note: '   ' }, accepted: false },
      { situation: 'a question', args: { run: RUN, stage: 'needs_you', note: 'Which tenancy?' }, accepted: true },
      { situation: 'On it and no note', args: { run: RUN, stage: 'on_it' }, accepted: true },
      { situation: 'Ready and no note', args: { run: RUN, stage: 'ready' }, accepted: true },
    ])('with $situation it is read as accepted: $accepted', ({ args, accepted }) => {
      expect(readReport(args).ok).toBe(accepted);
    });

    it('tells Claude to send the question as the note, and the description says the same', () => {
      expect(readReport({ run: RUN, stage: 'needs_you' })).toMatchObject({
        ok: false,
        refusal: expect.stringContaining('send the question as the note'),
      });
      expect(reportRunTool().description).toContain('refused without one');
    });
  });

  describe('the rule to report reaches a session that never got the server’s instructions', () => {
    it('is in the tool’s own description: the first call’s fields, and that later calls need the conversation alone', () => {
      const { description } = reportRunTool();

      expect(description).toContain('First call, as your first step: stage "on_it" with run');
      expect(description).toContain('CLAUDE_CODE_SESSION_ID');
      expect(description).toContain('CLAUDE_CODE_HOST_SESSION_ID');
      expect(description).toContain('folder (the absolute path of the folder you are working in)');
      expect(description).toContain('Every later call needs only session');
      expect(description).toContain('"done"');
      expect(description).toContain('"dropped"');
    });
  });

  describe('the server’s instructions carry the rule to report as well', () => {
    it('says to report first with the run id and the conversation id, and again as the task stands', () => {
      expect(SERVER_INSTRUCTIONS).toContain('call report_run as your first step with that run id and your conversation id');
      expect(SERVER_INSTRUCTIONS).toContain('needs_you, ready, done or dropped');
    });
  });

  describe('the tool tells the app what it may change', () => {
    it('offers only the run, the conversation, where it works, the stage, what a drop meant, two links and a note', () => {
      const tool = reportRunTool();

      expect([tool.name, Object.keys(tool.inputSchema.properties), tool.inputSchema.required]).toEqual([
        'report_run',
        ['run', 'session', 'desktop', 'folder', 'stage', 'outcome', 'ending', 'session_url', 'result_url', 'note'],
        ['stage'],
      ]);
    });
  });
});

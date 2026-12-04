import {
  CLAUDE_FOLDER_LIMIT,
  CLAUDE_DROP_OUTCOMES,
  CLAUDE_REPORT_STAGES,
  REPORT_LINK_LIMIT,
  NEEDS_YOU_WITHOUT_A_QUESTION,
  REPORT_NOTE_LIMIT,
  claudeDesktopSessionLink,
  claudeFolderRefusal,
  claudeResultLink,
  claudeSessionLink,
  reportSaysWhatItNeeds,
  type ClaudeDropOutcome,
  type ClaudeReportStage,
} from '@cockpit/shared';
import type { ToolDefinition } from './create-item.js';

/**
 * The tool Cowork or Claude Code reports a Run's progress with ("Follow on the
 * row what Claude reports back", issue 1160; "Send to Claude: a finished or
 * dropped task never reaches the Item", issue 2142): what it is called, what it
 * says it does, and how its arguments are read. Pure, and proved at L1
 * (tests/unit/mcp/report-run.test.ts); whose Run it may touch is the account's
 * (`command-service.ts`), proved at L2.
 *
 * **The rule to report is in the description** as well as in the server's
 * instructions, since a session on the claude.ai connector was seen with the
 * tool's description and without the server's instructions ("Send to Claude: the prompt adds instructions nobody asked for…", issue 2109).
 */

export const REPORT_RUN = 'report_run';

export function reportRunTool(): ToolDefinition {
  return {
    name: REPORT_RUN,
    description: [
      "Report how a task Cockpit sent you stands, so the user's Cockpit shows it on the item.",
      'First call, as your first step: stage "on_it" with run (the run id the prompt names), session (your conversation id, the value of the environment variable CLAUDE_CODE_SESSION_ID), desktop (the value of CLAUDE_CODE_HOST_SESSION_ID, if it is set) and folder (the absolute path of the folder you are working in).',
      'Every later call needs only session, read again from the environment, so you never need to remember the run id:',
      '"needs_you" when you need an answer (the note is the question, and it is refused without one), "ready" when a result waits on the user (a draft to send, a pull request to review), "done" once the whole task is finished (for code: the pull request merged), which marks the item Done, and "dropped" when the user cancels or abandons the task: give outcome "not_doing" only if the user said explicitly that it should not be done at all (the item becomes Done, and if its Panels offer endings, such as Cancelled, Cockpit names them and you send again with ending set to the one nearest what the user said), otherwise leave outcome out and the item goes back to To do.',
      'Nothing else about the item can be changed this way: no title, text, priority or due date.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        run: { type: 'string', description: 'The run id named in the prompt. Needed on the first call only.' },
        session: { type: 'string', description: 'Your conversation id: the environment variable CLAUDE_CODE_SESSION_ID. Needed on every call.' },
        desktop: {
          type: 'string',
          description: 'The environment variable CLAUDE_CODE_HOST_SESSION_ID (starts local_), if set. Lets the user open this session from Cockpit.',
        },
        folder: {
          type: 'string',
          maxLength: CLAUDE_FOLDER_LIMIT,
          description: 'On the first call: the absolute path of the repository or folder you are working in (the main checkout, not a worktree).',
        },
        stage: { type: 'string', enum: [...CLAUDE_REPORT_STAGES], description: 'Where the task stands.' },
        outcome: {
          type: 'string',
          enum: [...CLAUDE_DROP_OUTCOMES],
          description:
            'Only with stage "dropped": "not_doing" if the user said it should not be done at all (the item becomes Done); "later" or left out puts it back to To do.',
        },
        ending: { type: 'string', description: 'Only with outcome "not_doing": the name of the kind of Done to close the item with, one Cockpit named.' },
        session_url: {
          type: 'string',
          maxLength: REPORT_LINK_LIMIT,
          description: 'The https address of this session on claude.ai, so the user can open it.',
        },
        result_url: {
          type: 'string',
          maxLength: REPORT_LINK_LIMIT,
          description: 'An https link to what you made.',
        },
        note: {
          type: 'string',
          maxLength: REPORT_NOTE_LIMIT,
          description: 'A short note: what is ready, or the question you need answered.',
        },
      },
      required: ['stage'],
      additionalProperties: false,
    },
  };
}

export type ReadReport =
  | {
      ok: true;
      /** The run id the prompt named, on the first call; null on a later one. */
      runId: string | null;
      /** Claude's conversation id; null on a call that gave only the run id. */
      conversationId: string | null;
      stage: ClaudeReportStage;
      outcome?: ClaudeDropOutcome;
      ending?: string;
      /** Where the session works, as given: absolute and held to `claudeFolderRefusal`. Cut back to a repository where it is stored. */
      folder?: string;
      sessionUrl?: string;
      resultUrl?: string;
      note?: string;
    }
  | { ok: false; refusal: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads a call's arguments, refusing in words the model can act on. Nothing is stored that was not checked here. */
export function readReport(args: unknown): ReadReport {
  const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;

  const runGiven = given.run !== undefined && given.run !== null && given.run !== '';
  if (runGiven && (typeof given.run !== 'string' || !UUID.test(given.run.trim()))) {
    return { ok: false, refusal: 'run must be the run id the prompt names.' };
  }
  const sessionGiven = given.session !== undefined && given.session !== null && given.session !== '';
  if (sessionGiven && (typeof given.session !== 'string' || !UUID.test(given.session.trim()))) {
    return { ok: false, refusal: 'session must be your conversation id, the value of CLAUDE_CODE_SESSION_ID.' };
  }
  if (!runGiven && !sessionGiven) {
    return { ok: false, refusal: 'Give session (your conversation id, CLAUDE_CODE_SESSION_ID), and run as well on the first call.' };
  }
  const stage = CLAUDE_REPORT_STAGES.find((one) => one === given.stage);
  if (!stage) {
    return { ok: false, refusal: `stage must be one of ${CLAUDE_REPORT_STAGES.map((s) => `"${s}"`).join(', ')}.` };
  }

  const read: ReadReport = {
    ok: true,
    runId: runGiven ? (given.run as string).trim().toLowerCase() : null,
    conversationId: sessionGiven ? (given.session as string).trim().toLowerCase() : null,
    stage,
  };
  if (given.outcome !== undefined && given.outcome !== null && given.outcome !== '') {
    const outcome = CLAUDE_DROP_OUTCOMES.find((one) => one === given.outcome);
    if (stage !== 'dropped' || !outcome) {
      return { ok: false, refusal: 'outcome goes only with stage "dropped", and is "later" or "not_doing".' };
    }
    read.outcome = outcome;
  }
  if (typeof given.ending === 'string' && given.ending.trim() !== '') {
    if (read.outcome !== 'not_doing' || given.ending.length > 200) {
      return { ok: false, refusal: 'ending goes only with outcome "not_doing", as a name Cockpit gave.' };
    }
    read.ending = given.ending.trim();
  }
  if (stage === 'on_it' && given.folder !== undefined && given.folder !== null && given.folder !== '') {
    // Only *On it* reads a folder, so a later stage that repeats a bad one is not refused for it (and loses no status).
    // Read as given, so a line break at its end is refused and not trimmed away; a blank folder is none.
    const asked = typeof given.folder === 'string' ? given.folder : null;
    if (asked === null || asked.trim() !== '') {
      const refusal = asked === null ? claudeFolderRefusal('') : claudeFolderRefusal(asked);
      if (refusal) return { ok: false, refusal };
      read.folder = asked!.trim();
    }
  }
  if (given.session_url !== undefined) {
    const link = claudeSessionLink(given.session_url);
    if (!link) {
      return {
        ok: false,
        refusal: `session_url must be an https address on claude.ai, at most ${REPORT_LINK_LIMIT.toLocaleString('en')} characters.`,
      };
    }
    read.sessionUrl = link;
  }
  if (given.desktop !== undefined && given.desktop !== null && given.desktop !== '') {
    // The address that opens the session in the desktop app, which is kept in place of a web address.
    const link = claudeDesktopSessionLink(typeof given.desktop === 'string' ? given.desktop.trim() : null);
    if (!link) return { ok: false, refusal: 'desktop must be the value of CLAUDE_CODE_HOST_SESSION_ID, which starts local_.' };
    read.sessionUrl = link;
  }
  if (given.result_url !== undefined) {
    const link = claudeResultLink(given.result_url);
    if (!link) {
      return {
        ok: false,
        refusal: `result_url must be an https address, at most ${REPORT_LINK_LIMIT.toLocaleString('en')} characters.`,
      };
    }
    read.resultUrl = link;
  }
  if (given.note !== undefined) {
    if (typeof given.note !== 'string' || given.note.length > REPORT_NOTE_LIMIT) {
      return { ok: false, refusal: `note must be text of at most ${REPORT_NOTE_LIMIT.toLocaleString('en')} characters.` };
    }
    read.note = given.note;
  }
  if (!reportSaysWhatItNeeds({ stage, note: read.note })) return { ok: false, refusal: NEEDS_YOU_WITHOUT_A_QUESTION };
  return read;
}

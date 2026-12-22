import Anthropic from '@anthropic-ai/sdk';
import type { Env } from '../env.js';
import { callThrough, inRealTime, type CallAbout, type Outcome, type Recorder, type RetryPolicy, type Tokens, type Trigger } from '../gateway/attempts.js';
import { hasClaudeKey } from '../gateway/environment.js';
import { costOf } from '../gateway/prices.js';
import { recorderFor } from '../gateway/send.js';
import { buildCleanUpANote, NO_WORDS_MARKER } from './prompts/clean-up-a-note.v25.js';
import { buildSuggestAFiling, type FilingOffer, type NoteToFile } from './prompts/suggest-a-filing.v3.js';
import { buildResolveAPlace } from './prompts/resolve-a-place.v1.js';
import { buildSummariseAPage } from './prompts/summarise-a-page.v1.js';
import { readPage, type AnswerBlock, type PageRead } from './page-summary.js';
import { buildSummariseAStory } from './prompts/summarise-a-story.v2.js';
import { readStorySummary, type StorySummaryRead } from './story-summary.js';
import { buildSuggestPlaces, SUGGEST_PLACES_LIMITS, type PlacesToSuggestFor } from './prompts/suggest-places.v1.js';
import { buildSplitANewsletter, SPLIT_LIMITS as NEWSLETTER_SPLIT_LIMITS, type NewsletterToSplit } from './prompts/split-a-newsletter.v1.js';
import { buildChooseStories, CHOOSE_LIMITS, type StoriesToChooseAmong } from './prompts/choose-stories.v2.js';
import { readChoice, readProposals, readSplit as readNewsletterSplit, type ChoiceRead, type ProposalsRead, type SplitRead as NewsletterSplitRead } from './digest-answers.js';
import { standInChoice, standInProposals, standInSplit, standInStorySummary } from './digest-stand-in.js';
import { buildRestateAnItem, PICK_STARTS_OFFERED, RESTATE_LIMITS, type ItemToRestate, type StartToPick } from './prompts/restate-an-item.v2.js';
import { buildDraftAReply, REPLY_LIMITS, type ReplyBrief } from './prompts/draft-a-reply.v1.js';
import { buildMergeItems, type MergeBrief } from './prompts/merge-items.v1.js';
import { readMergedText, type MergeWritten } from './merge-text.js';
import { buildTidyADescription, type TidyBrief } from './prompts/tidy-a-description.v1.js';
import { readTidiedText, type TidyWritten } from './tidy-text.js';
import { buildRewriteADescription, type RewriteBrief } from './prompts/rewrite-a-description.v1.js';
import { buildProposeASplit, SPLIT_LIMITS, type SplitBrief } from './prompts/propose-a-split.v3.js';
import { readSplit, type SplitProposed } from './split-cards.js';
import { readReplyBody, type ReplyWritten } from './reply-body.js';
import { readRestatedItem, type ItemRestated } from './restated-item.js';
import { buildLabelAnAsk, LABEL_LIMITS, type AskToLabel } from './prompts/label-an-ask.v1.js';
import { readAskLabel, type AskLabelled } from './ask-label.js';
import { readPlace, readProposal, type PlaceRead, type ProposalRead } from './note-texts.js';
import { readFilingSuggestions, type FilingsRead } from './filing-suggestions.js';
import { AssistantBrokeOff, BrokenOffMidway, type AssistantAi, type AssistantAnswer, type AssistantAsk } from './assistant-ai.js';
import { standInAssistant } from './assistant-stand-in.js';
import { ASSISTANT_LIMITS, buildAssistant } from './prompts/assistant.v6.js';
import { tokensIn, tokensOutWhenStopped, tokensSent, type SaidPart } from '../domain/assistant.js';
import type { PlaceTreeWorkspace } from '../domain/spoken-path.js';
import type { CaptureDay } from '../domain/capture-day.js';
import type { TextCorrectionEntry, WhatStood } from '../domain/text-corrections.js';

export type { ChatRead, NoteTexts, PlaceRead, ProposalRead, ReadingCandidate } from './note-texts.js';
export type { FilingsRead } from './filing-suggestions.js';
export type { PageRead, PageSummary } from './page-summary.js';
export type { StorySummaryRead } from './story-summary.js';
export type { ProposalsRead } from './digest-answers.js';
export type { PlacesToSuggestFor } from './prompts/suggest-places.v1.js';
export type { FilingOffer, ItemOffered, NoteToFile, PanelOffered, SimilarNote } from './prompts/suggest-a-filing.v3.js';
export type { ItemToRestate, StartToPick } from './prompts/restate-an-item.v2.js';
export type { ItemRestated } from './restated-item.js';
export type { AskToLabel } from './prompts/label-an-ask.v1.js';
export type { AskLabelled } from './ask-label.js';
export type { ReplyBrief } from './prompts/draft-a-reply.v1.js';
export type { ReplyWritten } from './reply-body.js';
export type { MergeBrief } from './prompts/merge-items.v1.js';
export type { MergeWritten } from './merge-text.js';
export type { TidyBrief } from './prompts/tidy-a-description.v1.js';
export type { TidyWritten } from './tidy-text.js';
export type { RewriteBrief } from './prompts/rewrite-a-description.v1.js';
export type { SplitBrief } from './prompts/propose-a-split.v3.js';
export type { SplitProposed } from './split-cards.js';

/**
 * The prompt file each call is built from, as a record names it -
 * changed with the import above them when a prompt gets a new version.
 */
const CLEAN_UP_A_NOTE = 'clean-up-a-note.v25';
const SUGGEST_A_FILING = 'suggest-a-filing.v3';
const RESOLVE_A_PLACE = 'resolve-a-place.v1';
const RESTATE_AN_ITEM = 'restate-an-item.v2';
const LABEL_AN_ASK = 'label-an-ask.v1';
const ASSISTANT = 'assistant.v6';
const DRAFT_A_REPLY = 'draft-a-reply.v1';
const SUMMARISE_A_PAGE = 'summarise-a-page.v1';
const MERGE_ITEMS = 'merge-items.v1';
const TIDY_A_DESCRIPTION = 'tidy-a-description.v1';
const REWRITE_A_DESCRIPTION = 'rewrite-a-description.v1';

/** Room for the longest description a rewrite reads (`REWRITE_TEXT_READ`) written out again, with the reasoning the model does first. */
const REWRITE_TOKENS_OUT = 16_000;
const PROPOSE_A_SPLIT = 'propose-a-split.v3';
const SPLIT_A_NEWSLETTER = 'split-a-newsletter.v1';
const CHOOSE_STORIES = 'choose-stories.v2';
const SUGGEST_PLACES = 'suggest-places.v1';
const SUMMARISE_A_STORY = 'summarise-a-story.v2';

/** One image of a capture, as the clean-up is sent it: its type and its bytes in base64 ("Capture: a captured chat screenshot is never seen by the reading", issue 2149). */
export interface ImageToRead {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  base64: string;
}

/** Whom and what a call is for, as its record names it ("Record every Claude call Cockpit makes", issue 917). */
export interface CallFor {
  accountName: string;
  itemId: string | null;
  /** `null` for a job queued before what started it was carried on the message. */
  triggeredBy: Trigger | null;
}

/**
 * The AI layer behind a project-owned interface (architecture, "AI layer"):
 * takes domain values, returns domain values, so everything around it stays
 * testable with the model faked. Enrichment runs on ingest, in jobs; nothing a
 * person waits for waits on a model call but `writeAReply`, `proposeASplit`, `restateAnItem` and `labelAnAsk`, below.
 *
 * **No method that nothing reads back.** `summarizeFilingPatterns` wrote a
 * paragraph nothing ever read ("Drop the nightly filing summary, keep the
 * sentence you wrote", issue 392). What learning there is happens inside the
 * calls below, from the decision history and corrections they already read.
 *
 * `cleanUpNote` is a captured note being cleaned up into a title and a message
 * ("Clean up a captured note into a clear title and a fuller message", issue
 * 296), which also answers with the other ways the note could genuinely be
 * read ("Offer the other readings when a captured note says two things",
 * issue 297). Where it could be filed is `suggestFilings`'s, a call of its
 * own after it and again after each filing ("Inbox filing suggestions: a
 * waiting note only ever gets one Panel proposed", issue 2037). A correction
 * re-reads nothing: it shapes later captures only ("Cut what cleaning up a
 * captured note costs", issue 887).
 */
export interface AiService {
  /**
   * Reads a captured note and proposes what to call it and what it said, and
   * reads the priority, due date, place and next step it states. It no longer
   * chooses a Panel: `suggestFilings` ranks the ways it could be filed
   * ("Inbox filing suggestions: a waiting note only ever gets one Panel
   * proposed", issue 2037).
   *
   * `corrections` is every text this account corrected in the last 30 days,
   * oldest first, and `stood` is how many other proposals simply stood in
   * that same window, or `null` where fewer than 3 did - the evidence that
   * lets a proposal learn this person's own vocabulary rather than general
   * style ("Learn how you write from the titles you correct", issue 394;
   * "Cap the text-learning prompt to the last 30 days, and drop rules and
   * pinned examples as inputs", issue 451; `docs/text-learning.md`). Per
   * account, not per workspace.
   *
   * Answers a refusal rather than throwing for anything the model itself said:
   * an answer that will not parse or will not validate is a discarded proposal,
   * which the Item survives by keeping the text capture wrote. A call that
   * *fails* - no network, a 5xx, a rate limit - throws, because that is worth
   * retrying and a discarded proposal is not.
   *
   * `day` is the day the note was captured on, on the calendar of whoever
   * captured it, or null where no calendar is known - which leaves the due
   * date unasked for ("Read a due date you say when you capture, on your own
   * calendar", issue 1077).
   *
   * No Workspace name is shown: the answer's `place` is the words the note
   * said about where it goes, which `resolvePlace` reads ("File a capture on
   * the panels you name, read from the spoken path", issue 1116).
   *
   * `callFor` names whom the call is for in its record, never in the prompt.
   */
  cleanUpNote(
    capturedMessage: string,
    corrections: readonly TextCorrectionEntry[],
    stood: WhatStood | null,
    day: CaptureDay | null,
    callFor: CallFor,
    linkNames?: readonly string[],
    /**
     * The capture's images, in order, at most three: read as a chat where they are one, which sets who sent it and what they ask
     * ("Capture: a captured chat screenshot is never seen by the reading", issue 2149). A capture with none is asked as it was.
     */
    images?: readonly ImageToRead[],
  ): Promise<ProposalRead>;

  /**
   * Which names of `tree` a note's place words mean - the Workspaces the
   * capture may reach, their Dashboards and Panels, by name only (issue
   * 1116). Asked only where there are words. Refuses and throws on the same
   * terms as `cleanUpNote`.
   */
  resolvePlace(words: string, tree: readonly PlaceTreeWorkspace[], callFor: CallFor): Promise<PlaceRead>;

  /**
   * What the page or PDF at `link` says, read by Anthropic's web fetch and
   * summarised as a title, a gist and 3 to 5 bullets (`summarise-a-page.v1`,
   * "Capture link summaries", issue 1853). The call carries the link alone. An
   * answer outside the schema, or a page that cannot be read, answers
   * `notReadable`; a call that *fails* throws, as `cleanUpNote`'s does.
   */
  summarisePage(link: string, wordsBeside: string, callFor: CallFor): Promise<PageRead>;

  /**
   * Claude's answer to where a waiting note could be filed: up to three of
   * `offer`'s Panels, best first, then any open Items it plainly belongs inside
   * or with ("Inbox filing suggestions: the suggestion ignores where similar
   * notes sit and what Panels hold", issue 2128; `suggest-a-filing.v3`). The
   * caller applies the rules that make it the note's list (`settleFilings`).
   * An answer that is not the schema is discarded. Refuses and throws on the
   * same terms as `cleanUpNote`.
   */
  suggestFilings(note: NoteToFile, offer: FilingOffer, callFor: CallFor): Promise<FilingsRead>;

  /**
   * The Item's words restated more clearly, in their own language, with nothing
   * added ("Send to Claude: the prompt adds instructions nobody asked for…", issue
   * 2143). **A call a person waits on**, as `proposeASplit` is: cut off at 20
   * seconds and never repeated. A call that fails or passes the cut-off throws,
   * and the window uses the Item's own words.
   */
  restateAnItem(item: ItemToRestate, callFor: CallFor, starts?: readonly StartToPick[]): Promise<ItemRestated>;

  /**
   * What a send asked, in one word, reusing a label the person already has where
   * the ask is the same ("Send to Claude: a way of starting used on every send has
   * to be typed every time…", issue 2144). Asked after the link has opened, so no
   * one waits on it for anything but the offer that may follow: cut off at 15
   * seconds and never repeated. A call that fails or passes the cut-off throws, and
   * the send is offered nothing.
   */
  labelAnAsk(ask: AskToLabel, callFor: CallFor): Promise<AskLabelled>;

  /**
   * The body of an email, written as the person from the Item, the points they
   * typed and the conversation's latest messages ("Mail follow-up: Reply… in
   * Gmail makes an empty draft…", issue 1730). **A call a person waits
   * on**: held to 1,000 tokens out and cut off at 20 seconds, and **never
   * repeated**, since a retry would run past the cut-off. Answers a refusal
   * rather than throwing for anything the model itself said; a call that fails
   * or passes the cut-off throws, and no draft is made.
   */
  writeAReply(brief: ReplyBrief, callFor: CallFor): Promise<ReplyWritten>;

  /**
   * A Merge's description, joined from what its originals said ("Faithful
   * text", issue 2042): every fact kept, nothing added. Refuses and throws on
   * the same terms as `cleanUpNote`.
   */
  mergeItems(brief: MergeBrief, callFor: CallFor): Promise<MergeWritten>;

  /**
   * One Item's description tidied, keeping what it says and adding nothing ("Split: the new Items keep their fragments exactly as
   * cut…", issue 2120). Refuses and throws on the same terms as `cleanUpNote`.
   */
  tidyADescription(brief: TidyBrief, callFor: CallFor): Promise<TidyWritten>;

  /**
   * One Item's whole description written again, keeping every fact, with the words added at its end moved to the part they
   * are about (*Rewrite* on the Item's form, "Item form: a description can't be rewritten once words were added at its end…",
   * issue 2160). An answer cut off by the token limit is discarded, never stored. Refuses and throws on the same terms as
   * `cleanUpNote`.
   */
  rewriteADescription(brief: RewriteBrief, callFor: CallFor): Promise<TidyWritten>;

  /**
   * The parts an Item could be cut into, whole consecutive runs of its blocks
   * ("Brainstorming: a note holding several ideas can't be taken apart", issue
   * 1828; "Split: the window shows every paragraph twice…", issue 2118). **The
   * second call a person waits on**, cut off at 20 seconds and never repeated as
   * `writeAReply` is, with 2,000 tokens out. A call that fails or passes the
   * cut-off throws, and the dialog leaves the note uncut.
   */
  proposeASplit(brief: SplitBrief, callFor: CallFor): Promise<SplitProposed>;
}

/**
 * Whether this environment can enrich anything, and the service if it can.
 *
 * **Null rather than a no-op service.** An environment with no key must not
 * quietly succeed at doing nothing: the caller has to be able to say "there is
 * no key here" in the logs, and `/health` reports the same fact so an
 * environment that will never enrich anything says so out loud rather than
 * being discovered months later (docs/deployment.md, "Secrets and access").
 *
 * **Outside production a key with no recording token, or no address to send
 * the records to, counts as no key** (`gateway/environment.ts`): the call
 * would spend the key and leave no row.
 */
export function aiFor(env: Env): AiService | null {
  if (!env.ANTHROPIC_API_KEY || !hasClaudeKey(env)) return null;
  return new ClaudeAiService(env.ANTHROPIC_API_KEY, env.ANTHROPIC_WORKSPACE_ID, undefined, recorderFor(env));
}

/** What answers in the assistant's chat, or null where this environment has no key for Claude, as `aiFor` is. */
export function assistantAiFor(env: Env): AssistantAi | null {
  if (env.ASSISTANT_STAND_IN === 'true') return standInAssistant;
  if (!env.ANTHROPIC_API_KEY || !hasClaudeKey(env)) return null;
  return new ClaudeAiService(env.ANTHROPIC_API_KEY, env.ANTHROPIC_WORKSPACE_ID, undefined, recorderFor(env));
}

/**
 * What the reading digest asks of a model ("Reading digest: nothing reads the newsletters you added…", issue 2446). **The
 * morning's calls and the summary of a story are background calls**, so each keeps the gateway's retry, and the morning's are cut off at
 * their own time (`NEWSLETTER_SPLIT_LIMITS`, `CHOOSE_LIMITS`). A call that fails throws, for the queue to try again; an answer outside the schema,
 * or one Claude declined, is a discard. *Suggest places* is the one call a person waits on: see `suggestPlaces`.
 */
export interface DigestAi {
  /** One newsletter split into stories, each with the number of its article's link. `model` is for the proof (`pnpm digest:proof`), which compares two. */
  splitNewsletter(newsletter: NewsletterToSplit, callFor: CallFor, model?: string): Promise<NewsletterSplitRead>;
  /** The choice for every new story: whether it is picked, which earlier story it repeats, and its category. */
  chooseStories(brief: StoriesToChooseAmong, callFor: CallFor, model?: string): Promise<ChoiceRead>;
  /**
   * Places that fit what the person wrote, for *Suggest places* (`suggest-places.v1`, issue 2453). **A call a person waits on**: cut off at 20
   * seconds (or at `cutoffMs`, which only the backend suite sets, shorter) and never repeated, with no tools. A call that fails or passes the cut-off throws; an answer outside the schema, or one Claude declined, is a discard.
   */
  suggestPlaces(brief: PlacesToSuggestFor, callFor: CallFor, cutoffMs?: number): Promise<ProposalsRead>;
  /**
   * What the article at `address` says, read by Anthropic's web fetch and summarised for a picked web story (`summarise-a-story.v2`, issue 2453).
   * The call carries the address alone. A page that cannot be read, or an answer outside the schema, is `notReadable`; a call that fails throws, for the
   * queue to try again. `model` is for the comparison of two models on articles.
   */
  summariseAStory(address: string, callFor: CallFor, model?: string): Promise<StorySummaryRead>;
}

/**
 * What answers the reading digest's questions in this environment, or null where nothing can: **where `DIGEST_STAND_IN` is set
 * the stand-in answers them and no key is needed** (`digest-stand-in.ts`, issue 2440); otherwise the real model, which needs a key it
 * may spend (`hasClaudeKey`).
 */
export function digestAiFor(env: Env): DigestAi | null {
  if (env.DIGEST_STAND_IN === 'true') return standInDigestAi;
  if (!env.ANTHROPIC_API_KEY || !hasClaudeKey(env)) return null;
  return new ClaudeAiService(env.ANTHROPIC_API_KEY, env.ANTHROPIC_WORKSPACE_ID, undefined, recorderFor(env));
}

/** The hand-written answers of the two local stacks, in the shapes the real answers are read into. */
const standInDigestAi: DigestAi = {
  async splitNewsletter(newsletter) {
    return { stories: [...standInSplit(newsletter).stories] };
  },
  async chooseStories(brief) {
    const { stories } = standInChoice({
      atMost: brief.atMost,
      outsideAtMost: brief.outsideAtMost,
      categories: brief.categories,
      stories: brief.stories.map((story) => ({ title: story.title, ...(story.summary === null ? {} : { summary: story.summary }) })),
      earlier: brief.earlier,
    });
    return { entries: [...stories] };
  },
  async suggestPlaces(brief) {
    return { places: [...standInProposals(brief).places] };
  },
  async summariseAStory(address) {
    return standInStorySummary(address);
  },
};

/**
 * How Claude's failures are retried, now that the gateway does it rather than
 * the SDK, so each attempt is a record of its own: once, on what the SDK
 * itself retried - a connection that failed or timed out, and a 408, 409, 429
 * or 5xx unless the API said not to - after what the API asked for, or about
 * half a second.
 */
export const CLAUDE_RETRIES: RetryPolicy = {
  retries: 1,
  outcomeOf(error: unknown): Outcome {
    if (error instanceof Anthropic.APIConnectionTimeoutError) return { outcome: 'timed-out' };
    if (error instanceof Anthropic.APIError && error.status !== undefined) {
      return { outcome: 'error', status: error.status };
    }
    return { outcome: 'error', status: null };
  },
  retryAfter(error: unknown, attempt: number): number | null {
    if (error instanceof Anthropic.APIConnectionError) return backoff(attempt);
    if (!(error instanceof Anthropic.APIError) || error.status === undefined) return null;
    const told = error.headers?.get('x-should-retry');
    if (told === 'false') return null;
    const retryable = told === 'true' || [408, 409, 429].includes(error.status) || error.status >= 500;
    if (!retryable) return null;
    return askedFor(error.headers) ?? backoff(attempt);
  },
};

/**
 * A streamed call's: the same, but never again once the first words have arrived, which are on the screen by then. Until
 * then a stream that breaks is worth a second try too, and carries no status: Claude answered 200 before it failed.
 */
export const STREAM_RETRIES: RetryPolicy = {
  retries: CLAUDE_RETRIES.retries,
  outcomeOf: (error) => CLAUDE_RETRIES.outcomeOf(error instanceof BrokenOffMidway ? error.cause : error),
  retryAfter(error, attempt) {
    if (error instanceof BrokenOffMidway && error.final) return null;
    const cause = error instanceof BrokenOffMidway ? error.cause : error;
    const refused = cause instanceof Anthropic.APIError && cause.status !== undefined;
    const inTheStream = cause instanceof Anthropic.AnthropicError && !(cause instanceof Anthropic.APIUserAbortError) && !refused;
    return inTheStream ? backoff(attempt) : CLAUDE_RETRIES.retryAfter(cause, attempt);
  },
  usedBy: (error) => (error instanceof BrokenOffMidway ? error.used : null),
};

/** A wait that a stopped reply ends at once, so New conversation never sits out the minute Claude may ask for. */
function waitOrStop(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
    if (signal.aborted) done();
  });
}

/** What a failed answer asked to be waited for, in seconds or as a date, where it is a reasonable amount. */
function askedFor(headers: Headers | undefined): number | null {
  const after = headers?.get('retry-after') ?? '';
  const asked = [
    Number.parseFloat(headers?.get('retry-after-ms') ?? ''),
    Number.parseFloat(after) * 1000,
    Date.parse(after) - Date.now(),
  ].find((ms) => !Number.isNaN(ms));
  return asked !== undefined && asked >= 0 && asked < 60_000 ? asked : null;
}

/** The SDK's own default: half a second, doubling per attempt, with up to a quarter off. */
function backoff(attempt: number): number {
  return Math.min(500 * 2 ** (attempt - 1), 8_000) * (1 - Math.random() * 0.25);
}

/** The Claude-backed implementation. Constructed by `aiFor` and nowhere else. */
export class ClaudeAiService implements AiService, AssistantAi, DigestAi {
  readonly #client: Anthropic;
  readonly #onUsage: ((model: string, usage: Anthropic.Usage) => void) | undefined;
  readonly #record: Recorder;
  readonly #paidBy: CallAbout['paidBy'];

  /**
   * `onUsage` hears every successful call's model and token counts. Only the
   * contract tier passes one, to say what a prompt costs to run.
   *
   * `record` is handed every attempt's record; `aiFor` passes the one that
   * writes D1, and the contract tier, whose calls are not product usage,
   * passes none.
   */
  constructor(
    apiKey: string,
    workspaceId?: string,
    onUsage?: (model: string, usage: Anthropic.Usage) => void,
    record: Recorder = async () => {},
  ) {
    this.#onUsage = onUsage;
    this.#record = record;
    this.#paidBy = { kind: 'cockpit-anthropic-key', account: workspaceId ?? null, keyEnding: apiKey.slice(-4) };
    this.#client = new Anthropic({
      apiKey,
      // The header is only sent where there is one to send: a key scoped to the
      // organisation rather than to a workspace is refused without it, and a
      // workspace-scoped key needs nothing (see `Env.ANTHROPIC_WORKSPACE_ID`).
      ...(workspaceId ? { defaultHeaders: { 'anthropic-workspace-id': workspaceId } } : {}),
      /**
       * Bounded on purpose. The queue is what retries this job, with a delay a
       * rate limit can actually recover in, and a call left to the default ten
       * minutes would hold a queue consumer open for a note nobody is waiting
       * for.
       *
       * **No retries of the SDK's own**: the gateway makes the one retry that
       * rides out a blip (`CLAUDE_RETRIES`), so that each attempt is recorded.
       */
      timeout: 60_000,
      maxRetries: 0,
    });
  }

  async cleanUpNote(
    capturedMessage: string,
    corrections: readonly TextCorrectionEntry[],
    stood: WhatStood | null,
    day: CaptureDay | null,
    callFor: CallFor,
    linkNames: readonly string[] = [],
    images: readonly ImageToRead[] = [],
  ): Promise<ProposalRead> {
    const prompt = buildCleanUpANote(corrections, stood, day, linkNames, images.length > 0);
    // The images come before the words, which an image alone has none of (the API takes no empty text).
    const content: string | Anthropic.ContentBlockParam[] =
      images.length === 0
        ? capturedMessage
        : [
            ...images.map((image) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: image.mediaType, data: image.base64 } })),
            { type: 'text' as const, text: capturedMessage.trim() === '' ? NO_WORDS_MARKER : capturedMessage },
          ];
    const answer = await this.#ask(prompt, content, { ...callFor, operation: 'clean-up-a-note', promptVersion: CLEAN_UP_A_NOTE });
    if ('refused' in answer) return { discarded: answer.refused };
    return readProposal(answer.text, images.length > 0 ? { wordless: capturedMessage.trim() === '' } : undefined);
  }

  async suggestFilings(note: NoteToFile, offer: FilingOffer, callFor: CallFor): Promise<FilingsRead> {
    const prompt = buildSuggestAFiling(note, offer);
    const answer = await this.#ask(prompt, prompt.message, { ...callFor, operation: 'suggest-a-filing', promptVersion: SUGGEST_A_FILING });
    return 'refused' in answer
      ? { discarded: answer.refused }
      : readFilingSuggestions(answer.text, {
          panels: prompt.keys.panels,
          items: prompt.keys.items,
          headings: new Map(offer.panels.map((panel) => [panel.id, panel.categories])),
        });
  }

  async resolvePlace(words: string, tree: readonly PlaceTreeWorkspace[], callFor: CallFor): Promise<PlaceRead> {
    const prompt = buildResolveAPlace(words, tree);
    const answer = await this.#ask(prompt, prompt.message, { ...callFor, operation: 'resolve-a-place', promptVersion: RESOLVE_A_PLACE });
    return 'refused' in answer ? { discarded: answer.refused } : readPlace(answer.text);
  }

  async summarisePage(link: string, wordsBeside: string, callFor: CallFor): Promise<PageRead> {
    const prompt = buildSummariseAPage(link, wordsBeside);
    const answer = await this.#askWithAFetch(prompt, { ...callFor, operation: 'summarise-a-page', promptVersion: SUMMARISE_A_PAGE });
    return readPage(answer.content as unknown as AnswerBlock[], answer.stop_reason);
  }

  async summariseAStory(address: string, callFor: CallFor, model?: string): Promise<StorySummaryRead> {
    const built = buildSummariseAStory(address);
    const prompt = model && model !== built.model ? { ...built, model } : built;
    const answer = await this.#askWithAFetch(prompt, { ...callFor, operation: 'summarise-a-story', promptVersion: SUMMARISE_A_STORY });
    return readStorySummary(answer.content as unknown as AnswerBlock[], answer.stop_reason);
  }

  async suggestPlaces(brief: PlacesToSuggestFor, callFor: CallFor, cutoffMs?: number): Promise<ProposalsRead> {
    const prompt = buildSuggestPlaces(brief);
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'suggest-places', promptVersion: SUGGEST_PLACES },
      cutoffMs === undefined ? SUGGEST_PLACES_LIMITS : { ...SUGGEST_PLACES_LIMITS, cutoffMs },
    );
    if ('refused' in answer) return { discarded: answer.refused };
    // Cut off mid-answer, the list is a part of the places: never read.
    if (answer.cutOff) return { discarded: 'the answer was cut off by the token limit' };
    return readProposals(answer.text);
  }

  async splitNewsletter(newsletter: NewsletterToSplit, callFor: CallFor, model?: string): Promise<NewsletterSplitRead> {
    const prompt = { ...buildSplitANewsletter(newsletter), ...(model ? { model } : {}) };
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'split-a-newsletter', promptVersion: SPLIT_A_NEWSLETTER },
      undefined,
      NEWSLETTER_SPLIT_LIMITS.maxTokens,
      NEWSLETTER_SPLIT_LIMITS.cutoffMs,
    );
    if ('refused' in answer) return { discarded: answer.refused };
    // Cut off mid-answer, the list is a part of the stories: never read, so a part is never stored as the whole.
    if (answer.cutOff) return { discarded: 'the answer was cut off by the token limit' };
    return readNewsletterSplit(answer.text, newsletter.links.length);
  }

  async chooseStories(brief: StoriesToChooseAmong, callFor: CallFor, model?: string): Promise<ChoiceRead> {
    const built = buildChooseStories(brief);
    // Another model than the prompt's own is asked with no `effort`, which Haiku 4.5 refuses and nothing has checked that Haiku 5.5 takes.
    const prompt: { model: string; effort: 'low' | null; system: typeof built.system; schema: typeof built.schema; message: string } =
      model && model !== built.model ? { ...built, model, effort: null } : built;
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'choose-stories', promptVersion: CHOOSE_STORIES },
      undefined,
      CHOOSE_LIMITS.maxTokens,
      CHOOSE_LIMITS.cutoffMs,
    );
    if ('refused' in answer) return { discarded: answer.refused };
    if (answer.cutOff) return { discarded: 'the answer was cut off by the token limit' };
    return readChoice(answer.text);
  }

  async writeAReply(brief: ReplyBrief, callFor: CallFor): Promise<ReplyWritten> {
    const prompt = buildDraftAReply(brief);
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'draft-a-reply', promptVersion: DRAFT_A_REPLY },
      REPLY_LIMITS,
    );
    return 'refused' in answer ? { discarded: answer.refused } : readReplyBody(answer.text);
  }

  async mergeItems(brief: MergeBrief, callFor: CallFor): Promise<MergeWritten> {
    const prompt = buildMergeItems(brief);
    const answer = await this.#ask(prompt, prompt.message, { ...callFor, operation: 'merge-items', promptVersion: MERGE_ITEMS });
    return 'refused' in answer ? { discarded: answer.refused } : readMergedText(answer.text);
  }

  async tidyADescription(brief: TidyBrief, callFor: CallFor): Promise<TidyWritten> {
    const prompt = buildTidyADescription(brief);
    const answer = await this.#ask(prompt, prompt.message, { ...callFor, operation: 'tidy-a-description', promptVersion: TIDY_A_DESCRIPTION });
    return 'refused' in answer ? { discarded: answer.refused } : readTidiedText(answer.text);
  }

  async rewriteADescription(brief: RewriteBrief, callFor: CallFor): Promise<TidyWritten> {
    const prompt = buildRewriteADescription(brief);
    const answer = await this.#ask(prompt, prompt.message, { ...callFor, operation: 'rewrite-a-description', promptVersion: REWRITE_A_DESCRIPTION }, undefined, REWRITE_TOKENS_OUT);
    if ('refused' in answer) return { discarded: answer.refused };
    // Cut off mid-answer, the text is a part of the description: never read, so a part is never stored as the whole.
    if (answer.cutOff) return { discarded: 'the answer was cut off by the token limit' };
    return readTidiedText(answer.text);
  }

  async proposeASplit(brief: SplitBrief, callFor: CallFor): Promise<SplitProposed> {
    const prompt = buildProposeASplit(brief);
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'propose-a-split', promptVersion: PROPOSE_A_SPLIT },
      SPLIT_LIMITS,
    );
    return 'refused' in answer ? { discarded: answer.refused } : readSplit(answer.text, brief.blocks);
  }

  async restateAnItem(item: ItemToRestate, callFor: CallFor, starts: readonly StartToPick[] = []): Promise<ItemRestated> {
    const prompt = buildRestateAnItem(item, starts);
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'restate-an-item', promptVersion: RESTATE_AN_ITEM },
      RESTATE_LIMITS,
    );
    return 'refused' in answer ? { discarded: answer.refused } : readRestatedItem(answer.text, item, Math.min(starts.length, PICK_STARTS_OFFERED));
  }

  async labelAnAsk(ask: AskToLabel, callFor: CallFor): Promise<AskLabelled> {
    const prompt = buildLabelAnAsk(ask);
    const answer = await this.#ask(
      prompt,
      prompt.message,
      { ...callFor, operation: 'label-an-ask', promptVersion: LABEL_AN_ASK },
      LABEL_LIMITS,
    );
    return 'refused' in answer ? { discarded: answer.refused } : readAskLabel(answer.text, ask.labels);
  }

  /**
   * One call of the assistant's, its words handed on as they arrive (issue
   * 2406). Recorded once, with what it cost told to `cost`, whether it ended or
   * broke off; a broken-off one is counted by an estimate.
   */
  async answer(ask: AssistantAsk): Promise<AssistantAnswer> {
    const prompt = buildAssistant(ask.said, ask.tools, ask.last);
    const about: CallAbout = {
      operation: 'assistant',
      promptVersion: ASSISTANT,
      triggeredBy: 'assistant-chat',
      accountName: ask.accountName,
      itemId: null,
      provider: 'anthropic',
      model: prompt.model,
      paidBy: this.#paidBy,
    };
    // The cost first, since the record may wait on production for up to two seconds and is allowed to fail.
    const record: Recorder = async (row) => {
      const dollars = costOf(row);
      if (dollars !== null) await ask.cost(dollars);
      await this.#record(row);
    };
    let message: Anthropic.Message;
    try {
      message = await callThrough(about, () => this.#stream(prompt, ask), STREAM_RETRIES, { ...inRealTime(record), wait: (ms) => waitOrStop(ms, ask.signal) });
    } catch (error) {
      const cause = error instanceof BrokenOffMidway ? error.cause : error;
      const status = cause instanceof Anthropic.APIError ? cause.status : undefined;
      // A request Claude will not take is Cockpit's own mistake; anything else is Claude, or the way to it.
      const ours = status !== undefined && status >= 400 && status < 500 && ![408, 409, 429].includes(status);
      throw new AssistantBrokeOff(ours ? 'error' : 'unreachable', { cause });
    }
    this.#onUsage?.(prompt.model, message.usage);
    const content = message.content.flatMap((block): SaidPart[] => {
      if (block.type === 'text') return [{ type: 'text', text: block.text }];
      return block.type === 'tool_use' ? [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }] : [];
    });
    const ended = { tool_use: 'lookups', max_tokens: 'too-long', refusal: 'declined' } as const;
    return { content, asSent: message.content, ended: ended[message.stop_reason as keyof typeof ended] ?? 'done' };
  }

  /** What the call's input costs at the price list, as if none of it were cached, or 0 where it is not paid by the token. */
  inputDollars(ask: Pick<AssistantAsk, 'said' | 'tools' | 'last'>): number {
    const { model, system, tools, messages } = buildAssistant(ask.said, ask.tools, ask.last);
    const tokensIn = tokensSent([system, tools, messages], ask.said.flatMap((message) => message.content));
    return costOf({ model, paidBy: this.#paidBy, tokensIn, cacheRead: 0, cacheWrite: 0, tokensOut: 0 }) ?? 0;
  }

  /** One attempt at the streamed call, ended when it says nothing for too long. */
  async #stream(prompt: ReturnType<typeof buildAssistant>, ask: AssistantAsk): Promise<{ value: Anthropic.Message; tokens: Tokens }> {
    ask.signal.throwIfAborted();
    const started = Date.now();
    let begun: Anthropic.Usage | null = null;
    let heard = '';
    let wordsCame = false;
    const stream = this.#client.messages.stream(
      {
        model: prompt.model,
        max_tokens: ASSISTANT_LIMITS.maxTokens,
        // The tools and the instructions are one cached prefix, shared by every reply of the account.
        tools: prompt.tools as Anthropic.Tool[],
        tool_choice: { type: prompt.toolChoice },
        system: [{ type: 'text', text: prompt.system, cache_control: { type: 'ephemeral' } }],
        messages: prompt.messages as Anthropic.MessageParam[],
        // Cast for the reason `#askOnce` gives.
        output_config: { effort: prompt.effort } as Anthropic.OutputConfig,
      },
      { signal: ask.signal },
    );
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let wentQuiet = false;
    const listen = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        wentQuiet = true;
        stream.abort();
      }, ASSISTANT_LIMITS.quietMs);
    };
    listen();
    stream.on('streamEvent', (event) => {
      listen();
      if (event.type === 'message_start') begun = event.message.usage;
      if (event.type !== 'content_block_delta') return;
      if (event.delta.type === 'text_delta') {
        ask.heard(event.index, event.delta.text);
        heard += event.delta.text;
        wordsCame ||= event.delta.text.trim() !== '';
      }
      if (event.delta.type === 'input_json_delta') heard += event.delta.partial_json;
    });
    try {
      const message = await stream.finalMessage();
      return { value: message, tokens: tokensOf(message.usage, message.usage.output_tokens) };
    } catch (error) {
      const cause = wentQuiet ? new Anthropic.APIConnectionTimeoutError() : error;
      if (ask.signal.aborted || (wentQuiet && begun !== null)) {
        // Ended by Cockpit, which Anthropic charges for all the same, its unseen thinking too: otherwise New conversation, pressed over and over, would spend past the day's dollar.
        const { system, tools, messages } = prompt;
        const sent = { input_tokens: tokensSent([system, tools, messages], ask.said.flatMap((message) => message.content)) } as Anthropic.Usage;
        const out = tokensOutWhenStopped(heard, Date.now() - started, ASSISTANT_LIMITS.maxTokens);
        throw new BrokenOffMidway(cause, tokensOf(begun ?? sent, out), true);
      }
      if (begun === null) throw cause;
      throw new BrokenOffMidway(cause, tokensOf(begun, tokensIn(heard)), wordsCame);
    } finally {
      clearTimeout(quiet);
    }
  }

  /**
   * One call that lets Anthropic's web fetch read an address, once, and answers in the prompt's own schema: the page's summary of a pasted link, and
   * the summary of a picked story's article. Retried as a background call is. `effort` is left out where a prompt names none.
   */
  async #askWithAFetch(
    prompt: {
      model: string;
      effort: 'low' | null;
      system: { instructions: string };
      message: string;
      tools: Record<string, unknown>[];
      schema: Record<string, unknown>;
      /** Room for the answer; a prompt that names none has 8,192. */
      maxTokens?: number;
    },
    callFor: CallFor & { operation: string; promptVersion: string },
  ): Promise<Anthropic.Message> {
    const about: CallAbout = { ...callFor, provider: 'anthropic', model: prompt.model, paidBy: this.#paidBy };
    const answer = await callThrough(
      about,
      async () => {
        const message = await this.#client.messages.create({
          model: prompt.model,
          max_tokens: prompt.maxTokens ?? 8_192,
          system: [{ type: 'text', text: prompt.system.instructions }],
          messages: [{ role: 'user', content: prompt.message }],
          // The SDK's types predate the web fetch tool and `effort`; both are fields of the wire request.
          tools: prompt.tools as unknown as Anthropic.ToolUnion[],
          output_config: { format: { type: 'json_schema', schema: prompt.schema }, ...(prompt.effort ? { effort: prompt.effort } : {}) } as Anthropic.OutputConfig,
        });
        const usage = message.usage;
        return {
          value: message,
          tokens: {
            tokensIn: usage.input_tokens,
            cacheRead: usage.cache_read_input_tokens ?? null,
            cacheWrite: usage.cache_creation_input_tokens ?? null,
            tokensOut: usage.output_tokens,
          },
        };
      },
      CLAUDE_RETRIES,
      inRealTime(this.#record),
    );
    this.#onUsage?.(prompt.model, answer.usage);
    return answer;
  }

  /** One call through the gateway, constrained to the prompt's own schema: its text, or that the model declined. */
  async #ask(
    // `effort` is null where a prompt leaves it to the model's default, or for a model that refuses the field.
    prompt: {
      model: string;
      effort: 'low' | null;
      system: { instructions: string; stable: string; recent: string };
      schema: Record<string, unknown>;
    },
    content: string | Anthropic.ContentBlockParam[],
    callFor: CallFor & { operation: string; promptVersion: string },
    // A call someone waits on: room for this many tokens out, cut off after this long, and made once.
    limits?: { maxTokens: number; cutoffMs: number },
    // Room for this many tokens out where no one is waiting, so the call keeps its retries and has no cut-off of its own.
    room?: number,
    // Where no one is waiting but the call is long: cut off after this long, with the retries kept.
    timeoutMs?: number,
  ): Promise<{ text: string | undefined; cutOff: boolean } | { refused: string }> {
    const about: CallAbout = { ...callFor, provider: 'anthropic', model: prompt.model, paidBy: this.#paidBy };
    const answer = await callThrough(
      about,
      async () => {
        const answer = await this.#askOnce(prompt, content, limits, room, timeoutMs);
        const usage = answer.usage;
        return {
          value: answer,
          tokens: {
            tokensIn: usage.input_tokens,
            cacheRead: usage.cache_read_input_tokens ?? null,
            cacheWrite: usage.cache_creation_input_tokens ?? null,
            tokensOut: usage.output_tokens,
          },
        };
      },
      limits ? { ...CLAUDE_RETRIES, retries: 0 } : CLAUDE_RETRIES,
      inRealTime(this.#record),
    );
    // A refusal is the model declining, not a fault: it reaches here as a
    // successful call with nothing usable in it, which is exactly what a
    // discarded proposal is.
    this.#onUsage?.(prompt.model, answer.usage);
    if (answer.stop_reason === 'refusal') return { refused: 'the model declined the note' };
    return { text: answer.content.find((block) => block.type === 'text')?.text, cutOff: answer.stop_reason === 'max_tokens' };
  }

  /** One attempt, as the API is asked it. */
  async #askOnce(
    prompt: {
      model: string;
      effort: 'low' | null;
      system: { instructions: string; stable: string; recent: string };
      schema: Record<string, unknown>;
    },
    content: string | Anthropic.ContentBlockParam[],
    limits?: { maxTokens: number; cutoffMs: number },
    room?: number,
    timeoutMs?: number,
  ): Promise<Anthropic.Message> {
    // A call someone waits on is cut off at its own limit, which the SDK ends with a timeout the gateway records as `timed-out`.
    // A long one nobody waits on is given its own time, and the SDK, which would refuse a long answer asked for without a timeout, takes it.
    const client = limits ? this.#client.withOptions({ timeout: limits.cutoffMs }) : timeoutMs ? this.#client.withOptions({ timeout: timeoutMs }) : this.#client;
    return client.messages.create({
      model: prompt.model,
      /**
       * Room for the reasoning as well as the answer, since thinking is on by
       * default on the texts' model and is counted here. A note's two texts are
       * a few hundred tokens; the headroom is what stops a long note being cut
       * off mid-JSON, which reaches `readProposal` as an answer that will not
       * parse.
       */
      max_tokens: limits?.maxTokens ?? room ?? 8_192,
      /**
       * Three blocks, the one that changes least first, with a breakpoint
       * after each of the first two: the fixed instructions, then what changes
       * only on a filing or a correction, then what changes with every
       * capture ("Enable prompt caching on the note-cleanup prompt,
       * restructured so the fixed content is a stable prefix", issue 584;
       * "Cut what cleaning up a captured note costs", issue 887). A call reads
       * back at the cache rate whichever of the two prefixes the one before it
       * left standing, for five minutes after the last one. The last block has
       * no breakpoint: a capture changes it every time, and caching it would
       * pay the write premium far more often than it was read back.
       *
       * **The schema is part of what is cached**: a capture's carries this
       * account's panel ids as an `enum`, and a different `output_config.format`
       * invalidates the cache, so a prefix is shared by one account's calls
       * with an unchanged set of panels, never across accounts. The API gives
       * the schema no breakpoint of its own.
       *
       * Neither prompt can send an empty block, which the API refuses: each
       * is left out where it has nothing to say.
       */
      system: [
        { type: 'text', text: prompt.system.instructions, cache_control: { type: 'ephemeral' } },
        ...(prompt.system.stable === ''
          ? []
          : [{ type: 'text' as const, text: prompt.system.stable, cache_control: { type: 'ephemeral' as const } }]),
        ...(prompt.system.recent === '' ? [] : [{ type: 'text' as const, text: prompt.system.recent }]),
      ],
      messages: [{ role: 'user', content }],
      output_config: {
        // Constrained to the prompt's own schema, which is what makes the
        // language a field the answer commits to before it writes anything -
        // and what makes a proposed panel id structurally one of the ids this
        // very call offered.
        format: { type: 'json_schema', schema: prompt.schema },
        // **Cast because the installed SDK's `OutputConfig` predates `effort`,
        // not because this is unsupported.** `effort` is a field of
        // `output_config` on the wire and the SDK sends the object as given, so
        // the request is right and only its typing is behind; the contract
        // tests are what would notice if that stopped being true. Drop the cast
        // when the SDK names the field.
        ...(prompt.effort ? { effort: prompt.effort } : {}),
      } as Anthropic.OutputConfig,
    });
  }
}

/** What a streamed call used, as the gateway records it. */
function tokensOf(usage: Anthropic.Usage, tokensOut: number): Tokens {
  return {
    tokensIn: usage.input_tokens,
    cacheRead: usage.cache_read_input_tokens ?? null,
    cacheWrite: usage.cache_creation_input_tokens ?? null,
    tokensOut,
  };
}

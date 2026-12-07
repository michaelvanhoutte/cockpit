import type {
  CompleteListing,
  ConnectorHost,
  DueDayReport,
  EmittedItem,
  NamesReport,
  SourceItem,
  SourceStateChange,
  ConversationTurn,
  DraftWaiting,
} from '@cockpit/connector-sdk';

/**
 * The host as a connector meets it, kept in memory: what it was handed, and the
 * answers a real host gives - `already-known` for a source id it has filed
 * before, one saved state, one credential that `setCredentials` replaces.
 *
 * One instance is one connection. A second run is a second `FakeHost` made
 * `from` the first, so what the first saved is what the second is handed, the
 * way the real host's store carries it between runs.
 */
export class FakeHost implements ConnectorHost {
  choice: string | null;
  /** Your Cockpit alias as the connection holds it (issue 1760); none unless a case sets one. */
  ownAlias: string | null;
  state: unknown = null;
  credential: Record<string, string>;
  readonly filed = new Map<string, SourceItem>();
  readonly changes: SourceStateChange[] = [];
  readonly listings: CompleteListing[] = [];
  readonly namesReported: NamesReport[] = [];
  /** Every due day reported, in order. */
  readonly daysReported: DueDayReport[] = [];
  /** A case makes the host refuse the next report of a due day, once. */
  failTheNextDueReport = false;
  /** The conversations an open Item follows, by the source's id for them: those emitted with one, unless a case ends them. */
  readonly following = new Set<string>();
  readonly turns: ConversationTurn[] = [];
  /** Drafts Email… made that the host's store waits on, as a case says. */
  readonly draftsMade: DraftWaiting[] = [];
  /** Every draft reported gone, in order. */
  readonly draftsGone: { conversationId: string; draftId: string }[] = [];
  readonly credentialsSaved: Record<string, string>[] = [];
  readonly logged: { level: string; message: string; data?: unknown }[] = [];

  constructor(options: { choice?: string | null; ownAlias?: string | null; credential: Record<string, string> }) {
    this.choice = options.choice === undefined ? 'flag' : options.choice;
    this.ownAlias = options.ownAlias ?? null;
    this.credential = options.credential;
  }

  /** The next run of the same connection: what this one saved, a clean record of what it is handed. */
  next(): FakeHost {
    const next = new FakeHost({ choice: this.choice, ownAlias: this.ownAlias, credential: this.credential });
    next.state = this.state;
    for (const [id, item] of this.filed) next.filed.set(id, item);
    for (const id of this.following) next.following.add(id);
    next.draftsMade.push(...this.draftsMade);
    for (const name of this.panels) next.panels.add(name);
    return next;
  }

  async getCredentials(): Promise<Record<string, string>> {
    return this.credential;
  }

  async setCredentials(credentials: Record<string, string>): Promise<void> {
    this.credential = credentials;
    this.credentialsSaved.push(credentials);
  }

  async getState(): Promise<unknown> {
    return this.state === null ? null : structuredClone(this.state);
  }

  async setState(state: unknown): Promise<void> {
    this.state = structuredClone(state);
  }

  async emitItem(item: SourceItem): Promise<EmittedItem> {
    const id = item.sourceId ?? '';
    // The host has an Item follow the conversation it is emitted with, new or known.
    if (item.conversation) this.following.add(item.conversation.id);
    if (this.filed.has(id)) return 'already-known';
    this.filed.set(id, item);
    return 'filed';
  }

  async emitSourceStateChange(change: SourceStateChange): Promise<void> {
    this.changes.push(change);
  }

  async reportCompleteListing(listing: CompleteListing): Promise<void> {
    this.listings.push(listing);
  }

  async reportNames(report: NamesReport): Promise<void> {
    this.namesReported.push({ ...report, names: [...report.names] });
  }

  /** The names of the Panels in the connection's Workspace, which `whichNamesNameAPanel` matches by, whole and ignoring case. */
  readonly panels = new Set<string>();

  async whichNamesNameAPanel(names: readonly string[]): Promise<string[]> {
    const held = new Set([...this.panels].map((name) => name.toLowerCase()));
    return names.filter((name) => held.has(name.toLowerCase()));
  }

  async reportDueDay(report: DueDayReport): Promise<void> {
    if (this.failTheNextDueReport) {
      this.failTheNextDueReport = false;
      throw new Error('the host could not take the report');
    }
    this.daysReported.push({ ...report });
  }

  async followedConversations(): Promise<string[]> {
    return [...this.following];
  }

  async reportTurn(turn: ConversationTurn): Promise<void> {
    this.turns.push(turn);
  }

  /** The drafts still waited on: as a real host does, less those whose conversation this run reported a turn of yours in. */
  async draftsWaiting(): Promise<DraftWaiting[]> {
    return this.draftsMade.filter(
      (draft) => !this.turns.some((turn) => turn.conversationId === draft.conversationId && turn.by === 'you'),
    );
  }

  async reportDraftGone(draft: { conversationId: string; draftId: string }): Promise<void> {
    this.draftsGone.push({ conversationId: draft.conversationId, draftId: draft.draftId });
  }

  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown): void {
    this.logged.push({ level, message, data });
  }

  async sleep(): Promise<void> {}

  /** What was said about one conversation, in order. */
  saidOf(sourceId: string): string[] {
    return this.changes.filter((one) => one.sourceId === sourceId).map((one) => one.change);
  }
}

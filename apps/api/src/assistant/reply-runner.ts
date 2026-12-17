import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env.js';

/**
 * Where the assistant's replies will run, one per account. Empty, and nothing
 * reaches it: it ships in a release of its own so a later release of the
 * assistant can still go back to this one ("Assistant: going back to an earlier
 * release would fail across its new Durable Object…", issue 2405). It keeps
 * nothing of its own: a conversation is in the account's store.
 */
export class ReplyRunner extends DurableObject<Env> {}

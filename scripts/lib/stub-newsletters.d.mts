export interface StubHeader {
  name: string;
  value: string;
}

export interface StubPart {
  partId?: string;
  mimeType: string;
  filename?: string;
  headers?: StubHeader[];
  body: { size: number; data?: string };
  parts?: StubPart[];
}

export interface StubMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  snippet: string;
  internalDate: string;
  payload: StubPart & { headers: StubHeader[] };
}

export interface StubThread {
  id: string;
  historyId: string;
  messages: StubMessage[];
}

export const NEWSLETTER_ADDRESS_PREFIX: string;
export const PREPARED_NEWSLETTER_KEYS: string[];
export function holdsNewsletters(email: string): boolean;
export function isPreparedNewsletter(key: string): boolean;
export function newsletterThreads(email: string, now: number): StubThread[];
export function preparedNewsletter(key: string, where: { to: string; now: number; id: string }): StubThread;
export function newsletterInOwnWords(
  letter: { subject: string; name?: string | null; address?: string | null; text?: string | null; link?: string | null },
  where: { to: string; now: number; id: string },
): StubThread;

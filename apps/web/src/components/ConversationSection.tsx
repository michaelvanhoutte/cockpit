import type { ReactNode } from 'react';
import type { Conversation } from '@cockpit/shared';
import type { PhoneLinks } from '../itemSource';
import { conversationCountLine, conversationOpensAt, openLabel, whoWroteWhen } from '../conversationLine';

/**
 * The conversation an Item follows, under its description ("Show the
 * conversation an Item follows in its form", issue 1706): who wrote last and
 * when, *Open ↗* to the conversation at its source where the form's source line
 * does not open it, the latest message's first
 * lines, and who it is with and how many messages since when. Drawn from the
 * conversation row the Workspace read already carries, so opening the form
 * waits on nothing. An Item that follows none has no section: the caller draws
 * nothing. **Reply…** sits under it where a mailbox can make the reply ("Email…
 * makes a Gmail draft the Item then follows", issue 1708), handed in by the caller.
 */
export function ConversationSection({
  conversation,
  sourceName,
  now,
  reply,
  phoneLinks,
  linked,
}: {
  conversation: Conversation;
  /** What the source is called, by its connector's name for it (*Gmail*), never its id. */
  sourceName: string;
  now: number;
  /** *Reply…*, where a mailbox can make the reply; absent where none can, as on a LinkedIn conversation. */
  reply?: ReactNode;
  /** How the source's website wants an address on a phone, given only where this is a phone (issue 1837). */
  phoneLinks?: PhoneLinks;
  /** The addresses the form's source line already links, which get no second *Open ↗* (issue 2478). */
  linked: readonly string[];
}) {
  const address = conversationOpensAt(conversation, phoneLinks);
  const opensAt = address !== null && linked.includes(address) ? null : address;
  const countLine = conversationCountLine(conversation, now);
  return (
    <section aria-label="Conversation" className="flex flex-col gap-1.5">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Conversation</h3>
      <div className="flex flex-col gap-2 rounded-md border border-shade/10 bg-field p-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 text-sm text-ink">
            <span className="font-semibold">{sourceName}</span> · {whoWroteWhen(conversation, now)}
          </p>
          {opensAt && (
            <a
              href={opensAt}
              target="_blank"
              rel="noopener noreferrer"
              title={openLabel(conversation, sourceName)}
              aria-label={openLabel(conversation, sourceName)}
              className="shrink-0 whitespace-nowrap text-sm text-accent-deep underline hover:text-accent"
            >
              Open ↗
            </a>
          )}
        </div>
        {conversation.lastExcerpt && (
          <p className="line-clamp-3 text-sm leading-snug text-ink-soft">“{conversation.lastExcerpt}”</p>
        )}
        {(countLine || reply) && (
          <div className="flex items-baseline justify-between gap-3">
            <p className="min-w-0 text-xs text-ink-faint">{countLine}</p>
            {reply}
          </div>
        )}
      </div>
    </section>
  );
}

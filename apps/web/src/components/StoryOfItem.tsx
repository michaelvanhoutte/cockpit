import { isWebAddress, phoneAddress, siteOf, type DeclaredPhoneLinks, type DigestStory, type Item, type StoryMail } from '@cockpit/shared';
import { momentDayMonthLabel, timeOfDayLabel } from '../dateFormat';
import { StoryThumbs } from './StoryThumbs';

/**
 * What an Item's form says of the reading-digest story behind it ("Reading digest: a story does not show its article or newsletters and
 * teaches nothing…", issue 2447): the article it links to (or that there is none), each newsletter it came in with the email's subject
 * and time, the way to open that email, and its two thumbs. Drawn on every Panel the Item is on, since the story goes with the Item.
 */

/** The moment as the device shows it: `16 Dec, 15:04`. */
const momentOf = (instant: string): string => `${momentDayMonthLabel(instant, new Date())}, ${timeOfDayLabel(instant)}`;

/** Where an email opens: as its connector declares on a phone, else the address stored with it; null without a web address. */
export function mailOpensAt(mail: StoryMail, phone: DeclaredPhoneLinks): string | null {
  if (!isWebAddress(mail.link)) return null;
  return phoneAddress(phone, mail.connectorId, mail.link, mail.sourceRef) ?? mail.link;
}

export function StoryOfItem({ workspaceId, item, story, phoneLinks }: { workspaceId: string; item: Item; story: DigestStory; phoneLinks: DeclaredPhoneLinks }) {
  const site = siteOf(story.link);
  return (
    <section data-story className="mt-3 shrink-0 rounded-md border border-shade/10 bg-field p-3" aria-label="Story">
      <div className="flex flex-wrap items-center gap-2">
        {site !== null && story.link !== null ? (
          <a
            href={story.link}
            target="_blank"
            rel="noopener noreferrer"
            data-story-article
            className="milled inline-flex items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
          >
            Read on {site}
          </a>
        ) : (
          <p data-story-no-article className="text-[13px] text-ink-soft">
            The whole story is in the email. It links to no article.
          </p>
        )}
        <span className="ml-auto">
          <StoryThumbs workspaceId={workspaceId} item={item} story={story} />
        </span>
      </div>
      {story.mails.length > 0 && (
        <div data-story-mails className="mt-3 rounded-md border border-shade/10 bg-surface p-3">
          <h3 className="text-xs font-semibold text-ink">Where it came from</h3>
          <ul className="mt-2 flex flex-col gap-2">
            {story.mails.map((mail, at) => {
              const opens = mailOpensAt(mail, phoneLinks);
              return (
                <li key={`${mail.connectorId}-${mail.sourceRef}-${at}`} className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{mail.name}</span>
                    <span className="block truncate text-xs text-ink-faint">
                      “{mail.subject}”, {momentOf(mail.receivedAt)}
                    </span>
                  </span>
                  {opens !== null && (
                    <a href={opens} target="_blank" rel="noopener noreferrer" className="shrink-0 text-xs text-accent-deep underline">
                      Open email
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

import { isWebAddress, phoneAddress, siteOf, type DeclaredPhoneLinks, type DigestStory, type Item, type StoryMail } from '@cockpit/shared';
import { momentDayMonthLabel, timeOfDayLabel } from '../dateFormat';
import { StoryThumbs } from './StoryThumbs';

/**
 * What an Item's form says of the reading-digest story behind it ("Reading digest: a story does not show its article or newsletters and
 * teaches nothing…", issue 2447): the article it links to, each newsletter it came in with the email's subject and time, the way to
 * open that email, that there is no article where there is none, and its two thumbs. Drawn on every Panel the Item is on, since the
 * story goes with the Item. The drawing is "D: Items on a Panel" on issue 2441; it has no thumbs in the form, so they sit beside *Read on*.
 */

/** The moment as the device shows it: `16 Dec, 15:04`. */
const momentOf = (instant: string): string => `${momentDayMonthLabel(instant, new Date())}, ${timeOfDayLabel(instant)}`;

/** Where an email opens: as its connector declares on a phone, else the address stored with it; null without a web address. */
export function mailOpensAt(mail: StoryMail, phone: DeclaredPhoneLinks): string | null {
  if (!isWebAddress(mail.link)) return null;
  // A post of a place is a page on the web, which no connector opens another way.
  if (mail.place) return mail.link;
  return phoneAddress(phone, mail.connectorId, mail.link, mail.sourceRef) ?? mail.link;
}

/** `onDismissed` closes the form: once its Item is dismissed it has nothing left to show. */
export function StoryOfItem({ workspaceId, item, story, phoneLinks, openRunId, onDismissed }: { workspaceId: string; item: Item; story: DigestStory; phoneLinks: DeclaredPhoneLinks; openRunId: string | undefined; onDismissed: () => void }) {
  const site = siteOf(story.link);
  const noArticle = site === null || story.link === null;
  return (
    <section data-story className="mt-3 flex shrink-0 flex-col gap-3" aria-label="Story">
      <div className="flex flex-wrap items-center gap-2">
        {!noArticle && (
          <a
            href={story.link!}
            target="_blank"
            rel="noopener noreferrer"
            data-story-article
            className="milled flex h-9 items-center rounded-md bg-accent px-4 text-sm font-medium text-on-accent hover:bg-accent-hover"
          >
            Read on {site}
          </a>
        )}
        <span className="ml-auto">
          <StoryThumbs workspaceId={workspaceId} item={item} story={story} openRunId={openRunId} onDismissed={onDismissed} />
        </span>
      </div>
      <div data-story-mails className="overflow-hidden rounded-lg border border-shade/10">
        <h3 className="px-3.5 pb-1.5 pt-2.5 text-xs font-semibold text-ink-soft">Where it came from</h3>
        <ul>
          {story.mails.map((mail, at) => {
            const opens = mailOpensAt(mail, phoneLinks);
            return (
              <li key={`${mail.connectorId}-${mail.sourceRef}-${at}`} className="flex items-center gap-3 px-3.5 pb-2.5 pt-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink-strong">
                    {mail.name}
                    {mail.place && mail.votes != null && `, ${mail.votes.toLocaleString('en')} votes`}
                  </span>
                  <span className="block truncate text-xs text-ink-soft">
                    “{mail.subject}”, {momentOf(mail.receivedAt)}
                  </span>
                </span>
                {opens !== null && (
                  <a href={opens} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[13px] font-medium text-accent-deep underline">
                    {mail.place ? (mail.votes != null ? 'Open discussion' : 'Open post') : 'Open email'}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
        {noArticle && (
          <p data-story-no-article className="px-3.5 pb-3 text-[13px] text-ink-soft">
            {story.mails.length > 0 && story.mails.every((mail) => mail.place) ? 'It links to no article.' : 'The whole story is in the email. It links to no article.'}
          </p>
        )}
      </div>
    </section>
  );
}

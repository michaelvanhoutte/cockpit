//
// The newsletters the stand-in Gmail mailbox holds for the reading digest to
// cope with ("Local development: the made-up mailbox has no newsletters…", issue
// 2440), and the ordinary mail beside them, which must never be read as one.
//
// **Every name, person, company, product and site here is made up**, on
// `.example` domains: the repository is public and the mail must not read as
// anybody's real mailbox.
//
// Only a mailbox whose address starts `newsletters` holds them (stub-issuer.mjs
// `holdsNewsletters`), as one starting `no-label` has no Cockpit label, so the
// mail every other mailbox holds, and the tests built on it, do not change.
//
// What Claude is recorded to answer for each of these letters is a different
// file (apps/api/src/ai/digest-stand-in.ts): neither reads the other, and the
// test beside that one holds them together.
//
// Pure: the present moment is passed in, never read here.
//

/** An address starting with this holds the newsletters. */
export const NEWSLETTER_ADDRESS_PREFIX = 'newsletters';

export function holdsNewsletters(email) {
  return email.startsWith(NEWSLETTER_ADDRESS_PREFIX);
}

const HOUR = 3_600_000;

/** A story as a newsletter prints it: a heading, a short paragraph, and the article's address (none where it has no article). */
const story = (heading, blurb, url = null, advertisement = false) => ({ heading, blurb, url, advertisement });

const DAILY = { name: 'The Daily Sample', address: 'daily@dailysample.example', site: 'dailysample.example', listId: 'daily.dailysample.example' };
const PEOPLE = { name: 'People and Tools', address: 'hello@peopleandtools.example', site: 'peopleandtools.example', listId: 'weekly.peopleandtools.example' };
const WEEKLY = { name: 'Sample Weekly', address: 'editor@sampleweekly.example', site: 'sampleweekly.example', listId: 'issues.sampleweekly.example' };
const LEAD = { name: 'Lead Sample', address: 'news@leadsample.example', site: 'leadsample.example', listId: 'brief.leadsample.example' };
// Two newsletters, one address: told apart by their names, which is the point.
const DATA_NOTES = { name: 'Data Notes', address: 'newsletters@worknet.example', site: 'worknet.example', listId: 'data-notes.worknet.example' };
const BOOK_CORNER = { name: 'Book Corner', address: 'newsletters@worknet.example', site: 'worknet.example', listId: 'book-corner.worknet.example' };

/**
 * The nine standing newsletters, newest first, `hoursAgo` before the mailbox was
 * made. Three on each of three days.
 */
const STANDING = [
  {
    key: 'daily-day-1',
    hoursAgo: 2,
    ...DAILY,
    subject: 'The Daily Sample: a sandbox for agent shells, and a fix for the review bot',
    stories: [
      story('Open-source toolkit gives AI agents a sandboxed shell', 'Harbour Kit lets an agent run shell commands inside a throwaway container, with a list of the files it may touch. Early users say the setup takes an afternoon.', 'https://news.harbourpost.example/agents/sandboxed-shell-toolkit'),
      story('Review bot maker ships a fix for the hidden-text trick', 'Last week a researcher showed that text hidden in a pull request could steer an automated reviewer. The maker has now released a version that ignores it.', 'https://secnotes.example/review-bot-fix-shipped'),
      story('Tallyline 2.0 makes big joins twice as fast', 'The query engine rewrote its join planner. Teams with wide tables report the largest gains.', 'https://dbweekly.example/tallyline-2-joins'),
      story('Sponsored: Fieldnote Cloud, notes that follow you everywhere', 'Try Fieldnote Cloud free for sixty days. Your notes, on every screen you own.', 'https://ads.fieldnote.example/try?src=dailysample', true),
    ],
  },
  {
    key: 'people-and-tools-58',
    hoursAgo: 3,
    ...PEOPLE,
    form: 'html',
    subject: 'People and Tools #58: shell commands, but safer',
    stories: [
      story('Agent builders get a safer way to run shell commands', 'A new open-source kit wraps every command an agent runs in a sandbox. We asked three builders what they would still check by hand.', 'https://peopleandtools.example/p/58/safer-shell'),
      story('Teams are writing rules files for their terminal coding assistants', 'A short file in the repository tells the assistant how the team works: naming, tests, what never to touch. Here are four that people shared.', 'https://peopleandtools.example/p/58/rules-files'),
      story('How a four-person team runs its weekly demo', 'Fifteen minutes, one screen, no slides. The habit that made the demo worth attending.', 'https://peopleandtools.example/p/58/weekly-demo'),
    ],
  },
  {
    key: 'data-notes-day-1',
    hoursAgo: 4,
    ...DATA_NOTES,
    subject: 'Data Notes: three charts that lied this month',
    stories: [
      story('Why a log scale hid the real outage', 'A dashboard showed a small dip. On a plain scale it was a third of all requests. How to pick an axis that does not flatter you.', 'https://worknet.example/data-notes/log-scale-outage'),
      story('A leaked key in a notebook, and how it was found', 'An access key sat in a shared analysis notebook for a month. The team found it by searching for a pattern, not by luck.', 'https://worknet.example/data-notes/leaked-key-notebook'),
    ],
  },
  {
    key: 'daily-day-2',
    hoursAgo: 26,
    ...DAILY,
    subject: 'The Daily Sample: agents that remember, and a login scare',
    stories: [
      story('Agents that keep notes between runs: what works', 'Builders compare three ways to give an agent a memory. The plain text file won on cost and on being easy to read.', 'https://news.harbourpost.example/agents/notes-between-runs'),
      story("A login page bug let anyone reset another user's password", 'The reset link checked the account name but not the token. The vendor fixed it within a day; check that your copy is current.', 'https://secnotes.example/password-reset-hole'),
      story('Coding assistants in the terminal: a field guide for small teams', 'What to hand over, what to keep, and how to review the result without reading every line twice.', 'https://devdigest.example/terminal-assistants-field-guide'),
      story('Small tools that make code review less tiring', 'A diff viewer that folds moved code, and a checklist that fits on a card.', 'https://devdigest.example/review-less-tiring'),
      story('Sponsored: Brindle Hosting, one-click deploys', 'Ship your side project before lunch. First month free.', 'https://ads.brindle.example/launch?ref=dailysample', true),
    ],
  },
  {
    key: 'lead-sample-day-2',
    hoursAgo: 27,
    ...LEAD,
    tracking: true,
    subject: 'Lead Sample: your Tuesday brief',
    stories: [
      story('Planning agents that ask before they act', 'An agent that stops to confirm its plan is slower and wrong less often. Two teams share their numbers.', 'https://click.leadsample.example/t/9fK2xQ?to=planning-agents-ask'),
      story("Editor's note: why we are cutting this brief to three items", 'Readers told us the brief had grown too long. From this week it holds three items, no more.'),
      story('Security basics: rotating keys without downtime', 'Issue the new key, accept both for a day, retire the old one. A checklist for doing it on a Friday afternoon without regret.', 'https://click.leadsample.example/t/Lm83bd?to=rotate-keys'),
    ],
  },
  {
    key: 'book-corner-day-2',
    hoursAgo: 28,
    ...BOOK_CORNER,
    subject: 'Book Corner: what we read this month',
    stories: [
      story("A novel about a lighthouse keeper's ledger", 'Told through the entries of one winter. Quiet, funny, and better than its cover.', 'https://worknet.example/book-corner/lighthouse-ledger'),
      story('A short guide to writing clear incident reports', 'Forty pages that say what happened, in order, without blame.', 'https://worknet.example/book-corner/incident-reports'),
    ],
  },
  {
    key: 'daily-day-3',
    hoursAgo: 50,
    ...DAILY,
    subject: 'The Daily Sample: hidden text, and what a plan mode is for',
    stories: [
      story('Hidden text in a pull request fooled a review bot', 'A researcher put white-on-white instructions in a code change, and an automated reviewer followed them. No vendor has answered yet.', 'https://secnotes.example/hidden-text-review-bot'),
      story('Plan first, then edit: why assistants work better in two steps', 'Asking for a plan before any change catches most wrong turns while they are still cheap.', 'https://devdigest.example/plan-then-edit'),
      story('Tool calls that fail quietly: a debugging story', 'An agent kept going after a tool returned nothing. The fix was one line that made empty results an error.', 'https://news.harbourpost.example/agents/quiet-tool-failures'),
      story('Sponsored: Quillbase, the notebook for busy teams', 'Quillbase turns meeting notes into tasks. Start free.', 'https://ads.quillbase.example/start?src=daily', true),
    ],
  },
  {
    key: 'sample-weekly-day-3',
    hoursAgo: 51,
    ...WEEKLY,
    subject: 'Sample Weekly: the week in agents and security',
    stories: [
      story('A tiny model beats a big one at sorting support tickets', 'Trained on six thousand labelled tickets, the small model was faster and cheaper, and no worse on the rare cases.', 'https://sampleweekly.example/2026/12/tiny-model-tickets'),
      story('Agent frameworks compared: what each does when a tool times out', 'Four frameworks, one slow tool. Only two of them told the user what happened.', 'https://sampleweekly.example/2026/12/agent-frameworks-timeouts'),
      story("Phishing kits now copy your company's help desk", 'The pages match fonts, colours and even the ticket numbers. Three signs that still give them away.', 'https://sampleweekly.example/2026/12/helpdesk-phishing'),
      story('Terminal assistants and secrets: keep keys out of the prompt', 'A habit worth having: give the assistant a way to use a key, never the key itself.', 'https://sampleweekly.example/2026/12/assistants-and-secrets'),
      story('Hardware corner: a keyboard for people who hate keyboards', 'Twelve keys, one dial. Odd, and oddly pleasant.', 'https://sampleweekly.example/2026/12/twelve-key-keyboard'),
    ],
  },
  {
    key: 'data-notes-day-3',
    hoursAgo: 52,
    ...DATA_NOTES,
    subject: 'Data Notes: cleaning a messy export',
    stories: [
      story('Cleaning a messy customer export in an afternoon', 'Dates in three formats, names in two alphabets. A step-by-step list that worked.', 'https://worknet.example/data-notes/messy-export'),
      story('Sampling a billion rows without lying', 'Why a random sample can mislead, and the stratified one that did not.', 'https://worknet.example/data-notes/honest-sampling'),
      story('Sponsored: Harrowgate Data, dashboards in minutes', 'Connect a table, pick a chart, share a link. Free for small teams.', 'https://ads.harrowgate.example/dashboards?src=datanotes', true),
    ],
  },
];

/**
 * Newsletters kept ready for `POST /gmail-stub/newsletter`, each arriving as the
 * newest mail. One repeats a story an earlier day printed, one repeats the story
 * two newsletters ran together, and one carries an advertisement.
 */
const PREPARED = {
  'daily-repeat': {
    ...DAILY,
    subject: 'The Daily Sample: why the review bot obeyed text nobody could see',
    stories: [
      story('Why a review bot obeyed text nobody could see', 'A closer look at the hidden-text trick: what the bot read, what a person saw, and why the two differed.', 'https://secnotes.example/why-the-bot-obeyed'),
      story('Agent logs you can actually read', 'A team replaced raw traces with one line per decision. Reviews got shorter and less tense.', 'https://news.harbourpost.example/agents/readable-logs'),
    ],
  },
  'people-and-tools-59': {
    ...PEOPLE,
    form: 'html',
    subject: 'People and Tools #59: what to hand to an assistant',
    stories: [
      story('Pairing with a coding assistant: what to hand over first', 'Start with the tests and the chores. Keep the design for yourself, at least until you trust the habit.', 'https://peopleandtools.example/p/59/what-to-hand-over'),
      story('Quarterly planning without the meeting', 'One document, comments for two days, a decision on the third.', 'https://peopleandtools.example/p/59/planning-without-meeting'),
      story('Sponsored: Fieldnote Cloud, free for sixty days', 'Sixty days of Fieldnote Cloud, on the house. Your notes, on every screen you own.', 'https://ads.fieldnote.example/try?src=peopleandtools', true),
    ],
  },
  'lead-sample-wednesday': {
    ...LEAD,
    tracking: true,
    subject: 'Lead Sample: your Wednesday brief',
    stories: [
      story('Sandboxed shells for agents arrive', 'A new kit runs every agent command in a container with a short list of allowed files.', 'https://click.leadsample.example/t/Rx41pw?to=sandboxed-shells'),
      story('The week in password managers', 'Three vendors changed their pricing. None changed their security.', 'https://click.leadsample.example/t/Zc07ne?to=password-managers-week'),
    ],
  },
};

/** The keys of the prepared newsletters, in the order they are delivered. */
export const PREPARED_NEWSLETTER_KEYS = Object.keys(PREPARED);

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

const base64url = (value) => Buffer.from(value).toString('base64url');

/** The email a newsletter is, as Gmail's `messages.get` answers it. */
function compose(letter, { to, at, id }) {
  const { name, address, site, listId, subject, stories, key, bare = false } = letter;
  const link = (url, words) => `<a href="${escapeHtml(url)}" style="color:#1a4fa0">${escapeHtml(words)}</a>`;
  const date = new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const unsubscribe = `https://${site}/unsubscribe?id=${base64url(`${key}:${to}`)}`;
  const view = `https://${site}/view/${key}`;
  const html = [
    '<!doctype html>',
    `<html><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title><style>body{font:16px/1.5 Georgia,serif;color:#222}h1{font-size:26px}h2{font-size:19px}.tag{font:12px sans-serif;color:#777;text-transform:uppercase}.footer{font:12px sans-serif;color:#777}</style></head>`,
    '<body><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td>',
    ...(bare ? [] : [`<p class="footer">${escapeHtml(stories[0].heading)} ${link(view, 'View in browser')}</p>`]),
    `<h1>${escapeHtml(name)}</h1><p class="tag">${escapeHtml(date)}</p>`,
    ...stories.map(
      (one) =>
        `${one.advertisement ? '<p class="tag">Sponsored</p>' : ''}<h2>${one.url ? link(one.url, one.heading) : escapeHtml(one.heading)}</h2><p>${escapeHtml(one.blurb)}</p>${one.url ? `<p>${link(one.url, one.advertisement ? 'Learn more' : 'Read the full story')}</p>` : ''}`,
    ),
    '<hr>',
    `<p class="footer">You are receiving ${escapeHtml(name)} because you signed up at ${escapeHtml(site)}.${bare ? '' : ` ${link(unsubscribe, 'Unsubscribe')} &middot; ${link(`https://${site}/preferences`, 'Manage preferences')}`}</p>`,
    `<p class="footer">${escapeHtml(name)}, 12 Example Street, Sampleton</p>`,
    '</td></tr></table></td></tr></table></body></html>',
  ].join('\n');
  const text = [
    `${name} - ${date}`,
    ...(bare ? [] : [`View in browser: ${view}`]),
    '',
    ...stories.flatMap((one) => [one.advertisement ? `SPONSORED: ${one.heading}` : one.heading, one.blurb, ...(one.url ? [`${one.advertisement ? 'Learn more' : 'Read the full story'}: ${one.url}`] : []), '']),
    '--',
    `You are receiving ${name} because you signed up at ${site}.`,
    ...(bare ? [] : [`Unsubscribe: ${unsubscribe}`]),
  ].join('\n');
  const headers = [
    { name: 'From', value: `${name} <${address}>` },
    { name: 'To', value: to },
    { name: 'Subject', value: subject },
    { name: 'Date', value: new Date(at).toUTCString() },
    { name: 'Message-ID', value: `<${key}.${id}@${site}>` },
    { name: 'List-Unsubscribe', value: `<${unsubscribe}>, <mailto:unsubscribe@${site}?subject=unsubscribe>` },
    { name: 'List-Id', value: `${name} <${listId}>` },
  ];
  const part = (mimeType, words, partId) => ({ partId, mimeType, filename: '', body: { size: words.length, data: base64url(words) } });
  const both = letter.form !== 'html';
  return {
    id,
    threadId: id,
    labelIds: ['INBOX', 'UNREAD'],
    snippet: `${stories[0].heading}. ${stories[0].blurb}`.slice(0, 120),
    internalDate: String(at),
    payload: both
      ? { mimeType: 'multipart/alternative', headers, body: { size: 0 }, parts: [part('text/plain', text, '0'), part('text/html', html, '1')] }
      : { mimeType: 'text/html', headers, body: { size: html.length, data: base64url(html) } },
  };
}

/** A conversation of one email, as the mailbox stores it. */
const alone = (message) => ({ id: message.id, historyId: '1000', messages: [message] });

/** The id of the nth email made here, hexadecimal as Gmail's are. */
const idOf = (n) => `18f0a1b2c3d4e7${String(n).padStart(2, '0')}`;

/**
 * The nine standing newsletters and the ordinary mail beside them, as
 * conversations, dated back from `now`.
 */
export function newsletterThreads(email, now) {
  const letters = STANDING.map((letter, n) => alone(compose(letter, { to: email, at: now - letter.hoursAgo * HOUR, id: idOf(n + 1) })));
  return [...letters, ...ordinaryThreads(email, now)];
}

/**
 * Mail that is not a newsletter, which a reading digest must leave alone: three
 * people writing, one of them from a newsletter's own address (a reply about a
 * subscription), none carrying an unsubscribe header; and an automated email that
 * does carry one, which a person would simply not add.
 */
function ordinaryThreads(email, now) {
  const mail = (n, hoursAgo, from, subject, words, extra = []) => ({
    id: idOf(n),
    threadId: idOf(n),
    labelIds: ['INBOX', 'UNREAD'],
    snippet: words.slice(0, 100),
    internalDate: String(now - hoursAgo * HOUR),
    payload: {
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: from },
        { name: 'To', value: email },
        { name: 'Subject', value: subject },
        { name: 'Date', value: new Date(now - hoursAgo * HOUR).toUTCString() },
        { name: 'Message-ID', value: `<ordinary-${n}@example.com>` },
        ...extra,
      ],
      body: { size: words.length, data: base64url(words) },
    },
  });
  return [
    alone(mail(11, 5, 'Ruben Aerts <ruben@example.com>', 'Lunch on Thursday?', 'Are you free on Thursday around noon? The new place near the station has a table for us.\n\nRuben')),
    alone(mail(12, 20, 'Sofie Maes <sofie@example.com>', 'Draft contract for the workshop', 'Hi, the draft contract is attached. Could you read it before Monday and tell me what to change?\n\nSofie')),
    alone(
      mail(
        13,
        30,
        'The Daily Sample <daily@dailysample.example>',
        'Re: your subscription question',
        'Hello, thanks for asking. Your subscription renews on the first of the month, and you can change the address any time from your account page.\n\nThe Daily Sample reader team',
      ),
    ),
    alone(
      mail(14, 55, 'Booking Helper <noreply@bookinghelper.example>', 'Meeting confirmed: Thursday 10:00', 'Your meeting with Sofie Maes is confirmed for Thursday at 10:00, room 2.\n\nThis message was sent automatically.', [
        { name: 'List-Unsubscribe', value: '<https://bookinghelper.example/unsubscribe?id=stub>' },
        { name: 'List-Id', value: 'Booking Helper <notices.bookinghelper.example>' },
      ]),
    ),
  ];
}

/** Whether `key` names a prepared newsletter. */
export const isPreparedNewsletter = (key) => Object.hasOwn(PREPARED, key);

/** A prepared newsletter arriving at `now`, as a conversation of one email. */
export function preparedNewsletter(key, { to, now, id }) {
  return alone(compose({ ...PREPARED[key], key }, { to, at: now, id }));
}

/**
 * A newsletter in the caller's own words, arriving at `now`: its subject as the
 * one story's heading, `text` under it, and `link` as the article where given.
 * Whatever is passed is escaped into the page, never trusted as markup.
 */
export function newsletterInOwnWords({ subject, name, address, text, link }, { to, now, id }) {
  const from = address || 'letters@testletter.example';
  const site = from.split('@')[1] || 'testletter.example';
  const letter = {
    key: `own-${id}`,
    // No link but the article's, since the stand-in for Claude takes an unknown newsletter's first link as its article.
    bare: true,
    name: name || 'Test Letter',
    address: from,
    site,
    listId: `letter.${site}`,
    subject,
    stories: [story(subject, text || 'A newsletter written for a test.', link || null)],
  };
  return alone(compose(letter, { to, at: now, id }));
}

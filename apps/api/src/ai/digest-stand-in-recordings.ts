/**
 * What the digest's stand-in answers for each made-up newsletter, written by hand
 * ("Local development: the made-up mailbox has no newsletters…", issue 2440). The
 * newsletters themselves are in scripts/lib/stub-newsletters.mjs; neither file
 * reads the other, and tests/unit/ai/digest-stand-in.test.ts holds them together:
 * every newsletter there has a row here, and every link here is in its email.
 *
 * A newsletter is found by its name and subject. A story's `same` names the one
 * story that several newsletters, or several days, print under different words.
 * `topic` is the subject the story is about, in the words a person might give it;
 * it is null for an advertisement.
 */
export interface RecordedStory {
  readonly title: string;
  readonly summary: string;
  /** The article's address, exactly as the email holds it, or null where the story has no article. */
  readonly link: string | null;
  readonly advertisement: boolean;
  readonly topic: string | null;
  readonly same?: string;
}

export interface RecordedNewsletter {
  readonly name: string;
  readonly subject: string;
  readonly stories: readonly RecordedStory[];
}

export const RECORDED_NEWSLETTERS: readonly RecordedNewsletter[] = [
  {
    name: 'The Daily Sample',
    subject: 'The Daily Sample: a sandbox for agent shells, and a fix for the review bot',
    stories: [
      { title: 'Open-source toolkit gives AI agents a sandboxed shell', summary: 'Harbour Kit lets an agent run shell commands inside a throwaway container, with a list of the files it may touch. Early users say the setup takes an afternoon.', link: 'https://news.harbourpost.example/agents/sandboxed-shell-toolkit', advertisement: false, topic: 'AI agents', same: 'sandboxed-shell' },
      { title: 'Review bot maker ships a fix for the hidden-text trick', summary: 'Last week a researcher showed that text hidden in a pull request could steer an automated reviewer. The maker has now released a version that ignores it.', link: 'https://secnotes.example/review-bot-fix-shipped', advertisement: false, topic: 'Security', same: 'hidden-text-review-bot' },
      { title: 'Tallyline 2.0 makes big joins twice as fast', summary: 'The query engine rewrote its join planner. Teams with wide tables report the largest gains.', link: 'https://dbweekly.example/tallyline-2-joins', advertisement: false, topic: 'Databases' },
      { title: 'Sponsored: Fieldnote Cloud, notes that follow you everywhere', summary: 'Try Fieldnote Cloud free for sixty days. Your notes, on every screen you own.', link: 'https://ads.fieldnote.example/try?src=dailysample', advertisement: true, topic: null },
    ],
  },
  {
    name: 'People and Tools',
    subject: 'People and Tools #58: shell commands, but safer',
    stories: [
      { title: 'Agent builders get a safer way to run shell commands', summary: 'A new open-source kit wraps every command an agent runs in a sandbox. We asked three builders what they would still check by hand.', link: 'https://peopleandtools.example/p/58/safer-shell', advertisement: false, topic: 'AI agents', same: 'sandboxed-shell' },
      { title: 'Teams are writing rules files for their terminal coding assistants', summary: 'A short file in the repository tells the assistant how the team works: naming, tests, what never to touch. Here are four that people shared.', link: 'https://peopleandtools.example/p/58/rules-files', advertisement: false, topic: 'Claude Code' },
      { title: 'How a four-person team runs its weekly demo', summary: 'Fifteen minutes, one screen, no slides. The habit that made the demo worth attending.', link: 'https://peopleandtools.example/p/58/weekly-demo', advertisement: false, topic: 'Team habits' },
    ],
  },
  {
    name: 'Data Notes',
    subject: 'Data Notes: three charts that lied this month',
    stories: [
      { title: 'Why a log scale hid the real outage', summary: 'A dashboard showed a small dip. On a plain scale it was a third of all requests. How to pick an axis that does not flatter you.', link: 'https://worknet.example/data-notes/log-scale-outage', advertisement: false, topic: 'Data analysis' },
      { title: 'A leaked key in a notebook, and how it was found', summary: 'An access key sat in a shared analysis notebook for a month. The team found it by searching for a pattern, not by luck.', link: 'https://worknet.example/data-notes/leaked-key-notebook', advertisement: false, topic: 'Security' },
    ],
  },
  {
    name: 'The Daily Sample',
    subject: 'The Daily Sample: agents that remember, and a login scare',
    stories: [
      { title: 'Agents that keep notes between runs: what works', summary: 'Builders compare three ways to give an agent a memory. The plain text file won on cost and on being easy to read.', link: 'https://news.harbourpost.example/agents/notes-between-runs', advertisement: false, topic: 'AI agents' },
      { title: 'A login page bug let anyone reset another user\'s password', summary: 'The reset link checked the account name but not the token. The vendor fixed it within a day; check that your copy is current.', link: 'https://secnotes.example/password-reset-hole', advertisement: false, topic: 'Security' },
      { title: 'Coding assistants in the terminal: a field guide for small teams', summary: 'What to hand over, what to keep, and how to review the result without reading every line twice.', link: 'https://devdigest.example/terminal-assistants-field-guide', advertisement: false, topic: 'Claude Code' },
      { title: 'Small tools that make code review less tiring', summary: 'A diff viewer that folds moved code, and a checklist that fits on a card.', link: 'https://devdigest.example/review-less-tiring', advertisement: false, topic: 'Code review' },
      { title: 'Sponsored: Brindle Hosting, one-click deploys', summary: 'Ship your side project before lunch. First month free.', link: 'https://ads.brindle.example/launch?ref=dailysample', advertisement: true, topic: null },
    ],
  },
  {
    name: 'Lead Sample',
    subject: 'Lead Sample: your Tuesday brief',
    stories: [
      { title: 'Planning agents that ask before they act', summary: 'An agent that stops to confirm its plan is slower and wrong less often. Two teams share their numbers.', link: 'https://click.leadsample.example/t/9fK2xQ?to=planning-agents-ask', advertisement: false, topic: 'AI agents' },
      { title: 'Editor\'s note: why we are cutting this brief to three items', summary: 'Readers told us the brief had grown too long. From this week it holds three items, no more.', link: null, advertisement: false, topic: 'Newsletters' },
      { title: 'Security basics: rotating keys without downtime', summary: 'Issue the new key, accept both for a day, retire the old one. A checklist for doing it on a Friday afternoon without regret.', link: 'https://click.leadsample.example/t/Lm83bd?to=rotate-keys', advertisement: false, topic: 'Security' },
    ],
  },
  {
    name: 'Book Corner',
    subject: 'Book Corner: what we read this month',
    stories: [
      { title: 'A novel about a lighthouse keeper\'s ledger', summary: 'Told through the entries of one winter. Quiet, funny, and better than its cover.', link: 'https://worknet.example/book-corner/lighthouse-ledger', advertisement: false, topic: 'Books' },
      { title: 'A short guide to writing clear incident reports', summary: 'Forty pages that say what happened, in order, without blame.', link: 'https://worknet.example/book-corner/incident-reports', advertisement: false, topic: 'Writing' },
    ],
  },
  {
    name: 'The Daily Sample',
    subject: 'The Daily Sample: hidden text, and what a plan mode is for',
    stories: [
      { title: 'Hidden text in a pull request fooled a review bot', summary: 'A researcher put white-on-white instructions in a code change, and an automated reviewer followed them. No vendor has answered yet.', link: 'https://secnotes.example/hidden-text-review-bot', advertisement: false, topic: 'Security', same: 'hidden-text-review-bot' },
      { title: 'Plan first, then edit: why assistants work better in two steps', summary: 'Asking for a plan before any change catches most wrong turns while they are still cheap.', link: 'https://devdigest.example/plan-then-edit', advertisement: false, topic: 'Claude Code' },
      { title: 'Tool calls that fail quietly: a debugging story', summary: 'An agent kept going after a tool returned nothing. The fix was one line that made empty results an error.', link: 'https://news.harbourpost.example/agents/quiet-tool-failures', advertisement: false, topic: 'AI agents' },
      { title: 'Sponsored: Quillbase, the notebook for busy teams', summary: 'Quillbase turns meeting notes into tasks. Start free.', link: 'https://ads.quillbase.example/start?src=daily', advertisement: true, topic: null },
    ],
  },
  {
    name: 'Sample Weekly',
    subject: 'Sample Weekly: the week in agents and security',
    stories: [
      { title: 'A tiny model beats a big one at sorting support tickets', summary: 'Trained on six thousand labelled tickets, the small model was faster and cheaper, and no worse on the rare cases.', link: 'https://sampleweekly.example/2026/12/tiny-model-tickets', advertisement: false, topic: 'Machine learning' },
      { title: 'Agent frameworks compared: what each does when a tool times out', summary: 'Four frameworks, one slow tool. Only two of them told the user what happened.', link: 'https://sampleweekly.example/2026/12/agent-frameworks-timeouts', advertisement: false, topic: 'AI agents' },
      { title: 'Phishing kits now copy your company\'s help desk', summary: 'The pages match fonts, colours and even the ticket numbers. Three signs that still give them away.', link: 'https://sampleweekly.example/2026/12/helpdesk-phishing', advertisement: false, topic: 'Security' },
      { title: 'Terminal assistants and secrets: keep keys out of the prompt', summary: 'A habit worth having: give the assistant a way to use a key, never the key itself.', link: 'https://sampleweekly.example/2026/12/assistants-and-secrets', advertisement: false, topic: 'Claude Code' },
      { title: 'Hardware corner: a keyboard for people who hate keyboards', summary: 'Twelve keys, one dial. Odd, and oddly pleasant.', link: 'https://sampleweekly.example/2026/12/twelve-key-keyboard', advertisement: false, topic: 'Hardware' },
    ],
  },
  {
    name: 'Data Notes',
    subject: 'Data Notes: cleaning a messy export',
    stories: [
      { title: 'Cleaning a messy customer export in an afternoon', summary: 'Dates in three formats, names in two alphabets. A step-by-step list that worked.', link: 'https://worknet.example/data-notes/messy-export', advertisement: false, topic: 'Data analysis' },
      { title: 'Sampling a billion rows without lying', summary: 'Why a random sample can mislead, and the stratified one that did not.', link: 'https://worknet.example/data-notes/honest-sampling', advertisement: false, topic: 'Data analysis' },
      { title: 'Sponsored: Harrowgate Data, dashboards in minutes', summary: 'Connect a table, pick a chart, share a link. Free for small teams.', link: 'https://ads.harrowgate.example/dashboards?src=datanotes', advertisement: true, topic: null },
    ],
  },
  {
    name: 'The Daily Sample',
    subject: 'The Daily Sample: why the review bot obeyed text nobody could see',
    stories: [
      { title: 'Why a review bot obeyed text nobody could see', summary: 'A closer look at the hidden-text trick: what the bot read, what a person saw, and why the two differed.', link: 'https://secnotes.example/why-the-bot-obeyed', advertisement: false, topic: 'Security', same: 'hidden-text-review-bot' },
      { title: 'Agent logs you can actually read', summary: 'A team replaced raw traces with one line per decision. Reviews got shorter and less tense.', link: 'https://news.harbourpost.example/agents/readable-logs', advertisement: false, topic: 'AI agents' },
    ],
  },
  {
    name: 'People and Tools',
    subject: 'People and Tools #59: what to hand to an assistant',
    stories: [
      { title: 'Pairing with a coding assistant: what to hand over first', summary: 'Start with the tests and the chores. Keep the design for yourself, at least until you trust the habit.', link: 'https://peopleandtools.example/p/59/what-to-hand-over', advertisement: false, topic: 'Claude Code' },
      { title: 'Quarterly planning without the meeting', summary: 'One document, comments for two days, a decision on the third.', link: 'https://peopleandtools.example/p/59/planning-without-meeting', advertisement: false, topic: 'Team habits' },
      { title: 'Sponsored: Fieldnote Cloud, free for sixty days', summary: 'Sixty days of Fieldnote Cloud, on the house. Your notes, on every screen you own.', link: 'https://ads.fieldnote.example/try?src=peopleandtools', advertisement: true, topic: null },
    ],
  },
  {
    name: 'Lead Sample',
    subject: 'Lead Sample: your Wednesday brief',
    stories: [
      { title: 'Sandboxed shells for agents arrive', summary: 'A new kit runs every agent command in a container with a short list of allowed files.', link: 'https://click.leadsample.example/t/Rx41pw?to=sandboxed-shells', advertisement: false, topic: 'AI agents', same: 'sandboxed-shell' },
      { title: 'The week in password managers', summary: 'Three vendors changed their pricing. None changed their security.', link: 'https://click.leadsample.example/t/Zc07ne?to=password-managers-week', advertisement: false, topic: 'Security' },
    ],
  },
];

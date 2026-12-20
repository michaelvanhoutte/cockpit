# @cockpit/connector-gmail

Brings Gmail conversations into Cockpit as Tasks: those labelled `Cockpit` or with a label that names a Panel, or those with a starred email. A connection follows labels or the star, never both.

This file holds how Gmail behaves and why the connector copes as it does. What each call does is in the code:

| Question | File |
|---|---|
| The order of a check, and what is saved between checks | `src/sync.ts` |
| Reading Gmail's answers | `src/messages.ts` |
| Drafts and their links | `src/drafts.ts` |
| Tokens and the call budget | `src/mailbox.ts` |
| Sent and recent emails to pick from | `src/sent.ts` |
| Newsletters: finding them and reading one | `src/newsletters.ts` |

## Marks and labels

- **A label belongs to a message, not to a conversation.** Labelling a conversation labels the messages it holds at that moment. A later reply arrives without the label.
- So an Item reads the newest message that carries the label, and a reply never makes a conversation look unmarked or new.
- **A star belongs to one email.** Cockpit makes one Item for the whole conversation, and closes it when no email in it is starred.
- *Done* takes the star off the whole conversation. Reopening in Cockpit stars nothing, because that would star emails nobody chose.
- **Gmail says that an email is starred, never when.** Stars therefore count from the moment of connecting, and a full listing of stars only closes Items.
- The star is the system label `STARRED`. Outlook's flag for follow-up sets it too.
- Label names are unique whatever their case, so `cockpit` is the same label as `Cockpit`.
- A message in the bin or marked as spam keeps its labels, but Gmail leaves it out of label listings. Cockpit counts it as unmarked.
- Gmail's own labels have type `system`, the inbox tabs (`CATEGORY_*`) among them. They are never reported as an Item's names.
- **Renaming a label leaves nothing in the history.** The new name reaches Cockpit when the conversation's labels next change or it is next read in full.
- A label put on a message that lacks the mark, such as a reply, waits for the same moment. Cockpit looks only at label changes on marked messages.
- A change that names a deleted label is refused whole. A reopen therefore leaves out labels deleted since *Done*.
- A Panel-named label already on mail, or put there before its Panel existed, brings nothing in.

## Reading changes

- **The history can be filtered by one label only.** Cockpit watches several labels, and replies without a star, so it reads the history unfiltered and sorts the records itself.
- **A deletion in the history names no labels**, so it may concern any conversation. For others, only a read of the conversation says where the mark now stands.
- The history names no sender either.
- **A history position lapses after about a week**, and Gmail then answers `404`. That is the signal for a full listing from a fresh position.
- Record the position before a full listing starts, or mail marked while it runs is lost.
- **A reply moves a conversation to the front of a listing**, past a reader who is part-way down. Read the front page again at the end, or that conversation is closed as unseen.
- A starred listing takes 500 ids a page, Gmail's ceiling, and reads nothing else. A mailbox with tens of thousands of stars needs several checks to connect.
- A full listing by label costs one read per conversation labelled `Cockpit`. It runs on connecting, on a lapsed position and on a changed choice, never on a schedule.

## Conversations and who wrote

- **Gmail's `SENT` label says a message is yours**, whatever address it was sent as. The From address does not: it may be a send-as alias.
- An alias is learned only from a message sent with it. One never seen sending counts as somebody else's address.
- Bcc is not read: Gmail shows it only on messages you sent, where it names people the others never saw.
- **A conversation's id is the id of its first message.** A link to it opens that old message when conversation view is off, so links name the newest message.
- A bare message id could therefore name an existing conversation's Item. Items that older releases made of one email carry the prefix `message:`.
- Gmail's phone website ignores the computer link (`#all/…`) and opens the inbox. The manifest's `phoneLink` gives the address that works there.
- The search and list calls leave out the bin and spam by themselves. The `snippet` they lead to is HTML-escaped.
- The phrases of a phone's signature are in both mail connectors. Change them together: `packages/connectors/phone-signatures.json` is the list both are tested against.

## LinkedIn message notifications

A LinkedIn message arrives as an email in a Gmail thread of its own. Cockpit follows the LinkedIn conversation it tells of, not the email. `packages/linkedin-mail` reads it.

- A notification is recognised by a `linkedin.com` sender and a link to `/messaging/thread/<id>/`. The link may go through LinkedIn's `/comm/` address or sit inside a redirect, sometimes two deep.
- The link in the email carries tracking and a sign-in token. Only an address rebuilt from the thread id is kept, and redirects are never fetched.
- Only the other person's messages are seen, never what you answer on LinkedIn.
- **Later notifications are found by sender**: `messages-noreply@linkedin.com` and `messaging-digest-noreply@linkedin.com`. If LinkedIn changes or adds one, new messages stop arriving and nothing reports an error.
- Each look covers the 100 newest such emails. After a long gap between checks, older ones are missed.

## Drafts

*Email…* and *Reply…* make a draft, only on a connection that follows the star, since that is the one that reads replies.

- **Never retry making a draft.** Two calls leave two drafts in a real mailbox.
- Gmail adds the From itself. Nothing is quoted into a draft made through the API.
- A reply needs `threadId`, `In-Reply-To`, `References` and the subject behind *Re:* for Gmail to thread it.
- [`users.drafts.update`](https://developers.google.com/gmail/api/reference/rest/v1/users.drafts/update) replaces the whole message and keeps the draft's id. Name the conversation again, or the draft leaves it.
- A draft in the bin still exists until the bin is emptied. Cockpit counts it as deleted.
- A sent draft may keep its message id (`DRAFT` off, `SENT` on) or come back as a new message. Both count as sent.

**The link that opens a draft uses a code Gmail does not document.** It is the text below in base64, rewritten in Gmail's alphabet of consonants (`src/drafts.ts`). Links built this way opened real drafts of both kinds.

| Draft | Address | Text |
|---|---|---|
| New email | `#drafts?compose=` | `f:<conversation id in decimal>\|msg-a:<draft id>+msg-a:<draft id>` |
| Reply | `#drafts/` | `f:<conversation id in decimal>\|msg-f:<latest email's id in decimal>` |

Should Gmail change the code, the link opens a blank message.

## Sign-in and tokens

- **Google gives a refresh token only when asked.** Without `prompt=consent`, a mailbox that was connected before comes back with none. `access_type=offline` is needed too.
- Each permission can be unticked on Google's consent screen. A grant without `gmail.modify` is refused with a sentence saying so.
- Google offers nothing narrower than `gmail.modify` that can remove a label. Touching only the followed mark is Cockpit's rule, not Google's.
- Access tokens last an hour. Google does not rotate the refresh token.
- The token answer says `expires_in` but not since when. A credential that was never refreshed here is therefore refreshed before its first use.
- A refresh answered `400` or `401` means the sign-in is no longer accepted. Any other failure is Google not answering this time.
- **Revoking ends the whole grant, not one token.** The host revokes only when no other Workspace holds the same mailbox.

## Limits

- **A check makes at most 40 calls out** (`CALLS_PER_RUN`). It was set for the free plan's 50; Workers Paid, which Cockpit is on, allows 10,000. Token refreshes and pushed changes count.
- A check that runs out saves its place inside the page, or a page larger than the budget would never finish.
- `408`, `429`, any `5xx`, and a `403` whose reason is a rate limit mean "later". Any other refused label change is given up on, so it cannot hold up the rest.
- The rate-limit reasons are `rateLimitExceeded`, `userRateLimitExceeded`, `dailyLimitExceeded` and `quotaExceeded`.

## Newsletters

- **A newsletter email is one with a `List-Unsubscribe` header.** Mail without it never leaves the connector, and sent and draft mail is left out.
- **A look is a search over a period, 200 emails a page.** Only headers are read, four at once for each look, so two Workspaces on one account read eight. A step spends at most 210 calls; where retries use them up, the look ends as a failure and the next starts from the same place.
- **An email is read in full only when asked for**, by its id.
- **Errors reach the person in words**, such as "Connect again.", never as Gmail's own message.

## Setup

- The connector is registered where `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` are set. The Google project is described in [`docs/deployment.md`](../../../docs/deployment.md), "A Google Cloud project for Gmail".
- **The label is not created for the person.** A mailbox with neither `Cockpit` nor a label that names a Panel fails the connection and says why.
- The contract test needs a dedicated mailbox with a `Cockpit` label on a conversation, and the three `GMAIL_CONTRACT_*` secrets. `tests/contract/recorded-answers.test.ts` says how to prepare it.

## Not yet known

- **Whether the contract test passes.** It skips without its secrets, so a green Contract run proves nothing about Gmail. Its case that lists emails has never run against a real mailbox.
- **Whether a draft made, opened and sent in real Gmail behaves as the stand-in does**: the draft keeping its id while it is edited, and how long the call takes.
- **Whether a real LinkedIn notification reads as the fixtures say**, and whether `messages.list` with `q=from:` finds it. The fixtures were rebuilt from the publicly seen format, and no contract test covers them. Replace them with a captured email when there is one.
- **Whether Gmail's phone website still opens the `phoneLink` address** (`/mail/mu/mp/?authuser=<mailbox>#cv/All%20Mail/<conversation id>`, and `#tl/Drafts` for drafts). Gmail does not document it. Only a real phone shows a change.
- **Whether a link to one email (`#all/<message id>`) opens at that email in conversation view** as well as with it off. Only a real mailbox shows it.

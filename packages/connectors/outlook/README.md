# @cockpit/connector-outlook

Brings Outlook conversations into Cockpit as Tasks, from a Microsoft 365 mailbox: those with a message flagged for follow-up, or those with the category `Cockpit` or a category that names a Panel. A connection follows the flag or categories, never both.

Microsoft Graph's behaviour, and the choices that follow from it, are below. For the calls themselves, read:

| Question | File |
|---|---|
| The order of a check, and what is saved between checks | `src/sync.ts` |
| Reading received mail, and who wrote | `src/conversations.ts` |
| Which categories count | `src/watching.ts` |
| Putting a flag or category back, or taking it off | `src/mirroring.ts` |
| Drafts | `src/drafts.ts` |
| Tokens, refusals and the call budget | `src/graph.ts` |

## Flags and categories

- **Graph's default message ids change when a message moves folder.** Every request therefore asks for immutable ids (`Prefer: IdType="ImmutableId"`). Without them an archived message looks new, and its Item closes.
- A completed flag (`complete`) is not a mark. Only `flagged` is.
- Outlook compares category names without regard to case.
- **Outlook accepts a category name on a message whether or not the mailbox's category list holds it.** Unlike Gmail's label, a missing `Cockpit` category fails nothing.
- A message in Deleted Items keeps its flag and categories, and `/me/messages` lists it. Cockpit leaves it out by its `parentFolderId`.
- Graph's filter only narrows the listing. The connector checks every mark again on what comes back.
- *Done* completes every flag in the conversation, or takes off its watched categories. Reopening puts those categories back, but sets no flag, because that would flag mail nobody chose.
- A conversation Item's names are the categories of its messages. Following the flag, that also covers unflagged messages with a category that names a Panel.

### A flag's date

**Take the date part of `flag.dueDateTime` as written, and convert nothing.** Outlook stores the chosen day at midnight and labels it `UTC`, whatever the mailbox's own zone. Converting it would move the day.

Seen in a real mailbox in Brussels, for a message flagged *Morgen* (tomorrow) on 14 November:

```json
"dueDateTime": { "dateTime": "2026-11-15T00:00:00.0000000", "timeZone": "UTC" }
```

- A completed flag keeps its date in Graph, so only a `flagged` message counts as having one.
- A date that is removed in Outlook leaves the Item's date alone.

### Writing a category

- **Categories are written as one whole list.** It is read first and written back, so a careless write loses a category the person just added.
- Each write names the version it read (`If-Match` with `@odata.etag`) and is refused if the message changed since. A message for which Graph gives no version is never written.
- `412` is the refusal. Exchange also answers `409` (`ErrorIrresolvableConflict`) for the same thing.
- A flag write can also meet `409`, when the message is saved at the same moment. It waits for the next check.

## Reading changes

- **Every check lists all marked messages and compares ids with the last listing.** The cost is saved state that grows with the number of marks.

| Rejected | Why |
|---|---|
| Delta query | works per folder, so the calls grow with the folders |
| Change notifications | subscriptions to renew, and a full check would still be needed |
| Reading every marked message each time | hundreds of bodies every five minutes |

- A message's last-modified time does not say when it was marked, since reading the message moves it too. Marks therefore count from connecting: the first complete listing brings nothing in.
- The same holds for a category that starts to name a Panel. Mail that already carries it is recorded and not brought in.
- **Only a complete listing may close Items.** One that stopped half-way would close Items that are still marked.
- Follow a next-page link (`@odata.nextLink`) only to the origin the token is for.

## Conversations and who wrote

- [`GET /me/messages`](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0) covers every folder, Sent Items and Deleted Items included. One read of recent mail therefore serves all conversations followed.
- Graph allows `$orderby` with `$filter` only on a property that is also in the filter, and it must come first.
- **Recent mail is read by `receivedDateTime`, not `createdDateTime`.** For a reply, [`createdDateTime`](https://learn.microsoft.com/en-us/graph/api/resources/message?view=graph-rest-1.0) is when its draft was started. One sent long after that would fall behind the place reached and never be seen.
- Each read starts five minutes before the last check began, so a message stamped late is still seen.
- **A message is yours if it is in Sent Items**, whatever address it was sent from.
- It is also yours if it was sent from an address already seen in Sent Items, or from your Cockpit alias. The alias's copy of your own mail arrives in the Inbox.
- The mailbox's own address is read from the identity token kept with the sign-in. Where the token names none, that address may count as somebody else's.
- A received copy never shows Bcc.
- `bodyPreview` puts the text on one line, so quoted mail is found by its phrases, not its line breaks.
- Graph sometimes answers HTML when plain text was asked for. The tags are then taken out.
- The phrases of a phone's signature are in both mail connectors. Change them together: `packages/connectors/phone-signatures.json` is the list both are tested against.

## Drafts

*Email…* and *Reply…* make a draft, only on a connection that follows the flag.

- **Never retry making a draft.** Two calls leave two drafts in a real mailbox.
- [`createReply`](https://learn.microsoft.com/en-us/graph/api/message-createreply?view=graph-rest-1.0) addresses the reply, puts it in the conversation and quotes the earlier email. It has no documented request body.
- Claude's words are therefore added by a second call, above the quoted email. [A body can be changed only while `isDraft` is true](https://learn.microsoft.com/en-us/graph/api/message-update?view=graph-rest-1.0).
- **If that second call is refused, an empty reply draft stays in the mailbox.** Cockpit tells the person that no draft was made and does not know about the empty one.
- `webLink` opens a message in Outlook on the web. It serves for the draft, and for the conversation once sent.
- [`uniqueBody`](https://learn.microsoft.com/en-us/graph/api/resources/message?view=graph-rest-1.0) is the part of a message that is its own. Graph returns it only when asked by name, and it may still hold quoted mail, which is cut.
- `hasAttachments` does not count an image pasted into the text. A rewrite looks for images itself, so as not to lose one.
- A sent draft may no longer be known by its id. A message of yours in Sent Items in the same conversation says it was sent, and otherwise it was deleted.

## Sign-in and tokens

- **Microsoft rotates the refresh token on every refresh.** The new one is kept before the new access token is used. If it cannot be kept, the connection fails and asks to connect again, since the old token may no longer work.
- The token answer says `expires_in` but not since when. A credential that was never refreshed here is therefore refreshed before its first use.
- A refresh answered `400` or `401` means the sign-in is no longer accepted.
- `AADSTS65001` and `AADSTS90094` are the exception: the organisation withdrew its approval, and the message says so.
- **Work and school accounts only.** Personal accounts sign in through the same address, with the tenant `9188040d-6c67-4c5b-b112-36a304b66dad`, and are refused.
- `Mail.ReadWrite` is required, and an administrator can withhold it. Microsoft offers nothing narrower that can set a flag or category. Touching only the mark is Cockpit's rule, not Microsoft's.
- `MailboxSettings.Read` is the least permission Microsoft documents for the category list. It is optional: without it only `Cockpit` is followed, until the person connects again.
- **Microsoft offers no way to revoke one application's grant.** The only call that ends a person's tokens signs them out everywhere. Disconnecting forgets the sign-in, and the person removes Cockpit at Microsoft.

## Limits

- The budget for one check is `OUTLOOK_CALLS_PER_RUN` in `apps/api/src/connectors/registry.ts`. It includes token refreshes and pushed changes.
- **A category listing stops after about 3,500 marked messages** and keeps its last calls for new mail. New marks among what it read still arrive, but nothing is closed.
- Following the flag, a listing too long for one check never finishes, and nothing arrives. That takes thousands of flags.
- Outlook allows an app about four requests at once to one mailbox, so message bodies are read three at a time.
- `408`, `429` and `5xx` end the check quietly. `Retry-After` is not read, because the next check is five minutes away.
- Any other refusal to list mail fails the connection, such as a mailbox without Exchange Online. A refused change to one message is given up on, so it cannot hold up the rest.

## Setup

- The connector is registered where `MS_CLIENT_ID` and `MS_CLIENT_SECRET` are set. Teams uses the same Entra application and is never asked for the mail permissions. See [`docs/deployment.md`](../../../docs/deployment.md), "An Entra application".
- The contract test needs a dedicated Microsoft 365 mailbox and the three `OUTLOOK_CONTRACT_*` secrets. `tests/contract/recorded-answers.test.ts` says what the mailbox must hold.

## Not yet known

- **Whether the contract test passes.** It skips without its secrets, so a green Contract run proves nothing about Graph. Until it has run, the payloads in `tests/graph-payloads.ts` are Graph's documented shapes, not captured answers.

The contract test has a case for each of these:

- Whether Exchange gives a sent message a `receivedDateTime` of when it was sent. Graph does not document it, and reading recent mail depends on it.
- Whether `conversationId` accepts `eq` in a filter.
- Whether Graph combines the filter with the selected fields without an `InefficientFilter` error, and whether `categories/any(c:c eq 'Cockpit')` ignores case. The connector checks the marks itself either way.
- **Whether Graph honours `If-Match` on a message `PATCH`**, and answers `412` or `409`. It documents `412` only for drive and list items. If it ignored the header, a category changed between the read and the write would be lost.

It has no case for these:

- **Whether a draft made, opened and sent in real Outlook behaves as the stand-in does**: `webLink` opening it for writing and not for reading, its id staying the same through sending, and how long the calls take.
- Whether `createReply` on a message of your own addresses it to the person it went to.
- **What `uniqueBody` holds for a reply draft, and how Outlook rewraps the words Cockpit put in it.** Cockpit takes it as everything above the quoted email. If Outlook answers more, Claude's drafts read as edited by you: they open, but are never rewritten.

# @cockpit/connector-teams

Puts a *Save to Cockpit* action on a Teams message, and reads the message behind a pasted Teams link. Teams delivers each save to `POST /ingress/teams/…`; `src/activity.ts` proves the call is genuine and reads it.

This file holds how Teams behaves. Lines marked **Unverified** have not been seen in a real Teams client or tenant.

## The save action

- **Teams' own Saved list has no Graph API** (checked August 2026), so Cockpit needs an action of its own.
- **A message action needs a real Azure Bot resource.** The simpler message extension without a bot supports search commands only.
- **Each press of Save makes its own Item**, named `conversation:message:activity id`. The activity's own `id` is what makes a press that Teams delivers twice one Item.
- `messagePayload.id` is unique within a conversation only, so the name holds the conversation too.
- **Unverified:** that Teams keeps the same activity `id` when it delivers a press again. If not, a retry saves a second Item.
- A call without an `id` is refused. An invented one would make every retry a new Item.
- Teams delivers a call again until it gets a `200`. What an Item cannot hold is therefore cut here, never refused.
- The note typed in the dialog arrives in `value.data`, under the manifest's parameter name (`note`, or `saved` from an older package). **Unverified:** that it arrives there, and that Send works with the box empty.
- A message body is HTML unless it says otherwise.
- **The reply is `{ task: { type: "message", value } }`**, so only the person who clicked sees it.
- Do not reply with `{ composeExtension: { type: "message" } }`: Teams showed a dialog reading "unsupported". Microsoft's list of replies to an action command names only `composeExtension` results that insert a card.
- **Unverified:** the task reply. It is not on Microsoft's list either.

## Proving a call is from Teams

- **The token is signed by the Bot Framework and says nothing about the person.** Who saved the message is in the body, and is worth nothing until the token is proved.
- The token is issued by `https://api.botframework.com`, with the bot's App ID as its audience.
- **Any Teams app can be pointed at this address, and its calls are genuinely signed.** The audience is checked apart from the signature, so the log tells another bot's call from a forged one.
- The `serviceurl` claim is all lower-case, unlike the others. It must equal the activity's `serviceUrl`, or a replayed body could have its answer sent to an address an attacker chose.
- Signing keys rotate. They are found through `https://login.botframework.com/v1/.well-known/openidconfiguration` and never written down here.

## The manifest

- **Ask for `identity` and nothing else.** The action already carries the message. `messageTeamMembers`, for example, would let the app message every member of a team, which an administrator has to weigh.
- Teams refuses an upload that has a property its schema does not define.
- **Only `bots` names scopes (`personal`, `team`, `groupChat`)**, and its `botId` must be the message extension's own.
- Observed: without a `bots` entry the action appeared in a channel, and not in the one chat tried, a chat with yourself.
- **Unverified:** that the scopes decide where the action appears, and whether a chat with yourself offers it now. Microsoft documents neither.
- A `bots` entry also lets people write to the bot, and Teams send it events. Any call that is not a save is answered with a `400` and a warning in the log.

## Reading a pasted message link

The link shapes and the Graph address for each are in `src/reading.ts`.

- Only a channel link carries the team, as `groupId`. A link to a reply also carries its post, as `parentMessageId`.
- Graph gives no access to personal Teams (`teams.live.com`), so those links are never read.
- Microsoft rotates the refresh token, so the new one is kept before the message is read.
- **Unverified:** the link shapes, and that a meeting chat reads like any other chat. Both come from Microsoft's documentation.

## Not built: direct messages and mentions

Researched in August 2026 and never tried.

- **One subscription covers all of a person's chats**: `/users/{user-id}/chats/getAllMessages`, with delegated `Chat.Read`. It has to be renewed, and Microsoft [may charge for it](https://learn.microsoft.com/en-us/graph/teams-licenses).
- **Nothing reports "mentioned anywhere".** It takes a subscription per channel, with delegated `ChannelMessage.Read.All`, and a filter on `mentions`.
- Subscriptions for a whole tenant need application permissions, which is too broad.

## Setting it up (once, by hand)

This is done once per environment, and is deliberately not automated.

1. Create an **Azure Bot** resource with a Microsoft App ID, **single-tenant**. Microsoft stopped creating multi-tenant bots after 31 July 2025, so only the bot's own tenant can install this app.
2. Point its **messaging endpoint** at `https://<app origin>/ingress/teams/messages`.
3. Enable the **Microsoft Teams** channel on it.
4. Put the App ID in the environment: `wrangler secret put MS_BOT_APP_ID`, with `--env staging` for staging. Without it the address answers `404`, Teams cannot be connected and pasted Teams links are not read.
5. Put the App ID in `teams-app/app-ids.json`.
6. Build and upload the package with the `teams-app-upload` skill, or build it with `node scripts/teams-package.mjs <staging|production>` and upload it in the Teams admin center. The tenant's custom app upload policy has to allow it.
7. In Cockpit, connect that Microsoft account to a Workspace under **Settings › Connections**, so a save has somewhere to go.

The Entra application for connecting accounts is a separate, multi-tenant registration. It does not have to match the bot.

**When the manifest changes, raise its `version` and upload it as a new version of the same app.** Microsoft says a changed app configuration [is not picked up otherwise](https://learn.microsoft.com/en-us/microsoftteams/platform/concepts/deploy-and-publish/apps-upload). Uploaded as a second app, the action can show twice.

## Tests

`tests/contract/` asks Microsoft whether the metadata, keys and issuer assumed here still stand. What a save becomes is proved in `apps/api/tests/integration/http/teams-ingress.test.ts`, and a pasted link in `pasted-message-links.test.ts` beside it.

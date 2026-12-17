# Slack Integration Options

**Not built.** Findings from August 2026, tested on a free workspace with few messages. Check them again before building. The tests and the exact queries are in [poc/slack-realtime](../poc/slack-realtime/README.md).

The aim: direct messages, mentions of you and messages you saved in Slack become Items in Cockpit, without Cockpit receiving your colleagues' other conversations.

## Selected Approach

Use Slack's Real-time Search (`assistant.search.context`) with the person's own sign-in, when they open or refresh Cockpit.

| Option | Verdict | Reason |
|---|---|---|
| 1. Events API | Rejected | Slack has no "this person was mentioned" event, so Cockpit would receive every message in the channels it watches. A security team would rightly object. |
| 2. The older message search | Rejected | Also asks only for what is needed, but is the older of the two. It was not tested. |
| **3. Real-time Search** | **Chosen** | Returns only messages that concern the person, with everything an Item needs. |

## What to bring in

| Signal | How to keep up | Note |
|---|---|---|
| Saved messages | Read the whole list each time and compare | The strongest signal: you said you want to come back to it. |
| Direct messages | Ask for messages since the last one seen | |
| Mentions | Ask for messages since the last one seen | Found every real mention in the test, and nothing else. |

Saved messages need the whole list because Slack filters on when a message was sent, not on when you saved it. An old message saved today would be missed.

## Limits of Slack

- **About 10 requests a minute per person, plus a daily limit Slack does not publish.** It is meant for searches a person starts, not for checking in the background.
- **Only an app made inside a company or listed in Slack's Marketplace may use it.**
- **Searching by meaning needs Slack's Business+ plan.** Searching by words works on the free plan and is enough here.
- **`@channel`, `@here` and group mentions are not found**, because they do not contain your name.
- **Unread state is not included.** Do not ask for it: a message read on your phone may still need a reply.

## Traps

- Put `is:saved` in the query text. In the documented `modifiers` field Slack ignores it and returns everything.
- Asking "since" returns the last message again. Compare on `message_ts`; adding a second can skip messages sent in that same second.
- You search for `<@U123>`, but the text comes back as `<@U123|Name>`.
- Leave out messages from bots and your own.

## To decide or test first

- Is refreshing only when you open Cockpit good enough? If not, ask Slack what background use it allows before building on it.
- Will Cockpit be an app per company, or go through Slack's Marketplace review?
- Are messages with only an emoji, a link or a file found? This was not tested.
- Does a message you un-save disappear from the list? That could close the Item, but was not tested.

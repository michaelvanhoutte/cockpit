# Notion Integration Options

**Not built.** Findings from August 2026, partly tested on a free workspace. Check them again before building, since Notion changes its API. The tests, their results and what stayed untested are in [poc/notion-inbox](../poc/notion-inbox/README.md).

The aim: what needs you in Notion (a task assigned to you, a mention, a reply to your comment) becomes an Item in Cockpit, on Notion's free plan.

## Recommended way

Use Notion's notification emails to learn that something happened, and the Notion API to read it and to see when it is finished.

1. Notion sends an email for a mention or a comment, within about three minutes.
2. Decode the tracking link in it, without opening it. It names the page, the block, the kind of event and an id to spot duplicates.
3. Read that page or block through the API, and make or update the Item.
4. Read the followed pages again later to see what is finished, since Notion sends no email for that.
5. Now and then, read everything shared with Cockpit to catch what was missed.

## Revision, August 2026

Webhooks were the first choice, and email replaced them:

| Option | Verdict | Reason |
|---|---|---|
| 1. Read Notion's own Inbox | Impossible | The API does not offer it. |
| 2. Query databases regularly | Backup only | Finds assigned tasks, not mentions in text or comments. |
| **3. Notification emails** | **Chosen, with the API** | An email waits until it is read, and names the exact block. |
| 4. "Send webhook" automation | Rejected | Needs a paid plan, and setting up per database. |
| 5. Integration webhooks | Replaced by 3 | Free, but Notion stops retrying after about a day, so an event can be lost. |

## Limits of Notion

- **The link format in the emails is not documented** and can change without notice. Decoding then fails visibly rather than giving a wrong answer.
- **Search covers titles only.** Finding mentions without the email means reading every page.
- **A new comment does not change its page's edit time**, so "what changed since" misses comments. Most are attached to a block, and asking for the page's comments does not return those.
- **A resolved comment stops being returned**, exactly like a deleted one.
- **An integration sees only pages shared with it.** An email can announce a page Cockpit cannot read.
- **The integration is its own user.** Filtering on "me" returns nothing; use the person's id.

## To decide or test first

- Does Notion email you when you are assigned a task? This was not tested, and assigned tasks matter most.
- Would Notion's own MCP server do better? It searches page text and can return resolved comments, but is not meant for background syncing.
- How will people share the right pages with Cockpit?

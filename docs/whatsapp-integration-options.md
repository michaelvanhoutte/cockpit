# WhatsApp Integration Options

**Not built, and nothing here was tested.** Findings from August 2026; check them in Meta's documentation first.

The aim: messages arriving on your existing number become Items in Cockpit, while WhatsApp keeps working on your phone.

## Recommended way

Move the number to the WhatsApp Business App, then connect that same number to Meta's Cloud API through **Coexistence**. Meta then sends incoming messages to Cockpit.

| Other option | Why not |
|---|---|
| Keep a personal account | Meta offers no API for it. |
| Automate WhatsApp Web | Unofficial: it can break at any time and may get the account blocked. |
| The Cloud API on a second number | People write to your existing number. |

## Limits of WhatsApp

- **Group chats cannot be read.** Meta's Groups API covers only groups made through it, not your family or work groups.
- Coexistence has its own entry conditions, and some messages may cost money.

## To decide or test first

- Is it still worth it without group chats?
- Are you willing to move your own number to the Business App?
- Does your number qualify for Coexistence?

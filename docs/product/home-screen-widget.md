# Home-screen widget

**A Panel's Items can sit on an Android home screen.** Android lets no installed web app put a widget there, so this is a small native app, *Cockpit widget*, whose only job is that widget. Cockpit itself stays the web app it is.

## Getting it

**Settings › Android widget is where you get it**, as a download from a GitHub release and not from a store. How it is released is in `docs/deployment.md`, "The Android widget".

- **What that section offers depends on the device, never on the window's width:** an Android phone gets the download, a computer is told to open Cockpit on the phone, and an iPhone has no such section.
- **The widget does not update itself, and Cockpit does not know which version is installed.** You download it again.
- **A staging build is a second app beside the first**, each reading its own Cockpit.

## Signing in

**It signs in once, through Cockpit's own sign-in and consent, for every widget on the phone.**

- **It only reads Panels.** It cannot change, finish or capture anything; its **+** opens Cockpit's own Capture.
- **It is a connected app like any other**, so it is listed and disconnected under *MCP connections* ([accounts.md](accounts.md)). Disconnecting signs out every widget and wipes every list kept on the phone.
- **After the first sign-in it asks once to run in the background**, since Android may otherwise leave the list hours old. Declining leaves it working, refreshed when Android allows.

## What it shows

**A widget is one Panel of items or one Filter panel**, from any Workspace. Several widgets can each show a different one.

- **Every Item the Panel shows, in the Panel's own order and groups.** The count takes an Item that sits in two groups once.
- **The Dashboard filter does not apply**, so a widget always shows the whole Panel.
- **"Today" is the phone's day, not the server's.**
- **Tapping a row opens that Item in the installed Cockpit**, or in the browser where it is not installed.

## Staying honest

**It refreshes by itself about every half hour, and when you press refresh, and always says when the list was read.** Offline, or when the server fails, it keeps the last list and says *offline* beside the time.

**When it cannot show a list it says why in one line, and a tap does the useful thing, never an empty list:** signed out leads to signing in, a deleted Panel to picking another, and a version too old for this Cockpit to the release page.

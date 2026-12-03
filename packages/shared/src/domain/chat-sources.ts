/**
 * The chat apps a captured screenshot can be read as ("Capture: a captured chat screenshot is never seen by the reading",
 * issue 2149), each a source the core names itself: there is no connection behind it and no link back, only a name the row
 * shows and the sender the screenshot showed. **A closed list**, since the model answers from it and an Item's source is
 * read back from it; an app that cannot be told is `Chat`.
 *
 * Their ids start `chat`, so none is ever a connector's: a Microsoft Teams chat screenshot is `chat-teams`, never the Teams
 * connector's own id, which would offer connector behaviour with no link to act on.
 */
export const CHAT_APPS = [
  { id: 'chat-whatsapp', name: 'WhatsApp' },
  { id: 'chat-signal', name: 'Signal' },
  { id: 'chat-telegram', name: 'Telegram' },
  { id: 'chat-messenger', name: 'Messenger' },
  { id: 'chat-instagram', name: 'Instagram' },
  { id: 'chat-imessage', name: 'iMessage' },
  { id: 'chat-messages', name: 'Messages' },
  { id: 'chat-teams', name: 'Microsoft Teams' },
  { id: 'chat-slack', name: 'Slack' },
] as const;

/** The source of a chat whose app cannot be told. */
export const CHAT_UNKNOWN_APP = { id: 'chat', name: 'Chat' } as const;

export type ChatApp = (typeof CHAT_APPS)[number] | typeof CHAT_UNKNOWN_APP;

/** Every name the model may answer the app with: the list, then *Chat*. */
export const CHAT_APP_NAMES: readonly string[] = [...CHAT_APPS.map((app) => app.name), CHAT_UNKNOWN_APP.name];

/**
 * The app an answer names: the list's own, matched on its name whatever the case, and *Chat* for anything else - a name
 * outside the list, an empty answer or one that is not text.
 */
export function chatAppNamed(name: unknown): ChatApp {
  if (typeof name !== 'string') return CHAT_UNKNOWN_APP;
  const wanted = name.trim().toLowerCase();
  return CHAT_APPS.find((app) => app.name.toLowerCase() === wanted) ?? CHAT_UNKNOWN_APP;
}

/**
 * Whether an Item's source is a chat screenshot's: *Chat* or one of the list above. Asked of the id's shape and not of
 * the list, since the web app's first load asks it and would otherwise carry the whole list.
 */
export function isChatSource(source: string): boolean {
  return source === 'chat' || source.startsWith('chat-');
}

/** What each chat source is called on screen, by its id: what the snapshot's source names carry for them. */
export const CHAT_SOURCE_NAMES: Readonly<Record<string, string>> = Object.fromEntries(
  [...CHAT_APPS, CHAT_UNKNOWN_APP].map((app) => [app.id, app.name]),
);

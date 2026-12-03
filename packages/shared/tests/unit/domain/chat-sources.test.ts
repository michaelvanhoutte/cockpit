import { describe, expect, it } from 'vitest';
import { CHAT_APPS, CHAT_SOURCE_NAMES, chatAppNamed, isChatSource } from '../../../src/domain/chat-sources.js';
import { itemFromASource } from '../../../src/domain/combine.js';

describe('Capture', () => {
  /**
   * "Capture: a captured chat screenshot is never seen by the reading" (issue 2149): a chat app is named by the core and has
   * no connector behind it, so what a row says and what a Merge may do with it are decided from this one list.
   */
  describe('a chat screenshot is a source the core names, from a closed list', () => {
    it.each([
      { situation: 'an app of the list', named: 'Signal', id: 'chat-signal' },
      { situation: 'an app written in other capitals', named: 'MICROSOFT TEAMS', id: 'chat-teams' },
      { situation: 'the app that cannot be told', named: 'Chat', id: 'chat' },
      { situation: 'an app outside the list', named: 'Viber', id: 'chat' },
      { situation: 'an empty name', named: '', id: 'chat' },
      { situation: 'something that is not text', named: 7, id: 'chat' },
    ])('reads $situation as $id', ({ named, id }) => {
      expect(chatAppNamed(named).id).toBe(id);
    });

    it('never gives a chat the id of a connector, which would offer connector behaviour with no link behind it', () => {
      for (const app of CHAT_APPS) expect(app.id.startsWith('chat-')).toBe(true);
      expect(isChatSource('teams')).toBe(false);
      expect(isChatSource('gmail')).toBe(false);
    });

    it('names every chat source on screen, the unknown one Chat', () => {
      expect(CHAT_SOURCE_NAMES).toMatchObject({ 'chat-whatsapp': 'WhatsApp', 'chat-teams': 'Microsoft Teams', chat: 'Chat' });
      expect(Object.keys(CHAT_SOURCE_NAMES).every((id) => isChatSource(id))).toBe(true);
    });

    it('is a source with nothing to finish at, so a Merge takes it as it takes a note', () => {
      expect(itemFromASource([{ source: 'chat-whatsapp' }, { source: 'internal' }])).toBeUndefined();
      expect(itemFromASource([{ source: 'chat' }])).toBeUndefined();
      expect(itemFromASource([{ source: 'gmail' }, { source: 'chat' }])?.source).toBe('gmail');
    });
  });
});

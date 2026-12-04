import { describe, expect, it } from 'vitest';
import { claudeFolderRefusal, claudeLinkFor, folderName, opensInLine, repositoryOf } from '../../../src/index.js';

/**
 * L1: the folder a start opens in ("Send to Claude: every send asks for a folder
 * path: open a start in the repository its last session reported", issue 2146, a
 * child of issue 2109). Cutting a worktree back, refusing a folder, and the words
 * and address the window makes of it are pure; that a report keeps it on the start
 * is apps/api/tests/integration/http/report-by-conversation.test.ts's.
 */

describe('Agents', () => {
  describe('a folder a session reports is kept as its repository', () => {
    it.each([
      { situation: 'a Windows worktree', folder: 'C:\\GitHub\\Cockpit\\.claude\\worktrees\\whiteboard-a6cf5a', kept: 'C:\\GitHub\\Cockpit' },
      { situation: 'a POSIX worktree', folder: '/home/me/cockpit/.claude/worktrees/x', kept: '/home/me/cockpit' },
      { situation: 'a worktree written with the other separator', folder: 'C:/GitHub/Cockpit/.claude/worktrees/x', kept: 'C:/GitHub/Cockpit' },
      { situation: 'a worktree in a folder inside it', folder: '/home/me/cockpit/.claude/worktrees/x/apps/api', kept: '/home/me/cockpit' },
      { situation: 'the worktrees folder itself', folder: '/home/me/cockpit/.claude/worktrees', kept: '/home/me/cockpit' },
      { situation: 'a worktree written in other case', folder: 'C:\\GitHub\\Cockpit\\.Claude\\Worktrees\\x', kept: 'C:\\GitHub\\Cockpit' },
      { situation: 'a worktree of a drive root', folder: 'C:\\.claude\\worktrees\\x', kept: 'C:\\' },
      { situation: 'a worktree of the POSIX root', folder: '/.claude/worktrees/x', kept: '/' },
      { situation: 'a folder that is no worktree', folder: 'C:\\GitHub\\Other', kept: 'C:\\GitHub\\Other' },
      { situation: 'a folder that only looks like one', folder: '/home/me/.claude-worktrees/x', kept: '/home/me/.claude-worktrees/x' },
      { situation: 'a folder named like the worktrees folder inside another name', folder: '/home/me/my.claude/worktrees/x', kept: '/home/me/my.claude/worktrees/x' },
      { situation: 'a folder with spaces around it and a separator at its end', folder: '  /home/me/app/ ', kept: '/home/me/app' },
    ])('$situation', ({ folder, kept }) => {
      expect(repositoryOf(folder)).toBe(kept);
    });
  });

  describe('a folder that is no absolute path, or could harm the link or the line, is refused by the report', () => {
    it.each([
      { situation: 'a Windows drive path', folder: 'C:\\GitHub\\Cockpit', refused: false },
      { situation: 'a drive path with forward slashes', folder: 'D:/work/app', refused: false },
      { situation: 'a share', folder: '\\\\server\\share\\repo', refused: true },
      { situation: 'a share with forward slashes', folder: '//server/share/repo', refused: true },
      { situation: 'a share with mixed separators', folder: '\\/server/share', refused: true },
      { situation: 'a device path', folder: '\\\\?\\C:\\GitHub\\Cockpit', refused: true },
      { situation: 'a share with spaces before it', folder: '  \\\\server\\share', refused: true },
      { situation: 'a right-to-left override', folder: '/home/me/\u202Efdp.exe', refused: true },
      { situation: 'a zero-width space', folder: '/home/me/co\u200Bckpit', refused: true },
      { situation: 'a POSIX path', folder: '/home/me/cockpit', refused: false },
      { situation: 'a name with a zero-width joiner, as in an emoji', folder: '/Users/me/\u{1F468}\u200D\u{1F4BB} work', refused: false },
      { situation: 'a name with a zero-width non-joiner, as Persian is written', folder: '/home/me/\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', refused: false },
      { situation: 'a hidden folder, whose name starts with a dot', folder: '/home/me/.config/app', refused: false },
      { situation: 'a name that only starts with two dots', folder: '/home/me/..hidden', refused: false },
      { situation: 'a path ending in ..', folder: '/home/me/project/..', refused: true },
      { situation: 'a path going up in the middle', folder: 'C:\\GitHub\\Cockpit\\..\\Other', refused: true },
      { situation: 'a path with a . segment', folder: '/home/me/./app', refused: true },
      { situation: 'the root with a dot', folder: '/.', refused: true },
      { situation: 'a path with spaces, a hash and an ampersand', folder: 'C:\\Mijn Map\\Zoë&Co #1', refused: false },
      { situation: 'a path of exactly 1,000 characters', folder: '/' + 'a'.repeat(999), refused: false },
      { situation: 'a relative path', folder: 'repos\\cockpit', refused: true },
      { situation: 'a dot path', folder: './cockpit', refused: true },
      { situation: 'a home shortcut', folder: '~/cockpit', refused: true },
      { situation: 'a drive with no folder', folder: 'C:', refused: true },
      { situation: 'a web address', folder: 'https://example.com/x', refused: true },
      { situation: 'a path with a line break at its end', folder: '/home/me/app\n', refused: true },
      { situation: 'a path with a null byte', folder: '/home/me/\u0000app', refused: true },
      { situation: 'a path with an escape character', folder: '/home/me/\u001b[31mapp', refused: true },
      { situation: 'a path with a line separator', folder: '/home/me/a\u2028b', refused: true },
      { situation: 'a path of 1,001 characters', folder: '/' + 'a'.repeat(1_000), refused: true },
      { situation: 'nothing', folder: '', refused: true },
    ])('$situation', ({ folder, refused }) => {
      expect(claudeFolderRefusal(folder) !== null).toBe(refused);
    });
  });

  describe('the window says where a send opens, and the link carries it only from the start', () => {
    it.each([
      { situation: 'Code with a repository', destination: 'code' as const, folder: 'C:\\GitHub\\Cockpit', says: 'Opens in Cockpit' },
      { situation: 'Cowork with a folder', destination: 'cowork' as const, folder: '/home/me/Notes/', says: 'Opens in Notes' },
      { situation: 'Code with a start that has none yet', destination: 'code' as const, folder: null, says: 'Choose the repository in Claude' },
      { situation: 'Code with none on', destination: 'code' as const, folder: undefined, says: 'Choose the repository in Claude' },
      { situation: 'Cowork with none on', destination: 'cowork' as const, folder: '', says: 'Choose the folder in Claude' },
    ])('$situation says “$says”', ({ destination, folder, says }) => {
      expect(opensInLine(destination, folder)).toBe(says);
    });

    it('carries the repository in the link, and none where there is none', () => {
      const url = new URL(claudeLinkFor('code', 'Scope this', 'C:\\GitHub\\Cockpit'));
      expect(url.searchParams.get('folder')).toBe('C:\\GitHub\\Cockpit');
      expect(claudeLinkFor('code', 'Scope this', '')).toBe('claude://code/new?q=Scope%20this');
    });

    it('keeps a path made of link characters inside its one parameter', () => {
      const folder = '/home/me/a&q=evil#frag?x=1 %00';
      const url = new URL(claudeLinkFor('code', 'Scope this', folder));
      expect([url.searchParams.get('folder'), url.searchParams.getAll('q'), url.hash]).toEqual([folder, ['Scope this'], '']);
    });

    it.each([
      { situation: 'a right-to-left override', folder: '/home/me/\u202Efdp.exe', name: 'fdp.exe' },
      { situation: 'a zero-width space', folder: '/home/me/co\u200Bckpit', name: 'cockpit' },
      { situation: 'a name past 60 characters', folder: '/home/' + 'n'.repeat(70), name: 'n'.repeat(60) + '…' },
      { situation: 'a root, which has no name', folder: '/', name: '/' },
    ])('draws the last name as plain text: $situation', ({ folder, name }) => {
      expect(folderName(folder)).toBe(name);
    });
  });
});

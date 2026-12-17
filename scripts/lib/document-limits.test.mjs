//
// The limits on how long a document may be: first that each rule can tell a
// breach from what only looks like one, then the repository's own documents.
//

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { LIMITS_FILE, measuredBlocks, overLimits, raisedLimits, refusedRaise, wordsIn } from './document-limits.mjs';
import { markdownFiles, nativePath } from './writing-rules.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const text = (count) => Array.from({ length: count }, () => 'word').join(' ');
const limits = { paragraphWords: 10, newDocumentWords: 30, documentWords: { 'a.md': 12 }, longParagraphs: { 'a.md': 1 } };
const over = (file, source) => overLimits([{ file, source }], limits);

describe('measuring a document', () => {
  it('counts a paragraph wrapped over several lines as one', () => {
    assert.deepEqual(measuredBlocks(`${text(6)}\n${text(6)}\n\n${text(3)}`), [{ line: 1, words: 12 }, { line: 4, words: 3 }]);
  });

  it('counts each list item and each table cell on its own, nested items too', () => {
    const source = `- ${text(4)}\n  ${text(2)}\n  - ${text(5)}\n1. ${text(3)}\n\n| ${text(2)} | ${text(7)} |\n|---|---|`;
    assert.deepEqual(measuredBlocks(source).map((block) => block.words).filter(Boolean), [6, 5, 3, 2, 7]);
  });

  it('leaves code blocks out, and reads a file with Windows line ends the same', () => {
    assert.equal(wordsIn(`${text(2)}\r\n\r\n\`\`\`bash\r\n${text(50)}\r\n\`\`\`\r\n${text(3)}`), 5);
  });
});

describe('a document over its limits', () => {
  it('names the line of a paragraph that is too long', () => {
    assert.match(over('new.md', `# Title\n\n${text(11)}`)[0], /new\.md: 1 .*line 3 \(11\)/);
    assert.deepEqual(over('new.md', text(10)), []);
  });

  it('allows the long paragraphs a document is listed with, and no more', () => {
    assert.deepEqual(over('a.md', text(12)), []);
    assert.equal(over('a.md', `${text(11)}\n\n${text(11)}`).length, 2);
  });

  it('says how many words to cut, with a limit of its own or that of a new document', () => {
    assert.match(over('a.md', `${text(9)}\n\n${text(9)}`)[0], /18 words, and it may hold 12\. Cut 6/);
    assert.match(over('new.md', Array(4).fill(text(9)).join('\n\n'))[0], /36 words, and it may hold 30/);
  });
});

describe('raising a limit', () => {
  const main = JSON.stringify(limits);
  const raise = (change) => JSON.stringify({ ...limits, ...change });

  it('names what is raised, and not what is lowered', () => {
    assert.deepEqual(raisedLimits(main, raise({ documentWords: { 'a.md': 13 }, longParagraphs: {} })), ['the words of a.md']);
    assert.deepEqual(raisedLimits(main, raise({ paragraphWords: 11, longParagraphs: { 'b.md': 1 } })), ['paragraphWords', 'the long paragraphs of b.md']);
    assert.deepEqual(raisedLimits(main, raise({ documentWords: { 'a.md': 12, 'new.md': 30 } })), []);
  });

  it('counts a limit taken away, or a file that no longer reads, as raised', () => {
    assert.deepEqual(raisedLimits(main, raise({ newDocumentWords: undefined })), ['newDocumentWords']);
    assert.equal(raisedLimits(main, '{').length, 1);
  });

  it('is refused until the body quotes the engineer', () => {
    const change = { mainText: main, headText: raise({ documentWords: { 'a.md': 99 } }) };
    assert.match(refusedRaise({ ...change, body: 'Longer.' }), /the words of a\.md/);
    assert.match(refusedRaise({ ...change, body: 'Engineer\'s decision on the document limits: "<their words>"' }), /Refused/);
    assert.equal(refusedRaise({ ...change, body: '- **Engineer’s decision on the document limits:** “yes, 99”' }), null);
    assert.equal(refusedRaise({ mainText: null, headText: main, body: '' }), null);
  });
});

describe("the repository's documents", () => {
  const own = JSON.parse(readFileSync(nativePath(root, LIMITS_FILE), 'utf8'));
  const files = markdownFiles(root);

  it('stay within their limits', () => {
    const found = overLimits(files.map((file) => ({ file, source: readFileSync(nativePath(root, file), 'utf8') })), own);
    assert.deepEqual(found, [], `\n  ${found.join('\n  ')}\nSay in the pull request what you cut. Only the engineer raises a limit (${LIMITS_FILE}).`);
  });

  it('have no limit left behind by one that is gone', () => {
    const listed = [...Object.keys(own.documentWords), ...Object.keys(own.longParagraphs)];
    assert.deepEqual(listed.filter((file) => !files.includes(file)), []);
  });
});

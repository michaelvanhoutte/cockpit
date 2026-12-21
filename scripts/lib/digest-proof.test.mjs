//
// Unit tests for what `pnpm digest:proof` decides, run by `node --test` from the Scripts step, like the rest of scripts/lib. Every call to
// Claude and every answer of the person is a stand-in passed in, and every email is made up (the repository is public). What the
// digest's own text, prompts and number rules do is the digest's tests'.
//

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  countPicks,
  folderToUse,
  matchStories,
  MODELS,
  RATINGS_FILE,
  readArguments,
  readEml,
  readRatings,
  RESULT_FILE,
  resultText,
  runCompare,
  runSplit,
  worktreesFrom,
} from './digest-proof.mjs';

let place;
beforeEach(() => {
  place = mkdtempSync(join(tmpdir(), 'digest-proof-'));
});
afterEach(() => rmSync(place, { recursive: true, force: true }));

const folder = (...names) => {
  const path = join(place, ...names);
  mkdirSync(path, { recursive: true });
  return path;
};

/** A saved email, as Gmail's Download message gives one, with made-up words. */
const eml = (from, subject, body = '<p>Hello</p>') => `From: ${from}\r\nTo: reader@example.com\r\nSubject: ${subject}\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${body}`;
const save = (where, name, content) => writeFileSync(join(where, name), content);

/** Stands in for the mail parser, which the command passes in: reads the From, the Subject and the body of the made-up emails above. */
const parseMade = async (bytes) => {
  const [head, ...body] = bytes.toString().split('\r\n\r\n');
  const header = (name) => new RegExp(`^${name}: (.*)$`, 'm').exec(head)?.[1];
  const from = /^(?:"?(.*?)"? )?<(.*)>$/.exec(header('From') ?? '');
  return { from: from ? { name: from[1], address: from[2] } : undefined, subject: header('Subject'), html: body.join('\r\n\r\n') || undefined };
};

const story = (title, link = null, advertisement = false) => ({ title, summary: `About ${title}`, link, advertisement });

/** What the two models make of an email: Sonnet finds both of its stories, Haiku only the first. */
const FOUND = {
  'claude-sonnet-5-5': (subject) => [story(`${subject}: first`, `https://news.example/${subject}/1`), story(`${subject}: second`, `https://news.example/${subject}/2`)],
  'claude-haiku-5-5': (subject) => [story(`${subject}: first`, `https://news.example/${subject}/1`)],
};

/** Everything `runSplit` and `runCompare` reach outside themselves, with what was asked of it kept. */
function around({ answers = ['yes'], problem = null, failOn = null } = {}) {
  const asked = { said: [], questions: [], splits: [], chooses: [] };
  const deps = {
    mode: 'claude',
    say: (line) => asked.said.push(line),
    limits: { wantsLength: 2000, most: { min: 1, max: 30, default: 10 }, outsideDefault: 2, categoriesMost: 20 },
    problem: () => problem,
    confirm: async (question) => {
      asked.questions.push(question);
      return (answers.shift() ?? 'no') === 'yes';
    },
    async prepare(bytes) {
      const email = await readEml(bytes, parseMade);
      if (!email.html && !email.text) throw new Error('it holds no words to read');
      return { name: email.name, subject: email.subject };
    },
    estimate: { split: () => 0.01, choose: () => 0.02 },
    async split(model, prepared) {
      asked.splits.push(`${model} ${prepared.subject}`);
      if (failOn === prepared.subject) throw new Error('the answer was not JSON');
      return { stories: FOUND[model](prepared.subject), cost: model === 'claude-haiku-5-5' ? 0.001 : 0.01 };
    },
    async choose(model, brief) {
      asked.chooses.push({ model, stories: brief.stories.length });
      // Haiku picks the first two stories, Sonnet the first and the third.
      return { picked: model === 'claude-haiku-5-5' ? [0, 1] : [0, 2], cost: model === 'claude-haiku-5-5' ? 0.002 : 0.02 };
    },
  };
  return { deps, asked };
}

describe('Reading digest', () => {
  describe('nothing from the mail can land in the repository', () => {
    it('refuses a folder inside it, ignored by git or not, and a path that leads into it', () => {
      const repository = folder('repository');
      const inside = join(repository, 'saved');
      mkdirSync(inside);
      writeFileSync(join(repository, '.gitignore'), 'saved/\n');
      const outside = folder('elsewhere');

      assert.throws(() => folderToUse(inside, [repository]), /is inside the repository/);
      assert.throws(() => folderToUse(repository, [repository]), /is inside the repository/);
      // Leaving the repository and coming back in by `..`.
      assert.throws(() => folderToUse(join(outside, '..', 'repository', 'saved'), [repository]), /is inside the repository/);
      // A link that leads there: a junction, which Windows lets anyone make.
      const link = join(outside, 'looks-harmless');
      symlinkSync(inside, link, 'junction');
      assert.throws(() => folderToUse(link, [repository]), /is inside the repository/);
      // A trailing separator, and a folder whose name starts with two dots (which is inside, not a way out).
      assert.throws(() => folderToUse(`${inside}${sep}`, [repository]), /is inside the repository/);
      const dotted = join(repository, '..mail');
      mkdirSync(dotted);
      assert.throws(() => folderToUse(dotted, [repository]), /is inside the repository/);
      // Windows: the drive letter in the other case.
      if (process.platform === 'win32') {
        const flipped = inside[0] === inside[0].toUpperCase() ? inside[0].toLowerCase() + inside.slice(1) : inside[0].toUpperCase() + inside.slice(1);
        assert.throws(() => folderToUse(flipped, [repository]), /is inside the repository/);
      }
    });

    it('refuses a folder in any other checkout of the repository, wherever it sits', () => {
      const checkouts = worktreesFrom('worktree /somewhere/main\nHEAD abc\nbranch refs/heads/main\n\nworktree /elsewhere/other\nHEAD def\ndetached\n');
      assert.deepEqual(checkouts, ['/somewhere/main', '/elsewhere/other']);

      const otherCheckout = folder('other-checkout');
      const inside = join(otherCheckout, 'saved');
      mkdirSync(inside);
      assert.throws(() => folderToUse(inside, [folder('this-checkout'), otherCheckout]), /is inside the repository/);
    });

    it('accepts a folder outside it, however near, and says where there is no folder', () => {
      const repository = folder('repository');
      const next = folder('repository-saved');

      assert.ok(folderToUse(next, [repository]).endsWith('repository-saved'));
      assert.throws(() => folderToUse(join(place, 'nothing-here'), [repository]), /there is no folder at/);
    });
  });

  describe('the comparison counts what you rated', () => {
    const stories = ['one', 'two', 'three', 'four', 'five'].map((title) => ({ file: 'a.eml', title }));
    const text = (marks) => stories.map((one, at) => `${marks[at]} a.eml | ${one.title}`).join('\n');

    it('counts a picked story rated +, a picked one rated -, a + not picked, and no opinion apart', () => {
      const { marks } = readRatings(text(['+', '+', '-', '-', ' ']), stories);
      const counts = countPicks({ picked: [0, 2, 4], ratings: marks, total: 5 });

      assert.deepEqual(counts.pickedPlus, [0]);
      assert.deepEqual(counts.missedPlus, [1]);
      assert.deepEqual(counts.pickedMinus, [2]);
      assert.deepEqual(counts.pickedNoOpinion, [4]);
    });

    it('counts nothing where nothing is rated or nothing is picked', () => {
      const unrated = countPicks({ picked: [0, 1], ratings: readRatings(text(['', '', '', '', ''].map(() => ' ')), stories).marks, total: 5 });
      const unpicked = countPicks({ picked: [], ratings: readRatings(text(['+', '-', ' ', ' ', ' ']), stories).marks, total: 5 });

      assert.deepEqual([unrated.plus, unrated.minus, unrated.pickedPlus, unrated.pickedMinus], [[], [], [], []]);
      assert.deepEqual(unrated.pickedNoOpinion, [0, 1]);
      assert.deepEqual([unpicked.pickedPlus, unpicked.missedPlus, unpicked.pickedMinus], [[], [0], []]);
    });

    it('names a line changed by hand into something else, and a line given twice, and does not count them', () => {
      const changed = ['+ a.eml | one', 'x a.eml | two', '+ a.eml | three, reworded', '- a.eml | four', '- a.eml | four', '', '  a.eml | five'].join('\n');
      const { marks, notCounted } = readRatings(changed, stories);

      assert.deepEqual([...marks], [[0, '+'], [3, '-']]);
      assert.deepEqual(notCounted, [
        { line: 2, text: 'x a.eml | two' },
        { line: 3, text: '+ a.eml | three, reworded' },
        { line: 5, text: '- a.eml | four' },
      ]);
    });

    it('takes a line whose leading space an editor trimmed for no opinion, and a mark written with no space after it', () => {
      const { marks, notCounted } = readRatings('a.eml | one\n+a.eml | two', stories);

      assert.deepEqual([...marks], [[1, '+']]);
      assert.deepEqual(notCounted, []);
    });

    it('finds the stories one model found and the other did not, by link, else by title', () => {
      const first = [
        { title: 'Worded one way', link: 'https://news.example/a/' },
        { title: 'Same words, no link', link: null },
        { title: 'Only the first has it', link: 'https://news.example/b' },
      ];
      const second = [
        { title: 'Same Words, no link!', link: null },
        { title: 'Worded another way', link: 'https://NEWS.example/a#top' },
        { title: 'Only the second has it', link: null },
      ];
      const matched = matchStories(first, second);

      assert.equal(matched.both, 2);
      assert.deepEqual(matched.onlyFirst.map((one) => one.title), ['Only the first has it']);
      assert.deepEqual(matched.onlySecond.map((one) => one.title), ['Only the second has it']);
    });

    it('writes counts out of the totals, the stories they are of, and the costs, and gives no verdict', () => {
      const settings = { most: 2, outside: 1, categories: [] };
      const ratings = new Map([[0, '+'], [1, '+'], [2, '-']]);
      const text = resultText({
        emails: 1,
        leftOut: [],
        stories: stories.slice(0, 4),
        ratings,
        notCounted: [{ line: 7, text: 'x changed' }],
        settings,
        split: { both: 1, models: [{ model: MODELS[0], found: 1, cost: 0.001, only: [] }, { model: MODELS[1], found: 2, cost: 0.01, only: [{ file: 'a.eml', title: 'second' }] }] },
        choices: [
          { model: MODELS[0], result: { picked: [0, 2], cost: 0.002 } },
          { model: MODELS[1], result: { failed: 'the answer could not be used', cost: null } },
        ],
        mode: 'claude',
      });

      assert.match(text, /1 of the 2 stories rated \+ was picked/);
      assert.match(text, /1 of the 2 picked stories was rated -/);
      assert.match(text, /line 7: x changed/);
      assert.match(text, /The choice cost \$0\.0020/);
      assert.match(text, /Sonnet 5\.5 found 2 stories; splitting cost \$0\.01/);
      assert.match(text, /It chose nothing: the answer could not be used/);
      assert.match(text, /Found only by Sonnet 5\.5:\n- a\.eml \| second/);
      assert.match(text, /not a verdict/);
    });
  });

  describe('running it again costs nothing twice and loses no rating', () => {
    const emails = (where) => {
      save(where, 'a.eml', eml('The Weekly Sample <weekly@sample.example>', 'alpha'));
      save(where, 'b.eml', eml('The Weekly Sample <weekly@sample.example>', 'beta'));
    };
    const rate = (where, marks) => {
      const lines = readFileSync(join(where, RATINGS_FILE), 'utf8').split('\n');
      writeFileSync(join(where, RATINGS_FILE), lines.map((line) => (marks[line.slice(2)] ? `${marks[line.slice(2)]} ${line.slice(2)}` : line)).join('\n'));
    };

    it('splits each email with each model once, says the cost first, and lists the Sonnet stories to rate', async () => {
      const where = folder('saved');
      emails(where);
      const { deps, asked } = around();

      const done = await runSplit({ folder: where, again: false, deps });

      assert.equal(done.ok, true);
      assert.equal(asked.splits.length, 4);
      assert.match(asked.said[0], /Splitting 2 with Haiku 5\.5 and 2 with Sonnet 5\.5 will cost: \$0\.04/);
      assert.equal(asked.questions.length, 1);
      assert.equal(
        readFileSync(join(where, RATINGS_FILE), 'utf8'),
        '  a.eml | alpha: first\n  a.eml | alpha: second\n  b.eml | beta: first\n  b.eml | beta: second\n',
      );
      assert.ok(existsSync(join(where, 'digest.json')));
    });

    it('does not call Claude again for emails it split, and keeps the ratings', async () => {
      const where = folder('saved');
      emails(where);
      await runSplit({ folder: where, again: false, deps: around().deps });
      rate(where, { 'a.eml | alpha: first': '+', 'b.eml | beta: second': '-' });
      const { deps, asked } = around();

      const done = await runSplit({ folder: where, again: false, deps });

      assert.equal(done.ok, true);
      assert.deepEqual([asked.splits, asked.questions], [[], []]);
      assert.match(readFileSync(join(where, RATINGS_FILE), 'utf8'), /^\+ a\.eml \| alpha: first\n {2}a\.eml \| alpha: second\n {2}b\.eml \| beta: first\n- b\.eml \| beta: second\n$/);
    });

    it('pays only for an email added, and keeps the ratings', async () => {
      const where = folder('saved');
      emails(where);
      await runSplit({ folder: where, again: false, deps: around().deps });
      rate(where, { 'a.eml | alpha: first': '+' });
      save(where, 'c.eml', eml('The Weekly Sample <weekly@sample.example>', 'gamma'));
      const { deps, asked } = around();

      await runSplit({ folder: where, again: false, deps });

      assert.deepEqual(asked.splits, ['claude-haiku-5-5 gamma', 'claude-sonnet-5-5 gamma']);
      assert.match(readFileSync(join(where, RATINGS_FILE), 'utf8'), /^\+ a\.eml \| alpha: first\n/);
      assert.match(readFileSync(join(where, RATINGS_FILE), 'utf8'), /c\.eml \| gamma: second\n$/);
    });

    it('splits all of them again with --again, and still keeps the ratings; a changed email is split again without it', async () => {
      const where = folder('saved');
      emails(where);
      await runSplit({ folder: where, again: false, deps: around().deps });
      rate(where, { 'a.eml | alpha: first': '+' });
      const again = around();

      await runSplit({ folder: where, again: true, deps: again.deps });

      assert.equal(again.asked.splits.length, 4);
      assert.match(readFileSync(join(where, RATINGS_FILE), 'utf8'), /^\+ a\.eml \| alpha: first\n/);

      save(where, 'a.eml', eml('The Weekly Sample <weekly@sample.example>', 'alpha', '<p>Changed words</p>'));
      const changed = around();
      await runSplit({ folder: where, again: false, deps: changed.deps });
      assert.equal(changed.asked.splits.length, 2);
    });

    it('keeps a rating whose story the Claude answer no longer holds, and counts it as not counted', async () => {
      const where = folder('saved');
      emails(where);
      await runSplit({ folder: where, again: false, deps: around().deps });
      rate(where, { 'a.eml | alpha: second': '-' });
      const { deps } = around();
      deps.split = async (model) => ({ stories: [story('A new title')], cost: 0.01 });

      await runSplit({ folder: where, again: true, deps });

      const text = readFileSync(join(where, RATINGS_FILE), 'utf8');
      assert.match(text, /\n- a\.eml \| alpha: second\n$/);
      assert.deepEqual(readRatings(text, [{ file: 'a.eml', title: 'A new title' }, { file: 'b.eml', title: 'A new title' }]).notCounted.map((one) => one.text), ['- a.eml | alpha: second']);
    });

    it('sends nothing and writes nothing on a no to the cost', async () => {
      const where = folder('saved');
      emails(where);
      const { deps, asked } = around({ answers: ['no'] });

      const done = await runSplit({ folder: where, again: false, deps });

      assert.equal(done.declined, true);
      assert.deepEqual(asked.splits, []);
      assert.deepEqual(['ratings.txt', 'digest.json', 'stories-haiku.json'].map((name) => existsSync(join(where, name))), [false, false, false]);
    });

    it('says there is no key before it asks anything, and sends nothing', async () => {
      const where = folder('saved');
      emails(where);
      const { deps, asked } = around({ problem: 'this environment has no ANTHROPIC_API_KEY' });

      await assert.rejects(() => runSplit({ folder: where, again: false, deps }), /no ANTHROPIC_API_KEY/);
      assert.deepEqual([asked.questions, asked.splits], [[], []]);
    });

    it('names an email that cannot be read by its file name, and splits the others', async () => {
      const where = folder('saved');
      emails(where);
      save(where, 'broken.eml', 'this is not an email');
      save(where, 'empty.eml', eml('The Weekly Sample <weekly@sample.example>', 'nothing', ''));
      const { deps, asked } = around();

      const done = await runSplit({ folder: where, again: false, deps });

      assert.equal(done.ok, false);
      assert.deepEqual(done.unreadable.map((one) => one.name), ['broken.eml', 'empty.eml']);
      assert.ok(asked.said.some((line) => line.startsWith('broken.eml: cannot be read')));
      assert.ok(asked.said.some((line) => line.startsWith('empty.eml: cannot be read')));
      assert.equal(asked.splits.length, 4);
    });

    it('names an email a model could not split, keeps the rest, and tries it again next time', async () => {
      const where = folder('saved');
      emails(where);
      const first = around({ failOn: 'beta' });

      const done = await runSplit({ folder: where, again: false, deps: first.deps });

      assert.deepEqual(done.failures.map((one) => `${one.name} ${one.model}`), ['b.eml Haiku 5.5', 'b.eml Sonnet 5.5']);
      assert.match(readFileSync(join(where, RATINGS_FILE), 'utf8'), /^ {2}a\.eml \| alpha: first\n {2}a\.eml \| alpha: second\n$/);
      const next = around();
      await runSplit({ folder: where, again: false, deps: next.deps });
      assert.deepEqual(next.asked.splits, ['claude-haiku-5-5 beta', 'claude-sonnet-5-5 beta']);
    });

    it('does not mix what the stand-in answered with what Claude did', async () => {
      const where = folder('saved');
      emails(where);
      const standIn = around();
      standIn.deps.mode = 'stand-in';
      await runSplit({ folder: where, again: false, deps: standIn.deps });
      const real = around();

      await runSplit({ folder: where, again: false, deps: real.deps });
      assert.equal(real.asked.splits.length, 4);

      // And a stand-in run after a paid one leaves what was paid for: the next real run asks for nothing.
      await runSplit({ folder: where, again: false, deps: standIn.deps });
      const again = around();
      await runSplit({ folder: where, again: false, deps: again.deps });
      assert.equal(again.asked.splits.length, 0);
    });
  });

  describe('compare has each model choose among the same stories and counts its picks', () => {
    const prepare = async (where) => {
      save(where, 'a.eml', eml('The Weekly Sample <weekly@sample.example>', 'alpha'));
      save(where, 'b.eml', eml('The Weekly Sample <weekly@sample.example>', 'beta'));
      await runSplit({ folder: where, again: false, deps: around().deps });
      writeFileSync(join(where, 'digest.json'), JSON.stringify({ wants: 'agents', most: 2, outside: 1, categories: ['AI'] }));
    };

    it('shows both models the stories of the Sonnet split, counts against the ratings and writes result.md', async () => {
      const where = folder('saved');
      await prepare(where);
      const lines = readFileSync(join(where, RATINGS_FILE), 'utf8').split('\n');
      writeFileSync(join(where, RATINGS_FILE), [`+ ${lines[0].slice(2)}`, `- ${lines[1].slice(2)}`, ...lines.slice(2)].join('\n'));
      const { deps, asked } = around();

      const done = await runCompare({ folder: where, deps });

      assert.equal(done.ok, true);
      assert.deepEqual(asked.chooses, [{ model: 'claude-haiku-5-5', stories: 4 }, { model: 'claude-sonnet-5-5', stories: 4 }]);
      const result = readFileSync(join(where, RESULT_FILE), 'utf8');
      assert.match(result, /## Haiku 5\.5 chooses\n\n- 1 of the 1 story rated \+ was picked\.\n- 1 of the 2 picked stories was rated -\./);
      assert.match(result, /## Sonnet 5\.5 chooses\n\n- 1 of the 1 story rated \+ was picked\.\n- 0 of the 2 picked stories were rated -\./);
      assert.match(result, /Found only by Haiku 5\.5:\n- none/);
      assert.match(result, /Found only by Sonnet 5\.5:\n- a\.eml \| alpha: second\n- b\.eml \| beta: second/);
    });

    it('sends nothing and writes nothing on a no to the cost, and asks for digest.json words first', async () => {
      const where = folder('saved');
      await prepare(where);
      const no = around({ answers: ['no'] });

      const done = await runCompare({ folder: where, deps: no.deps });

      assert.equal(done.declined, true);
      assert.deepEqual(no.asked.chooses, []);
      assert.equal(existsSync(join(where, RESULT_FILE)), false);

      writeFileSync(join(where, 'digest.json'), JSON.stringify({ wants: ' ', most: 2, outside: 1, categories: [] }));
      await assert.rejects(() => runCompare({ folder: where, deps: around().deps }), /digest\.json: "wants" is empty/);
    });

    it('names the emails left out because a model has not split them, and refuses where none is split', async () => {
      const where = folder('saved');
      await prepare(where);
      save(where, 'c.eml', eml('The Weekly Sample <weekly@sample.example>', 'gamma'));

      // A rating given to a story of the left-out email is not reported as a line changed by hand.
      writeFileSync(join(where, RATINGS_FILE), `${readFileSync(join(where, RATINGS_FILE), 'utf8')}+ c.eml | gamma: first\n`);
      const { deps } = around();
      await runCompare({ folder: where, deps });
      const result = readFileSync(join(where, RESULT_FILE), 'utf8');
      assert.match(result, /Left out, because 1 email was not split by both models: c\.eml\./);
      assert.doesNotMatch(result, /not counted/);

      const empty = folder('empty');
      save(empty, 'c.eml', eml('The Weekly Sample <weekly@sample.example>', 'gamma'));
      writeFileSync(join(empty, 'digest.json'), '{}');
      await assert.rejects(() => runCompare({ folder: empty, deps: around().deps }), /run split first/);
    });
  });

  describe('reading the saved emails and the command line', () => {
    it('names a newsletter by its sender, else address, and refuses what the parser finds no email in', async () => {
      const read = await readEml(Buffer.from('x'), async () => ({ from: { name: 'The Weekly Sample', address: 'weekly@sample.example' }, subject: 'Issue', html: '<h1>Hi</h1>' }));
      assert.deepEqual([read.name, read.subject, read.html, read.text], ['The Weekly Sample', 'Issue', '<h1>Hi</h1>', null]);

      const unnamed = await readEml(Buffer.from('x'), async () => ({ from: { address: 'weekly@sample.example' }, text: 'Hi' }));
      assert.deepEqual([unnamed.name, unnamed.subject, unnamed.text], ['weekly@sample.example', '', 'Hi']);
      await assert.rejects(() => readEml(Buffer.from('not an email'), async () => ({})), /no From or Subject/);
    });

    it('wants a command and a folder, and knows its flags', () => {
      assert.throws(() => readArguments([]), /split or compare/);
      assert.throws(() => readArguments(['split']), /needs the folder/);
      assert.throws(() => readArguments(['compare', 'f', '--again']), /there is no --again for compare/);
      assert.deepEqual(readArguments(['split', 'f', '--again', '--stand-in']), { command: 'split', folder: 'f', again: true, standIn: true });
    });
  });
});

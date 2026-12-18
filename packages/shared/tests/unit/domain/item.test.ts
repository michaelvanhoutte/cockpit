import { describe, expect, it } from 'vitest';
import {
  TITLE_LENGTH,
  UNTITLED,
  asNextAction,
  capturedFromSchema,
  categoryKey,
  itemDescriptionSchema,
  itemHasOpenReadings,
  itemLabel,
  itemReadingSchema,
  itemSchema,
  isWaiting,
  itemStatus,
  itemTitleSchema,
  nextActionSchema,
  textsFromCapture,
  textsOfNewCapture,
  titleFromFileName,
  workspaceNameSchema,
  type Item,
} from '../../../src/domain/item.js';

/**
 * L1: which names are refused is a pure decision over a string, so this is
 * where it is decided. That the refusal is reachable through a real request -
 * and comes back as a 400 rather than as a 500 - is one case at the interface,
 * in apps/api/tests/integration/http/workspace-management.test.ts.
 *
 * The characters that are the whole point of some of these cases are invisible,
 * so they are written as escapes rather than typed in: a raw U+2028 in source
 * reads as a space and would be lost in the first reformat.
 */
describe('Workspace management', () => {
  describe('a workspace name is a single line', () => {
    it.each([
      { situation: 'a name broken over two lines', typed: 'Réunions\nand more', accepted: false },
      { situation: 'a name with a tab in it', typed: 'Réunions\tand more', accepted: false },
      // Separators rather than control characters, and a browser breaks the
      // line on them just as readily, so a rule that only looked for control
      // characters let them through.
      {
        situation: 'a name broken with a line separator',
        typed: 'Réunions\u2028and more',
        accepted: false,
      },
      {
        situation: 'a name broken with a paragraph separator',
        typed: 'Réunions\u2029and more',
        accepted: false,
      },
      { situation: 'a name of ordinary text', typed: 'Réunions', accepted: true },
      // The joiner holding an emoji together is invisible too, and is not a
      // line break: refusing it would refuse half the emoji anybody would type.
      {
        situation: 'a name with a joined-up emoji in it',
        typed: '\u{1F468}\u200D\u{1F469}\u200D\u{1F467} Family',
        accepted: true,
      },
    ])('$situation', ({ typed, accepted }) => {
      expect(workspaceNameSchema.safeParse(typed).success).toBe(accepted);
    });
  });

  describe('a workspace name is what you typed with the blanks around it removed', () => {
    // The ends are trimmed and only the interior is refused, which is the line
    // between tidying up what surrounds a name and repairing the name itself.
    it.each([
      { situation: 'blanks on both sides', typed: '  Réunions  ', kept: 'Réunions' },
      { situation: 'a line break on the end', typed: 'Réunions\n', kept: 'Réunions' },
    ])('$situation', ({ typed, kept }) => {
      expect(workspaceNameSchema.parse(typed)).toBe(kept);
    });
  });
});

/**
 * L1: what a row shows is a pure decision over an Item's texts, worked out
 * where the row is drawn rather than stored, so this is where it is decided.
 * That a row actually asks it is one case in
 * apps/web/tests/unit/components/ItemRow.test.tsx.
 */
describe('Item editing', () => {
  // "Item categories: an Item can't be given a category" (issue 1997): two spellings are one category where they differ
  // only in capitals, surrounding spaces or how an accent is encoded, on any device.
  describe('two categories differing only in capitals, spaces or how an accent is encoded are one', () => {
    it.each([
      { situation: 'capitals and spaces', a: ' Natuur ', b: 'natuur', same: true },
      { situation: 'a capital I, on any locale', a: 'Insect', b: 'insect', same: true },
      { situation: 'a dotted capital İ', a: 'İstanbul', b: 'istanbul', same: true },
      { situation: 'an accent typed apart from its letter', a: 'Café', b: 'Café', same: true },
      { situation: 'two different words', a: 'Natuur', b: 'Wiskunde', same: false },
    ])('$situation: one $same', ({ a, b, same }) => {
      expect(categoryKey(a) === categoryKey(b)).toBe(same);
    });
  });

  describe('everything that names an Item names it by its title, else Untitled', () => {
    const texts = (over: Partial<Item>) => ({
      nextAction: null,
      title: '',
      ...over,
    });

    it.each([
      { situation: 'a title and a next action', item: texts({ nextAction: 'Reply to Tom', title: 'Part 11' }), shows: 'Part 11' },
      { situation: 'a next action and a blank title', item: texts({ nextAction: 'Reply to Tom', title: ' ' }), shows: UNTITLED },
      { situation: 'no next action but a title', item: texts({ title: 'Part 11' }), shows: 'Part 11' },
      // Blank is absent, or a row whose title is a space would be a gap where
      // a name should be rather than something a person can read.
      { situation: 'a title of nothing but blanks', item: texts({ title: '   ' }), shows: UNTITLED },
      { situation: 'nothing written anywhere', item: texts({}), shows: UNTITLED },
      // Reachable on a title written before a title was one line, and on one
      // an older release stored from a captured message.
      {
        situation: 'a title written over several lines',
        item: texts({ title: 'Ask Tom\n\n  about part 11\t' }),
        shows: 'Ask Tom about part 11',
      },
      // The captured message is a record and never a name: an Item nobody has
      // named reads as Untitled rather than borrowing it back.
      {
        situation: 'nothing but the message it was captured from',
        item: { ...texts({}), capturedMessage: 'Tom asked about part 11' },
        shows: UNTITLED,
      },
    ])('$situation', ({ item, shows }) => {
      expect(itemLabel(item)).toBe(shows);
    });
  });

  describe('a Next action is stored trimmed, and an empty one is none', () => {
    it.each([
      { situation: 'with spaces around the text', given: '  Call Tom  ', stored: 'Call Tom' },
      { situation: 'of nothing but spaces', given: '   ', stored: null },
      { situation: 'empty', given: '', stored: null },
      { situation: 'none', given: null, stored: null },
    ])('$situation', ({ given, stored }) => {
      expect(asNextAction(given)).toBe(stored);
    });

    it.each([
      { situation: 'exactly 200 characters', length: 200, accepted: true },
      { situation: '201 characters', length: 201, accepted: false },
      // Counted after the trim, as a title is.
      { situation: '200 characters with spaces around them', length: 200, around: '  ', accepted: true },
    ])('is refused past the limit: $situation', ({ length, around = '', accepted }) => {
      expect(nextActionSchema.safeParse(`${around}${'a'.repeat(length)}${around}`).success).toBe(accepted);
    });
  });

  /**
   * L1: which of To do, In progress or Done an item reads as is a pure decision
   * over its finish and its start ("Mark an item In progress, and see since
   * when", issue 568), and whether it waits is read beside that
   * ("Board view: setting an Item waiting takes it out of In progress", issue
   * 1893). That the row and a Filter actually ask it is
   * apps/web/tests/unit/components/ItemRow.test.tsx and
   * packages/shared/tests/unit/domain/filters.test.ts.
   */
  describe('an item’s status is Done once finished with, else In progress once started, else To do, whatever its wait', () => {
    const AT = '2026-09-04T10:00:00.000Z';
    const EARLIER = '2026-09-04T09:00:00.000Z';
    it.each([
      { situation: 'none happened yet', startedAt: null, waitingSince: null, completedAt: null, status: 'to_do', waiting: false },
      { situation: 'started and not finished with', startedAt: AT, waitingSince: null, completedAt: null, status: 'in_progress', waiting: false },
      { situation: 'finished with, never started', startedAt: null, waitingSince: null, completedAt: AT, status: 'done', waiting: false },
      { situation: 'finished with, having been started first', startedAt: EARLIER, waitingSince: null, completedAt: AT, status: 'done', waiting: false },
      { situation: 'waiting only', startedAt: null, waitingSince: AT, completedAt: null, status: 'to_do', waiting: true },
      { situation: 'waiting, having been started first', startedAt: EARLIER, waitingSince: AT, completedAt: null, status: 'in_progress', waiting: true },
      { situation: 'waiting and finished with, the wait kept out of sight', startedAt: null, waitingSince: EARLIER, completedAt: AT, status: 'done', waiting: false },
    ])('$situation is $status, waiting $waiting', ({ startedAt, waitingSince, completedAt, status, waiting }) => {
      expect(itemStatus({ startedAt, completedAt })).toBe(status);
      expect(isWaiting({ waitingSince, completedAt })).toBe(waiting);
    });
  });

  describe('a title is a single line, and a description is as long as it needs to be', () => {
    it.each([
      { situation: 'a title over the limit', schema: 'title', typed: 'x'.repeat(201), accepted: false },
      { situation: 'a title at the limit', schema: 'title', typed: 'x'.repeat(200), accepted: true },
      { situation: 'a title of nothing at all', schema: 'title', typed: '', accepted: true },
      // Trimmed before it is measured, so trailing blanks are not what puts a
      // title over: they are not stored either.
      { situation: 'a title at the limit with blanks around it', schema: 'title', typed: `  ${'x'.repeat(200)}  `, accepted: true },
      { situation: 'a title broken over two lines', schema: 'title', typed: 'Part\n11', accepted: false },
      { situation: 'a description over several lines', schema: 'description', typed: 'One\n\nTwo', accepted: true },
      { situation: 'a description over the limit', schema: 'description', typed: 'x'.repeat(60_001), accepted: false },
      { situation: 'a description at the limit', schema: 'description', typed: 'x'.repeat(60_000), accepted: true },
    ])('$situation', ({ schema, typed, accepted }) => {
      const of = schema === 'title' ? itemTitleSchema : itemDescriptionSchema;
      expect(of.safeParse(typed).success).toBe(accepted);
    });
  });

  /**
   * L1: the shape a reading has to have is a pure decision over an object, so
   * this is where it is decided. That an unusable reading is dropped rather
   * than sinking the whole proposal is
   * apps/api/tests/unit/ai/note-texts.test.ts.
   */
  describe('a reading offers a title the form would accept, and may say nothing more', () => {
    const reading = (over: Record<string, unknown> = {}) => ({
      title: 'Call in January',
      description: '',
      meaning: "'jan' is short for the month January",
      ...over,
    });

    it.each([
      { situation: 'a title and a meaning, and nothing more to say', over: {}, accepted: true },
      {
        situation: 'a description as well, where there is more to say',
        over: { description: 'Ring in January about the renewal.' },
        accepted: true,
      },
      { situation: 'a title over the limit', over: { title: 'x'.repeat(201) }, accepted: false },
      { situation: 'a title of nothing at all', over: { title: '' }, accepted: false },
      { situation: 'a title broken over two lines', over: { title: 'Call\nJan' }, accepted: false },
      // A description may be empty, unlike a title - the whole difference
      // between this and the main proposal's own two texts.
      { situation: 'a description over the limit', over: { description: 'x'.repeat(60_001) }, accepted: false },
      { situation: 'no meaning at all', over: { meaning: '' }, accepted: false },
    ])('$situation', ({ over, accepted }) => {
      expect(itemReadingSchema.safeParse(reading(over)).success).toBe(accepted);
    });
  });

  /**
   * L1: the one question a row's mark and a form's picker both ask, in one
   * place, so they cannot drift into asking it differently. That the row and
   * the form actually ask it is apps/web/tests/unit/components/ItemRow.test.tsx
   * and apps/web/tests/unit/components/ItemForm.test.tsx.
   */
  describe('a note reads more than one way only while there is still a choice to make', () => {
    const AN_ALTERNATE_READING = [
      { title: 'Call in January', description: '', meaning: "'jan' is short for January" },
    ];

    it.each([
      {
        situation: 'the note supported more than one reading, unsettled',
        readings: AN_ALTERNATE_READING,
        textsSettledAt: null,
        open: true,
      },
      { situation: 'the note had only the one reading', readings: null, textsSettledAt: null, open: false },
      {
        situation: 'the texts are already somebody\'s own',
        readings: AN_ALTERNATE_READING,
        textsSettledAt: '2026-08-12T10:00:00.000Z',
        open: false,
      },
    ])('$situation', ({ readings, textsSettledAt, open }) => {
      expect(itemHasOpenReadings({ readings, textsSettledAt })).toBe(open);
    });
  });
});

/**
 * L1: which of an Item's texts a captured message becomes is a pure decision
 * over a string. That capture actually asks it is one case in
 * apps/api/tests/unit/domain/items.test.ts, and that a person sees the answer
 * in the box they opened is the walk in tests/e2e/item-editing.test.ts.
 */
describe('Capture', () => {
  describe('what you capture names the item it makes', () => {
    it.each([
      {
        situation: 'a note that fits a title, which is the whole of what it makes',
        typed: 'Ask Novy about part 11',
        named: 'Ask Novy about part 11',
        alsoSays: null,
      },
      {
        situation: 'a note of exactly the length a title holds',
        typed: 'x'.repeat(TITLE_LENGTH),
        named: 'x'.repeat(TITLE_LENGTH),
        alsoSays: null,
      },
      // The whole note, not the part the title left behind: a description that
      // started at the 201st character would read as a sentence cut in half.
      {
        situation: 'a note one character too long for a title',
        typed: 'x'.repeat(TITLE_LENGTH + 1),
        named: 'x'.repeat(TITLE_LENGTH),
        alsoSays: 'x'.repeat(TITLE_LENGTH + 1),
      },
      // A title is one line and a note may be several, so the line breaks close
      // up for the title and the note is kept as it was written.
      {
        situation: 'a note written over several lines',
        typed: 'Ask Novy\nabout part 11',
        named: 'Ask Novy about part 11',
        alsoSays: 'Ask Novy\nabout part 11',
      },
      // Half a character is worse than one character less: the cut lands
      // between the two halves of an emoji, which renders as a broken box.
      {
        situation: 'a note whose cut would land inside a character',
        typed: `${'x'.repeat(TITLE_LENGTH - 1)}\u{1F600}tail`,
        named: 'x'.repeat(TITLE_LENGTH - 1),
        alsoSays: `${'x'.repeat(TITLE_LENGTH - 1)}\u{1F600}tail`,
      },
    ])('$situation', ({ typed, named, alsoSays }) => {
      expect(textsFromCapture(typed)).toEqual({ title: named, description: alsoSays });
    });
  });

  /**
   * The title carries the words; the description keeps the Markdown as it was
   * captured, and holds the whole note whenever the two differ.
   */
  describe('a title carries the words of what was captured, not their Markdown', () => {
    it.each([
      { situation: 'bold', typed: '**Ask Jan** about the audit', named: 'Ask Jan about the audit' },
      { situation: 'italic with asterisks', typed: '*soon*', named: 'soon' },
      { situation: 'italic with underscores', typed: '_soon_', named: 'soon' },
      { situation: 'a link, keeping its text', typed: '[the doc](https://x.test)', named: 'the doc' },
      { situation: 'a dashed list', typed: '- one\n- two', named: 'one two' },
      { situation: 'a starred list', typed: '* one\n* two', named: 'one two' },
      { situation: 'a numbered list', typed: '1. one\n2. two', named: 'one two' },
      { situation: 'a heading', typed: '# Heading', named: 'Heading' },
      { situation: 'an escaped character', typed: 'who \\- signs', named: 'who - signs' },
      { situation: 'plain words with no syntax', typed: 'Ask Novy about part 11', named: 'Ask Novy about part 11' },
      { situation: 'escaped asterisks that would pair', typed: 'price 2\\*3 and 4\\*5', named: 'price 2*3 and 4*5' },
      { situation: 'an escaped pair of asterisks', typed: '\\*a\\*', named: '*a*' },
      { situation: 'an image, keeping its text', typed: '![the chart](https://x.test/c.png)', named: 'the chart' },
      { situation: 'a name with underscores in it', typed: 'send snake_case_name today', named: 'send snake_case_name today' },
      { situation: 'a marker nothing closes', typed: '**unbalanced', named: '**unbalanced' },
      { situation: 'a table row', typed: 'a \\| b', named: 'a \\| b' },
    ])('$situation', ({ typed, named }) => {
      expect(textsFromCapture(typed).title).toBe(named);
    });

    it.each([
      { situation: 'a note that is only its words', typed: 'Ask Jan', description: null },
      { situation: 'a note written with bold', typed: '**Ask Jan**', description: '**Ask Jan**' },
      {
        situation: 'a note of several formatted lines',
        typed: '# Plan\n- **one**\n- two',
        description: '# Plan\n- **one**\n- two',
      },
    ])('keeps the Markdown in the description for $situation', ({ typed, description }) => {
      expect(textsFromCapture(typed).description).toBe(description);
    });

    it('cuts at the title length after the Markdown is gone, never inside a character', () => {
      const words = 'x'.repeat(TITLE_LENGTH - 1);

      expect(textsFromCapture(`**${words}**\u{1F600}tail`).title).toBe(words);
      expect(textsFromCapture(`**${'x'.repeat(TITLE_LENGTH + 5)}**`).title).toBe('x'.repeat(TITLE_LENGTH));
    });

    it('reads a very large note quickly and still gives a title within the cap', () => {
      const typed = '**word** [a](https://x.test) *b* _c_ **unclosed '.repeat(1500);

      const started = performance.now();
      const { title, description } = textsFromCapture(typed);

      expect(title.length).toBeLessThanOrEqual(TITLE_LENGTH);
      expect(title.startsWith('word a b c')).toBe(true);
      expect(description).toBe(typed);
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });

  describe('a capture holding only files is titled with its first file’s name', () => {
    it.each([
      { situation: 'a screenshot', name: 'Screenshot_20261203-142210.png', titled: 'Screenshot_20261203-142210.png' },
      { situation: 'a name over the title cap', name: `${'x'.repeat(TITLE_LENGTH + 40)}.png`, titled: 'x'.repeat(TITLE_LENGTH) },
      // Underscores are file-name characters, not emphasis: the words of a note are Markdown, a file name is not.
      { situation: 'a name with underscores and asterisks', name: '_draft_*final*_.pdf', titled: '_draft_*final*_.pdf' },
      { situation: 'a name with a line break in it', name: 'one\ntwo.png', titled: 'one two.png' },
    ])('$situation', ({ name, titled }) => {
      expect(textsOfNewCapture({ message: '', files: [{ name }] })).toEqual({ title: titled, description: null, capturedMessage: null });
    });

    it('is cut without leaving half of a character at the end', () => {
      const name = `${'x'.repeat(TITLE_LENGTH - 1)}😀.png`;

      const title = titleFromFileName(name);

      expect(title).toBe('x'.repeat(TITLE_LENGTH - 1));
    });

    it('is Untitled where the name is only blanks', () => {
      expect(textsOfNewCapture({ message: '', files: [{ name: ' \t\n ' }] }).title).toBe('Untitled');
    });

    it('leaves an empty message with a title and no files as it was made, an empty description and no change to its words', () => {
      expect(textsOfNewCapture({ message: '', title: 'From a connector' })).toEqual({
        title: 'From a connector',
        description: '',
        capturedMessage: '',
      });
    });

    it('a title that is the whole message is no description of its own, and a title beside other words keeps them as one (issue 2410)', () => {
      expect(textsOfNewCapture({ message: 'Call Ada', title: 'Call Ada' })).toEqual({ title: 'Call Ada', description: null, capturedMessage: 'Call Ada' });
      expect(textsOfNewCapture({ message: 'About the lease', title: 'Call Ada' })).toEqual({ title: 'Call Ada', description: 'About the lease', capturedMessage: 'About the lease' });
    });

    it('takes the first of several files, and leaves a capture with words named by them', () => {
      expect(textsOfNewCapture({ message: '', files: [{ name: 'contract.pdf' }, { name: 'photo.png' }] }).title).toBe('contract.pdf');
      expect(textsOfNewCapture({ message: 'Ring the plumber', files: [{ name: 'photo.png' }] })).toEqual({
        title: 'Ring the plumber',
        description: null,
        capturedMessage: 'Ring the plumber',
      });
    });
  });

  /**
   * The shape read back is permissive on purpose: what is stored has to render
   * even where it predates a rule, and refusing it blanks the screen it is on
   * rather than drawing one row oddly. Found in the browser, not by these:
   * every fixture used a uuid, so nothing here could have caught it.
   */
  describe('a workspace still opens when what it holds predates the rules', () => {
    const anItem = (over: Record<string, unknown> = {}) => ({
      id: '018f0000-0000-7000-8000-000000000001',
      tenantId: 'tenant-default',
      workspaceId: 'ws-work',
      workspaceDecided: true,
      source: 'internal' as const,
      sourceId: null,
      sourceLink: null,
      sender: null,
      sourceTimestamp: null,
      capturedMessage: 'Make appointment with Novy',
      title: '',
      description: null,
      textsSettledAt: null,
      textsProposedAt: null,
      readings: null,
      proposedPanelId: null,
      proposedPanelReason: null,
      proposedPanelFit: null,
      sourceResolvedAt: null,
      nextAction: null,
      completedAt: null,
      startedAt: null,
      priority: null,
      prioritySetAt: null,
      dueDateChosenAt: null,
      capturedTimeZone: null,
      dueDate: null,
      dueDateSetAt: null,
      unseen: false,
      deletedAt: null,
      createdAt: '2026-09-04T10:00:00.000Z',
      updatedAt: '2026-09-04T10:00:00.000Z',
      ...over,
    });

    it.each([
      // Capture took an uncapped title until the cap existed, so a title over
      // it can be sitting in a store right now. The whole snapshot is parsed at
      // once, so refusing that one item would blank the workspace rather than
      // draw one row oddly - the cap belongs on the way in, not on the way out.
      { situation: 'a title longer than the cap', over: { title: 'x'.repeat(500) } },
      { situation: 'a title with a line break in it', over: { title: 'Part\n11' } },
      { situation: 'a description longer than the cap', over: { description: 'x'.repeat(70_000) } },
    ])('reads back an item with $situation', ({ over }) => {
      expect(itemSchema.safeParse(anItem(over)).success).toBe(true);
    });

    // A read saved before an Item could have a category carries none ("Item categories", issue 1997).
    it('reads back an item saved before it could have a category, with no category', () => {
      const parsed = itemSchema.parse(anItem());
      expect(parsed.category).toBeNull();
      expect(parsed).toEqual({ ...anItem(), waitingSince: null, stageId: null, endingId: null, category: null, colour: null });
    });

    // "Item colour: an Item can't carry a mark of your own" (issue 2152): a read is tolerant, so one bad row never fails a Workspace read.
    it('reads back an item whose stored colour is not one of the eight, with no colour', () => {
      const parsed = itemSchema.safeParse({ ...anItem(), colour: 'orange' });
      expect(parsed.success && parsed.data.colour).toBeNull();
    });

    it('reads back an item saved before it could have a colour, with no colour', () => {
      expect(itemSchema.parse(anItem()).colour).toBeNull();
    });

    it.each(['slate', 'teal', 'green', 'amber', 'rose', 'violet', 'sky', 'grey'])('reads back an item coloured %s as it is', (colour) => {
      const parsed = itemSchema.safeParse({ ...anItem(), colour });
      expect(parsed.success && parsed.data.colour).toBe(colour);
    });

    // "Recurring items: there is no way to make an Item repeat from the Item itself" (issue 2234): the three new properties are optional.
    it('reads back an item saved before it could repeat, as one that does not repeat', () => {
      const parsed = itemSchema.parse(anItem());
      expect(parsed.repeatFrequency ?? null).toBeNull();
      expect(parsed.repeatAnchorOn ?? null).toBeNull();
    });

    it('reads back an item that repeats with its schedule', () => {
      const parsed = itemSchema.parse({ ...anItem(), repeatFrequency: 'monthly', repeatAnchorOn: '2027-01-31', repeatTimeZone: 'Europe/Brussels' });
      expect([parsed.repeatFrequency, parsed.repeatAnchorOn, parsed.repeatTimeZone]).toEqual(['monthly', '2027-01-31', 'Europe/Brussels']);
    });
  });
});

/**
 * L1: what a source is called on the wire is a decision over a string. That a
 * client reads a whole snapshot holding one is proved here by parsing it the
 * way the web client does (`fetchSnapshot`), since that parse is where an
 * older, closed list refused an Item it had not been built with (issue 925).
 */
describe('Connector management', () => {
  describe('an Item’s source is any connector id, beside the ones Cockpit itself makes', () => {
    const anItem = (source: string) => ({
      id: '018f0000-0000-7000-8000-000000000001',
      tenantId: 't',
      workspaceId: 'ws-1',
      workspaceDecided: true,
      capturedMessage: null,
      source,
      sourceId: null,
      sourceLink: null,
      sender: 'Ada',
      sourceTimestamp: null,
      sourceResolvedAt: null,
      title: 'A title',
      description: null,
      textsSettledAt: null,
      textsProposedAt: null,
      readings: null,
      proposedPanelId: null,
      proposedPanelReason: null,
      proposedPanelFit: null,
      nextAction: null,
      completedAt: null,
      startedAt: null,
      priority: null,
      prioritySetAt: null,
      dueDateChosenAt: null,
      capturedTimeZone: null,
      dueDate: null,
      dueDateSetAt: null,
      unseen: false,
      deletedAt: null,
      createdAt: '2026-09-30T10:00:00.000Z',
      updatedAt: '2026-09-30T10:00:00.000Z',
    });

    it.each([
      { situation: 'Cockpit’s own', source: 'internal', accepted: true },
      { situation: 'an app connection’s', source: 'mcp', accepted: true },
      { situation: 'what a Gmail Item read as before', source: 'mail', accepted: true },
      { situation: 'Gmail’s connector', source: 'gmail', accepted: true },
      { situation: 'Teams’ connector', source: 'teams', accepted: true },
      { situation: 'a connector nothing in Cockpit names', source: 'outlook', accepted: true },
      { situation: 'a connector id with a dash', source: 'claude-code', accepted: true },
      { situation: 'nothing at all', source: '', accepted: false },
      { situation: 'words with a space in them', source: 'out look', accepted: false },
      { situation: 'a web address', source: 'https://evil.example', accepted: false },
      { situation: 'capitals', source: 'Gmail', accepted: false },
    ])('an Item from $situation source is read: $accepted', ({ source, accepted }) => {
      expect(itemSchema.safeParse(anItem(source)).success).toBe(accepted);
    });
  });

  /**
   * L1: what a capture may say it came from is the contract's schema alone
   * ("Store every connector Item under its connector id, old Gmail Items
   * included", issue 993). A connector's id is stamped by the host that runs
   * it, so the schema takes any id and keeps no list of sources; that the
   * host stamps it is apps/api/tests/integration/connectors/pulled-arrival.test.ts's.
   */
  describe('what a capture says it came from names no connector of the contract’s own', () => {
    it.each([
      { situation: 'an app connection', source: 'mcp', accepted: true },
      { situation: 'a connector the contract has never heard of', source: 'outlook', accepted: true },
      { situation: 'a connector id with a dash', source: 'claude-code', accepted: true },
      { situation: 'nothing at all', source: '', accepted: false },
      { situation: 'words with a space in them', source: 'out look', accepted: false },
      { situation: 'a web address', source: 'https://evil.example', accepted: false },
      { situation: 'capitals', source: 'Gmail', accepted: false },
    ])('a capture from $situation is accepted: $accepted', ({ source, accepted }) => {
      expect(capturedFromSchema.safeParse({ source, sourceId: 'one-thing' }).success).toBe(accepted);
    });
  });
});

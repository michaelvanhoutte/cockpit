import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Item, SplitCard, WorkspaceSnapshot } from '@cockpit/shared';
import type { Undoable } from '../../../src/undo';
import SplitDialog from '../../../src/components/SplitDialog';

/**
 * F1: *Split* ("Brainstorming: a note holding several ideas can't be taken
 * apart", issue 1828; "Split: the window shows every paragraph twice and is
 * unusable on a long note", issue 2118): the window draws the note at once, takes
 * Claude's cuts when they arrive, keeps what the cuts and the moved paragraphs
 * make, and sends one change naming blocks in the order shown. What the change
 * does to the rows is apps/api/tests/integration/http/split.test.ts; the real
 * drag, and the window keeping its size, are the F3 walk's
 * (tests/e2e/split.test.ts). The drops here are synthetic drag events at the
 * places a pointer would be, because which gap a drop lands in is this window's
 * own logic.
 */

const held = vi.hoisted(() => ({
  snapshot: null as unknown,
  send: vi.fn(),
  offered: [] as unknown[],
  proposal: null as null | { resolve: (value: unknown) => void; reject: (reason: unknown) => void },
}));

vi.mock('../../../src/api/useSnapshot', () => ({ useSnapshot: () => ({ data: held.snapshot }) }));
vi.mock('../../../src/api/queries', () => ({ useSendCommand: () => held.send }));
vi.mock('../../../src/api/client', () => ({ attachmentUrl: (id: string) => `/files/${id}` }));
vi.mock('../../../src/undo', () => ({ useUndo: () => (change: unknown) => void held.offered.push(change) }));
vi.mock('../../../src/api/split', () => ({
  proposeASplit: () =>
    new Promise((resolve, reject) => {
      held.proposal = { resolve, reject };
    }),
}));

const ITEM = '018f0000-0000-7000-8000-000000000001';
const ADDITION = '018f0000-0000-7000-8000-000000000002';
const FILE = '018f0000-0000-7000-8000-000000000003';

const PARAGRAPHS = ['Pay the rent before Friday.', 'The rent reference is 4B.', 'Book the ferry to Texel.', 'The ferry takes bikes.', 'Ask Sam about the quote.', 'The quote was 4,200 euro.'];
const DESCRIPTION = PARAGRAPHS.join('\n\n');
/** Every block of the default note, in the order the window draws them. */
const ALL = ['b0', 'b1', 'b2', 'b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`];

function theNote(over: Partial<Item> = {}): Item {
  return { id: ITEM, title: 'Weekend', description: DESCRIPTION, workspaceId: 'w1', workspaceDecided: true, ...over } as Item;
}

function snapshotOf(item: Item, withAdditionAndFile = true): WorkspaceSnapshot {
  return {
    items: [item],
    additions: withAdditionAndFile ? [{ id: ADDITION, itemId: ITEM, message: 'The ferry is 12 euro.', createdAt: '2026-11-01T10:00:00.000Z', tenantId: 't' }] : [],
    attachments: withAdditionAndFile
      ? [{ id: FILE, itemId: ITEM, filename: 'quote.pdf', contentType: 'application/pdf', size: 1, createdAt: '2026-11-01T10:00:00.000Z', tenantId: 't' }]
      : [],
  } as unknown as WorkspaceSnapshot;
}

beforeEach(() => {
  held.send = vi.fn().mockResolvedValue({ ok: true, applied: true });
  held.offered = [];
  held.proposal = null;
  held.snapshot = snapshotOf(theNote());
  // jsdom has no layout: each paragraph is 40 high, 100 below the one before, so a pointer's height says which half of which it is over.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const at = this.dataset.para ? [...document.querySelectorAll('[data-para]')].indexOf(this) : 0;
    return { top: at * 100, height: 40, bottom: at * 100 + 40, left: 0, right: 100, width: 100, x: 0, y: at * 100, toJSON: () => ({}) };
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const para = (id: string) => document.querySelector<HTMLElement>(`[data-para="${id}"]`)!;
/** The blocks of each part, top to bottom: what the note is cut into. */
const partsDrawn = () => [...document.querySelectorAll<HTMLElement>('[data-part]')].map((part) => [...part.querySelectorAll<HTMLElement>('[data-para]')].map((one) => one.dataset.para));
const titlesDrawn = () => screen.queryAllByRole('textbox').map((box) => (box as HTMLInputElement).value);
const cuts = () => [...document.querySelectorAll<HTMLElement>('[data-cut]')];
const status = () => screen.getByRole('status');

const answer = (cards: SplitCard[] | null) => act(async () => held.proposal!.resolve({ cards }));
const THREE_PARTS: SplitCard[] = [
  { title: 'Pay the rent', blockIds: ['b0', 'b1'] },
  { title: 'Book the ferry', blockIds: ['b2', 'b3'] },
  { title: 'Ask Sam', blockIds: ['b4', 'b5', `a-${ADDITION}`, `f-${FILE}`] },
];

async function open(onSplit?: () => void) {
  const onClose = vi.fn();
  render(<SplitDialog workspaceId="w1" itemId={ITEM} onClose={onClose} onSplit={onSplit} />);
  await waitFor(() => expect(held.proposal).not.toBeNull());
  return onClose;
}

/** The window opened and Claude's three parts landed. */
async function openCut() {
  const onClose = await open();
  await answer(THREE_PARTS);
  await screen.findByText(/Claude suggests cutting it into 3 Items/);
  return onClose;
}

/** A drag held in the hand, with the drag events a pointer sends at the heights given. */
function dragging(source: HTMLElement) {
  const data = new Map<string, string>();
  const dataTransfer = { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? '', effectAllowed: '' };
  fireEvent(source, Object.assign(createEvent.dragStart(source), { dataTransfer }));
  return {
    /** Over `target` at the height given, then let go there. */
    async dropOn(target: Element, clientY: number) {
      fireEvent(target, Object.assign(createEvent.dragOver(target), { dataTransfer, clientY }));
      fireEvent(target, Object.assign(createEvent.drop(target), { dataTransfer, clientY }));
      fireEvent(source, Object.assign(createEvent.dragEnd(source), { dataTransfer }));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    },
  };
}
/** The height of the upper or lower half of a paragraph, by the stand-in layout above. */
const upperHalf = (id: string) => [...document.querySelectorAll('[data-para]')].indexOf(para(id)) * 100 + 5;
const lowerHalf = (id: string) => [...document.querySelectorAll('[data-para]')].indexOf(para(id)) * 100 + 35;

describe('Triage', () => {
  describe('the window draws the note at once and takes Claude’s cuts when they arrive', () => {
    it('draws every block in its own order as one part before Claude has answered, with Split not yet possible', async () => {
      await open();

      expect(partsDrawn()).toEqual([ALL]);
      expect(status()).toHaveTextContent('Claude is reading it');
      expect(screen.getByRole('button', { name: 'Split' })).toBeDisabled();
    });

    it('draws a cut line and a title field for each part when Claude’s three parts arrive, the first being the original', async () => {
      await open();

      await answer(THREE_PARTS);

      await screen.findByText(/Claude suggests cutting it into 3 Items/);
      expect(partsDrawn()).toEqual([['b0', 'b1'], ['b2', 'b3'], ['b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
      expect(cuts()).toHaveLength(2);
      expect(titlesDrawn()).toEqual(['Book the ferry', 'Ask Sam']);
      expect(screen.getByText('· the original')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Split off 2 Items' })).toBeEnabled();
    });

    it('leaves the note uncut, saying how to cut it, where Claude proposes nothing', async () => {
      await open();

      await answer(null);

      await waitFor(() => expect(status()).toHaveTextContent('Click between two paragraphs to cut it there.'));
      expect(partsDrawn()).toEqual([ALL]);
    });

    it('leaves the note uncut where the request itself fails', async () => {
      await open();

      await act(async () => held.proposal!.reject(new Error('offline')));

      await waitFor(() => expect(status()).toHaveTextContent('Click between two paragraphs to cut it there.'));
      expect(partsDrawn()).toEqual([ALL]);
    });

    it.each([
      ['a part that skips a block', [{ title: 'A', blockIds: ['b0', 'b1'] }, { title: 'B', blockIds: ['b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`] }]],
      ['a block in two parts', [{ title: 'A', blockIds: ['b0', 'b1', 'b2'] }, { title: 'B', blockIds: ['b2', 'b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`] }]],
      ['a part holding blocks 2 and 5 only', [{ title: 'A', blockIds: ['b0', 'b2'] }, { title: 'B', blockIds: ['b1', 'b5'] }]],
      ['a block the note does not have', [{ title: 'A', blockIds: ['b0', 'b1', 'b9'] }]],
    ])('discards an answer with %s, and never repairs it', async (_situation, cards) => {
      await open();

      await answer(cards);

      await waitFor(() => expect(status()).toHaveTextContent('Click between two paragraphs to cut it there.'));
      expect(partsDrawn()).toEqual([ALL]);
    });

    it('puts the blocks past the 40th, which Claude was not shown, in the last part it proposed', async () => {
      const paragraphs = Array.from({ length: 45 }, (_, n) => `Paragraph ${n}.`);
      held.snapshot = snapshotOf(theNote({ description: paragraphs.join('\n\n') }), false);
      await open();

      await answer([
        { title: 'First', blockIds: Array.from({ length: 10 }, (_, n) => `b${n}`) },
        { title: 'Second', blockIds: Array.from({ length: 30 }, (_, n) => `b${n + 10}`) },
      ]);

      await screen.findByText(/Claude suggests cutting it into 2 Items/);
      expect(partsDrawn().map((part) => part.length)).toEqual([10, 35]);
      expect(partsDrawn()[1]!.at(-1)).toBe('b44');
    });

    it('does not draw Claude’s cuts over a cut the person made while it was reading', async () => {
      const user = userEvent.setup();
      await open();
      await user.click(screen.getAllByRole('button', { name: /cut here/ })[1]!);

      await answer(THREE_PARTS);

      await waitFor(() => expect(status()).not.toHaveTextContent('Claude is reading'));
      expect(partsDrawn()).toEqual([['b0', 'b1'], ['b2', 'b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
      expect(status()).not.toHaveTextContent('Claude suggests');
    });
  });

  describe('the parts are exactly what the cuts make, and a cut carries its part’s title', () => {
    it('cuts where a gap between two paragraphs is clicked, naming the new part from its first words', async () => {
      const user = userEvent.setup();
      await open();
      await answer(null);

      await user.click(screen.getAllByRole('button', { name: /cut here/ })[1]!);

      expect(partsDrawn()).toEqual([['b0', 'b1'], ['b2', 'b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
      expect(titlesDrawn()).toEqual(['Book the ferry to Texel']);
    });

    it('names a part cut at a list line from its words, without the bullet or number', async () => {
      held.snapshot = snapshotOf(theNote({ description: 'Shopping:\n- Bread\n1. Milk' }), false);
      const user = userEvent.setup();
      await open();
      await answer(null);

      // Each cut leaves the next gap first of those left.
      await user.click(screen.getAllByRole('button', { name: /cut here/ })[0]!);
      await user.click(screen.getAllByRole('button', { name: /cut here/ })[0]!);

      expect(titlesDrawn()).toEqual(['Bread', 'Milk']);
    });

    it('joins a part to the one above with × Remove cut, its title gone', async () => {
      const user = userEvent.setup();
      await openCut();

      await user.click(screen.getAllByRole('button', { name: '× Remove cut' })[0]!);

      expect(partsDrawn()).toEqual([['b0', 'b1', 'b2', 'b3'], ['b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
      expect(titlesDrawn()).toEqual(['Ask Sam']);
    });

    it('moves a focused cut one paragraph with each arrow key, keeping its title and the focus', async () => {
      const user = userEvent.setup();
      await openCut();
      const cut = cuts()[0]!;
      cut.focus();

      await user.keyboard('{ArrowUp}');
      expect(partsDrawn().slice(0, 2)).toEqual([['b0'], ['b1', 'b2', 'b3']]);
      expect(titlesDrawn()[0]).toBe('Book the ferry');
      expect(cut).toHaveFocus();

      await user.keyboard('{ArrowDown}');
      expect(partsDrawn().slice(0, 2)).toEqual([['b0', 'b1'], ['b2', 'b3']]);
      expect(cut).toHaveFocus();
    });

    it('does not move a cut down where the part below holds one paragraph, which would empty it', async () => {
      const user = userEvent.setup();
      await openCut();
      cuts()[0]!.focus();
      await user.keyboard('{ArrowDown}');
      expect(partsDrawn().slice(0, 2)).toEqual([['b0', 'b1', 'b2'], ['b3']]);

      await user.keyboard('{ArrowDown}');

      expect(partsDrawn().slice(0, 2)).toEqual([['b0', 'b1', 'b2'], ['b3']]);
    });

    it('removes a focused cut with Delete', async () => {
      const user = userEvent.setup();
      await openCut();
      cuts()[1]!.focus();

      await user.keyboard('{Delete}');

      expect(cuts()).toHaveLength(1);
      expect(partsDrawn()).toEqual([['b0', 'b1'], ['b2', 'b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
    });

    it('moves a dragged cut to the nearest gap it may take, wherever over the part below it is let go', async () => {
      await openCut();

      // The cut above "Book the ferry" dropped on the lower half of the paragraph after the next gap: the part below gives it one paragraph.
      await dragging(cuts()[0]!).dropOn(document.querySelector('[data-part="1"]')!, upperHalf('b3'));

      expect(partsDrawn().slice(0, 2)).toEqual([['b0', 'b1', 'b2'], ['b3']]);
      expect(titlesDrawn()[0]).toBe('Book the ferry');
    });

    it('moves a dragged cut up to a gap of the part above, where it is let go on a paragraph there', async () => {
      await openCut();

      await dragging(cuts()[0]!).dropOn(document.querySelector('[data-part="0"]')!, upperHalf('b1'));

      expect(partsDrawn().slice(0, 2)).toEqual([['b0'], ['b1', 'b2', 'b3']]);
    });

    it('lands a dragged cut at the nearest gap it may take where it is let go on the title of the part below, which is the one after its first paragraph', async () => {
      await openCut();

      await dragging(cuts()[1]!).dropOn(screen.getByRole('textbox', { name: 'Title of new Item 2' }), -1);

      expect(partsDrawn().slice(1, 3)).toEqual([['b2', 'b3', 'b4'], ['b5', `a-${ADDITION}`, `f-${FILE}`]]);
    });
  });

  describe('a paragraph moves only to another part, landing where it is dropped', () => {
    it('lands before a paragraph of another part when dropped on its upper half, and after it on its lower half', async () => {
      await openCut();

      await dragging(para('b0')).dropOn(document.querySelector('[data-part="1"]')!, upperHalf('b3'));
      expect(partsDrawn().slice(0, 2)).toEqual([['b1'], ['b2', 'b0', 'b3']]);

      await dragging(para('b1')).dropOn(document.querySelector('[data-part="1"]')!, lowerHalf('b3'));
      expect(partsDrawn()[1]).toEqual(['b2', 'b0', 'b3', 'b1']);
    });

    it('opens another part when dropped on its title field, and on its cut line', async () => {
      await openCut();

      await dragging(para('b1')).dropOn(screen.getByRole('textbox', { name: 'Title of new Item 1' }), -1);
      expect(partsDrawn()[1]).toEqual(['b1', 'b2', 'b3']);

      await dragging(para('b0')).dropOn(cuts()[1]!, -1);
      expect(partsDrawn()[2]![0]).toBe('b0');
    });

    it('refuses a drop over its own part, and nothing moves', async () => {
      await openCut();

      await dragging(para('b2')).dropOn(document.querySelector('[data-part="1"]')!, lowerHalf('b3'));

      expect(partsDrawn()).toEqual([['b0', 'b1'], ['b2', 'b3'], ['b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
    });

    it('moves a focused paragraph to the end of the part above with Alt and the up arrow, and to the start of the part below with the down arrow', async () => {
      const user = userEvent.setup();
      await openCut();

      para('b2').focus();
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
      expect(partsDrawn().slice(0, 2)).toEqual([['b0', 'b1', 'b2'], ['b3']]);
      // The move gives the focus back to the paragraph on the next frame; moving it first would be undone by that frame.
      await waitFor(() => expect(document.activeElement).toBe(para('b2')));

      para('b3').focus();
      await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
      expect(partsDrawn()).toEqual([['b0', 'b1', 'b2'], ['b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
    });

    it.each([
      ['the first part’s paragraph on Alt and the up arrow', 'b0', 'ArrowUp'],
      ['the last part’s paragraph on Alt and the down arrow', 'b5', 'ArrowDown'],
    ])('moves nothing for %s', async (_situation, id, key) => {
      const user = userEvent.setup();
      await openCut();

      para(id).focus();
      await user.keyboard(`{Alt>}{${key}}{/Alt}`);

      expect(partsDrawn()).toEqual([['b0', 'b1'], ['b2', 'b3'], ['b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]]);
    });

    it('drops a part, and its cut, once its last paragraph has been moved away', async () => {
      const user = userEvent.setup();
      await openCut();
      // The last part, taken down to its file by moving its cut down, and the file then moved up.
      await user.click(screen.getAllByRole('button', { name: '× Remove cut' })[0]!);
      cuts()[0]!.focus();
      await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
      expect(partsDrawn()[1]).toEqual([`f-${FILE}`]);

      para(`f-${FILE}`).focus();
      await user.keyboard('{Alt>}{ArrowUp}{/Alt}');

      expect(cuts()).toHaveLength(0);
      expect(partsDrawn()).toEqual([ALL]);
    });

    it('keeps the first part, saying nothing stays in the original, when its last paragraph is moved away', async () => {
      await open();
      await answer([
        { title: 'Original', blockIds: ['b0'] },
        { title: 'Rest', blockIds: ['b1', 'b2', 'b3', 'b4', 'b5', `a-${ADDITION}`, `f-${FILE}`] },
      ]);
      await screen.findByText(/Claude suggests cutting it into 2 Items/);

      await dragging(para('b0')).dropOn(document.querySelector('[data-part="1"]')!, upperHalf('b2'));

      expect(partsDrawn()[0]).toEqual([]);
      expect(screen.getByText('Nothing stays in the original.')).toBeInTheDocument();
      expect(cuts()).toHaveLength(1);
    });
  });

  describe('cutting stops at 20 new Items, and the button counts them', () => {
    async function openLong() {
      held.snapshot = snapshotOf(theNote({ description: Array.from({ length: 22 }, (_, n) => `Paragraph ${n}.`).join('\n\n') }), false);
      await open();
      await answer(null);
    }
    const cutOnce = () => fireEvent.click(screen.getAllByRole('button', { name: /cut here|at most 20/ })[0]!);

    it('greys out every gap, saying Split makes at most 20 Items, once there are 20, and cuts again where one is removed', async () => {
      await openLong();

      for (let n = 0; n < 20; n += 1) cutOnce();

      expect(cuts()).toHaveLength(20);
      const gaps = screen.getAllByRole('button', { name: 'Split makes at most 20 Items' });
      expect(gaps.length).toBeGreaterThan(0);
      for (const gap of gaps) expect(gap).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(gaps[0]!);
      expect(cuts()).toHaveLength(20);

      fireEvent.click(screen.getAllByRole('button', { name: '× Remove cut' })[0]!);
      const open = screen.getAllByRole('button', { name: /cut here/ });
      expect(open.length).toBeGreaterThan(0);
      fireEvent.click(open[0]!);
      expect(cuts()).toHaveLength(20);
    });

    it('offers Split, disabled, with no cut, and counts the new Items in the button once there are some', async () => {
      const user = userEvent.setup();
      await open();
      await answer(null);
      expect(screen.getByRole('button', { name: 'Split' })).toBeDisabled();

      await user.click(screen.getAllByRole('button', { name: /cut here/ })[0]!);
      expect(screen.getByRole('button', { name: 'Split off 1 Item' })).toBeEnabled();
      await user.click(screen.getAllByRole('button', { name: /cut here/ })[0]!);
      expect(screen.getByRole('button', { name: 'Split off 2 Items' })).toBeEnabled();
    });
  });

  describe('pressing Split sends one change naming blocks in the order shown, and offers Undo', () => {
    type Sent = { name: string; payload: { itemId: string; was: string; originalBlockIds: string[]; children: { title: string; blockIds: string[] }[] } };

    it('names each part’s blocks as shown, the original’s included, with the titles as shown, and closes', async () => {
      const user = userEvent.setup();
      const onClose = await openCut();
      await user.clear(screen.getByRole('textbox', { name: 'Title of new Item 1' }));
      await user.type(screen.getByRole('textbox', { name: 'Title of new Item 1' }), 'Ferry');
      await dragging(para('b0')).dropOn(document.querySelector('[data-part="1"]')!, upperHalf('b3'));

      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));

      expect(held.send).toHaveBeenCalledTimes(1);
      const sent = held.send.mock.calls[0]![0] as Sent;
      expect(sent.name).toBe('split_item');
      expect(sent.payload.itemId).toBe(ITEM);
      expect(sent.payload.was).toBe(DESCRIPTION);
      expect(sent.payload.originalBlockIds).toEqual(['b1']);
      expect(sent.payload.children.map((child) => [child.title, child.blockIds])).toEqual([
        ['Ferry', ['b2', 'b0', 'b3']],
        ['Ask Sam', ['b4', 'b5', `a-${ADDITION}`, `f-${FILE}`]],
      ]);
      expect(sent.payload.children[0]).not.toHaveProperty('titleTyped');
      expect(onClose).toHaveBeenCalled();
      expect(held.offered).toHaveLength(1);
    });

    it.each([
      { situation: 'left unticked', ticks: false, placement: 'beside', first: '· the original' },
      { situation: 'ticked', ticks: true, placement: 'inside', first: '· the original, their parent' },
    ])('makes the new Items $placement the original where the tickbox is $situation, and the first part says so', async ({ ticks, placement, first }) => {
      const user = userEvent.setup();
      await openCut();
      const tickbox = screen.getByRole('checkbox', { name: 'Make the new Items children of “Weekend”' });
      expect(tickbox).not.toBeChecked();
      if (ticks) await user.click(tickbox);

      expect(screen.getByText(first)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));

      expect((held.send.mock.calls[0]![0] as { payload: { placement: string } }).payload.placement).toBe(placement);
    });

    it.each([
      { situation: 'the window opens', unticks: false, tidy: true },
      { situation: 'it is unticked and Split is pressed', unticks: true, tidy: false },
    ])('asks Claude to tidy each Item’s text exactly as the tickbox says: $situation', async ({ unticks, tidy }) => {
      const user = userEvent.setup();
      await openCut();
      const tickbox = screen.getByRole('checkbox', { name: 'Let Claude tidy each Item’s text' });
      expect(tickbox).toBeChecked();
      if (unticks) await user.click(tickbox);

      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));

      expect((held.send.mock.calls[0]![0] as { payload: { tidy: boolean } }).payload.tidy).toBe(tidy);
    });

    it('names a new part with no title of its own by the first words of its paragraphs, cut to a title, so a long link in it still splits', async () => {
      held.snapshot = snapshotOf(theNote({ description: `First paragraph.\n\nhttps://maps.example/${'x'.repeat(400)}` }), false);
      const user = userEvent.setup();
      await open();
      await answer(null);
      await user.click(screen.getAllByRole('button', { name: /cut here/ })[0]!);

      await user.click(screen.getByRole('button', { name: 'Split off 1 Item' }));

      const sent = held.send.mock.calls[0]![0] as Sent;
      expect(sent.payload.children[0]!.title.length).toBeLessThanOrEqual(200);
    });

    it('names a part whose title was cleared by its first words rather than Untitled', async () => {
      held.snapshot = snapshotOf(theNote({ description: 'First paragraph.\n\nPay the rent' }), false);
      const user = userEvent.setup();
      await open();
      await answer(null);
      await user.click(screen.getAllByRole('button', { name: /cut here/ })[0]!);
      await user.clear(screen.getAllByRole('textbox')[0]!);

      await user.click(screen.getByRole('button', { name: 'Split off 1 Item' }));

      const sent = held.send.mock.calls[0]![0] as Sent;
      expect(sent.payload.children[0]!.title).toBe('Pay the rent');
    });

    it('tells whoever opened it that the change is on its way, so the form holding the words from before can close', async () => {
      const user = userEvent.setup();
      const onSplit = vi.fn();
      await open(onSplit);
      await answer(THREE_PARTS);
      await screen.findByText(/Claude suggests/);
      expect(onSplit).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));

      expect(onSplit).toHaveBeenCalledTimes(1);
    });

    it('offers an Undo that sends what comes apart: the words as they were, as the Split left them, and what moved', async () => {
      const user = userEvent.setup();
      await openCut();
      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));
      const offer = held.offered[0] as Undoable;
      held.send.mockClear();

      await offer.undo!();

      const sent = held.send.mock.calls[0]![0] as {
        name: string;
        payload: { itemId: string; description: string; kept: string; children: { itemId: string; additionIds: string[]; attachmentIds: string[] }[] };
      };
      expect(sent.name).toBe('unsplit_item');
      expect(sent.payload).toMatchObject({ itemId: ITEM, description: DESCRIPTION, kept: `${PARAGRAPHS[0]}\n\n${PARAGRAPHS[1]}` });
      expect(sent.payload.children.map((child) => [child.additionIds, child.attachmentIds])).toEqual([
        [[], []],
        [[ADDITION], [FILE]],
      ]);
      expect(sent.payload).not.toHaveProperty('keepsStory');
    });

    it('reads what the original keeps in the order shown, so Undo finds it as the Split left it', async () => {
      const user = userEvent.setup();
      await openCut();
      await dragging(para('b2')).dropOn(document.querySelector('[data-part="0"]')!, upperHalf('b0'));
      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));
      held.send.mockClear();

      await (held.offered[0] as Undoable).undo!();

      expect((held.send.mock.calls[0]![0] as { payload: { kept: string } }).payload.kept).toBe(`${PARAGRAPHS[2]}\n\n${PARAGRAPHS[0]}\n\n${PARAGRAPHS[1]}`);
    });

    it('offers no Undo for an Item no Workspace owned yet, since a Split settles it in this one', async () => {
      held.snapshot = snapshotOf(theNote({ workspaceDecided: false }));
      const user = userEvent.setup();
      await openCut();

      await user.click(screen.getByRole('button', { name: 'Split off 2 Items' }));

      expect((held.offered[0] as Undoable).undo).toBeUndefined();
    });

    it('says nothing is written in an Item with no words, Addition or file, and asks Claude nothing', async () => {
      held.snapshot = snapshotOf(theNote({ description: null }), false);
      render(<SplitDialog workspaceId="w1" itemId={ITEM} onClose={vi.fn()} />);

      await screen.findByText('Nothing written in it to split.');
      await waitFor(() => expect(status()).toHaveTextContent('Click between two paragraphs to cut it there.'));
      expect(held.proposal).toBeNull();
      expect(screen.getByRole('button', { name: 'Split' })).toBeDisabled();
    });
  });
});

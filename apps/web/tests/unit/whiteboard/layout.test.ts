import { describe, expect, it } from 'vitest';
import type { Item, WorkspaceSnapshot } from '@cockpit/shared';
import type { BoardBox } from '@cockpit/shared/board';
import { boardDrawnAhead } from '../../../src/whiteboard/boardDrawn';
import type { BoardLine } from '@cockpit/shared/board';
import { boxAt, pictureBounds, relativeTo, whyNotPlaceable } from '../../../src/whiteboard/layout';

/**
 * L1 for the whiteboard's own reckoning ("Brainstorming: give every Dashboard a
 * whiteboard of its own", issue 1829): which box a card lands in, what a drop
 * of an Inbox row says, and how a change is drawn before the server answers. What the server stores is the API's.
 */
const aBox = (over: Partial<BoardBox>): BoardBox => ({
  id: 'box',
  panelId: 'board',
  parentBoxId: null,
  label: '',
  colour: null,
  x: 0,
  y: 0,
  w: 400,
  h: 300,
  collapsed: false,
  ...over,
});

const people = aBox({ id: 'people', label: 'People', x: 100, y: 100 });
const mentors = aBox({ id: 'mentors', label: 'Mentors', parentBoxId: 'people', x: 20, y: 60, w: 200, h: 150 });

function aSnapshot(over: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    workspace: { id: 'ws', tenantId: 't' },
    items: [{ id: 'a', title: 'Ferry scene', completedAt: null } as Item],
    filings: [],
    children: [],
    panels: [{ id: 'panel', kind: 'items', dashboardId: 'dash' }],
    whiteboards: { layouts: [], boxes: [people, mentors], cards: [], lineKinds: [], links: [], lines: [] },
    ...over,
  } as unknown as WorkspaceSnapshot;
}

describe('Whiteboard', () => {
  describe('a card or box lands in the innermost box under it, placed relative to that box', () => {
    it.each([
      { situation: 'open space', point: { x: 20, y: 20 }, box: null, place: { x: 20, y: 20 } },
      { situation: 'a box', point: { x: 400, y: 150 }, box: 'people', place: { x: 300, y: 50 } },
      { situation: 'a box inside a box', point: { x: 150, y: 220 }, box: 'mentors', place: { x: 30, y: 60 } },
    ])('on $situation', ({ point, box, place }) => {
      const boxes = [people, mentors];
      const into = boxAt(boxes, point);
      expect(into?.id ?? null).toBe(box);
      expect(relativeTo(boxes, into, point)).toEqual(place);
    });

    it('never lands a box in itself or a box it holds, and not in what a collapsed box hides', () => {
      expect(boxAt([people, mentors], { x: 150, y: 220 }, new Set(['people', 'mentors']))).toBeNull();
      expect(boxAt([{ ...people, collapsed: true }, mentors], { x: 150, y: 220 })).toBeNull();
    });
  });

  describe('a whiteboard Panel’s picture is fitted to its cards, boxes and free lines together', () => {
    const aLine = (x1: number, y1: number, x2: number, y2: number): BoardLine => ({ id: `line-${x1}`, panelId: 'board', x1, y1, x2, y2, label: '' });
    const cards = { x: 0, y: 0, width: 500, height: 300 };

    it.each([
      { situation: 'cards alone', drawn: cards, lines: [], fits: cards },
      { situation: 'a free line past the cards', drawn: cards, lines: [aLine(4400, 2200, 4000, 2000)], fits: { x: 0, y: 0, width: 4400, height: 2200 } },
      { situation: 'free lines alone', drawn: null, lines: [aLine(4000, 2000, 4400, 2200), aLine(-100, 2100, 4100, 2100)], fits: { x: -100, y: 2000, width: 4500, height: 200 } },
      { situation: 'one level line alone, still a point tall', drawn: null, lines: [aLine(10, 50, 90, 50)], fits: { x: 10, y: 50, width: 80, height: 1 } },
      { situation: 'nothing', drawn: null, lines: [], fits: null },
    ])('$situation', ({ drawn, lines, fits }) => {
      expect(pictureBounds(drawn, lines)).toEqual(fits);
    });
  });

  describe('an Inbox row dropped on the board is refused, with a line saying where to give it a place first', () => {
    it.each([
      { situation: 'an Item in the Inbox', over: {}, line: 'Ferry scene is in the Inbox. File it on a Panel or put it inside an Item first.' },
      { situation: 'an Item filed on a Panel', over: { filings: [{ itemId: 'a', panelId: 'panel', position: 0 }] }, line: null },
      { situation: 'an Item inside another', over: { children: [{ parentId: 'p', childId: 'a', position: 0 }] }, line: null },
    ])('$situation', ({ over, line }) => {
      expect(whyNotPlaceable(aSnapshot(over as Partial<WorkspaceSnapshot>), 'a')).toBe(line);
    });
  });

  describe('a change on the board is drawn the moment it is made', () => {
    const envelope = { commandId: 'c', issuedAt: '2026-11-20T10:00:00.000Z', workspaceId: 'ws' };
    const boards = (snapshot: WorkspaceSnapshot) => snapshot.whiteboards!;
    it.each([
      {
        situation: 'a card placed',
        change: { name: 'place_card', payload: { ...envelope, cardId: 'k', panelId: 'board', itemId: 'a', boxId: 'people', x: 10, y: 50 } },
        expect: (s: WorkspaceSnapshot) => expect(boards(s).cards).toEqual([{ id: 'k', panelId: 'board', itemId: 'a', boxId: 'people', x: 10, y: 50 }]),
      },
      {
        situation: 'a box drawn',
        change: { name: 'draw_box', payload: { ...envelope, boxId: 'new', panelId: 'board', parentBoxId: null, label: 'Places', colour: null, x: 0, y: 0, w: 200, h: 100 } },
        expect: (s: WorkspaceSnapshot) => expect(boards(s).boxes.map((one) => one.label)).toEqual(['People', 'Mentors', 'Places']),
      },
      {
        situation: 'a box deleted with what it holds',
        change: { name: 'delete_box', payload: { ...envelope, boxId: 'people' } },
        expect: (s: WorkspaceSnapshot) => expect(boards(s).boxes).toEqual([]),
      },
      {
        situation: 'a box collapsed',
        change: { name: 'set_box_collapsed', payload: { ...envelope, boxId: 'mentors', collapsed: true } },
        expect: (s: WorkspaceSnapshot) => expect(boards(s).boxes.find((one) => one.id === 'mentors')?.collapsed).toBe(true),
      },
    ])('$situation', ({ change, expect: check }) => {
      check(boardDrawnAhead(aSnapshot(), change as never));
    });
  });
});

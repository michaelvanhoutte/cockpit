import { describe, expect, it } from 'vitest';
import { fixedLineKindId, type BoardCard, type ItemLink, type LineKind } from '@cockpit/shared/board';
import { LINK_CONNECTION_MODE, linkEdgeOf } from '../../../src/whiteboard/BoardLinks';
import { linksDrawn } from '../../../src/whiteboard/links';

/**
 * F1 for the links a whiteboard's still picture on its Dashboard draws
 * ("Guest demo: a board card can show no title, and a whiteboard's still
 * picture draws no links", issue 1970): the picture asks `linksDrawn` and
 * `linkEdgeOf` exactly as the opened board does, so one rule decides both.
 * That the arrows then sit between the same cards after scaling is
 * tests/e2e/whiteboard-picture.test.ts.
 */
const LEADS_TO: LineKind = { id: fixedLineKindId('ws', 'leads_to'), name: 'Leads to', style: 'solid', colour: 'slate', arrow: true, role: 'leads_to' };
const RELATED: LineKind = { id: fixedLineKindId('ws', 'related'), name: 'Related', style: 'solid', colour: 'grey', arrow: false, role: 'related' };
const KINDS = [LEADS_TO, RELATED];

const aCard = (itemId: string): BoardCard => ({ id: `card-${itemId}`, panelId: 'board', itemId, boxId: null, x: 0, y: 0 });
const aLink = (fromItemId: string, toItemId: string, over: Partial<ItemLink> = {}): ItemLink => ({ id: `${fromItemId}-${toItemId}`, fromItemId, toItemId, kindId: LEADS_TO.id, label: null, ...over });
const live = (...ids: string[]) => new Map(ids.map((id) => [id, {}]));
const nothingUnfolded = () => [];

describe('Whiteboard', () => {
  describe('the still picture of a whiteboard draws every link the opened board draws', () => {
    it('draws two cards linked by Leads to as an arrow between them', () => {
      const [drawn] = linksDrawn([aLink('storm', 'ferry')], KINDS, { cards: [aCard('storm'), aCard('ferry')] }, live('storm', 'ferry'), nothingUnfolded);
      const edge = linkEdgeOf(drawn!, { hovered: false, showLabels: false });
      expect([edge.source, edge.target, edge.markerEnd !== undefined]).toEqual(['card-storm', 'card-ferry', true]);
    });

    it('draws a link of a kind with no arrowhead without one', () => {
      const [drawn] = linksDrawn([aLink('storm', 'ferry', { kindId: RELATED.id })], KINDS, { cards: [aCard('storm'), aCard('ferry')] }, live('storm', 'ferry'), nothingUnfolded);
      expect(linkEdgeOf(drawn!, { hovered: false, showLabels: false }).markerEnd).toBeUndefined();
    });

    it('carries a link’s own label to be drawn', () => {
      const [drawn] = linksDrawn([aLink('storm', 'ferry', { label: 'Echoes' })], KINDS, { cards: [aCard('storm'), aCard('ferry')] }, live('storm', 'ferry'), nothingUnfolded);
      expect(linkEdgeOf(drawn!, { hovered: false, showLabels: false }).data?.drawn.link.label).toBe('Echoes');
    });

    it('draws a link to an Item inside an unfolded parent card to that Item', () => {
      const [drawn] = linksDrawn([aLink('storm', 'ferry')], KINDS, { cards: [aCard('storm'), aCard('chapter')] }, live('storm', 'chapter', 'ferry'), (parent) => (parent === 'chapter' ? ['ferry'] : []));
      expect([drawn?.to.cardId, drawn?.to.inside]).toEqual(['card-chapter', 'ferry']);
    });

    it.each([
      { situation: 'a card whose Item is dismissed', cards: ['storm', 'ferry'], unfolded: [] as string[] },
      { situation: 'an Item inside an unfolded parent that is dismissed', cards: ['storm', 'chapter'], unfolded: ['ferry'] },
    ])('draws no link to $situation', ({ cards, unfolded }) => {
      const drawn = linksDrawn([aLink('storm', 'ferry')], KINDS, { cards: cards.map(aCard) }, live('storm', 'chapter'), (parent) => (parent === 'chapter' ? unfolded : []));
      expect(drawn).toEqual([]);
    });

    it('joins a card’s dots in the mode the opened board does, where a dot is only ever a source', () => {
      expect(LINK_CONNECTION_MODE).toBe('loose');
    });
  });
});

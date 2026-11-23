import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { isWaiting, type WorkspaceSnapshot } from '@cockpit/shared';
import { guestDemoPlan } from '../../../src/accounts/changes.js';
import { GUEST_DEMO_IMAGES } from '../../../src/accounts/guest-demo-images.js';
import { ACCOUNT_NAME, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';
import { CAPABILITIES, CAPABILITIES_DAY } from '../../guest-capabilities.js';

/**
 * Integration level: that a row of the seed is *read back* as what it stands
 * for is a question of a real store's tables and the Workspace's read, which
 * is what an L1 list of statements cannot answer (the checks on the dataset
 * itself are asked at L1, tests/unit/accounts/guest-demo-seed.test.ts).
 *
 * **The demonstration here is a fixture, not the shipped one** (CAPABILITIES),
 * whose content a later change rewrites. Its statements are the ones the
 * guest account's own reset applies, `guestDemoPlan`, written into a store that
 * has been brought up to date the way any account's is - so every constraint a
 * reset meets is met here, and the answer is read through the app's own
 * Workspace read. What a reset does around them (the transaction, the copy of
 * the pictures) is guest-reset.test.ts's question.
 */

const WORKSPACE_ID = 'guest-ws-studio';

async function snapshotOfTheFixture(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  const said = await res.text();
  expect(res.status, said).toBe(200);
  return JSON.parse(said) as WorkspaceSnapshot;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  const { statements } = guestDemoPlan(ACCOUNT_NAME, CAPABILITIES_DAY, CAPABILITIES);
  await inTheStore((sql) => {
    for (const statement of statements) sql.exec(statement.sql, ...(statement.params ?? []));
  });
});

const itemTitled = (snapshot: WorkspaceSnapshot, title: string) => {
  const found = snapshot.items.find((item) => item.title === title);
  expect(found, `${title} is not in the Workspace's read`).toBeDefined();
  return found!;
};

describe('Accounts', () => {
  describe('the guest demo can hold every capability the app shows, and the Workspace reads each one back', () => {
    it('holds a whiteboard of two boxes and three cards, each card in its box, and a Leads to link between two of them', async () => {
      const snapshot = await snapshotOfTheFixture();
      const whiteboard = snapshot.panels.find((panel) => panel.name === 'Ideas')!;
      const { boxes, cards, links, lineKinds } = snapshot.whiteboards!;

      expect(whiteboard.kind).toBe('whiteboard');
      expect(boxes.map((box) => box.label)).toEqual(['Now', 'Later']);
      expect(boxes.every((box) => box.panelId === whiteboard.id && box.parentBoxId === null)).toBe(true);
      const inBox = (label: string) => boxes.find((box) => box.label === label)!.id;
      const placed = cards.map((card) => ({
        title: snapshot.items.find((item) => item.id === card.itemId)!.title,
        box: boxes.find((box) => box.id === card.boxId)?.label,
        at: [card.x, card.y],
      }));
      expect(placed).toEqual([
        { title: 'Wire the form', box: 'Now', at: [20, 40] },
        { title: 'Check the copy', box: 'Now', at: [20, 140] },
        { title: 'Plan the launch', box: 'Later', at: [30, 60] },
      ]);
      expect(cards.map((card) => card.boxId)).toEqual([inBox('Now'), inBox('Now'), inBox('Later')]);
      const leadsTo = lineKinds.find((kind) => kind.role === 'leads_to')!;
      expect(links).toEqual([
        expect.objectContaining({
          fromItemId: itemTitled(snapshot, 'Wire the form').id,
          toItemId: itemTitled(snapshot, 'Check the copy').id,
          kindId: leadsTo.id,
        }),
      ]);
    });

    it('holds a Panel shown as a board with its stages Building and In review, and a started Item in Building', async () => {
      const snapshot = await snapshotOfTheFixture();
      const build = snapshot.panels.find((panel) => panel.name === 'Build')!;
      const list = snapshot.stageLists!.find((one) => one.id === build.stageListId)!;
      const building = list.stages.find((stage) => stage.name === 'Building')!;
      const wired = itemTitled(snapshot, 'Wire the form');

      expect(build.view).toBe('board');
      expect(list.stages.map((stage) => [stage.name, stage.deleted])).toEqual([
        ['Building', false],
        ['In review', false],
      ]);
      expect(wired.startedAt).not.toBeNull();
      expect(wired.stageId).toBe(building.id);
      expect(itemTitled(snapshot, 'Check the copy').stageId).toBeNull();
      // And the Panel it is on is the other Panels' kind of Panel: not a list.
      expect(snapshot.panels.find((panel) => panel.name === 'Tasks')!.view ?? null).toBeNull();
    });

    it('holds an Item inside a parent with two children in order, and the parent’s story', async () => {
      const snapshot = await snapshotOfTheFixture();
      const parent = itemTitled(snapshot, 'Plan the launch');
      const held = snapshot.children!.filter((row) => row.parentId === parent.id).sort((a, b) => a.position - b.position);

      expect(held.map((row) => snapshot.items.find((item) => item.id === row.childId)!.title)).toEqual([
        'Book the venue',
        'Send the invitations',
      ]);
      expect(parent.childrenCount).toBe(2);
      expect(parent.keepsStory).toBe(true);
      expect(parent.description).toBe('Two things stand between us and the launch: a room, and people to come.');
      // Inside a parent and filed on no Panel of their own.
      const filings = snapshot.filings.filter((filing) => held.some((row) => row.childId === filing.itemId));
      expect(filings).toEqual([]);
    });

    it('holds an Item Waiting for reply since the day before, due the days the wait gives counted from that day', async () => {
      const waiting = itemTitled(await snapshotOfTheFixture(), 'Ask Sam for the quote');

      expect(isWaiting(waiting)).toBe(true);
      expect(waiting.waitingSince!.slice(0, 10)).toBe('2026-10-06');
      expect(waiting.dueDate).toBe('2026-10-09');
      expect(waiting.completedAt).toBeNull();
      expect(Date.parse(waiting.waitingSince!)).toBeLessThan(Date.parse(`${CAPABILITIES_DAY}T00:00:00.000Z`));
      expect(Date.parse(waiting.waitingSince!)).toBeGreaterThan(Date.parse(waiting.createdAt));
    });

    it('holds a finished Item that is Done, finished on the day it was written or before it', async () => {
      const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/finished-items`);
      expect(res.status).toBe(200);
      const { items } = (await res.json()) as { items: WorkspaceSnapshot['items'] };
      const finished = items.find((item) => item.title === 'Archive last year')!;

      expect(finished.completedAt).not.toBeNull();
      // `finished: 2`, so the second day before the one it was written on.
      expect(finished.completedAt!.slice(0, 10)).toBe('2026-10-05');
      expect(Date.parse(finished.completedAt!)).toBeGreaterThan(Date.parse(finished.createdAt));
      expect(isWaiting(finished)).toBe(false);
      // Finished, so it is not in the read that leaves out what was finished days ago.
      expect((await snapshotOfTheFixture()).items.map((item) => item.title)).not.toContain('Archive last year');
    });

    it('holds a repeating Item, its series due next on the day the seed says', async () => {
      const snapshot = await snapshotOfTheFixture();
      const plants = itemTitled(snapshot, 'Water the plants');
      const series = snapshot.series.find((one) => one.id === plants.seriesId)!;

      expect(series).toMatchObject({
        frequency: 'weekly',
        nextOn: '2026-10-09',
        dueAfterDays: 1,
        title: 'Water the plants',
        workspaceId: WORKSPACE_ID,
        stoppedAt: null,
      });
      expect(snapshot.series).toHaveLength(1);
    });

    it('holds a description with two sections, both headings there', async () => {
      const brief = itemTitled(await snapshotOfTheFixture(), 'Write the brief');

      const headings = brief.description!.split('\n').filter((line) => line.startsWith('## '));
      expect(headings).toEqual(['## Goal', '## Open questions']);
      expect(brief.description!.startsWith('For the whole team.')).toBe(true);
    });

    it('holds an Item with an image attached, the attachment there and standing for the Item', async () => {
      const snapshot = await snapshotOfTheFixture();
      const parcel = itemTitled(snapshot, 'Collect the parcel');
      const attached = snapshot.attachments.filter((one) => one.itemId === parcel.id);

      expect(attached).toEqual([
        expect.objectContaining({
          filename: 'slip.png',
          contentType: 'image/png',
          size: GUEST_DEMO_IMAGES['parcel-slip'].file.byteLength,
        }),
      ]);
      expect(parcel.thumbnailAttachmentId).toBe(attached[0]!.id);
    });
  });
});

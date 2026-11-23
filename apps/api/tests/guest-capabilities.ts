import type { SeedWorkspace } from '../src/accounts/guest-seed-data.js';

/**
 * A demonstration that holds every capability the seed can describe ("Guest
 * demo: the seed can't hold whiteboards, stages, nesting, waits, finished or
 * repeating Items, sections or attachments", issue 1972), for the cases that
 * ask whether each one is written and read back. **Not the shipped
 * demonstration**, whose content a later change rewrites: asking about a
 * capability must not depend on what the demo happens to show today.
 */

/** The day the fixture's offsets count from. A Wednesday. */
export const CAPABILITIES_DAY = '2026-10-07';

export const WORKSPACE_NAME = 'Studio';
export const OTHER_WORKSPACE_NAME = 'Elsewhere';

export const CAPABILITIES: readonly SeedWorkspace[] = [
  {
    name: WORKSPACE_NAME,
    tint: '#3a72c8',
    inbox: [{ title: 'A loose thought' }],
    dashboards: [
      {
        name: 'Work',
        rows: [
          {
            panels: [
              {
                name: 'Tasks',
                items: [
                  {
                    title: 'Plan the launch',
                    story: 'Two things stand between us and the launch: a room, and people to come.',
                    inside: [{ title: 'Book the venue' }, { title: 'Send the invitations' }],
                  },
                  { title: 'Ask Sam for the quote', waiting: { days: 3 } },
                  { title: 'Archive last year', finished: 2 },
                  { title: 'Water the plants', repeats: { frequency: 'weekly', next: 2, dueAfter: 1 } },
                  {
                    title: 'Write the brief',
                    description: 'For the whole team.',
                    sections: [
                      { heading: 'Goal', body: 'Say what the launch is for.' },
                      { heading: 'Open questions', body: 'Who signs it off?' },
                    ],
                  },
                  { title: 'Collect the parcel', image: { file: 'parcel-slip', filename: 'slip.png' } },
                ],
              },
              {
                name: 'Build',
                stages: ['Building', 'In review'],
                items: [
                  { title: 'Wire the form', started: 3, stage: 'Building' },
                  { title: 'Check the copy' },
                ],
              },
            ],
          },
          {
            panels: [
              {
                name: 'Ideas',
                whiteboard: {
                  boxes: [
                    { label: 'Now', x: 40, y: 40, w: 320, h: 260 },
                    { label: 'Later', x: 420, y: 40, w: 320, h: 260 },
                  ],
                  cards: [
                    { item: 'Wire the form', box: 'Now', x: 20, y: 40 },
                    { item: 'Check the copy', box: 'Now', x: 20, y: 140 },
                    { item: 'Plan the launch', box: 'Later', x: 30, y: 60 },
                  ],
                  links: [{ from: 'Wire the form', to: 'Check the copy', kind: 'leads_to' }],
                },
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: OTHER_WORKSPACE_NAME,
    tint: '#c06a45',
    inbox: [],
    dashboards: [{ name: 'Work', rows: [{ panels: [{ name: 'Things', items: [{ title: 'Somebody else’s Item' }] }] }] }],
  },
];

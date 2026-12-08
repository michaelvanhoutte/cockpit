import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NameQuestion } from '../../../src/components/NameQuestion';
import { WHEN_TO_MAKE_ONE } from '../../../src/whatThingsAre';

/**
 * F1: *Show me* as a person meets it, a window with a still drawing of how Cockpit
 * is organised. The claims are which level it opens lit on, that a click lights
 * one level and says what it holds, and that closing returns to the `+` window as
 * it was. The drawing reads nothing, so there is nothing else to stub.
 */

type Level = 'workspace' | 'dashboard' | 'panel';

/** A naming window as the `+` controls hold it: the name is the caller's, so it survives the window stepping aside. */
function Naming({ level }: { level?: Level }) {
  const [name, setName] = useState('');
  return (
    <NameQuestion
      open
      question="What is the new thing called?"
      explains={level ? WHEN_TO_MAKE_ONE[level] : 'A title across the dashboard.'}
      {...(level ? { showMe: level } : {})}
      fieldLabel="Name of the new thing"
      placeholder="Something…"
      submitLabel="Add"
      name={name}
      onNameChange={setName}
      onSubmit={vi.fn()}
      onCancel={vi.fn()}
    />
  );
}

function inTheApp(level?: Level) {
  render(<Naming {...(level ? { level } : {})} />);
  return userEvent.setup();
}

const BUTTON = /Show me how Cockpit is organised/;
const drawing = () => screen.findByRole('dialog', { name: 'How Cockpit is organised' });
/** The parts of the drawing that are lit, by what they are called, as a person who cannot see the colours hears them. */
const lit = () =>
  screen
    .getAllByRole('button', { pressed: true })
    .map((part) => part.getAttribute('aria-label'))
    .sort();
const says = () => document.querySelector('[data-concept-says]')!.textContent;

describe('Onboarding', () => {
  describe('each + window that makes a Workspace, a Dashboard or a Panel offers Show me, opened lit on what it makes', () => {
    it.each([
      { situation: '+ Workspace', level: 'workspace' as const, lit: ['Workspace: Private', 'Workspace: Work'], says: 'Workspaces are' },
      {
        situation: '+ Dashboard',
        level: 'dashboard' as const,
        lit: ['Dashboard: Admin', 'Dashboard: Podcast', 'Dashboard: Volleyball club'],
        says: 'Dashboards are',
      },
      {
        situation: '+ Panel',
        level: 'panel' as const,
        lit: ['Panel: Guests', 'Panel: Locations', 'Panel: Topics'],
        says: 'Panels are',
      },
    ])('$situation opens the drawing with its level lit and says what it is', async (one) => {
      const user = inTheApp(one.level);

      expect(screen.getByRole('dialog')).toHaveAccessibleDescription(WHEN_TO_MAKE_ONE[one.level]);
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();

      expect(lit()).toEqual(one.lit);
      expect(says()).toMatch(new RegExp(`^${one.says}`));
    });

    it('offers none where a Section is made, or something is renamed', () => {
      inTheApp();

      expect(screen.getByRole('dialog')).toHaveAccessibleDescription('A title across the dashboard.');
      expect(screen.queryByRole('button', { name: /Show me/ })).not.toBeInTheDocument();
    });
  });

  describe('clicking a level lights only that level and puts its sentence below', () => {
    it('lights both Workspaces from either one, and dims the Dashboards and Panels', async () => {
      const user = inTheApp('panel');
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();

      await user.click(screen.getByRole('button', { name: 'Workspace: Work' }));

      expect(lit()).toEqual(['Workspace: Private', 'Workspace: Work']);
      expect(says()).toMatch(/^Workspaces are/);
    });

    it('lights only the Panels when a Panel inside the lit Podcast is clicked, not the Dashboard around it', async () => {
      const user = inTheApp('dashboard');
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();
      expect(lit()).toContain('Dashboard: Podcast');

      await user.click(screen.getByRole('button', { name: 'Panel: Guests' }));

      expect(lit()).toEqual(['Panel: Guests', 'Panel: Locations', 'Panel: Topics']);
      expect(says()).toMatch(/^Panels are/);
    });

    it.each([{ key: '{Enter}' }, { key: ' ' }])('lights the Dashboards from a focused Dashboard with $key', async ({ key }) => {
      const user = inTheApp('workspace');
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();

      screen.getByRole('button', { name: 'Dashboard: Admin' }).focus();
      await user.keyboard(key);

      expect(lit()).toEqual(['Dashboard: Admin', 'Dashboard: Podcast', 'Dashboard: Volleyball club']);
      expect(says()).toMatch(/^Dashboards are/);
    });

    it('keeps the sentence box a fixed height, whichever sentence it holds', async () => {
      const user = inTheApp('workspace');
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();
      const box = document.querySelector('[data-concept-says]')!;
      const height = box.className.match(/\bh-\d+\b/)?.[0];

      await user.click(screen.getByRole('button', { name: 'Panel: Guests' }));

      // jsdom lays nothing out, so the claim is the box's own fixed height (the walk in a browser measures it).
      expect(height).toBeDefined();
      expect(box.className).toContain(height);
    });

    it('puts the episode with Sarah in Guests and in Locations only', async () => {
      const user = inTheApp('panel');
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();

      for (const [name, has] of [['Guests', true], ['Topics', false], ['Locations', true]] as const) {
        const panel = within(screen.getByRole('button', { name: `Panel: ${name}` }));
        expect(panel.queryByText('Episode with Sarah') !== null).toBe(has);
      }
    });
  });

  describe('closing returns to the window as it was', () => {
    it('keeps what was typed, with the focus in it, after Back to naming', async () => {
      const user = inTheApp('dashboard');
      await user.type(screen.getByLabelText('Name of the new thing'), 'Allotment');

      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();
      expect(screen.queryByLabelText('Name of the new thing')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Back to naming' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'How Cockpit is organised' })).not.toBeInTheDocument());
      expect(screen.getByLabelText('Name of the new thing')).toHaveValue('Allotment');
      await waitFor(() => expect(screen.getByLabelText('Name of the new thing')).toHaveFocus());
    });

    it('closes only the drawing on Escape, leaving the + window open', async () => {
      const user = inTheApp('panel');
      await user.type(screen.getByLabelText('Name of the new thing'), 'Guests');
      await user.click(screen.getByRole('button', { name: BUTTON }));
      await drawing();

      await user.keyboard('{Escape}');

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'How Cockpit is organised' })).not.toBeInTheDocument());
      expect(screen.getByRole('dialog')).toBeVisible();
      expect(screen.getByLabelText('Name of the new thing')).toHaveValue('Guests');
    });
  });
});

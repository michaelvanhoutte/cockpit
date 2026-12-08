import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EmptyDashboard } from '../../../src/components/EmptyDashboard';

/**
 * F1: what a Dashboard with no Panel says and draws ("Getting started: a new account's empty Inbox and board say nothing
 * about what to do…", issue 2239). It lays the board out, so it is asked at both widths: a desk draws the organisation
 * under the text, a phone has the text and the button only. A Dashboard with Panels never draws it (PanelBoard.test.tsx).
 */

const held = vi.hoisted(() => ({ items: [] as unknown[] }));

vi.mock('../../../src/api/useSnapshot', () => ({
  useSnapshot: () => ({ data: { items: held.items, filings: [], panels: [], children: [] } }),
}));

const atWidth = (desk: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: desk, media: query, addEventListener: () => {}, removeEventListener: () => {} }));

const aNote = { id: 'i-1', workspaceId: 'ws', title: 'Buy milk', completedAt: null, deletedAt: null, workspaceDecided: true };

afterEach(() => {
  vi.unstubAllGlobals();
  held.items = [];
});

describe('Onboarding', () => {
  describe('a Dashboard with no Panel says the next step and draws the organisation at a desk', () => {
    it('says it has no Panels, offers + Add a Panel, and draws the drawing lit on Panels, where nothing is in the Inbox', () => {
      atWidth(true);
      render(<EmptyDashboard workspaceId="ws" />);

      expect(screen.getByText('This Dashboard has no Panels yet')).toBeVisible();
      expect(screen.getByText('Make one for each kind of thing you look after, like Home or a project.')).toBeVisible();
      expect(screen.getByRole('button', { name: '+ Add a Panel' })).toBeVisible();
      expect(screen.getByText(/Panels are how the work inside one Dashboard is sorted/)).toBeVisible();
    });

    it('asks for a Panel for the note, and says to drag it, while a note waits in the Inbox', () => {
      atWidth(true);
      held.items = [aNote];
      render(<EmptyDashboard workspaceId="ws" />);

      expect(screen.getByText('Make a Panel for your note')).toBeVisible();
      expect(screen.getByText(/Then drag the note from the Inbox onto it/)).toBeVisible();
    });

    it('presses the Dashboard bar’s own Add Panel, which opens the window where a Panel is made', async () => {
      atWidth(true);
      const pressed = vi.fn();
      render(
        <>
          <button type="button" data-add-panel="" onClick={pressed}>
            Add Panel
          </button>
          <EmptyDashboard workspaceId="ws" />
        </>,
      );

      await userEvent.click(screen.getByRole('button', { name: '+ Add a Panel' }));

      expect(pressed).toHaveBeenCalledTimes(1);
    });

    it('locks + Add a Panel, saying why, while a Dashboard filter is on, as the bar’s own button is locked', () => {
      atWidth(true);
      render(<EmptyDashboard workspaceId="ws" filtered />);

      const button = screen.getByRole('button', { name: '+ Add a Panel' });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', 'Clear the dashboard filter to add a panel');
    });

    it('has the text and the button only on a phone, with no drawing', () => {
      atWidth(false);
      render(<EmptyDashboard workspaceId="ws" />);

      expect(screen.getByText('This Dashboard has no Panels yet')).toBeVisible();
      expect(screen.getByRole('button', { name: '+ Add a Panel' })).toBeVisible();
      expect(screen.queryByText(/How Cockpit is organised/)).toBeNull();
      expect(screen.queryByText(/Panels are how the work inside one Dashboard is sorted/)).toBeNull();
    });
  });
});

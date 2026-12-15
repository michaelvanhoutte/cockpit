import { type Locator, type Page } from '@playwright/test';
import {
  capture,
  chooseTabAction,
  dashboardBar,
  dashboardTab,
  expect,
  holdRow,
  itemRow,
  openDashboard,
  openFirstWorkspace,
  openInbox,
  phoneBar,
  press,
  test,
  uniqueTitle,
  addPanelButton,
  showTheCards,
} from './support/app';

/**
 * F3, the walk that says the app allows for the screen it is on: the page runs
 * edge to edge under a phone's status bar, notch and home indicator
 * (`viewport-fit=cover`, apps/web/index.html), and nothing you can read or
 * press is left underneath any of them (functional definition, "The app fits
 * the screen it is on").
 *
 * **Only a browser can hold this.** It is a claim about where boxes land on a
 * screen, which jsdom has no layout engine to answer - the same reason
 * `expectNoSidewaysScroll` lives at this tier.
 *
 * **The walk declares the insets itself, and that is why they are named.**
 * Nothing makes a browser report a notch: the phone project is a Galaxy A55,
 * which has none, and Chromium cannot be told to emulate one, so `env()` is
 * zero under both projects however the app is written. The app therefore reads
 * four `--edge-*` properties (apps/web/src/styles.css) that default to `env()`
 * and that a test can set, so what is proved here is that every surface
 * meeting an edge really does consume what the screen says it takes. What no
 * test can prove is iOS reporting the right number in the first place; that is
 * what looking at a real handset is for.
 *
 * **A shape per screen, because a screen never reports all four at once**:
 * held upright a notch takes the top and the indicator the bottom, turned on
 * its side it takes one end and the indicator shrinks, and a cutout with no
 * indicator under it takes the top alone. Declaring all four together would
 * ask the app to survive a screen that does not exist - a 480px-wide phone
 * with 44px gone from each side, which no dialog sized for a phone can fit
 * inside.
 */

/** The header's colour in the light appearance the walk runs in (`--color-card`, styles.css). */
const CARD = '#ffffff';

/** A notched phone held upright, in the CSS pixels iOS reports for one. */
const UPRIGHT = { top: 47, right: 0, bottom: 34, left: 0 };

/** The same phone turned on its side, where the notch takes an end instead. */
const SIDEWAYS = { top: 0, right: 44, bottom: 21, left: 44 };

/**
 * A cutout above the page and nothing at all below it, which is most Android
 * phones.
 *
 * Here because the two shapes above are nearly symmetrical, and a box centred
 * in the window keeps half of whatever it gives up at each end: anything that
 * allows for the two insets *added together* clears their average, which is
 * right until they are more than 2rem apart. This is the shape that says so.
 */
const CUTOUT = { top: 48, right: 0, bottom: 0, left: 0 };

type Edges = typeof UPRIGHT;

/** Tells the page what the screen takes, the way a notched device would. */
async function screenWithEdges(page: Page, edges: Edges): Promise<void> {
  await page.evaluate((taken) => {
    for (const [side, px] of Object.entries(taken)) {
      document.documentElement.style.setProperty(`--edge-${side}`, `${px}px`);
    }
  }, edges);
}

/**
 * Where the workspace tabs are, which is the first thing a status bar covers; on a phone, which has no tabs, the header
 * whose title names the screen ("Phone shell: the bottom bar, the Dashboards sheet and Find", issue 2328).
 */
function workspaceTabs(page: Page, isMobile: boolean): Locator {
  return isMobile ? page.locator('header[data-shell-header] .truncate').first() : page.getByRole('navigation', { name: 'Workspaces' });
}

/**
 * Fails if any part of something is behind the screen's own furniture.
 *
 * Measured as a rectangle rather than read off the CSS: what is under test is
 * whether a person can see and press the thing, and a padding that is declared
 * but overridden by the box around it passes a check of the stylesheet and
 * fails this one.
 */
async function expectClearOfTheEdges(
  page: Page,
  what: Locator,
  name: string,
  edges: Edges,
): Promise<void> {
  const screen = page.viewportSize();
  if (!screen) throw new Error('this test needs a viewport to measure against');
  const box = await what.boundingBox();
  expect(box, `${name} is not on screen at all`).not.toBeNull();
  const { x, y, width, height } = box!;
  expect(y, `${name} starts ${Math.round(y)}px down, under the status bar`).toBeGreaterThanOrEqual(
    edges.top,
  );
  expect(x, `${name} starts ${Math.round(x)}px in, under the notch`).toBeGreaterThanOrEqual(
    edges.left,
  );
  expect(
    x + width,
    `${name} ends at ${Math.round(x + width)}px of ${screen.width}px, under the notch`,
  ).toBeLessThanOrEqual(screen.width - edges.right);
  expect(
    y + height,
    `${name} ends at ${Math.round(y + height)}px of ${screen.height}px, under the home indicator`,
  ).toBeLessThanOrEqual(screen.height - edges.bottom);
}

/**
 * Scrolls whatever box holds a row all the way to its end - which is the only
 * place the room kept below a list can be seen, since scrolling a row merely
 * into view stops with it against the bottom of the box.
 *
 * Throws rather than returning quietly when nothing scrolls: a list short
 * enough to fit has no end to be under the home indicator, and an assertion
 * about one would pass while proving nothing.
 */
async function scrollToTheEndOfTheListHolding(page: Page, title: string): Promise<void> {
  await page.evaluate((text) => {
    const row = [...document.querySelectorAll('li')].find((li) => li.textContent?.includes(text));
    if (!row) throw new Error(`there is no row for "${text}" to scroll to`);
    for (let box = row.parentElement; box; box = box.parentElement) {
      const scrolls = /auto|scroll/.test(getComputedStyle(box).overflowY);
      if (scrolls && box.scrollHeight > box.clientHeight) {
        box.scrollTop = box.scrollHeight;
        return;
      }
    }
    throw new Error(`nothing holding "${text}" scrolls, so there is no end of a list to look at`);
  }, title);
}

test.describe('Screen edges', () => {
  test.describe("nothing sits under the phone's status bar, home indicator or notch", () => {
    test('keeps the workspace tabs, the way back and the questions clear of them', async ({
      page,
      isMobile,
    }) => {
      await openInbox(page, isMobile);
      await screenWithEdges(page, UPRIGHT);

      // The tabs, which are what the header is for and the first thing a
      // status bar covers.
      await expectClearOfTheEdges(page, workspaceTabs(page, isMobile), 'the workspace tabs', UPRIGHT);
      // The phone's bar, at the foot where the home indicator is.
      if (isMobile) await expectClearOfTheEdges(page, phoneBar(page).getByRole('link').first(), 'the phone bar’s Capture button', UPRIGHT);

      // The way back, laid over the window at the bottom of the screen, which
      // is exactly where a home indicator is. Pressed rather than left
      // standing, so this walk puts back what it dismissed.
      const thought = uniqueTitle('Under the home indicator');
      await capture(page, thought, isMobile);
      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Dismiss' }), isMobile);
      const offer = page.getByRole('status');
      await expect(offer).toContainText(thought);
      const undo = offer.getByRole('button', { name: 'Undo' });
      await expectClearOfTheEdges(page, undo, 'the Undo offered after a dismissal', UPRIGHT);
      await press(undo, isMobile);
      await expect(itemRow(page, thought)).toBeVisible();

      // The two questions that can reach an end of the screen: both sit near
      // the top of a phone rather than centred on it, because the keyboard
      // takes the bottom half. Neither is answered - opening one is what puts
      // it on the screen, and this walk is about where it lands.
      await openDashboard(page, 'Dashboard 1', isMobile);
      await showTheCards(page, isMobile); // a walk about the new Panel's name, from the card that adds it
      await press(addPanelButton(page, isMobile), isMobile);
      const naming = page.getByRole('dialog', { name: 'What is the new panel called?' });
      await expect(naming).toBeVisible();
      // A phone's form is the whole screen, padded for the status bar inside it: what it draws, its bar's buttons, is what is held clear.
      for (const answer of isMobile ? ['Cancel', 'Add'] : [])
        await expectClearOfTheEdges(page, naming.getByRole('button', { name: answer, exact: true }), `${answer} of the question naming a new panel`, UPRIGHT);
      if (!isMobile) await expectClearOfTheEdges(page, naming, 'the question naming a new panel', UPRIGHT);
      await press(naming.getByRole('button', { name: 'Cancel' }), isMobile);

      // The form a dashboard is changed on, which is opened from its own tab
      // ("Change a workspace or a dashboard on the tab it is", issue 267) and
      // is the dialog that used to be the list of dashboards.
      await chooseTabAction(page, dashboardTab(page, 'Dashboard 1'), 'Edit…', isMobile);
      const form = page.getByRole('dialog', { name: 'Edit Dashboard 1' });
      await expect(form).toBeVisible();
      await expectClearOfTheEdges(page, isMobile ? form.getByRole('button', { name: 'Cancel' }) : form, 'the form a dashboard is changed on', UPRIGHT);
      await press(form.getByRole('button', { name: 'Cancel' }), isMobile);

      // Turned on its side, where the notch takes an end of the screen instead
      // of the top of it. The tabs and the Inbox are what run to the edges.
      await screenWithEdges(page, SIDEWAYS);
      await expectClearOfTheEdges(page, workspaceTabs(page, isMobile), 'the workspace tabs', SIDEWAYS);
      // Two shapes, one Inbox: a column beside the dashboard where there is
      // room for one, a tab in the bar where there is not. Either way what
      // sits against the left edge under the tabs is the Inbox.
      //
      // Its heading rather than the Inbox around it, because a list long
      // enough to scroll is taller than the screen on purpose - measuring the
      // panel would ask a scroller to fit, which is a different and wrong
      // claim.
      if (isMobile) await press(phoneBar(page).getByRole('link', { name: /Inbox/ }), isMobile);
      const heading = page.getByRole('heading', { name: 'Inbox' }).first();
      await heading.scrollIntoViewIfNeeded();
      await expectClearOfTheEdges(page, heading, 'the Inbox heading', SIDEWAYS);
    });

    test('puts the end of a list clear of the home indicator', async ({ page, isMobile }) => {
      await openInbox(page, isMobile);
      const last = uniqueTitle('The end of the list');
      const titles = [...Array.from({ length: 5 }, () => uniqueTitle('Down the bottom')), last];
      for (const title of titles) await capture(page, title, isMobile);

      // Short, so the list this walk made is long enough to have an end. The
      // width is left alone: it is what decides whether the Inbox is a column
      // beside the dashboards or a screen of its own, and both are meant to be
      // walked - which project is running is what says which.
      const screen = page.viewportSize()!;
      await page.setViewportSize({ width: screen.width, height: 400 });
      await screenWithEdges(page, UPRIGHT);

      await scrollToTheEndOfTheListHolding(page, last);
      await expectClearOfTheEdges(page, itemRow(page, last), 'the last row of the Inbox', UPRIGHT);
    });

    test('keeps a form that fills the screen inside it', async ({ page, isMobile }) => {
      await openInbox(page, isMobile);
      const thought = uniqueTitle('Open on a short screen');
      await capture(page, thought, isMobile);

      // Short enough that the form's own ceiling is what decides its height
      // rather than the room it needs: a dialog centred on a screen it fills
      // hangs off both ends, which is a different way of being behind the
      // status bar from the two questions pinned near the top.
      const screen = page.viewportSize()!;
      await page.setViewportSize({ width: screen.width, height: 400 });
      await screenWithEdges(page, UPRIGHT);

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      const form = page.getByRole('dialog');
      await expect(form).toBeVisible();
      await expectClearOfTheEdges(page, form, "the form for an item's title", UPRIGHT);

      // And again on a screen that gives up all of it at one end, which is what
      // separates allowing for the larger inset from allowing for the average
      // of the two.
      await screenWithEdges(page, CUTOUT);
      await expectClearOfTheEdges(page, form, "the form for an item's title", CUTOUT);
    });

    test('keeps the bar for what is picked out of a list clear of them', async ({
      page,
      isMobile,
    }) => {
      // The phone, because that is where a bar stuck to the foot of a list is
      // also at the foot of the screen: the way in on a desktop is a hover, and
      // the walk for that lives with the selection itself.
      test.skip(!isMobile, 'a selection starts with a hold on a phone and a hover on a desktop');

      await openInbox(page, isMobile);
      const picked = uniqueTitle('Aaa picked out');
      await capture(page, picked, isMobile);
      for (let more = 0; more < 8; more += 1) await capture(page, uniqueTitle('Below it'), isMobile);

      const screen = page.viewportSize()!;
      await page.setViewportSize({ width: screen.width, height: 400 });
      await screenWithEdges(page, UPRIGHT);

      // The first row, so the list stays at its top with plenty still below:
      // the bar is stuck to the foot of the list rather than merely sitting
      // after the last row, which is the only state it can be behind anything
      // in.
      await holdRow(page, picked);
      const bar = page.getByRole('button', { name: 'Move to…' });
      await expect(bar).toBeVisible();
      await expectClearOfTheEdges(page, bar, 'Move to… on the bar for what is picked', UPRIGHT);
    });
  });

  test.describe('the top bar still runs to the edge of the screen', () => {
    test("paints the strip the status bar sits over in the header's own colour", async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      await screenWithEdges(page, UPRIGHT);

      // Read as a colour at a pixel rather than off a named element: what is
      // asserted is what a person sees at the top of the screen, and which box
      // happens to paint it is exactly the implementation detail this must not
      // be written against. Transparent boxes are looked through, the way the
      // screen does.
      //
      // **Compared against the card colour, not against the header's**:
      // reading the expected value off `<header>` compares the top of the
      // screen to whatever is at the top of the screen, true of any painting at
      // all. The header is a white card in every workspace, so the expected
      // colour is the one the design names.
      const painted = await page.evaluate(
        (card) => {
          const colourAt = (x: number, y: number) => {
            for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
              const painting = getComputedStyle(el).backgroundColor;
              if (painting && painting !== 'rgba(0, 0, 0, 0)' && painting !== 'transparent') {
                return painting;
              }
            }
            return 'nothing at all';
          };
          // Through the browser, so the hex is compared as the `rgb()` a
          // computed style is always reported in.
          const swatch = document.createElement('div');
          swatch.style.backgroundColor = card;
          document.body.append(swatch);
          const itsColour = getComputedStyle(swatch).backgroundColor;
          swatch.remove();
          return { atTheTop: colourAt(Math.floor(window.innerWidth / 2), 4), itsColour };
        },
        CARD,
      );
      expect(painted.atTheTop, "the top of the screen is not the header's colour").toBe(
        painted.itsColour,
      );
    });
  });

  test.describe('a screen with nothing taken out of it is drawn exactly as it was', () => {
    test('moves the tabs down by what the screen declares, and by nothing when it declares none', async ({
      page,
      isMobile,
    }) => {
      await openFirstWorkspace(page, isMobile);
      // Before anything is declared, which is every desktop and every phone
      // Chromium can be told to be: `env()` is zero, so this is the layout the
      // app has always had.
      const before = await workspaceTabs(page, isMobile).boundingBox();
      await screenWithEdges(page, UPRIGHT);
      const after = await workspaceTabs(page, isMobile).boundingBox();

      expect(before, 'there are no workspace tabs to measure').not.toBeNull();
      // Exactly the inset: less leaves something under the status bar, more
      // pads a screen that has nothing to allow for.
      expect(after!.y - before!.y).toBe(UPRIGHT.top);
    });
  });
});

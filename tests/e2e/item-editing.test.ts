import type { Locator, Page } from '@playwright/test';
import { ACCOUNT_WIDE, MAX_ATTACHMENT_SIZE, thumbnailAddress } from '@cockpit/shared';
import { arrange, giveAnEmptyDashboard, giveAWorkspace, giveToAPanel, giveToTheInbox } from './support/arrange';
import {
  openAddDashboard,
  ADA,
  STARTING_WORKSPACE,
  askFormToWait,
  captureBox,
  closeCapture,
  openCapture,
  dashboardBar,
  dashboardTab,
  expect,
  inbox,
  itemRow,
  itemsOn,
  openDashboard,
  openFirstWorkspace,
  openPanelSettings,
  panelInPicker,
  press,
  saveTheItem,
  setFormDueDate,
  setFormStatus,
  signIn,
  startEditingTheItem,
  switchTo,
  test,
  uniqueTitle,
} from './support/app';

/**
 * The Inbox on screen holding items of this walk's own. They are given through
 * the API and the page opened after, so it reads them: these walks are about
 * editing an item, not about capturing one (`./support/arrange`).
 */
async function openInboxHolding(page: Page, isMobile: boolean, titles: string[]): Promise<void> {
  await openFirstWorkspace(page, isMobile);
  await giveToTheInbox(page, titles);
  await page.reload();
  // The Inbox is a screen of its own on a phone, and a column beside the dashboards at a desk.
  if (isMobile) await press(dashboardBar(page).getByRole('link', { name: 'Inbox' }), isMobile);
  await expect(inbox(page)).toBeVisible();
}

/**
 * Opens one row's form the way both devices can: from the row's own menu.
 * A phone's page opens to be read, so it is taken on to editing with Edit;
 * a desk's form is always editing.
 */
async function openItem(page: Page, row: string, isMobile: boolean): Promise<void> {
  await press(itemRow(page, row).getByRole('button', { name: 'Item actions' }), isMobile);
  await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
  await startEditingTheItem(page, isMobile);
}

/** Cancel, which on a phone's editing page only goes back to reading: a second ← closes it. */
async function cancelItem(page: Page, isMobile: boolean): Promise<void> {
  await press(page.getByRole('dialog').getByRole('button', { name: 'Cancel' }), isMobile);
  if (!isMobile) return;
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Edit' })).toBeVisible();
  await press(page.getByRole('dialog').getByRole('button', { name: 'Cancel' }), isMobile);
}

const form = (page: Page) => page.getByRole('dialog');
/** The form's own boxes. Scoped, because the row's mark is also labelled with
 *  the word "description" and a page-wide lookup matches both. */
const titleBox = (page: Page) => form(page).getByRole('textbox', { name: 'Title' });
const descriptionBox = (page: Page) => form(page).getByRole('textbox', { name: 'Description' });
const nextActionBox = (page: Page) => form(page).getByRole('textbox', { name: 'Next action' });
const priorityGroup = (page: Page) => form(page).getByRole('group', { name: 'Priority' });
const priorityFlag = (page: Page, level: string) =>
  form(page).getByRole('button', { name: `${level} priority` });
const dueDateBox = (page: Page) => form(page).getByLabel('Due date', { exact: true });
/** On a phone's page the short fields are one row of chips: Status, Category, Colour, Priority, Due, + Attach. */
const chips = (page: Page) => form(page).getByRole('group', { name: 'Fields' }).getByRole('button');

/** A level toggled, as the device draws it: the flag at a desk, the Priority chip and its picker on a phone. */
async function togglePriority(page: Page, level: string, isMobile: boolean): Promise<void> {
  if (!isMobile) {
    await priorityFlag(page, level).click();
    return;
  }
  await press(chips(page).nth(3), isMobile);
  await press(page.getByRole('menuitemradio', { name: level, exact: true }), isMobile);
}

/** Priority set to none, as the device draws it: the lit flag pressed again at a desk, *No priority* in the chip's picker on a phone. */
async function clearPriority(page: Page, level: string, isMobile: boolean): Promise<void> {
  if (!isMobile) return togglePriority(page, level, isMobile);
  await press(chips(page).nth(3), isMobile);
  await press(page.getByRole('menuitemradio', { name: 'No priority', exact: true }), isMobile);
}

async function expectPriority(page: Page, level: string, isMobile: boolean): Promise<void> {
  if (isMobile) await expect(chips(page).nth(3)).toHaveAccessibleName(`${level} priority`);
  else await expect(priorityFlag(page, level)).toHaveAttribute('aria-pressed', 'true');
}

/**
 * The description's editor is fetched behind the form (architecture,
 * "Performance budgets"), so for the first moment the box is the read-only
 * stand-in that says formatting is on its way. Filling that fills nothing.
 *
 * **The toolbar alone is not the editor.** It is drawn as soon as the chunk
 * arrives and its buttons are disabled until the document has been built from
 * the description - so a walk gated on the toolbar being visible is gated on
 * the chrome around an editor that may still be empty. The buttons coming alive
 * is the editor saying its document is there, which is what the walks after
 * this line act on.
 */
async function theEditorIsThere(page: Page): Promise<void> {
  const toolbar = form(page).getByRole('toolbar', { name: 'Formatting' });
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('button', { name: 'bold' })).toBeEnabled();
}

/**
 * The caret, put in the description by hand.
 *
 * `focus()` alone leaves a ProseMirror editor focused with no selection in it,
 * and every command works on the selection - so a walk that skips this presses
 * bold on nothing and gets its text back unchanged.
 */
async function putTheCaretInTheDescription(page: Page, isMobile: boolean): Promise<void> {
  await press(descriptionBox(page), isMobile);
  await descriptionBox(page).press('ControlOrMeta+a');
}

/**
 * Between the formatted view and the Markdown behind it, and back.
 *
 * The one control is labelled with the view it goes to, so its absence means
 * that view is already up - and asking for the view you are on is a no-op
 * rather than a wait for a button that will never appear.
 */
const other = { Source: 'Formatted', Formatted: 'Source' } as const;

async function show(page: Page, which: 'Source' | 'Formatted', isMobile: boolean): Promise<void> {
  const toggle = form(page).getByRole('button', { name: which });
  if ((await toggle.count()) > 0) await press(toggle, isMobile);
  // Named for the view it goes to, so the control now offering the other one is
  // the proof the switch happened rather than the press having been skipped.
  if (which === 'Formatted') await theEditorIsThere(page);
  await expect(form(page).getByRole('button', { name: other[which] })).toBeVisible();
}

/** An item of this walk's own, opened with its form on the description. */
async function anItemToWriteOn(page: Page, label: string, isMobile: boolean): Promise<string> {
  const thought = uniqueTitle(label);
  await openInboxHolding(page, isMobile, [thought]);
  await openItem(page, thought, isMobile);
  await theEditorIsThere(page);
  return thought;
}

/**
 * F3, because this is the capability: a person opens an item, writes something
 * about it, and finds it again. What a saved text survives is proved against a
 * real database in apps/api/tests/integration/http/item-changes.test.ts, what
 * the form sends in apps/web/tests/unit/components/ItemForm.test.tsx, and what
 * a row's label is in packages/shared/tests/unit/domain/item.test.ts. None of
 * those can say the form opens, takes what is typed, and closes.
 *
 * Both projects, because the two ways in differ by device: a double-click is a
 * mouse gesture and a phone has only the menu, so the menu is what
 * both have in common and what the walk uses.
 *
 * **Every walk arranges the items it edits through the API** and drives only
 * the editing through the UI (`./support/arrange`); the page is opened after,
 * so it reads them. Capturing is Capture's own walks'.
 */
test.describe('Item editing', () => {
  test.describe('writing something about an item, and finding it again', () => {
    test('keeps the title and the description, and marks the row', async ({ page, isMobile }) => {
      const thought = uniqueTitle('Ask Novy about part 11');
      await openInboxHolding(page, isMobile, [thought]);

      await openItem(page, thought, isMobile);

      // The title box holds what the row was showing, which is the whole of
      // what capture wrote it from: one title, in the one place it is edited.
      await expect(titleBox(page)).toHaveValue(thought);
      // And what was captured is on the Details tab as a record, which can
      // never be edited. Scoped to that tab's own panel, because the
      // description's editor writes paragraphs of its own the moment it
      // arrives, which is a race against this line.
      //
      // **The fields go, really.** The Item panel stays mounted while Details
      // shows, so the editor and whatever is half-typed survive the switch
      // (`ItemForm.tsx`) - which makes it hidden by a class rather than
      // unrendered, and that is a claim no jsdom can make: the unit runner
      // loads no stylesheet, so `ItemForm.test.tsx` can only ask what each tab
      // holds, never whether the other one is out of sight (found by the
      // review on this pull request, which is why this is here rather than in
      // a walk of its own).
      // The description stands for the panel: the files line is not drawn while nothing is attached.
      const files = descriptionBox(page);
      await expect(files).toBeVisible();
      await press(form(page).getByRole('tab', { name: 'Details' }), isMobile);
      await expect(form(page).getByRole('tabpanel').getByText(thought)).toBeVisible();
      await expect(files).toBeHidden();
      await press(form(page).getByRole('tab', { name: 'Item' }), isMobile);
      await expect(files).toBeVisible();

      const named = uniqueTitle('Part 11');
      await titleBox(page).fill(named);
      await theEditorIsThere(page);
      await descriptionBox(page).fill('Tolerances, and the sign-off date');
      await saveTheItem(page, isMobile);

      // The row now reads by its title rather than by what was captured; the
      // description is read in the form, so the row draws no mark for it.
      await expect(itemRow(page, named)).toBeVisible();

      // And it is still there on the way back in, which is the half a form that
      // only looked right would not have.
      await openItem(page, named, isMobile);
      await expect(titleBox(page)).toHaveValue(named);
      await theEditorIsThere(page);
      await expect(descriptionBox(page)).toHaveText('Tolerances, and the sign-off date');

      // On a phone the form is a page of its own, and only a browser can say
      // that it fills the screen, keeps its toolbar on one row, and leaves the
      // header on screen when the keyboard takes the height.
      if (isMobile) {
        const screen = page.viewportSize()!;
        const pageBox = (await form(page).boundingBox())!;
        expect(pageBox.width).toBe(screen.width);
        expect(pageBox.height).toBe(screen.height);

        // The description is the tallest field: it takes the height that is left.
        const heightOf = async (locator: Locator) => (await locator.boundingBox())!.height;
        const description = await heightOf(descriptionBox(page).locator('xpath=ancestor::*[contains(@class,"rounded-md")][1]'));
        for (const field of [titleBox(page), chips(page).first()]) {
          expect(description).toBeGreaterThan(await heightOf(field));
        }

        // The keyboard takes the height, and a narrow handset the width: the
        // screen shortened to 400px with the caret in the description leaves
        // Save and the description on it, and the toolbar - one row, with
        // Source at its end - is scrolled sideways rather than wrapped.
        await page.setViewportSize({ width: 320, height: 400 });
        await putTheCaretInTheDescription(page, isMobile);
        await expect(form(page).getByRole('button', { name: 'Save' })).toBeInViewport();
        await expect(descriptionBox(page)).toBeInViewport();
        const toolbar = form(page).getByRole('toolbar', { name: 'Formatting' });
        const tops = await toolbar.getByRole('button').evaluateAll((buttons) =>
          buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
        );
        expect(tops.length).toBeGreaterThan(5);
        expect(new Set(tops).size).toBe(1);
        expect(await toolbar.evaluate((row) => row.scrollWidth > row.clientWidth)).toBe(true);
        await toolbar.getByRole('button', { name: 'Source' }).scrollIntoViewIfNeeded();
        await page.setViewportSize(screen);

        // The browser's back closes the page, and the row is under it.
        await page.goBack();
        await expect(titleBox(page)).toHaveCount(0);
        await expect(itemRow(page, named)).toBeVisible();
      }
    });

    test('throws away what was typed when the form is cancelled', async ({ page, isMobile }) => {
      const thought = uniqueTitle('Left as it was');
      await openInboxHolding(page, isMobile, [thought]);

      await openItem(page, thought, isMobile);
      await theEditorIsThere(page);
      await descriptionBox(page).fill('Typed and then abandoned');
      await cancelItem(page, isMobile);

      // No question asked on the way out, and nothing kept: Cancel means cancel.
      await expect(descriptionBox(page)).toHaveCount(0);
    });

    // The capability's one walk (issue 1790): what the form's field sends is
    // ItemForm.test.tsx's, and where the line sits on the row is ItemRow.test.tsx's.
    test('a Next action set in the form is drawn on its own line under the title', async ({ page, isMobile }) => {
      const thought = uniqueTitle('Dinner with Steven');
      await openInboxHolding(page, isMobile, [thought]);

      await openItem(page, thought, isMobile);
      await nextActionBox(page).fill('Confirm 4 Feb to Steven');
      await saveTheItem(page, isMobile);

      const row = itemRow(page, thought);
      await expect(row.getByText('Next:')).toBeVisible();
      await expect(row).toContainText('Next: Confirm 4 Feb to Steven');
      // Under the title, not beside it.
      const title = (await row.getByText(thought, { exact: true }).boundingBox())!;
      const next = (await row.getByText('Next:').boundingBox())!;
      expect(next.y).toBeGreaterThan(title.y + title.height - 1);
    });

    test('is opened and closed by the address, so the back button closes it', async ({
      page,
      isMobile,
    }) => {
      const thought = uniqueTitle('Linkable');
      await openInboxHolding(page, isMobile, [thought]);

      await openItem(page, thought, isMobile);
      await expect(page).toHaveURL(/[?&]item=/);
      const openAt = page.url();

      await page.goBack();
      await expect(titleBox(page)).toHaveCount(0);

      // And closing collapses the entry opening made rather than stacking one
      // on it: Back after Cancel leaves the page rather than putting the form
      // straight back up.
      await openItem(page, thought, isMobile);
      await cancelItem(page, isMobile);
      await expect(titleBox(page)).toHaveCount(0);
      await page.goBack();
      await expect(titleBox(page)).toHaveCount(0);

      // The address on its own opens it, which is what makes it a link rather
      // than a state only this tab knows about.
      await page.goto(openAt);
      // A phone's page opens to be read, so it is Edit that says the form is up.
      if (isMobile) await expect(form(page).getByRole('button', { name: 'Edit' })).toBeVisible();
      else await expect(titleBox(page)).toBeVisible();
    });
  });

  /**
   * F3, because this is the capability: a person sets or clears an item's
   * priority and due date and finds the row marked accordingly. What the form
   * sends is proved without a browser in
   * apps/web/tests/unit/components/ItemForm.test.tsx - the one-click shortcuts
   * beside the date field included, what each of them computes being
   * apps/web/tests/unit/dueDateShortcuts.test.ts's own claim; what pill a date
   * wears is apps/web/tests/unit/dueDate.test.ts and
   * apps/web/tests/unit/components/ItemRow.test.tsx; and that a save waits for
   * the re-read before the row can be trusted is
   * apps/web/tests/unit/api/queries.test.tsx. None of those can say the row's
   * own marks actually change on screen ("Show and edit an item's priority",
   * issue 433; "Show and set an item's due date", issue 462), nor that the
   * flag column leaves every title on one left edge.
   */
  test.describe('a priority and a due date mark the row, and clearing them takes the marks off', () => {
    test('shows what was chosen, keeps every title on one left edge, and leaves nothing behind once cleared', async ({
      page,
      isMobile,
    }) => {
      const plain = uniqueTitle('No level here');
      const marked = uniqueTitle('Renew the passport');
      await openInboxHolding(page, isMobile, [plain, marked]);

      await openItem(page, marked, isMobile);
      await togglePriority(page, 'High', isMobile);
      await saveTheItem(page, isMobile);

      await expect(itemRow(page, marked).getByLabel('High priority')).toBeVisible();

      // Layout, which JSDOM cannot measure: the flag column is always there, so
      // a title is where the others are with or without a level. Asked while
      // neither row has a due date, because a pill is drawn on the title line
      // at a desk and how near a date is depends on the day the suite runs.
      const left = async (title: string) =>
        Math.round((await itemRow(page, title).getByText(title).boundingBox())!.x);
      expect(await left(marked)).toBe(await left(plain));

      // The level is still there on the way back in, held rather than only
      // having been drawn once, and the date goes on the same item.
      await openItem(page, marked, isMobile);
      await expectPriority(page, 'High', isMobile);
      // Years off, so the row says "Due <date>" on both projects whatever day the
      // suite runs: a date within a week is a pill instead, and on a phone it
      // takes the date's place.
      await setFormDueDate(page, '2099-09-30', isMobile);
      await saveTheItem(page, isMobile);

      await expect(itemRow(page, marked).getByTitle('Due Sep 30, 2099')).toBeVisible();

      await openItem(page, marked, isMobile);
      if (isMobile) await expect(chips(page).nth(4)).toHaveText('Due Sep 30, 2099');
      else await expect(dueDateBox(page)).toHaveValue('2099-09-30');
      await clearPriority(page, 'High', isMobile);
      if (isMobile) {
        await press(chips(page).nth(4), isMobile);
        await press(page.getByRole('button', { name: 'Clear' }), isMobile);
      } else {
        await form(page).getByRole('button', { name: 'Clear the due date' }).click();
      }
      await saveTheItem(page, isMobile);

      // The dialog gone first, the same as the cancel walk above asserts -
      // otherwise the list sits behind Radix's aria-hidden while the dialog
      // is still up mid-save, and the row would read as unmarked from that
      // alone, whether or not the clear actually landed.
      await expect(form(page)).toHaveCount(0);
      await expect(itemRow(page, marked).getByLabel('High priority')).toHaveCount(0);
      await expect(itemRow(page, marked).getByTitle('Due Sep 30, 2099')).toHaveCount(0);

      // Its details from the same form: they no longer say where it is shown
      // (its Panels are the *On panels* field, issue 1106), and finishing it
      // takes it off the list.
      await openItem(page, marked, isMobile);
      await press(form(page).getByRole('tab', { name: 'Details' }), isMobile);
      await expect(form(page).getByText('Last changed')).toBeVisible();
      await expect(form(page).getByText('Shown on')).toHaveCount(0);
      await press(form(page).getByRole('tab', { name: 'Item' }), isMobile);
      await setFormStatus(page, 'done', isMobile);
      await saveTheItem(page, isMobile);
      await expect(form(page)).toHaveCount(0);
      await expect(itemRow(page, marked)).toHaveCount(0);
    });
  });

  /**
   * F3, because a colour has to survive every layer ("Item colour: an Item can't
   * carry a mark of your own", issue 2152): chosen from the row's menu, written by
   * the command, kept in the account's store and drawn again by a read after a
   * reload. What the menu sends is apps/web/tests/unit/components/ItemRow.test.tsx
   * and what the store keeps apps/api/tests/integration/http/item-colours.test.ts.
   */
  test.describe('a colour chosen from the row’s menu is drawn as a stripe, and is still there after a reload', () => {
    test('Colour ▸ Green draws a green stripe on the row, which a reload draws again', async ({ page, isMobile }) => {
      const thought = uniqueTitle('Skyscrapers partnership');
      await openInboxHolding(page, isMobile, [thought]);
      await expect(itemRow(page, thought).locator('[data-item-colour]')).toHaveCount(0);

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: /^Colour/ }), isMobile);
      const green = page.getByRole('menuitemradio', { name: 'Green' });
      await expect(green).toBeVisible();
      if (!isMobile) {
        const box = (await green.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
      }
      const kept = page.waitForResponse((response) => response.url().includes('/v1/commands/set_item_colour') && response.ok());
      await press(green, isMobile);
      await kept;

      await expect(itemRow(page, thought).locator('[data-item-colour="green"]')).toHaveCount(1);
      await page.reload();
      if (isMobile) await press(dashboardBar(page).getByRole('link', { name: 'Inbox' }), isMobile);
      await expect(itemRow(page, thought).locator('[data-item-colour="green"]')).toHaveCount(1);
    });
  });

  /**
   * F3, because this is the capability ("Set an Item Waiting for reply, and wait
   * again after chasing", issue 1463; "Board view: setting an Item waiting takes
   * it out of In progress", issue 1893): a person opens an Item, chooses *Wait
   * for reply…* from its fields line, says how long, saves, and finds the wait on its
   * row beside the status it has - which an In progress Item keeps - and ends it
   * with *Stop waiting* from the *Waiting since* pill, which a phone's
   * read-only page carries too ("Waiting for reply: the wait is set and ended from the Status menu though it is not a status", issue 1953),
   * due tomorrow ("Waiting for reply: ending a wait… leaves the wrong due date", issue 1952). What the form sends on Save is
   * apps/web/tests/unit/components/ItemForm.test.tsx and what the server keeps
   * apps/api/tests/integration/http/waiting-for-reply.test.ts; neither can say
   * the question opens over a real form on either device.
   */
  test.describe('waiting for a reply is asked from the form’s fields line, saved with the form, and stopped from the Waiting since pill', () => {
    test('Wait for reply…, 7 days, then Save: the In progress row waits and is due in 7 days, until Stop waiting makes it due tomorrow', async ({ page, isMobile }) => {
      const thought = uniqueTitle('Reply from Jan about the audit trail');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);

      await setFormStatus(page, 'in_progress', isMobile);
      await askFormToWait(page, isMobile);
      await press(page.getByRole('button', { name: '7 days' }), isMobile);
      await saveTheItem(page, isMobile);

      await expect(form(page)).toHaveCount(0);
      const row = itemRow(page, thought);
      await expect(row.getByText(/^Waiting since/)).toBeVisible();
      await expect(row.getByText('In progress', { exact: true })).toBeVisible();
      await expect(row.getByText('In 7 days', { exact: true })).toBeVisible();

      await press(row.getByRole('button', { name: /^Waiting since/ }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Stop waiting' }), isMobile);

      await expect(row.getByText(/^Waiting since/)).toHaveCount(0);
      await expect(row.getByText('In progress', { exact: true })).toBeVisible();
      // Due the days to answer a reply, 1 until chosen (issue 1952).
      await expect(row.getByText('Tomorrow', { exact: true })).toBeVisible();
    });

    test('a phone ends the wait from the Waiting since pill on the Item’s page, without tapping Edit', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a desk’s form is always editing; this is the phone’s read-only page');
      const thought = uniqueTitle('Reply from Jan about the audit trail');
      await openFirstWorkspace(page, isMobile);
      const [itemId] = await giveToTheInbox(page, [thought]);
      await arrange(page, 'wait_for_reply', { itemId, days: 3, timeZone: 'UTC' });
      await page.reload();
      await press(dashboardBar(page).getByRole('link', { name: 'Inbox' }), isMobile);
      await expect(itemRow(page, thought).getByText(/^Waiting since/)).toBeVisible();

      await press(itemRow(page, thought).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await expect(form(page).getByRole('button', { name: 'Edit' })).toBeVisible();
      await press(form(page).getByRole('button', { name: /^Waiting since/ }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Stop waiting' }), isMobile);

      await expect(form(page).getByRole('button', { name: /^Waiting since/ })).toHaveCount(0);
      await press(form(page).getByRole('button', { name: 'Cancel' }), isMobile);
      await expect(itemRow(page, thought).getByText(/^Waiting since/)).toHaveCount(0);
      // Due the days to answer a reply, 1 until chosen ("Waiting for reply: ending a wait… leaves the wrong due date", issue 1952).
      await expect(itemRow(page, thought).getByText('Tomorrow', { exact: true })).toBeVisible();
    });
  });

  test.describe('an Item repeats from its own form, and finishing it makes the next one', () => {
    // The box's sentence, the day the next one is due and what a close of each kind makes are F1 and L2
    // (RepeatsChip in ItemForm.test.tsx, apps/api/tests/integration/http/item-repeats.test.ts); only a browser shows the whole walk.
    test('the Repeats chip set to Weekly and Saved, then Done and Saved: the next Item is on the Panel wearing ↻', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Routines'), [uniqueTitle('Every week')]);
      const panel = dashboard.panels[0]!;
      const title = uniqueTitle('Pay the rent');
      await giveToAPanel(page, panel, [title]);
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);
      await openItem(page, title, isMobile);

      await press(form(page).getByRole('group', { name: 'Fields' }).getByRole('button', { name: 'Repeats' }), isMobile);
      await page.getByRole('combobox', { name: 'How often' }).selectOption('Weekly');
      await press(page.getByRole('button', { name: 'Repeat', exact: true }), isMobile);
      await saveTheItem(page, isMobile);
      await expect(itemRow(page, title).getByRole('img', { name: /^Recurring weekly on \w+$/ })).toBeVisible();

      await openItem(page, title, isMobile);
      await setFormStatus(page, 'done', isMobile);
      await saveTheItem(page, isMobile);

      // The finished one leaves the Panel's open Items; the next, due a week on, is there with the same title and ↻.
      await expect.poll(() => itemsOn(page, panel.name)).toEqual([title]);
      await expect(itemRow(page, title)).toHaveCount(1);
      await expect(itemRow(page, title).getByRole('img', { name: /^Recurring weekly on \w+$/ })).toBeVisible();
      // It had no due date, so the box opened on today's weekday and gave it today: the next is due a week on.
      await expect(itemRow(page, title).getByText('In 7 days', { exact: true })).toBeVisible();
    });

    // What day a rule gives, and the count behind it, are L1 and L2 (repeat-rule.test.ts, item-repeats.test.ts); the walk is the
    // chip being the only date control at both widths, the date it reads, and the next Item's date moving a quarter on.
    test('Quarterly on the last day of the 3rd month: the chip is the only date control, finishing makes the next a quarter on, and Stop repeating brings the quick days back', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Routines'), [uniqueTitle('Every quarter')]);
      const panel = dashboard.panels[0]!;
      const title = uniqueTitle('Send the invoices');
      await giveToAPanel(page, panel, [title]);
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);
      await openItem(page, title, isMobile);
      const fields = form(page).getByRole('group', { name: 'Fields' });

      await press(fields.getByRole('button', { name: 'Repeats' }), isMobile);
      await page.getByRole('combobox', { name: 'How often' }).selectOption('Quarterly');
      await page.getByRole('combobox', { name: 'Day of the month' }).selectOption({ label: 'the last day' });
      await page.getByRole('combobox', { name: 'Month of the quarter' }).selectOption({ label: 'the 3rd month (Mar, Jun, Sep, Dec)' });
      await expect(page.getByText(/^This one is due .*, the next /)).toBeVisible();
      await press(page.getByRole('button', { name: 'Repeat', exact: true }), isMobile);

      // The chip is the only date control, with the schedule and this one's date; the date chips are gone.
      const chip = fields.getByRole('button', { name: /^↻ Quarterly · / });
      await expect(chip).toBeVisible();
      const first = (await chip.textContent())!;
      for (const gone of ['Today', 'Tmrw', '+7d', 'Pick a due date', /^Due/]) await expect(fields.getByRole('button', { name: gone, exact: typeof gone === 'string' })).toHaveCount(0);
      await saveTheItem(page, isMobile);

      await openItem(page, title, isMobile);
      await setFormStatus(page, 'done', isMobile);
      await saveTheItem(page, isMobile);
      // The Panel hides the next Item as later, so the bar offers Show.
      await press(page.getByRole('status').filter({ hasText: 'is due' }).getByRole('button', { name: 'Show' }), isMobile);
      await expect.poll(() => itemsOn(page, panel.name)).toEqual([title]);

      // The next Item is due a quarter on, still on the last day of a 3rd month.
      await openItem(page, title, isMobile);
      const next = form(page).getByRole('group', { name: 'Fields' }).getByRole('button', { name: /^↻ Quarterly · / });
      await expect(next).toBeVisible();
      expect(await next.textContent()).not.toBe(first);

      await press(next, isMobile);
      await press(page.getByRole('button', { name: 'Stop repeating' }), isMobile);
      const after = form(page).getByRole('group', { name: 'Fields' });
      await expect(after.getByRole('button', { name: 'Repeats' })).toBeVisible();
      if (isMobile) await expect(after.getByRole('button', { name: /^Due/ })).toBeVisible();
      else for (const back of ['Today', 'Tmrw', '+7d']) await expect(after.getByRole('button', { name: back, exact: true })).toBeVisible();
    });
  });

  test.describe('the bar says when the next Item is due where its Panel hides it as later, and Show draws it', () => {
    // When the bar speaks, and what it says, is F1 (apps/web/tests/unit/nextIsDue.test.ts); only a browser has the bar, the Panel's header and Show together.
    // Quarterly, so the next Item is 89 to 92 days out whichever day this runs: a monthly one could land 28 days out and be drawn at once.
    test('Quarterly set and the Item finished: the bar names the next Item with Show, and Show draws it and drops it from the header’s later count', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Routines'), [uniqueTitle('Every quarter')]);
      const panel = dashboard.panels[0]!;
      const title = uniqueTitle('Pay the rent');
      await giveToAPanel(page, panel, [title]);
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);
      await openItem(page, title, isMobile);
      await press(form(page).getByRole('group', { name: 'Fields' }).getByRole('button', { name: 'Repeats' }), isMobile);
      await page.getByRole('combobox', { name: 'How often' }).selectOption('Quarterly');
      await press(page.getByRole('button', { name: 'Repeat', exact: true }), isMobile);
      await saveTheItem(page, isMobile);

      await openItem(page, title, isMobile);
      await setFormStatus(page, 'done', isMobile);
      await saveTheItem(page, isMobile);

      // The Panel hides the next Item, so the bar says when it is due, and the header counts it.
      const bar = page.getByRole('status').filter({ hasText: 'is due' });
      await expect(bar).toContainText(`Next “${title}” is due`);
      await expect(bar).toContainText(/is due .*20\d\d/);
      const region = page.getByRole('region', { name: panel.name });
      await expect(region.getByRole('button', { name: '· 1 later' })).toBeVisible();
      await expect.poll(() => itemsOn(page, panel.name)).toEqual([]);

      await press(bar.getByRole('button', { name: 'Show' }), isMobile);
      await expect.poll(() => itemsOn(page, panel.name)).toEqual([title]);
      await expect(region.getByRole('button', { name: '· 1 later' })).toHaveCount(0);
      await expect(bar).toHaveCount(0);
    });
  });

  /**
   * F3, because the Workspace menu is right-clicked on a desk and tapped on a phone, and the form's fields line and
   * the row's ↻ are drawn differently at each width ("Recurring items: ones made in the Recurring items window do not
   * follow the new chip…", issue 2236). The carry-over itself, and the old link it leaves, are L2
   * (apps/api/tests/integration/accounts/aged-store.test.ts, item-repeats.test.ts): the browser cannot tell an Item the
   * carry-over gave a schedule from one the chip did, so the Item is arranged with the schedule the carry-over writes.
   */
  test.describe('an Item carried over from a recurring item reads its schedule on its own chip, and the Workspace menu has no Recurring items', () => {
    test('the row wears ↻ saying how often, the form’s chip reads Weekly with no line naming a recurring item, and the menu offers none', async ({ page, isMobile }) => {
      await signIn(page, ADA, isMobile);
      const dashboard = await giveAnEmptyDashboard(page, uniqueTitle('Routines'), [uniqueTitle('Every week')]);
      const panel = dashboard.panels[0]!;
      const title = uniqueTitle('Water the plants');
      await giveToAPanel(page, panel, [title]);
      await arrange(page, 'set_repeat', { itemId: panel.itemIds[0]!, repeat: { frequency: 'weekly', timeZone: 'UTC' } });
      await page.reload();
      await openDashboard(page, dashboard.name, isMobile);

      const mark = itemRow(page, title).getByRole('img', { name: /^Recurring weekly on \w+$/ });
      await expect(mark).toBeVisible();
      await expect(mark).toHaveAttribute('title', /^Recurring weekly on \w+$/);

      await openItem(page, title, isMobile);
      await expect(form(page).getByRole('group', { name: 'Fields' }).getByRole('button', { name: /Weekly/ })).toBeVisible();
      await expect(form(page).getByText(/From recurring item/)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(form(page)).toHaveCount(0);

      // The open Workspace's tab: right-clicked on a desk, tapped on a phone, where the first tap on it is its menu.
      const here = new URL(page.url()).pathname.split('/')[2]!;
      const tab = page.locator(`nav[aria-label="Workspaces"] a:is([href="/w/${here}"], [href^="/w/${here}/"])`);
      if (isMobile) await tab.tap();
      else await tab.click({ button: 'right' });
      await expect(page.getByRole('menuitem', { name: 'Edit…' })).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Recurring items' })).toHaveCount(0);
    });
  });

  /**
   * F3, because only a real browser sets the time zone and the languages
   * together ("Show every date the app shows in your own time zone and region",
   * issue 1427). The formatter's choices over both, and every screen's wiring to
   * it, are apps/web/tests/unit/dateFormat.test.ts and the screens' own; this
   * walk says a browser in Brussels with nl-BE reads an Item's times that way.
   */
  test.describe('an Item’s times read in the device’s time zone and the browser’s region', () => {
    test.use({ timezoneId: 'Europe/Brussels', locale: 'nl-BE' });

    test('its form’s Created reads in Brussels time, in the en-BE format', async ({ page, isMobile }) => {
      const dated = uniqueTitle('Dated');
      // The moment is the server's own, so it is bracketed by the clock either side of making it.
      const before = Date.now(); // clock-ok: the server stamps Created from its own clock, which the walk cannot inject
      await openInboxHolding(page, isMobile, [dated]);
      const after = Date.now(); // clock-ok: the other side of the same bracket
      await openItem(page, dated, isMobile);

      await press(form(page).getByRole('tab', { name: 'Details' }), isMobile);

      const inBrussels = new Intl.DateTimeFormat('en-BE', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Brussels',
      });
      const readings = [...new Set([before, after].map((at) => inBrussels.format(at)))];
      const created = form(page).getByRole('tabpanel').locator('div', { hasText: /^Created/ }).locator('dd');
      await expect(created).toHaveText(new RegExp(`^(?:${readings.map((one) => one.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`));
    });
  });

  /**
   * F3, because the pure choice of place and the editor's insertion are proved
   * in apps/web/tests/unit/itemPanels.test.ts and
   * apps/web/tests/unit/description/RichDescription.test.tsx, and what the
   * Panel keeps in apps/api/tests/integration/http/panel-settings.test.ts. None
   * of them can say that the Notes tab, the form's button and the saved
   * description meet in a real browser ("Description notebook: today's notes
   * need a heading typed by hand", issue 1959).
   */
  test.describe('New section adds today’s dated heading where the Item’s first Panel says', () => {
    test.use({ timezoneId: 'Europe/Brussels', locale: 'nl-BE' });

    test('Interviews set to top on its Notes tab: New section, type, Save and reopen shows the dated section first, with the text', async ({
      page,
      isMobile,
    }) => {
      const dashboardName = uniqueTitle('Hiring');
      const northwind = uniqueTitle('Northwind Labs');
      await signIn(page, ADA, isMobile);
      const board = await giveAnEmptyDashboard(page, dashboardName, ['Interviews']);
      await giveToAPanel(page, board.panels[0]!, [northwind]);
      await page.reload();
      await openDashboard(page, dashboardName, isMobile);

      const settings = await openPanelSettings(page, 'Interviews', isMobile, 'Notes');
      await press(settings.getByRole('radio', { name: 'At the top' }), isMobile);
      await press(settings.getByRole('button', { name: 'Save' }), isMobile);
      await expect(page.getByRole('dialog', { name: 'Panel settings' })).toHaveCount(0);

      await openItem(page, northwind, isMobile);
      await theEditorIsThere(page);
      await descriptionBox(page).fill('Earlier notes');
      await expect(form(page).getByText('at the top')).toBeVisible();
      await press(form(page).getByRole('button', { name: '+ New section' }), isMobile);
      await page.keyboard.type('Call with Dana');
      await saveTheItem(page, isMobile);

      await openItem(page, northwind, isMobile);
      await theEditorIsThere(page);
      const today = new Intl.DateTimeFormat('en-BE', { dateStyle: 'medium', timeZone: 'Europe/Brussels' }).format(new Date()); // clock-ok: the heading is dated by the device's own day
      await expect(descriptionBox(page).getByRole('heading', { level: 2 })).toHaveText(today);
      await expect(descriptionBox(page)).toHaveText(`${today}Call with DanaEarlier notes`);
    });
  });

  /**
   * F3, because which heading is current and where a click scrolls to are
   * drawn positions, which jsdom has none of, and the outline's own choices are
   * in apps/web/tests/unit/description/outline.test.ts and the state of Expand
   * in apps/web/tests/unit/components/DescriptionBoxExpand.test.tsx ("Description
   * notebook: a long description has no room to write and no way to jump
   * between sections", issue 1960). Its own signed-in user and Dashboard, so no
   * Item lands on a Panel of the starting workspace.
   */
  test.describe('a long description is jumped around by its Sections outline, and Expand gives it the window', () => {
    const FILLER = Array.from({ length: 30 }, (_, line) => `Notes line ${line}`).join('\n\n');
    const LONG = [
      '## 23 Nov 2026',
      FILLER,
      '## 21 Nov 2026 · Second interview',
      FILLER,
      '## 12 Nov 2026 · Intro call',
      FILLER,
      '### Recorded notes (pasted)',
      FILLER,
    ].join('\n\n');

    async function aLongDescription(page: Page, isMobile: boolean): Promise<string> {
      const dashboardName = uniqueTitle('Hiring');
      const northwind = uniqueTitle('Northwind Labs');
      await signIn(page, ADA, isMobile);
      const board = await giveAnEmptyDashboard(page, dashboardName, ['Interviews']);
      await giveToAPanel(page, board.panels[0]!, [northwind]);
      await page.reload();
      await openDashboard(page, dashboardName, isMobile);
      await openItem(page, northwind, isMobile);
      await theEditorIsThere(page);
      await show(page, 'Source', isMobile);
      await form(page).getByRole('textbox', { name: 'Description' }).fill(LONG);
      await show(page, 'Formatted', isMobile);
      return northwind;
    }
    const heading = (page: Page, name: string) => descriptionBox(page).getByRole('heading', { name });

    test('desk: the outline lists the headings, a click scrolls to one and marks it, Expand takes the window, the wheel scrolls it, and Back to form keeps what was typed for Save', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'a phone has a Sections menu and no Expand');
      const northwind = await aLongDescription(page, isMobile);

      const outline = form(page).getByRole('navigation', { name: 'Outline' });
      await expect(outline.getByRole('button')).toHaveText([
        '23 Nov 2026',
        '21 Nov 2026 · Second interview',
        '12 Nov 2026 · Intro call',
        'Recorded notes (pasted)',
      ]);
      await expect(outline.getByRole('button', { name: '23 Nov 2026' })).toHaveAttribute('aria-current', 'location');
      await expect(heading(page, '12 Nov 2026 · Intro call')).not.toBeInViewport();

      await outline.getByRole('button', { name: '12 Nov 2026 · Intro call' }).click();
      await expect(heading(page, '12 Nov 2026 · Intro call')).toBeInViewport();
      await expect(outline.getByRole('button', { name: '12 Nov 2026 · Intro call' })).toHaveAttribute('aria-current', 'location');

      await form(page).getByRole('button', { name: 'Expand description' }).click();
      const window = page.getByRole('dialog', { name: 'Notebook' });
      await expect(window).toBeVisible();
      await expect(window.getByText(northwind)).toBeVisible();
      await expect(window.getByRole('navigation', { name: 'Outline' }).getByRole('button')).toHaveCount(4);
      await expect(window.getByRole('button', { name: '+ New section' })).toBeVisible();
      // The wheel moves the text: the scroll lock of the form's own dialog must
      // not cancel it for the dialog opened on top.
      const firstHeading = window.getByRole('heading', { name: '23 Nov 2026' });
      await expect(firstHeading).toBeInViewport();
      await firstHeading.hover();
      await page.mouse.wheel(0, 800);
      await expect(firstHeading).not.toBeInViewport();
      await window.getByRole('button', { name: '+ New section' }).click();
      await page.keyboard.type('Typed while expanded');
      await window.getByRole('button', { name: /Back to form/ }).click();
      await expect(window).toHaveCount(0);

      await expect(descriptionBox(page)).toContainText('Typed while expanded');
      await saveTheItem(page, isMobile);
      await openItem(page, northwind, isMobile);
      await theEditorIsThere(page);
      await expect(descriptionBox(page)).toContainText('Typed while expanded');
    });

    test('phone: the Sections menu above the text scrolls to the heading chosen, and there is no Expand', async ({ page, isMobile }) => {
      test.skip(!isMobile, 'a desk has the outline column');
      await aLongDescription(page, isMobile);

      await expect(form(page).getByRole('button', { name: 'Expand description' })).toHaveCount(0);
      await expect(heading(page, '12 Nov 2026 · Intro call')).not.toBeInViewport();
      await press(form(page).getByRole('button', { name: /^Sections/ }), isMobile);
      await press(form(page).getByRole('button', { name: '12 Nov 2026 · Intro call' }), isMobile);

      await expect(heading(page, '12 Nov 2026 · Intro call')).toBeInViewport();
    });
  });

  /**
   * F3, because storing a file, refusing an oversized or disallowed one, and
   * serving it back are proved against a real R2 bucket and a real database
   * in apps/api/tests/integration/http/attachments.test.ts, and what the
   * form draws from a snapshot it is handed is proved without a browser in
   * apps/web/tests/unit/components/ItemForm.test.tsx ("Attach a file to an
   * item", issue 441). Neither can say a real `<input type="file">`, a real
   * drop and a real click on a chip actually add, refuse and open a file.
   */
  test.describe('the files attached to an item', () => {
    /** A minimal, valid 1x1 PNG - small enough to embed, real enough to decode. */
    const A_PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );

    function attachmentInput(page: Page) {
      return form(page).getByLabel('Files to attach');
    }

    function uploadResponse(page: Page) {
      return page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          /\/v1\/items\/[^/]+\/attachments$/.test(new URL(response.url()).pathname),
      );
    }

    test('adds one by button, draws it on the Item tab’s line and as a chip on the Attachments tab, opens the real file from a click on it, and takes it off for good', async ({
      page,
      isMobile,
    }) => {
      const thought = uniqueTitle('Scanned receipt');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);
      await expect(form(page).getByRole('group', { name: 'Attachments' })).toHaveCount(0);

      const uploaded = uploadResponse(page);
      await attachmentInput(page).setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: A_PNG });
      expect((await uploaded).status()).toBe(201);

      // A thumbnail for an image on the Item tab's line, which leads to the tab
      // that lists it, its count beside the tab's name.
      const line = form(page).getByRole('group', { name: 'Attachments' });
      await expect(line.getByRole('img', { name: 'receipt.png' })).toBeVisible();
      await expect(form(page).getByRole('tab', { name: 'Attachments 1' })).toBeVisible();
      await press(line.getByRole('button', { name: '1 attachment' }), isMobile);
      const list = form(page).getByRole('tabpanel', { name: /^Attachments/ });
      await expect(list.getByText('receipt.png')).toBeVisible();

      const [popup] = await Promise.all([
        page.waitForEvent('popup'),
        press(list.getByRole('link', { name: /receipt\.png/ }), isMobile),
      ]);
      await expect(popup).toHaveURL(/\/v1\/attachments\//);
      expect(await popup.locator('img').first().evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1);
      await popup.close();

      const removed = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/v1/commands/remove_attachment',
      );
      await press(list.getByRole('button', { name: 'Remove receipt.png' }), isMobile);
      expect((await removed).status()).toBe(200);
      await expect(list.getByText('receipt.png')).toHaveCount(0);
      // The count goes with the last file, and so does the Item tab's line.
      await expect(form(page).getByRole('tab', { name: 'Attachments', exact: true })).toBeVisible();
      await press(form(page).getByRole('tab', { name: 'Item' }), isMobile);
      await expect(form(page).getByRole('group', { name: 'Attachments' })).toHaveCount(0);

      // Removal is sent the moment it happens, not batched into Save - so a
      // Save pressed afterwards, with nothing else changed, has nothing to
      // resurrect (issue 441's own UI test case).
      await saveTheItem(page, isMobile);
      await openItem(page, thought, isMobile);
      await expect(form(page).getByText('receipt.png')).toHaveCount(0);
    });

    /**
     * F3, because the small copy is made by a canvas and uploaded by a real
     * request, which exist only in a browser; what the tab offers is
     * apps/web/tests/unit/components/ThumbnailsAtOnce.test.tsx and what the
     * server checks is apps/api/tests/integration/http/item-thumbnails.test.ts
     * ("Item form: there is no way to mark which image stands for an Item",
     * issue 1863). The phone's half is that the button is on the screen under
     * each picture, which jsdom cannot lay out.
     */
    test('picks the second picture as the thumbnail, with the button under each picture on the screen, and it wears Thumbnail after a reload', async ({
      page,
      isMobile,
    }) => {
      const thought = uniqueTitle('Anna (main character)');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);
      for (const name of ['front.png', 'side.png']) {
        const uploaded = uploadResponse(page);
        await attachmentInput(page).setInputFiles({ name, mimeType: 'image/png', buffer: A_PNG });
        expect((await uploaded).status()).toBe(201);
      }
      await press(form(page).getByRole('tab', { name: /^Attachments/ }), isMobile);
      const list = form(page).getByRole('tabpanel', { name: /^Attachments/ });

      // The button sits under each picture, inside the screen's width.
      const buttons = list.getByRole('button', { name: 'Use as thumbnail' });
      await expect(buttons).toHaveCount(2);
      const screenWidth = page.viewportSize()!.width;
      for (const button of await buttons.all()) {
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(screenWidth);
      }

      const stored = page.waitForResponse(
        (response) => response.request().method() === 'POST' && /\/attachments\/[^/]+\/thumbnail$/.test(new URL(response.url()).pathname),
      );
      await press(buttons.nth(1), isMobile);
      expect((await stored).status()).toBe(200);
      await expect(list.getByRole('button', { name: 'Thumbnail', exact: true })).toBeVisible();

      // The form is still open on the Item's address, so it is read again from the server.
      await page.reload();
      await startEditingTheItem(page, isMobile);
      await expect(titleBox(page)).toHaveValue(thought);
      await press(form(page).getByRole('tab', { name: /^Attachments/ }), isMobile);
      const after = form(page).getByRole('tabpanel', { name: /^Attachments/ });
      await expect(after.getByRole('button', { name: 'Thumbnail', exact: true })).toBeVisible();
      await expect(after.getByRole('button', { name: 'Use as thumbnail' })).toHaveCount(1);
      // The stored copy opens for this person.
      const href = (await after.getByRole('link', { name: /side\.png/ }).getAttribute('href'))!;
      const copy = await page.request.get(thumbnailAddress(href.split('/').pop()!));
      expect(copy.status()).toBe(200);
    });

    /**
     * "Give an Item's attachments a tab of their own, and call What Cockpit
     * changed Suggestions" (issue 1410). Whether the tabs fit one row, and
     * whether the description spans the form, exists only in a real layout
     * engine. Docked at a desk, where the form is narrowest, and on a phone
     * 375px wide; centred is the same grid in a wider box.
     */
    test('lays the form out as its tabs on one row, the description the whole width, and eight files as one line under On panels', async ({
      page,
      isMobile,
    }) => {
      const thought = uniqueTitle('Eight scans');
      await openInboxHolding(page, isMobile, [thought]);
      try {
        if (isMobile) {
          await page.setViewportSize({ width: 375, height: 812 });
        } else {
          await arrange(page, 'set_item_form_presentation', { workspaceId: ACCOUNT_WIDE, presentation: 'docked' });
          await page.reload();
          await expect(inbox(page)).toBeVisible();
        }
        await openItem(page, thought, isMobile);
        await theEditorIsThere(page);
        if (!isMobile) await expect(form(page).getByRole('button', { name: 'Center' })).toBeVisible();

        await attachmentInput(page).setInputFiles(
          Array.from({ length: 8 }, (_, at) => ({ name: `scan-${at + 1}.png`, mimeType: 'image/png', buffer: A_PNG })),
        );
        const line = form(page).getByRole('group', { name: 'Attachments' });
        await expect(line.getByRole('button', { name: '8 attachments' })).toBeVisible();
        await expect(form(page).getByText('Attaching…')).toHaveCount(0);
        await expect(line.getByRole('link')).toHaveCount(4);

        // The tabs on one row, each on one line, inside the form: Relations (issue 1825) made them five.
        const tabs = form(page).getByRole('tab');
        await expect(tabs).toHaveText(['Item', 'Attachments 8', 'Details', 'Relations', 'Suggestions']);
        const boxes = (await Promise.all([0, 1, 2, 3, 4].map((at) => tabs.nth(at).boundingBox()))).map((box) => box!);
        const tops = boxes.map((box) => box.y);
        expect(Math.max(...tops) - Math.min(...tops), 'the tabs share a row').toBeLessThan(4);
        expect(Math.max(...boxes.map((box) => box.height)), 'each tab is one line').toBeLessThan(40);
        const strip = (await form(page).getByRole('tablist').boundingBox())!;
        // At a desk they fit; on a phone the five are wider than the page, and the strip scrolls sideways instead.
        if (!isMobile) {
          expect(boxes[4]!.x + boxes[4]!.width, 'the last tab ends inside the form').toBeLessThanOrEqual(strip.x + strip.width + 1);
        }
        expect(
          await form(page).getByRole('tablist').evaluate((element) => element.scrollWidth <= element.clientWidth),
          'the tabs need no scrolling',
        ).toBe(!isMobile);

        // The description is the form's whole width, with nothing beside it.
        const description = (await form(page).getByRole('toolbar', { name: 'Formatting' }).boundingBox())!;
        expect(Math.abs(description.x - strip.x), 'from the form’s left edge').toBeLessThan(4);
        expect(Math.abs(description.width - strip.width), 'to its right edge').toBeLessThan(4);

        // Under On panels: four icons and the count, on one row, inside the form.
        const panels = (await form(page).getByRole('group', { name: 'On panels' }).boundingBox())!;
        const files = (await line.boundingBox())!;
        expect(files.y, 'the files line under On panels').toBeGreaterThanOrEqual(panels.y + panels.height - 1);
        const icon = (await line.getByRole('link').first().boundingBox())!;
        const count = (await line.getByRole('button', { name: '8 attachments' }).boundingBox())!;
        expect(Math.abs(icon.y + icon.height / 2 - (count.y + count.height / 2)), 'icons and count on one row').toBeLessThan(6);
        expect(count.x + count.width, 'the count ends inside the form').toBeLessThanOrEqual(strip.x + strip.width + 1);
      } finally {
        // The account is shared by every walk in the run: put it back centred.
        if (!isMobile) {
          await arrange(page, 'set_item_form_presentation', { workspaceId: ACCOUNT_WIDE, presentation: 'centered' }).catch(() => {});
        }
      }
    });

    /**
     * "Move Split… and Email… onto the fields line of an Item's form" (issue
     * 1935): the fields line's order and what a press does are the form's F1
     * rules; what only a real layout shows is that the buttons are + Attach's
     * height, stay inside the form where the line wraps, and leave the
     * description the rows they used to take. No mailbox is connected here, so
     * *Email…* is the F1 rules' alone.
     */
    test('puts Split… on the fields line at + Attach’s height, inside the form, with nothing between the description and On panels', async ({
      page,
      isMobile,
    }) => {
      const thought = uniqueTitle('Split from the line');
      await openInboxHolding(page, isMobile, [thought]);
      try {
        if (!isMobile) {
          await arrange(page, 'set_item_form_presentation', { workspaceId: ACCOUNT_WIDE, presentation: 'docked' });
          await page.reload();
          await expect(inbox(page)).toBeVisible();
        }
        await openItem(page, thought, isMobile);
        await theEditorIsThere(page);

        const fields = form(page).getByRole('group', { name: 'Fields' });
        const attach = fields.getByRole('button', { name: '+ Attach' });
        const split = fields.getByRole('button', { name: 'Split…' });
        await expect(split).toBeVisible();
        const inside = async () => {
          const bounds = (await form(page).boundingBox())!;
          for (const button of await fields.getByRole('button').all()) {
            const box = (await button.boundingBox())!;
            expect(box.x, 'a button starts inside the form').toBeGreaterThanOrEqual(bounds.x);
            expect(box.x + box.width, 'a button ends inside the form').toBeLessThanOrEqual(bounds.x + bounds.width + 1);
          }
        };

        const attachBox = (await attach.boundingBox())!;
        const splitBox = (await split.boundingBox())!;
        // The last on the line: after + Attach, the same height as it.
        expect(splitBox.y, 'Split… follows + Attach, on its row or a later one').toBeGreaterThanOrEqual(attachBox.y - 1);
        expect(splitBox.height, 'as tall as + Attach').toBeCloseTo(attachBox.height, 0);
        if (isMobile) expect(splitBox.height, 'a chip').toBe(36);
        await inside();

        // Nothing but the form's gap between the description and what is under it.
        // The description's own box, which holds the toolbar and the editor and takes the height left.
        const description = (await form(page)
          .getByRole('toolbar', { name: 'Formatting' })
          .locator('xpath=ancestor::div[contains(@class, "min-h-0")][1]')
          .boundingBox())!;
        const panels = (await form(page).getByRole('group', { name: 'On panels' }).boundingBox())!;
        expect(panels.y - (description.y + description.height), 'only the gap between').toBeLessThan(48);
        expect(splitBox.y + splitBox.height, 'Split… is above the description').toBeLessThanOrEqual(description.y + 1);

        if (!isMobile) {
          // A narrower window wraps the line without clipping a button.
          await page.setViewportSize({ width: 820, height: 800 });
          await expect(split).toBeVisible();
          await inside();
        }
      } finally {
        if (!isMobile) {
          await arrange(page, 'set_item_form_presentation', { workspaceId: ACCOUNT_WIDE, presentation: 'centered' }).catch(() => {});
        }
      }
    });

    test('refuses a file over the size cap, and a kind not on the allowlist, naming why', async ({
      page,
      isMobile,
    }) => {
      const thought = uniqueTitle('Rejected files');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);

      await attachmentInput(page).setInputFiles({
        name: 'notes.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from('just words'),
      });
      await expect(form(page).getByRole('alert')).toHaveText(/not a kind of file Cockpit accepts/);
      // A chip, not any text on the form: the refusal itself names the file,
      // which `getByText` would otherwise also match.
      await expect(form(page).getByRole('link', { name: 'notes.zip' })).toHaveCount(0);

      await attachmentInput(page).setInputFiles({
        name: 'huge.png',
        mimeType: 'image/png',
        buffer: Buffer.alloc(MAX_ATTACHMENT_SIZE + 1),
      });
      await expect(form(page).getByRole('alert')).toHaveText(/over the/);
      await expect(form(page).getByRole('link', { name: 'huge.png' })).toHaveCount(0);
    });

    /**
     * "Embed an image inline in an item's description", issue 442. What the
     * editor and the form do with an upload is proved without a browser in
     * apps/web/tests/unit/description/RichDescription.test.tsx and
     * apps/web/tests/unit/components/ItemForm.test.tsx; only here is there a
     * drop point to land at, and a real route serving the file the `<img>`
     * loads.
     */
    test('puts an image dropped between two paragraphs between them, attached, and loads it again after a reopen', async ({
      page,
      isMobile,
    }) => {
      const thought = await anItemToWriteOn(page, 'Misprinted label', isMobile);
      await show(page, 'Source', isMobile);
      await descriptionBox(page).fill('The label is misprinted.\n\nAsk whether the other pallets are affected.');
      await show(page, 'Formatted', isMobile);

      // Held, so the image can be seen where it was dropped before it has uploaded.
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route('**/v1/items/*/attachments', async (route) => {
        await held;
        await route.continue();
      });
      const uploaded = uploadResponse(page);
      await dropOnTheDescription(page, { name: 'photo.png', mimeType: 'image/png', base64: A_PNG.toString('base64') });

      // Drawn from the file on the device, then from its address once uploaded.
      const inTheText = descriptionBox(page).getByRole('img', { name: 'photo.png' });
      await expect(inTheText).toHaveAttribute('src', /^blob:/);
      await expect(form(page).getByText('Attaching…')).toBeVisible();
      release();
      expect((await uploaded).status()).toBe(201);

      await expect(inTheText).toHaveAttribute('src', /^\/v1\/attachments\//);
      await expect(inTheText).toBeVisible();
      await expect(form(page).getByRole('link', { name: /photo\.png/ })).toBeVisible();

      await show(page, 'Source', isMobile);
      await expect(descriptionBox(page)).toHaveValue(
        /^The label is misprinted\.\n\n!\[photo\.png\]\(\/v1\/attachments\/[0-9a-f-]+\)\n\nAsk whether the other pallets are affected\.\n?$/,
      );
      await show(page, 'Formatted', isMobile);

      // Anything but an image stays out of the text, and is never uploaded.
      let attempts = 0;
      page.on('request', (request) => {
        if (request.method() === 'POST' && /\/v1\/items\/[^/]+\/attachments$/.test(new URL(request.url()).pathname)) {
          attempts += 1;
        }
      });
      await dropOnTheDescription(page, { name: 'notes.pdf', mimeType: 'application/pdf', base64: '' });
      await expect(form(page).getByRole('alert')).toHaveText(
        'Only images go in the description. Add notes.pdf under Attachments.',
      );
      expect(attempts).toBe(0);

      await saveTheItem(page, isMobile);
      await expect(form(page)).toHaveCount(0);
      await openItem(page, thought, isMobile);
      await theEditorIsThere(page);
      const reopened = descriptionBox(page).getByRole('img', { name: 'photo.png' });
      await expect(reopened).toBeVisible();
      await expect
        .poll(() => reopened.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
        .toBe(1);
    });

    /**
     * A file dropped on the description, at the gap between its first two
     * paragraphs. Dispatched rather than dragged: Playwright cannot drag a
     * file in from outside the page, and the editor measures the drop from
     * the coordinates the event carries.
     */
    async function dropOnTheDescription(
      page: Page,
      file: { name: string; mimeType: string; base64: string },
    ): Promise<void> {
      await descriptionBox(page).evaluate((box, { name, mimeType, base64 }) => {
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const carrying = new DataTransfer();
        carrying.items.add(new File([bytes], name, { type: mimeType }));
        const [first, second] = box.querySelectorAll('p');
        const below = first!.getBoundingClientRect().bottom;
        const above = second!.getBoundingClientRect().top;
        const at = {
          clientX: first!.getBoundingClientRect().left + 4,
          clientY: (below + above) / 2,
          dataTransfer: carrying,
          bubbles: true,
          cancelable: true,
        };
        const target = document.elementFromPoint(at.clientX, at.clientY) ?? box;
        target.dispatchEvent(new DragEvent('dragover', at));
        target.dispatchEvent(new DragEvent('drop', at));
      }, file);
    }
  });

  /**
   * End to end, because this is where a real selection in a real editor is: the
   * unit runner gives ProseMirror rectangles that are all zero and a caret that
   * does not exist, so nothing about applying a mark to a selection can be
   * asked below the browser. That the two views hold one text is settled there
   * instead, in apps/web/tests/unit/description/syntax.test.ts and
   * apps/web/tests/unit/components/DescriptionBox.test.tsx.
   */
  test.describe('the toolbar and the shortcuts make the same five things', () => {
    /** One word, selected, with the formatting under test applied to it. */
    async function appliedTo(
      page: Page,
      isMobile: boolean,
      apply: () => Promise<void>,
    ): Promise<string> {
      await show(page, 'Source', isMobile);
      await descriptionBox(page).fill('Tolerances');
      await show(page, 'Formatted', isMobile);
      await putTheCaretInTheDescription(page, isMobile);
      await apply();
      await show(page, 'Source', isMobile);
      return descriptionBox(page).inputValue();
    }

    test('by button, by shortcut, and not at all for an address that would not be a link', async ({
      page,
      isMobile,
    }) => {
      await anItemToWriteOn(page, 'Five things', isMobile);
      const button = (name: string) => form(page).getByRole('button', { name, exact: true });

      for (const [name, made] of [
        ['bold', '**Tolerances**'],
        ['italic', '*Tolerances*'],
        ['bullet list', '* Tolerances'],
        ['numbered list', '1. Tolerances'],
      ] as const) {
        expect(
          await appliedTo(page, isMobile, () => press(button(name), isMobile)),
          `${name} by button`,
        ).toContain(made);
      }

      const address = () => form(page).getByRole('textbox', { name: 'Address' });
      const linked = await appliedTo(page, isMobile, async () => {
        await press(button('link'), isMobile);
        await address().fill('example.com/runbook');
        await press(button('Add link'), isMobile);
      });
      expect(linked).toContain('[Tolerances](https://example.com/runbook)');

      // And a link already made is edited rather than made again. Applying a
      // mark that is already there removes it, so the obvious call takes the
      // link off and drops the new address on the floor.
      await show(page, 'Formatted', isMobile);
      await putTheCaretInTheDescription(page, isMobile);
      await press(button('link'), isMobile);
      await expect(address()).toHaveValue('https://example.com/runbook');
      await address().fill('example.com/handover');
      await press(button('Add link'), isMobile);
      await show(page, 'Source', isMobile);
      await expect(descriptionBox(page)).toHaveValue(
        /^\[Tolerances\]\(https:\/\/example\.com\/handover\)\s*$/,
      );

      // The same five things from the keyboard, on the same item: what the
      // shortcuts make is the claim, and a second item to make it on would be
      // the setup done twice.
      for (const [keys, made] of [
        ['ControlOrMeta+b', '**Tolerances**'],
        ['ControlOrMeta+i', '*Tolerances*'],
        ['ControlOrMeta+Shift+8', '* Tolerances'],
        ['ControlOrMeta+Shift+7', '1. Tolerances'],
      ] as const) {
        expect(
          await appliedTo(page, isMobile, () => descriptionBox(page).press(keys)),
          `${keys}`,
        ).toContain(made);
      }

      const byShortcut = await appliedTo(page, isMobile, async () => {
        await descriptionBox(page).press('ControlOrMeta+k');
        await form(page).getByRole('textbox', { name: 'Address' }).fill('example.com/runbook');
        await form(page).getByRole('textbox', { name: 'Address' }).press('Enter');
      });
      expect(byShortcut).toContain('[Tolerances](https://example.com/runbook)');

      // And the address that is not one is refused where it is typed. Which
      // addresses those are is apps/web/tests/unit/description/safeHref.test.ts;
      // that the button is wired to it and says so has nowhere below this to
      // be asked, the link window having no test of its own at all.
      await show(page, 'Source', isMobile);
      await descriptionBox(page).fill('Tolerances');
      await show(page, 'Formatted', isMobile);
      await putTheCaretInTheDescription(page, isMobile);
      await press(button('link'), isMobile);
      await form(page).getByRole('textbox', { name: 'Address' }).fill('javascript:alert(1)');
      await press(form(page).getByRole('button', { name: 'Add link' }), isMobile);
      await expect(form(page).getByRole('alert')).toHaveText(
        'A link can only go to a web address or an email address.',
      );

      // Escape gives up the address and nothing else. The form is a dialog that
      // closes on Escape and discards what is in it, so an Escape that reached
      // it from here would throw the whole description away.
      await form(page).getByRole('textbox', { name: 'Address' }).press('Escape');
      await expect(form(page).getByRole('textbox', { name: 'Address' })).toHaveCount(0);
      await show(page, 'Source', isMobile);
      await expect(descriptionBox(page)).toHaveValue('Tolerances');
    });
  });

  /**
   * F3, because whether a hand can take hold of the frame at all - and get the
   * size back afterwards - is a claim about a real pointer against a real
   * layout that nothing below the browser can make. That the frame itself
   * ignores what loads or is typed inside it is proved without a browser in
   * apps/web/tests/unit/components/ItemForm.test.tsx; what a drag on the
   * native handle actually leaves the box at is only provable here.
   */
  /**
   * F3, because a real click on editable text and a real new tab exist only in
   * a browser. A phone has no Ctrl and no middle button, and its read view
   * opens a link on a tap, so this is the desk's walk.
   */
  test.describe('a link in a description opens in a new tab from the form, which stays open', () => {
    test('opens on Ctrl+click and on a middle-click', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone has no Ctrl and no middle button');
      // Answered here, so the tab that opens asks nothing of the internet.
      await page.context().route('https://example.com/**', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<title>The runbook</title>' }),
      );
      await anItemToWriteOn(page, 'Link to follow', isMobile);
      await show(page, 'Source', isMobile);
      await descriptionBox(page).fill('See [the runbook](https://example.com/runbook) first');
      await show(page, 'Formatted', isMobile);
      const link = descriptionBox(page).getByRole('link', { name: 'the runbook' });

      for (const open of [
        () => link.click({ modifiers: ['ControlOrMeta'] }),
        () => link.click({ button: 'middle' }),
      ]) {
        const opened = page.context().waitForEvent('page');
        await open();
        const tab = await opened;
        await tab.waitForURL('https://example.com/runbook');
        // One tab, and not a second from the browser's own handling of the click.
        expect(page.context().pages()).toHaveLength(2);
        await tab.close();
        await expect(form(page)).toBeVisible();
      }
    });
  });

  test.describe('the dialog can be resized, and a size dragged to sticks', () => {
    /**
     * The default used to double as its own ceiling - a drag could shrink the
     * box but never grow it - which is what "Give the item's form more room,
     * and put clutter out of the way" (issue 480) puts a real ceiling above.
     */
    test('offers the handle at a desk and none on a phone, and holds a drag at the ceiling and at the floor', async ({
      page,
      isMobile,
    }) => {
      // Taller than the suite's own default viewport, so the ceiling's own
      // headroom above the default height is not itself clamped away by the
      // screen before the drag ever gets there - the default's own height
      // already sits close to a laptop-sized screen by design.
      if (!isMobile) await page.setViewportSize({ width: 1280, height: 1000 });

      const thought = uniqueTitle('Resize handle');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);

      // That a phone's form still fills the screen it always has is
      // tests/e2e/screen-edges.test.ts's claim, not this one's to re-prove;
      // what is new here is only whether the handle is offered at all.
      const resize = await form(page).evaluate((el) => getComputedStyle(el).resize);
      if (isMobile) {
        expect(resize, 'a phone has no room to spare, and no handle').toBe('none');
        // Returned rather than skipped: the phone's half of this rule is the
        // assertion just made, and everything below is the drag it has no
        // handle for. A `test.skip` here would report that assertion as never
        // having run.
        return;
      }
      expect(resize, 'a desk has room to spare, and a corner handle to shrink into it').toBe('both');

      // The handle is the box's own bottom-right corner, drawn by the browser
      // rather than a testid this can look up - so a drag starts a few pixels
      // inside it instead.
      const takeHold = async () => {
        const box = (await form(page).boundingBox())!;
        const grip = { x: box.x + box.width - 6, y: box.y + box.height - 6 };
        await page.mouse.move(grip.x, grip.y);
        await page.mouse.down();
        return { box, grip };
      };

      const { box: before, grip: outward } = await takeHold();
      // Dragged outward on both axes - past where the old default, which
      // used to double as its own ceiling, would have stopped it.
      await page.mouse.move(outward.x + 250, outward.y + 150, { steps: 8 });
      await page.mouse.up();
      const grown = (await form(page).boundingBox())!;
      expect(grown.width, 'grew past the old default width').toBeGreaterThan(before.width + 100);
      expect(grown.height, 'grew past the old default height').toBeGreaterThan(before.height + 100);

      // And back the other way, far past where the floor sits, so the
      // assertion is about the floor holding rather than about how far the
      // drag reached.
      const { grip: inward } = await takeHold();
      await page.mouse.move(inward.x - 1000, inward.y - 1000, { steps: 8 });
      await page.mouse.up();
      const shrunk = (await form(page).boundingBox())!;
      expect(shrunk.width, 'shrank to the floor, not any smaller').toBeGreaterThanOrEqual(318);
      expect(shrunk.width).toBeLessThanOrEqual(322);
      expect(shrunk.height, 'shrank to the floor, not any smaller').toBeGreaterThanOrEqual(286);
      expect(shrunk.height).toBeLessThanOrEqual(290);
    });

    test('remembers a dragged size across items and a reopen, clamped to whatever screen it opens on next, and never carries one axis into the other', async ({
      page,
      isMobile,
    }) => {
      // Dragging is a pointer gesture, the same reason sizing a panel's own
      // row and column is desktop-only in tests/e2e/panels.test.ts.
      test.skip(isMobile, 'resizing is a pointer gesture');

      const full = page.viewportSize()!;
      // Short rather than narrow, so the ceiling clamps the height alone -
      // the axis the first drag below never touches - and wide enough that
      // the resize handle is still offered.
      await page.setViewportSize({ width: 900, height: 500 });

      const first = uniqueTitle('Dragged smaller');
      const second = uniqueTitle('Same size here too');
      await openInboxHolding(page, isMobile, [first, second]);

      await openItem(page, first, isMobile);
      const firstUrl = page.url();

      // The handle is the box's own bottom-right corner, drawn by the browser
      // rather than a testid this can look up - so the drag starts a few
      // pixels inside it instead.
      const takeHold = async () => {
        const box = (await form(page).boundingBox())!;
        const grip = { x: box.x + box.width - 6, y: box.y + box.height - 6 };
        await page.mouse.move(grip.x, grip.y);
        await page.mouse.down();
        return { box, grip };
      };

      // **One axis first, with nothing remembered yet.** Dragged along the
      // width only - the same height as the grip started at, so nothing here
      // ever asks the height to move.
      const { grip: oneAxis } = await takeHold();
      await page.mouse.move(oneAxis.x - 150, oneAxis.y, { steps: 8 });
      await page.mouse.up();
      await cancelItem(page, isMobile);

      // Back on a screen tall enough for the full default, the height this
      // never touched is the default, not the short screen's own clamp of
      // it - the claim the rest of this walk makes for a screen reclamping a
      // size that *was* remembered, made here for one clamping the default
      // before anything was ever remembered at all.
      await page.setViewportSize(full);
      await page.goto(firstUrl);
      const untouched = (await form(page).boundingBox())!;
      expect(
        untouched.height,
        'the untouched axis is the full default, not the short screen’s clamp of it',
      ).toBeGreaterThan(600);

      const { box: before, grip } = await takeHold();
      await page.mouse.move(grip.x - 150, grip.y - 100, { steps: 8 });
      await page.mouse.up();
      const dragged = (await form(page).boundingBox())!;
      expect(dragged.width, 'the drag moved the handle in by 150px').toBeLessThan(before.width - 50);
      expect(dragged.height, 'the drag moved the handle up by 100px').toBeLessThan(before.height - 50);
      await cancelItem(page, isMobile);

      // The same item, reopened by address rather than through the Inbox -
      // this walk goes on to change the viewport, which is free to change how
      // the Inbox itself lays out, and that is not what is under test here.
      await page.goto(firstUrl);
      const reopened = (await form(page).boundingBox())!;
      expect(Math.round(reopened.width)).toBe(Math.round(dragged.width));
      expect(Math.round(reopened.height)).toBe(Math.round(dragged.height));
      await cancelItem(page, isMobile);

      // A different item, opened for the first time - the size belongs to the
      // browser, not to whichever item was open when it was dragged.
      await openItem(page, second, isMobile);
      const secondUrl = page.url();
      const otherItem = (await form(page).boundingBox())!;
      expect(Math.round(otherItem.width)).toBe(Math.round(dragged.width));
      expect(Math.round(otherItem.height)).toBe(Math.round(dragged.height));
      await cancelItem(page, isMobile);

      // A screen too small for the dragged size clamps it down without
      // touching what was remembered.
      await page.setViewportSize({ width: 500, height: 500 });
      await page.goto(secondUrl);
      const clamped = (await form(page).boundingBox())!;
      expect(clamped.width, 'clamped to the small screen, not overflowing it').toBeLessThanOrEqual(500);
      expect(clamped.height, 'clamped to the small screen, not overflowing it').toBeLessThanOrEqual(500);
      await cancelItem(page, isMobile);

      // Back on a screen big enough for it, the original drag is what comes
      // back - not the size the small screen clamped it down to.
      await page.setViewportSize(full);
      await page.goto(secondUrl);
      const restored = (await form(page).boundingBox())!;
      expect(Math.round(restored.width)).toBe(Math.round(dragged.width));
      expect(Math.round(restored.height)).toBe(Math.round(dragged.height));

      // The window shrinking while the dialog is still open reclamps it live
      // - the same formula that clamps a size too big for the screen it
      // opens on - and closing untouched must not mistake that reclamp for a
      // drag: the size a screen only ever clamps is not one it gets to keep.
      await page.setViewportSize({ width: 500, height: 500 });
      const reclamped = (await form(page).boundingBox())!;
      expect(reclamped.width, 'the still-open dialog reclamped to the smaller window').toBeLessThan(
        dragged.width,
      );
      await cancelItem(page, isMobile);

      await page.setViewportSize(full);
      await page.goto(secondUrl);
      const afterReclamp = (await form(page).boundingBox())!;
      expect(Math.round(afterReclamp.width)).toBe(Math.round(dragged.width));
      expect(Math.round(afterReclamp.height)).toBe(Math.round(dragged.height));
    });
  });

  /**
   * F3, because every claim here is about real text in a real font in a real
   * box, which no jsdom layout can measure: "Normal", the longest priority,
   * was clipped to "Nor" at the half of a 240px sidebar it was given; the
   * description's own box growing as the dialog is dragged is a different
   * thing from the frame ignoring what is *typed or loaded* into it, which is
   * apps/web/tests/unit/components/ItemForm.test.tsx's claim ("Give the item's
   * form more room, and put clutter out of the way", issue 480).
   */
  test.describe('the form opens big enough for what is in it, and what is inside answers to its own width', () => {
    test('opens at its default width with room for the longest choice, and gives the description the form’s whole width and whatever room a drag makes', async ({
      page,
      isMobile,
    }) => {
      test.skip(
        isMobile,
        'a phone opens the form at the screen’s own size, and resizing is a pointer gesture',
      );

      // Taller than the suite's own default viewport, the same reason the
      // resize walk sets one: the default height already sits close to a
      // laptop-sized screen, so there is no room for a drag to grow it
      // further without one.
      await page.setViewportSize({ width: 1280, height: 1000 });

      const thought = uniqueTitle('Opens big enough');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);
      await theEditorIsThere(page);

      // 56rem, on a window wide enough that nothing clamps it.
      expect(Math.round((await form(page).boundingBox())!.width)).toBe(896);

      // Status, the three flags and the Due chips are one line (issue 1102).
      const centre = async (locator: Locator) => {
        const box = (await locator.boundingBox())!;
        return box.y + box.height / 2;
      };
      const line = [
        form(page).getByTitle('Status'),
        priorityFlag(page, 'High'),
        form(page).getByRole('button', { name: 'Today', exact: true }),
        form(page).getByRole('button', { name: 'Tmrw', exact: true }),
        form(page).getByRole('button', { name: '+7d', exact: true }),
      ];
      const centres = await Promise.all(line.map(centre));
      expect(Math.max(...centres) - Math.min(...centres), 'status, flags and due chips on one line').toBeLessThan(4);

      // The description has the form's whole width: its toolbar starts where
      // the tabs do and runs as far, with no column of files beside it.
      const toolbar = form(page).getByRole('toolbar', { name: 'Formatting' });
      const wholeWidth = async () => {
        const tabs = (await form(page).getByRole('tablist').boundingBox())!;
        const description = (await toolbar.boundingBox())!;
        return Math.abs(description.x - tabs.x) < 4 && Math.abs(description.width - tabs.width) < 4;
      };
      expect(await wholeWidth(), 'the description spans the form at its default width').toBe(true);

      // The gap between the toolbar and the footer is the room the
      // description has, measured without depending on how much text is in
      // it - a fixed-height box would leave that gap unmoved by a drag.
      const saveButton = form(page).getByRole('button', { name: 'Save' });
      const gap = async () => {
        const toolbarBox = (await toolbar.boundingBox())!;
        const saveBox = (await saveButton.boundingBox())!;
        return saveBox.y - (toolbarBox.y + toolbarBox.height);
      };
      const drag = async (byX: number, byY: number) => {
        const box = (await form(page).boundingBox())!;
        const grip = { x: box.x + box.width - 6, y: box.y + box.height - 6 };
        await page.mouse.move(grip.x, grip.y);
        await page.mouse.down();
        await page.mouse.move(grip.x + byX, grip.y + byY, { steps: 8 });
        await page.mouse.up();
      };

      const wasGiven = await gap();
      await drag(60, 150);
      expect(await gap(), 'the description grew with the dialog').toBeGreaterThan(wasGiven + 100);

      // Dragged narrow on a viewport that never itself narrows, it is still the
      // whole width: the form has one column at every size.
      await drag(-500, 0);
      expect(await wholeWidth(), 'the description spans the form once the dialog itself is narrow').toBe(true);

      // One column, written in the order it is read and drawn: the short
      // fields, the description, then the Panels. What is drawn is also what
      // Tab and a screen reader take, so the document agrees.
      const priority = (await priorityGroup(page).boundingBox())!;
      const description = (await toolbar.boundingBox())!;
      const panels = form(page).getByRole('group', { name: 'On panels' });
      const filedOn = (await panels.boundingBox())!;
      expect(description.y - priority.y, 'the description below the fields').toBeGreaterThanOrEqual(40);
      expect(description.y, 'then the description, ahead of the Panels').toBeLessThan(filedOn.y);
      const descriptionFirst = await toolbar.evaluate(
        (element, other) => Boolean(element.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING),
        await panels.elementHandle(),
      );
      expect(descriptionFirst, 'the description before the Panels in the document').toBe(true);
    });
  });

  /**
   * The account's own answer to the choice just sent - waited on before
   * anything that depends on it having landed, the same convention
   * `panels.test.ts`'s own `answerTo` follows.
   *
   * `timeout` is shortened in the cleanup path below: a `finally` block
   * cannot let an assertion already thrown in `try` propagate until its own
   * promise settles, so a wait with nothing to observe (found in review: the
   * "put it back" press failing without ever sending its own request) must
   * not sit for the default timeout and report that instead of the real
   * failure.
   */
  function answeredThePresentation(page: Page, timeout?: number): Promise<unknown> {
    return page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/v1/commands/set_item_form_presentation',
      // Not `{ timeout }`: with `exactOptionalPropertyTypes`, an options
      // object naming `timeout` at all has to hold a real number, never
      // `undefined` itself - so the default case passes no options object
      // rather than one carrying the key with nothing in it.
      timeout === undefined ? undefined : { timeout },
    );
  }

  /** The account is shared by every walk in the run, so an earlier one may have left it docked: a docking walk starts from centered either way. */
  async function centerIfDocked(page: Page, isMobile: boolean): Promise<void> {
    if (!(await form(page).getByRole('button', { name: 'Center' }).count().catch(() => 0))) return;
    const answered = answeredThePresentation(page);
    await press(form(page).getByRole('button', { name: 'Center' }), isMobile);
    await answered;
  }

  /** Every docking walk's `finally`: best effort, so a failure above is reported as itself rather than masked by a cleanup step failing on whatever broke it. */
  async function putItBackCentered(page: Page, isMobile: boolean): Promise<void> {
    if (await form(page).getByRole('button', { name: 'Center' }).count().catch(() => 0)) {
      const recentering = answeredThePresentation(page, 5_000).catch(() => {});
      await press(form(page).getByRole('button', { name: 'Center' }), isMobile).catch(() => {});
      await recentering;
    }
    await press(form(page).getByRole('button', { name: 'Cancel' }), isMobile).catch(() => {});
  }

  /**
   * "Let the item's form dock to the side of the screen instead of opening
   * as a dialog" (issue 481): an account-wide choice, so this walk restores
   * it to centered in a `finally` - the same reason the follow walk deletes
   * its workspace, but guarded here because a failure partway through would
   * otherwise leave every other item-form walk sharing this account finding
   * it docked (found in review).
   */
  test.describe('the form can be docked to the side of the screen, an account-wide choice', () => {
    test('docks flush to the side, leaves the page beside it whole and clickable, is remembered on reopening, and falls back to a page of its own on a window too narrow for it', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'docking is its own, separate discussion on a phone, by design');

      const thought = uniqueTitle('Dock to the side');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);

      // Whatever the shared account already has - centered, on a run where
      // nothing else has touched this yet.
      await centerIfDocked(page, isMobile);

      // The page's own right edge: its header, which spans the whole shell.
      const shellRight = async () => {
        const box = (await page.locator('header').first().boundingBox())!;
        return Math.round(box.x + box.width);
      };
      const viewport = page.viewportSize()!;
      try {
        const centered = (await form(page).boundingBox())!;
        expect(await shellRight(), 'the whole window while the form is centered').toBe(viewport.width);

        const docking = answeredThePresentation(page);
        await press(form(page).getByRole('button', { name: 'Dock' }), isMobile);
        await docking;

        const docked = (await form(page).boundingBox())!;
        // Flush against the right edge and full height - unlike centered,
        // which sits away from every edge.
        expect(Math.round(docked.x + docked.width)).toBe(viewport.width);
        expect(Math.round(docked.y)).toBe(0);
        expect(Math.round(docked.height)).toBe(viewport.height);
        expect(Math.round(docked.x)).not.toBe(Math.round(centered.x));

        // A companion beside the dashboards, so the page gives up the room it
        // takes rather than being covered by it. Polled: the server's answer
        // is not the page having repainted.
        await expect
          .poll(shellRight, { message: 'ends where the docked form begins' })
          .toBe(Math.round(docked.x));

        // Non-modal: the page behind it can still be worked, which a real
        // click - not merely filling a value in - is what actually proves,
        // since a click Playwright judges blocked by a covering overlay
        // throws rather than landing.
        await openCapture(page, isMobile);
        await captureBox(page).fill('Still usable behind the docked form');
        await expect(captureBox(page)).toHaveValue('Still usable behind the docked form');
        await closeCapture(page, isMobile);

        // Resized by dragging its own left edge, unlike the centered
        // presentation's bottom-right corner - dragged toward the right edge
        // it is docked to, which is what narrows it (the default viewport is
        // wide enough that it opens at its own ceiling already, so widening it
        // further has nowhere to go). The page takes the room back as the
        // form gives it.
        const handle = form(page).getByRole('separator', { name: 'Resize the form' });
        const grip = (await handle.boundingBox())!;
        await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
        await page.mouse.down();
        await page.mouse.move(grip.x + 200, grip.y, { steps: 8 });
        await page.mouse.up();
        const narrowed = (await form(page).boundingBox())!;
        expect(narrowed.width, 'dragging toward the edge it is docked to narrowed it').toBeLessThan(
          docked.width - 100,
        );
        expect(narrowed.x, 'the form is narrower').toBeGreaterThan(docked.x + 100);
        await expect
          .poll(shellRight, { message: 'follows the form’s new edge' })
          .toBe(Math.round(narrowed.x));

        // Both the choice and the width it was dragged to are the account's
        // and this device's own, so they are there again on a fresh page
        // load - not only on the tab that just made them, which the open
        // form's own already-warm cache would answer from regardless of what
        // the account and this browser actually hold.
        //
        // **Reloaded rather than reopened through `openInboxHolding`.** It
        // signs in again, and signing in leaves the application and comes
        // back through the logon page - which clears everything this browser
        // remembers (`session/forget.ts`), the dragged width included. The
        // still-valid cookie is what a real reload keeps, landing straight
        // back on the same authenticated workspace without passing through
        // that page at all (found in review: the first version of this walk
        // reopened through `openInbox` after the reload, and had the drag it
        // had just proven immediately forgotten by its own next step).
        await press(form(page).getByRole('button', { name: 'Close' }), isMobile);
        await page.reload();
        await expect(inbox(page)).toBeVisible();
        await openItem(page, thought, isMobile);
        await expect(form(page).getByRole('button', { name: 'Center' })).toBeVisible();
        const reopened = (await form(page).boundingBox())!;
        expect(Math.round(reopened.width)).toBe(Math.round(narrowed.width));

        // **Out of scope for a phone means the form falls back to its page**
        // (found in review, on the pull request itself): a jsdom unit test
        // proved the class name changes, but a docked account's own form
        // actually redrawing itself once the window it is open in gets too
        // narrow is a real window and a real layout. Narrowed live, with the
        // form already open - the same reactive width the docked resize clamp
        // answers to, not only a fresh open's read of it.
        await page.setViewportSize({ width: 375, height: 700 });
        // Polled rather than read once: falling back swaps the dialog's own
        // modal and non-modal content, which is drawn afresh a beat after the
        // resize rather than in the same frame.
        await expect(async () => {
          const narrow = await form(page).boundingBox();
          expect(narrow, 'the form is drawn').not.toBeNull();
          expect(Math.round(narrow!.width), 'the page fills the window').toBe(375);
        }).toPass();
        // A page has no Dock or Center, whatever the account chose.
        await expect(form(page).getByRole('button', { name: 'Center' })).toHaveCount(0);

        // Centered by hand on a window with room again, and the page has the
        // whole of it back.
        await page.setViewportSize(viewport);
        const centering = answeredThePresentation(page);
        await press(form(page).getByRole('button', { name: 'Center' }), isMobile);
        await centering;
        await expect.poll(shellRight, { message: 'the whole window again' }).toBe(viewport.width);
      } finally {
        // Put back, so every other item-form walk sharing this account goes
        // on finding the centered presentation it was written against -
        // best effort, so a failure above is reported as itself rather than
        // masked by a cleanup step failing on whatever broke it.
        await page.setViewportSize(viewport);
        await putItBackCentered(page, isMobile);
      }
    });

    /**
     * What a docked form follows, and what it writes on the way. Three issues
     * meet in one walk because they share every step of the setup: "Let the
     * item's form dock to the side of the screen instead of opening as a
     * dialog" (issue 481) for the click that lands on a real row beside a real
     * dock, "Save a docked item's fields as you finish them, not behind one
     * Save button" (issue 483) for a real blur, a real select and the real bar
     * reaching the server, and "Keep a docked item open across dashboards in
     * the same workspace" (issue 482) for the address a real browser holds.
     * None of the three can be asked of jsdom; the rest of the routing rule is
     * apps/web/tests/unit/router.test.tsx.
     *
     * In a workspace of its own, so the dashboard it adds goes with the
     * workspace it is deleted with.
     */
    test('follows the row you click and the note you capture, writes each field as it is finished, and stays open across the dashboards of its own workspace', async ({
      page,
      isMobile,
    }) => {
      test.skip(isMobile, 'docking is its own, separate discussion on a phone, by design');

      const answeredTo = (command: string) =>
        page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === `/v1/commands/${command}`,
        );

      const anotherDashboard = uniqueTitle('Second');
      const first = uniqueTitle('Follow first');
      const next = uniqueTitle('Follow second');
      // The workspace and the two notes in its Inbox are given through the API,
      // and the page opened on them afterwards. A second Dashboard is added
      // below, by hand, because staying open across dashboards is what this
      // walk says.
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Docked walk'));
      const home = workspace.name;
      await giveToTheInbox(page, [first, next], workspace);
      await page.reload();
      await switchTo(page, home, isMobile);
      await openItem(page, first, isMobile);
      await centerIfDocked(page, isMobile);

      // With the account's form centered, J on a row opens it docked on the
      // next one for that opening only ("Move through the Inbox with J and K,
      // the docked form following", issue 1110); closed, the ordinary way in
      // is still the centered window.
      await page.keyboard.press('Escape');
      await expect(form(page)).toHaveCount(0);
      const inboxRows = page.locator('[data-inbox] li[data-item-row]');
      await inboxRows.nth(0).click();
      await page.keyboard.press('j');
      await expect(form(page)).toHaveAttribute('data-docked-form', '');
      await expect(inboxRows.nth(1)).toHaveAttribute('aria-current', 'true');
      await page.keyboard.press('Escape');
      await expect(form(page)).toHaveCount(0);
      await openItem(page, first, isMobile);
      await expect(form(page)).not.toHaveAttribute('data-docked-form', '');

      let followedTo = first;
      try {
        const docking = answeredThePresentation(page);
        await press(form(page).getByRole('button', { name: 'Dock' }), isMobile);
        await docking;
        // No Save button at all: a docked form writes each field as it is
        // finished rather than behind one press.
        await expect(form(page).getByRole('button', { name: 'Save' })).toHaveCount(0);
        await expect(titleBox(page)).toHaveValue(first);
        await expect(itemRow(page, first)).toHaveAttribute('aria-current', 'true');

        // A plain click on another row moves the dock to it, and what was
        // typed in the one it leaves is written by the real unmount.
        const renamed = uniqueTitle('Follow renamed');
        await titleBox(page).fill(renamed);
        await itemRow(page, next).click();
        followedTo = next;
        await expect(titleBox(page)).toHaveValue(next);
        await expect(itemRow(page, next)).toHaveAttribute('aria-current', 'true');
        await expect(itemRow(page, renamed)).toBeVisible();

        // J and K move the focus a row at a time and the dock follows
        // ("Move through the Inbox with J and K, the docked form following",
        // issue 1110): the click left the keyboard on the row, so K twice
        // reaches the first row and J the second, wherever the two sit.
        const rows = page.locator('[data-inbox] li[data-item-row]');
        // The click moved the keyboard into the form; Escape in its field hands it back to the row, the form staying open.
        await expect(titleBox(page)).toBeFocused();
        await titleBox(page).press('Escape');
        await expect(itemRow(page, next)).toBeFocused();
        await expect(form(page)).toBeVisible();
        await page.keyboard.press('k');
        await page.keyboard.press('k');
        await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
        await expect(rows.nth(0)).toBeFocused();
        await page.keyboard.press('j');
        await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
        await itemRow(page, next).click();
        await expect(titleBox(page)).toHaveValue(next);

        // A capture moves it again and leaves the keyboard in the capture
        // box, so a run of notes can be typed one after another: real focus,
        // and a real dialog that would otherwise take it.
        const captured = uniqueTitle('Capture follow');
        await openCapture(page, isMobile);
        await captureBox(page).fill(captured);
        await captureBox(page).press('ControlOrMeta+Enter');
        followedTo = captured;
        await expect(titleBox(page)).toHaveValue(captured);
        await expect(captureBox(page)).toBeFocused();
        // Closed before the row is looked at: the window makes what is behind
        // it inert, and a row behind it is not one a walk can ask about.
        await closeCapture(page, isMobile);
        await expect(itemRow(page, captured)).toHaveAttribute('aria-current', 'true');

        // One open form changing its Item, so Back leaves the page rather than
        // stepping back through the rows it has followed.
        await page.goBack();
        await expect(form(page)).toHaveCount(0);
        await openItem(page, captured, isMobile);

        // Each field as it is finished, on the item the dock has followed to.
        const prioritised = answeredTo('set_priority');
        await priorityFlag(page, 'High').click();
        await prioritised;

        const titled = answeredTo('set_title');
        await titleBox(page).fill(`${captured} edited`);
        await titleBox(page).press('Tab');
        await titled;
        await expect(page.getByRole('status')).toContainText('Changed the title');

        // The last change, taken back - the bar offers one step, so the
        // priority stays, and so does the rename the row click wrote on its
        // way out, which is what tells this apart from an Undo that reached
        // the wrong change.
        const undone = answeredTo('set_title');
        await press(page.getByRole('status').getByRole('button', { name: 'Undo' }), isMobile);
        await undone;
        await expect(titleBox(page)).toHaveValue(captured);
        await expect(itemRow(page, renamed)).toBeVisible();

        // Its Panels are listed and changed in the form itself ("List and
        // change an Item's Panels in its form", issue 1106): one picked in the
        // docked form is filed at once and shows the row on that Panel, and the
        // ✕ on its last Panel puts it back in the Inbox. Only a browser proves
        // the row is really drawn on the Panel beside the dock.
        await press(form(page).getByRole('textbox', { name: 'Find a Panel to file on' }), isMobile);
        await page.getByRole('searchbox', { name: 'Find a Panel to file on' }).fill('Panel 1');
        await press(
          // Named with its Dashboard, as every Dashboard has a Panel 1 (and `Panel 10` begins the same).
          form(page).getByRole('list', { name: 'Panels to file on' }).getByRole('button', { name: /^Panel 1\s*(?:.+ ▸ )?Dashboard 1$/ }),
          isMobile,
        );
        await expect(form(page).getByRole('group', { name: 'On panels' }).getByText('Panel 1')).toBeVisible();
        await expect(page.getByRole('region', { name: 'Panel 1' }).getByText(captured)).toBeVisible();
        await expect(inbox(page).getByText(captured)).toHaveCount(0);
        await press(form(page).getByRole('button', { name: 'Remove from Panel 1' }), isMobile);
        await expect(inbox(page).getByText(captured)).toBeVisible();

        // One key acts on the focused row and the focus moves on ("Act on the
        // focused Inbox row with one key, and move on", issue 1111): nothing
        // here has a proposal to take (no model is reached in this tier), so
        // Enter says so; M then a Panel files the row there, the keyboard and
        // the dock land on the row left behind, and Z brings it back to both.
        const filing = inbox(page).locator('li[data-item-row]').filter({ hasText: captured });
        await filing.focus();
        await page.keyboard.press('Enter');
        await expect(inbox(page).getByRole('alert')).toContainText('Nothing was suggested');
        await expect(filing).toBeVisible();
        const filed = answeredTo('move_item_to_panel');
        await page.keyboard.press('m');
        await panelInPicker(page.getByRole('dialog', { name: /^File “/ }), 'Dashboard 1', 'Panel 1').click();
        await filed;
        await expect(filing).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'Panel 1' }).getByText(captured)).toBeVisible();
        await expect(inbox(page).locator('li[data-item-row]:focus')).toHaveCount(1);
        await expect(titleBox(page)).not.toHaveValue(captured);
        const back = answeredTo('move_item_to_panel');
        await page.keyboard.press('z');
        await back;
        await expect(filing).toBeFocused();
        await expect(titleBox(page)).toHaveValue(captured);

        // Shift+J extends the selection from the focused row and Enter files
        // each picked Item on its own proposal ("Accept the proposals of a
        // selection with Enter", issue 1112). Nothing here has a proposal (no
        // model is reached in this tier), so the bar says that and nothing
        // moves; which Panel each lands on is the unit suite's
        // (InboxTriageKeys.test.tsx). A plain J then goes back to the one row.
        const before = await rows.count();
        await rows.nth(0).focus();
        await page.keyboard.press('Shift+J');
        await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('status')).toContainText('had a suggestion');
        await expect(rows).toHaveCount(before);
        await rows.nth(1).focus();
        await page.keyboard.press('j');
        await expect(page.getByText('2 selected', { exact: true })).toHaveCount(0);

        // Closing keeps a box still holding the cursor.
        const closing =answeredTo('set_description');
        await theEditorIsThere(page);
        await descriptionBox(page).fill('Written, cursor still there');
        await press(form(page).getByRole('button', { name: 'Close' }), isMobile);
        await closing;
        await expect(form(page)).toHaveCount(0);

        // Opened only once the server's own copy has been read back: a reload
        // first paints from what this browser stored, which cannot yet hold a
        // write made a moment before, and the form fills once from whichever
        // copy it is opened on.
        const readBack = page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            /\/v1\/workspaces\/[^/]+\/snapshot$/.test(new URL(response.url()).pathname),
        );
        await page.reload();
        await readBack;
        await expect(inbox(page)).toBeVisible();
        await openItem(page, captured, isMobile);
        await expect(priorityFlag(page, 'High')).toHaveAttribute('aria-pressed', 'true');
        await expect(titleBox(page)).toHaveValue(captured);
        await theEditorIsThere(page);
        await expect(descriptionBox(page)).toHaveText('Written, cursor still there');

        // And it stays open across this workspace's dashboards - through the
        // `+`, which switches to the dashboard it makes, and through a tab,
        // both ways.
        await openAddDashboard(page, isMobile);
        await page.getByLabel('Name of the new dashboard').fill(anotherDashboard);
        await page.getByLabel('Name of the new dashboard').press('Enter');
        await expect(dashboardTab(page, anotherDashboard)).toHaveClass(/(^|\s)active(\s|$)/);
        await expect(titleBox(page)).toHaveValue(captured);
        await openDashboard(page, 'Dashboard 1', isMobile);
        await expect(titleBox(page)).toHaveValue(captured);
        await openDashboard(page, anotherDashboard, isMobile);
        await expect(titleBox(page)).toHaveValue(captured);
        expect(new URL(page.url()).searchParams.get('item')).not.toBeNull();

        // And lets go at the workspace boundary, which the walk leaves by.
        await switchTo(page, STARTING_WORKSPACE, isMobile);
        await expect(form(page)).toHaveCount(0);
        await switchTo(page, home, isMobile);
        await expect(dashboardTab(page, anotherDashboard)).toBeVisible();
        await expect(form(page)).toHaveCount(0);
      } finally {
        // Put back for every other walk sharing this account, best effort so
        // a failure above is reported as itself. The form may not be open by
        // now, so it is reopened - docked, as the account has it - to centre
        // it.
        if (!(await form(page).count().catch(() => 0))) {
          await openItem(page, followedTo, isMobile).catch(() => {});
        }
        await putItBackCentered(page, isMobile);
      }
      // Put back for every other walk sharing this account.
      await arrange(page, 'delete_workspace', { workspaceId: workspace.id });
    });

  });

  test.describe('the Panel list under On panels floats over the fields below it', () => {
    test('opens over the fields without moving them, and a picked option is added', async ({ page, isMobile }) => {
      const thought = uniqueTitle('On panels floats');
      await openInboxHolding(page, isMobile, [thought]);
      await openItem(page, thought, isMobile);
      const panels = form(page).getByRole('group', { name: 'On panels' });
      // What the form's scrolling part holds: a list drawn in the flow adds its own height here.
      const held = () => form(page).locator('.overflow-y-auto').first().evaluate((node) => node.scrollHeight);
      const title = await titleBox(page).boundingBox();
      // The line the field is on grows when the list is drawn in it, and pushes what is below it down.
      const line = await panels.boundingBox();
      const before = await held();
      await press(form(page).getByRole('textbox', { name: 'Find a Panel to file on' }), isMobile);
      const list = form(page).getByRole('list', { name: 'Panels to file on' });
      await expect(list).toBeVisible();
      expect(await held(), 'the list grew the form').toBe(before);
      expect(await titleBox(page).boundingBox(), 'a field moved').toEqual(title);
      expect(await panels.boundingBox(), 'the On panels line grew for the list').toEqual(line);
      await press(list.getByRole('button').first(), isMobile);
      await expect(panels.getByRole('button', { name: /^Remove from / })).toBeVisible();
    });

    test('with the field near the foot of the centred form the whole list shows and its last option can be picked', async ({ page, isMobile }) => {
      test.skip(isMobile, 'a phone opens the form as a page, which does not cut the list off');
      // A short window, so the form is as tall as the screen and the field is near its foot.
      await page.setViewportSize({ width: 1280, height: 720 });
      const thought = uniqueTitle('On panels near the foot');
      await openFirstWorkspace(page, isMobile);
      const workspace = await giveAWorkspace(page, uniqueTitle('Near the foot'));
      await giveToTheInbox(page, [thought], workspace);
      await page.reload();
      await switchTo(page, workspace.name, isMobile);
      await giveAnEmptyDashboard(page, 'Shelves', ['Shelf 1', 'Shelf 2', 'Shelf 3', 'Shelf 4', 'Shelf 5', 'Shelf 6']);
      await page.reload();
      await openItem(page, thought, isMobile);

      const field = form(page).getByRole('textbox', { name: 'Find a Panel to file on' });
      await field.scrollIntoViewIfNeeded();
      // Scrolled until the form's own scrolling part can go no further, which puts the field as near its foot as it gets.
      await form(page).locator('.overflow-y-auto').first().evaluate((node) => (node.scrollTop = node.scrollHeight));
      await press(field, isMobile);
      const list = form(page).getByRole('list', { name: 'Panels to file on' });
      await expect(list).toBeVisible();
      const [around, inside] = await Promise.all([form(page).boundingBox(), list.boundingBox()]);
      expect(inside!.y, 'the list starts above the form').toBeGreaterThanOrEqual(around!.y);
      expect(inside!.y + inside!.height, 'the list is cut off by the form’s foot').toBeLessThanOrEqual(around!.y + around!.height);
      const last = list.getByRole('button').last();
      const name = (await last.locator('span').first().innerText()).trim();
      await press(last, isMobile);
      await expect(form(page).getByRole('group', { name: 'On panels' }).getByText(name)).toBeVisible();
    });
  });
});

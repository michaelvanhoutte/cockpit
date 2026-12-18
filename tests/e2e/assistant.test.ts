import { giveToTheInbox } from './support/arrange';
import { expect, inbox, itemRow, openFirstWorkspace, press, test, uniqueTitle } from './support/app';

/**
 * A browser test for the streamed connection: a reply's words go from the
 * Worker's own object through the dev server to the page, a connection none of
 * the faster tests goes through. Claude is the stand-in
 * (apps/api/src/ai/assistant-stand-in.ts); what the chat does with each answer is
 * apps/web/tests/unit/assistant/Assistant.test.tsx.
 */
test.describe('Assistant', () => {
  test.describe('you ask beside the Dashboard and the answer is still there after a reload', () => {
    test('a column at a desk and the whole screen on a phone, with the answer streamed in and kept', async ({ page, isMobile }) => {
      await openFirstWorkspace(page, isMobile);
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      const assistant = page.getByRole('complementary', { name: 'Assistant' });
      // Both projects sign in as one person, who may have a conversation from the other.
      await assistant.getByRole('button', { name: 'New conversation' }).click();
      await expect(assistant.getByText(/What can I do for you/)).toBeVisible();

      const [column, screen] = [(await assistant.boundingBox())!, page.viewportSize()!];
      if (isMobile) expect(column).toMatchObject({ x: 0, y: 0, width: screen.width, height: screen.height });
      else expect(column.width).toBeLessThan(screen.width / 2);

      const question = uniqueTitle('What is here');
      await assistant.getByRole('textbox', { name: 'Message to the assistant' }).fill(question);
      await assistant.getByRole('button', { name: 'Send' }).click();
      const answer = assistant.getByRole('article').last();
      await expect(answer).toContainText('Looked through your Items');
      await expect(answer).toContainText('Written by the stand-in');
      await expect(assistant.getByRole('log')).toHaveAttribute('aria-busy', 'false');
      const said = await answer.textContent();

      await page.reload();
      await expect(assistant.getByRole('article').last()).toHaveText(said!);
    });
  });

  test.describe('an Item opens beside the chat, not over it', () => {
    test('docked, with the chat and the form both typed in, its row following a change the chat made, and as the account chose once the chat is closed', async ({ page, isMobile }) => {
      test.skip(isMobile, 'on a phone the chat closes when an Item opens, which is a screen test (apps/web/tests/unit/assistant/AssistantHere.test.tsx)');
      await page.setViewportSize({ width: 1440, height: 900 });
      await openFirstWorkspace(page, isMobile);
      const title = uniqueTitle('Beside the chat');
      await giveToTheInbox(page, [title]);
      await page.reload();
      await expect(inbox(page)).toBeVisible();
      const assistant = page.getByRole('complementary', { name: 'Assistant' });
      if (!(await assistant.isVisible())) await page.getByRole('button', { name: 'Assistant', exact: true }).click();

      await press(itemRow(page, title).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      const form = page.getByRole('dialog');
      await expect(form).toBeVisible();

      const [chat, item] = [(await assistant.boundingBox())!, (await form.boundingBox())!];
      // Beside each other and not over: the chat ends where the form begins, and the form is against the edge.
      expect(Math.round(chat.x + chat.width)).toBeLessThanOrEqual(Math.round(item.x));
      expect(Math.round(item.x + item.width)).toBe(1440);
      await expect(form.getByRole('button', { name: /^(Dock|Center)$/ })).toHaveCount(0);

      // Below 1920 px the Dashboard gives way to the chat and the Item, and the form keeps the width it would have alone.
      await expect(inbox(page)).toBeHidden();
      expect(item.width).toBe(896);
      await page.setViewportSize({ width: 1280, height: 800 });
      const narrow = (await form.boundingBox())!;
      // What a chat of its normal width (420 px) leaves, not half of it, and nothing of the form clipped.
      expect(narrow.width).toBeGreaterThan(800);
      expect(await form.evaluate((box) => box.scrollWidth <= box.clientWidth)).toBe(true);
      await page.setViewportSize({ width: 1440, height: 900 });

      // Both can be typed in, which a form that took the keyboard from the chat would not allow.
      const message = assistant.getByRole('textbox', { name: 'Message to the assistant' });
      await message.fill('Half a question');
      await form.getByRole('textbox', { name: 'Title' }).fill(`${title} edited`);
      await message.press('End');
      await page.keyboard.type(' and the rest');
      await expect(message).toHaveValue('Half a question and the rest');
      await expect(form.getByRole('textbox', { name: 'Title' })).toHaveValue(`${title} edited`);

      // Closing the Item brings the Dashboard back beside the chat.
      await form.getByRole('button', { name: 'Close' }).click();
      await expect(form).toBeHidden();
      await expect(inbox(page)).toBeVisible();
      await expect(assistant).toBeVisible();

      // A change the assistant makes reaches the row on the Dashboard as one made in the app does.
      await message.fill(`Rename "${title} edited" to "${title} renamed"`);
      await assistant.getByRole('button', { name: 'Send' }).click();
      await expect(itemRow(page, `${title} renamed`)).toBeVisible();
      await expect(assistant.getByRole('article').last()).toContainText(`${title} renamed`);
      await press(itemRow(page, `${title} renamed`).getByRole('button', { name: 'Item actions' }), isMobile);
      await press(page.getByRole('menuitem', { name: 'Open' }), isMobile);
      await expect(form).toBeVisible();

      // With the chat closed the Item is the form it is today: it offers to be docked or centered again.
      await assistant.getByRole('button', { name: 'Close the assistant' }).click();
      await expect(assistant).toBeHidden();
      await expect(form.getByRole('button', { name: /^(Dock|Center)$/ })).toBeVisible();
      await press(form.getByRole('button', { name: 'Cancel' }), isMobile).catch(() => {});
    });
  });
});

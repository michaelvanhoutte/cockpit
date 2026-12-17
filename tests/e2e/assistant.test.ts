import { expect, openFirstWorkspace, test, uniqueTitle } from './support/app';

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
});

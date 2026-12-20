import { resolve } from "node:path";
import { isLinkedWorktree, portsFor } from "../../scripts/lib/ports.mjs";
import { closeSettings, expect, openFirstWorkspace, press, switchTo, test, uniqueTitle } from "./support/app";
import { giveAWorkspace } from "./support/arrange";

const root = resolve(__dirname, "..", "..");
/** The stub the stack runs, which stands in for Gmail's mailbox as well as for Google's sign-in. */
const issuer = `http://127.0.0.1:${portsFor(root, { linked: isLinkedWorktree(root), env: process.env }).e2eIssuer}`;
const MAILBOX = "newsletters@example.com";

/**
 * F3: the digest runs from the page through the real queue, store and made-up Gmail to Items on the Panel, and takes UNREAD
 * off only the emails of the newsletter that was added ("Reading digest: nothing reads the newsletters you added…", issue
 * 2446). What each step stores and refuses is apps/api/tests/integration/digest/making-the-digest.test.ts's; Claude is the
 * local stand-in, so nothing here says whether Claude chooses well.
 */
test.describe("Reading digest", () => {
  test.describe("Turning the digest on makes its first digest, files the stories as Items and marks only the added newsletter's emails read", () => {
    test("shows the first digest being made, then its Items on the new Panel, and leaves every other email unread", async ({ page, isMobile }) => {
      test.skip(isMobile, "a phone has no Reading digest page");
      await openFirstWorkspace(page, isMobile);
      const workspace = uniqueTitle("Morning digest");
      await giveAWorkspace(page, workspace);
      await page.reload();
      await switchTo(page, workspace, isMobile);
      const workspaceId = new URL(page.url()).pathname.split("/")[2]!;
      await page.goto(`/v1/workspaces/${workspaceId}/connections/gmail/connect?choice=star`);
      // The made-up Google lists two people and takes any other address, which is how this mailbox holds newsletters.
      await page.getByPlaceholder("somebody@example.com").fill(MAILBOX);
      await page.getByRole("button", { name: "Continue" }).click();

      // Connecting comes back to Settings, open on Connections.
      const settings = page.getByRole("dialog", { name: "Settings" });
      await press(settings.getByRole("button", { name: "Reading digest", exact: true }), isMobile);
      await expect(settings.getByRole("heading", { name: "Reading digest", exact: true })).toBeVisible();
      const list = settings.getByRole("list", { name: "Newsletters" });
      const added = list.getByRole("button", { name: /^Add The Daily Sample/ });
      await expect(added).toBeVisible();
      await press(added, isMobile);
      await settings.getByRole("textbox", { name: /What you want to read/ }).fill("practical experience with coding agents");
      await press(settings.getByRole("button", { name: "Turn on" }), isMobile);

      // The first digest is under way, and then it says what it made.
      await expect(settings.getByText(/The first digest is being made|Last digest: today, \d+ stor/)).toBeVisible();
      await expect(settings.getByText(/Last digest: today, \d+ stor/)).toBeVisible({ timeout: 60_000 });
      await closeSettings(page, isMobile);

      // Items arrive on the Panel without a reload, one of them with its story's words.
      await expect(page.getByText("Open-source toolkit gives AI agents a sandboxed shell", { exact: true })).toBeVisible();
      await expect(page.locator("[data-story-line]", { hasText: "The Daily Sample" }).first()).toBeVisible();

      // The digest Panel's header link reads whole at the Panel's own width, also while the Panel's controls show on hover and take the room
      // the header's words had, where the name gives way instead (only a browser knows widths).
      const link = page.locator("[data-panel-cell]").getByRole("button", { name: "Reading digest", exact: true });
      await expect(link).toBeVisible();
      await link.hover();
      const drawn = await link.evaluate((el) => {
        const group = el.closest("[data-panel-cell]")!.querySelector('[aria-label="Group by"]')!;
        return { cut: el.scrollWidth > el.clientWidth, clearOfControls: el.getBoundingClientRect().right <= group.getBoundingClientRect().left };
      });
      expect(drawn).toEqual({ cut: false, clearOfControls: true });
      // A Panel too narrow for it has none, rather than a cut one.
      await page.setViewportSize({ width: 1000, height: 720 });
      await expect(link).toBeHidden();

      const changed = (await (await fetch(`${issuer}/gmail-stub/modified?email=${MAILBOX}`)).json()) as { message?: string; removeLabelIds?: string[]; addLabelIds?: string[] }[];
      expect(changed.length).toBeGreaterThan(0);
      for (const one of changed) {
        expect(one.message, "only one email at a time is changed").toBeDefined();
        expect(one.removeLabelIds).toEqual(["UNREAD"]);
        expect(one.addLabelIds ?? []).toEqual([]);
      }
      // The ordinary mail the made-up mailbox holds (ids ending 11 to 14) is never touched.
      expect(changed.map((one) => one.message).filter((id) => /e7(11|12|13|14)$/.test(id ?? "")).length).toBe(0);
    });
  });
});

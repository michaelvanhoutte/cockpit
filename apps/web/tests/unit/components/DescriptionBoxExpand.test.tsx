import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DescriptionBox } from "../../../src/components/DescriptionBox";

/**
 * F1: Expand draws the description as the whole window and gives it back with
 * what was typed kept and nothing saved ("Description notebook: a long
 * description has no room to write and no way to jump between sections", issue
 * 1960). Driven against the real editor, since what is kept is the editor's own
 * text; a form's Save is not here because it never ran.
 */
function AForm({
  onAPage = false,
  saved,
}: {
  onAPage?: boolean;
  saved: string[];
}) {
  const [text, setText] = useState("First note");
  return (
    <div>
      <DescriptionBox
        value={text}
        onChange={setText}
        editable
        onAPage={onAPage}
        expandable={{ title: "Northwind Labs", status: "Interviewing" }}
        newSection={{ place: "bottom", heading: () => "Call" }}
      />
      <output aria-label="Draft">{text}</output>
      <button type="button" onClick={() => saved.push(text)}>
        Save
      </button>
    </div>
  );
}

/**
 * The Expand button, once the editor's chunk has arrived: a run with no transform cache yet (a fresh worktree, as the
 * merge re-check uses) can take past the default second to load it.
 */
const expandButton = () =>
  screen.findByRole("button", { name: "Expand description" }, { timeout: 10_000 });

describe("Item editing", () => {
  describe("Expand", () => {
    it("shows the title and status, types into the full window, and Escape gives back the form with the text kept and nothing saved", async () => {
      const saved: string[] = [];
      render(<AForm saved={saved} />);
      const user = userEvent.setup();

      await user.click(
        await expandButton(),
      );
      const window = await screen.findByRole("dialog", { name: "Notebook" });
      expect(window).toHaveTextContent("Northwind Labs");
      expect(window).toHaveTextContent("Interviewing");
      await user.click(
        await screen.findByRole("button", { name: "+ New section" }),
      );
      await user.keyboard("and more");
      await user.keyboard("{Escape}");

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByLabelText("Draft")).toHaveTextContent("and more");
      expect(
        await screen.findByRole("textbox", { name: "Description" }),
      ).toHaveTextContent("and more");
      expect(saved).toEqual([]);
    });

    it("comes back with the Back to form button too", async () => {
      render(<AForm saved={[]} />);
      const user = userEvent.setup();

      await user.click(
        await expandButton(),
      );
      await user.click(
        await screen.findByRole("button", { name: /Back to form/ }),
      );

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        await expandButton(),
      ).toBeInTheDocument();
    });

    it("closes the full window for good when the form can no longer expand", async () => {
      const { rerender } = render(<AForm saved={[]} />);
      const user = userEvent.setup();
      await user.click(
        await expandButton(),
      );
      await screen.findByRole("dialog", { name: "Notebook" });

      rerender(<AForm onAPage saved={[]} />);
      expect(screen.queryByRole("dialog")).toBeNull();
      rerender(<AForm saved={[]} />);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("is not offered on a phone", async () => {
      render(<AForm onAPage saved={[]} />);

      await screen.findByRole("textbox", { name: "Description" });
      expect(
        screen.queryByRole("button", { name: "Expand description" }),
      ).toBeNull();
    });
  });
});

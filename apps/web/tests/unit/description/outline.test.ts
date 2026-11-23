import { describe, expect, it } from "vitest";
import { Schema } from "@milkdown/prose/model";
import { currentSection, outlineOf } from "../../../src/description/outline";

/**
 * F1: which headings the Sections outline lists and which one is current
 * ("Description notebook: a long description has no room to write and no way to
 * jump between sections", issue 1960). Pure over a document and some numbers;
 * the editor that draws them is in RichDescription.test.tsx.
 */
const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    heading: {
      group: "block",
      content: "text*",
      attrs: { level: { default: 2 } },
    },
    text: {},
  },
});

const heading = (level: number, text: string) =>
  schema.nodes.heading!.create({ level }, text ? schema.text(text) : undefined);
const paragraph = (text: string) =>
  schema.nodes.paragraph!.create(null, schema.text(text));
const doc = (...blocks: ReturnType<typeof heading>[]) =>
  schema.nodes.doc!.create(null, blocks);

describe("Item editing", () => {
  describe("Sections outline", () => {
    describe("lists the headings in order, indented by level, once there are two", () => {
      it.each([
        { situation: "no headings", blocks: [paragraph("Just text")] },
        {
          situation: "one heading",
          blocks: [heading(2, "Only"), paragraph("Text")],
        },
      ])("is no outline for $situation", ({ blocks }) => {
        expect(outlineOf(doc(...blocks))).toEqual([]);
      });

      it("lists two level-2 headings, both at the left", () => {
        const listed = outlineOf(
          doc(
            heading(2, "21 Nov 2026"),
            paragraph("x"),
            heading(2, "12 Nov 2026"),
          ),
        );

        expect(listed.map(({ text, depth }) => [text, depth])).toEqual([
          ["21 Nov 2026", 0],
          ["12 Nov 2026", 0],
        ]);
      });

      it("indents a level-3 under the level-2 before it", () => {
        const listed = outlineOf(
          doc(
            heading(2, "Intro call"),
            heading(3, "Recorded notes"),
            heading(2, "Second"),
          ),
        );

        expect(listed.map(({ text, depth }) => [text, depth])).toEqual([
          ["Intro call", 0],
          ["Recorded notes", 1],
          ["Second", 0],
        ]);
      });

      it("follows an edit: a heading renamed is listed under its new words", () => {
        const before = outlineOf(doc(heading(2, "A"), heading(2, "B")));
        const after = outlineOf(doc(heading(2, "A"), heading(2, "B, renamed")));

        expect([before[1]!.text, after[1]!.text]).toEqual(["B", "B, renamed"]);
      });

      it("leaves out a heading of only spaces, and counts the rest without it", () => {
        expect(
          outlineOf(doc(heading(2, "A"), heading(2, "   "), paragraph("x"))),
        ).toEqual([]);
        expect(
          outlineOf(
            doc(heading(2, "A"), heading(2, "   "), heading(2, "B")),
          ).map(({ text }) => text),
        ).toEqual(["A", "B"]);
      });
    });

    describe("follows what is in view", () => {
      it("is the last heading that has reached the reading line", () => {
        expect(currentSection([-300, -20, 400], 24)).toBe(1);
      });

      it("is the first while none has reached it", () => {
        expect(currentSection([120, 500], 24)).toBe(0);
      });
    });
  });
});

import { describe, expect, it } from 'vitest';
import { attachmentFromCommand, attachmentR2Key, inGroupsOf, pdfPages } from '../../../src/domain/attachments.js';

describe('Item editing', () => {
  describe("a file attached to an item is stored under an account- and item-scoped key", () => {
    it('joins the account, the item and the attachment, in that order', () => {
      expect(attachmentR2Key('tenant-default', 'item-1', 'attachment-1')).toBe(
        'tenant-default/item-1/attachment-1',
      );
    });
  });

  describe('the row an attached file writes', () => {
    it('carries what was attached, addressed at the key its bytes are stored under', () => {
      const row = attachmentFromCommand(
        {
          commandId: 'command-1',
          issuedAt: '2026-09-16T10:00:00.000Z',
          workspaceId: 'ws-1',
          attachmentId: 'attachment-1',
          itemId: 'item-1',
          filename: 'receipt.png',
          size: 1024,
          contentType: 'image/png',
        },
        'tenant-default',
      );

      expect(row).toEqual({
        id: 'attachment-1',
        tenantId: 'tenant-default',
        itemId: 'item-1',
        r2Key: 'tenant-default/item-1/attachment-1',
        filename: 'receipt.png',
        size: 1024,
        contentType: 'image/png',
        createdAt: '2026-09-16T10:00:00.000Z',
      });
    });
  });

  describe("resetting the guest account cleans up R2 in groups small enough for one call", () => {
    it.each([
      { situation: 'nothing to clean up', count: 0, sizes: [] },
      { situation: 'fewer than one group', count: 3, sizes: [3] },
      { situation: 'exactly one group', count: 4, sizes: [4] },
      { situation: 'one more than a group holds', count: 5, sizes: [4, 1] },
      { situation: 'exactly two groups', count: 8, sizes: [4, 4] },
    ])('$situation ($count keys) makes groups sized $sizes', ({ count, sizes }) => {
      const keys = Array.from({ length: count }, (_, i) => `key-${i}`);

      const groups = inGroupsOf(keys, 4);

      expect(groups.map((group) => group.length)).toEqual(sizes);
      expect(groups.flat()).toEqual(keys);
    });
  });
});

describe('Assistant', () => {
  describe("a PDF's pages are counted at upload, never fewer than it has", () => {
    const bytes = (...pieces: (string | Uint8Array)[]): Uint8Array => {
      const parts = pieces.map((piece) => (typeof piece === 'string' ? new TextEncoder().encode(piece) : piece));
      const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
      parts.reduce((at, part) => (whole.set(part, at), at + part.length), 0);
      return whole;
    };
    const deflated = async (text: string | Uint8Array) =>
      new Uint8Array(await new Response(new Blob([typeof text === 'string' ? text : (text as Uint8Array<ArrayBuffer>)]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const packed = (filter: string, inside: Uint8Array) =>
      bytes(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n5 0 obj\n<< /Type /ObjStm /N 3 /First 12 /Filter ${filter} /Length ${inside.length} >>\nstream\n`, inside, '\nendstream\nendobj\n%%EOF\n');

    it('counts the page objects of a plain PDF, or its page tree where that says more', async () => {
      const page = '<< /Type /Page /Parent 2 0 R >>\n';
      expect(await pdfPages(bytes(`%PDF-1.4\n<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>\n${page}${page}${page}`))).toBe(3);
      expect(await pdfPages(bytes(`%PDF-1.4\n<< /Count 40 /Type /Pages /Kids [3 0 R] >>\n${page}`))).toBe(40);
    });

    it('counts the pages packed in object streams', async () => {
      const inside = await deflated('3 0 4 40 << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> << /Type /Page >> << /Type /Page >>');
      expect(await pdfPages(packed('/FlateDecode', inside))).toBe(2);
    });

    it('cannot tell where an object stream is packed another way, does not unpack, or unpacks past what it reads', async () => {
      const inside = await deflated('<< /Type /Page >>');
      expect(await pdfPages(packed('/LZWDecode', inside))).toBeNull();
      expect(await pdfPages(packed('/FlateDecode', new Uint8Array([1, 2, 3, 4])))).toBeNull();
      expect(await pdfPages(packed('/FlateDecode', await deflated(new Uint8Array(11 * 1024 * 1024))))).toBeNull();
      expect(await pdfPages(bytes('%PDF-1.4\nnothing that names a page'))).toBeNull();
    });

    // Read the way it was before, each of these took minutes: every mark was looked for to the end of the file.
    it('reads a 10 MB file made of marks with nothing to close them in one pass', async () => {
      const made = (mark: string) => bytes(`%PDF-1.7\n${mark.repeat(Math.floor((10 * 1024 * 1024) / mark.length))}`);
      const started = performance.now();

      expect(await pdfPages(made('/Type/Pages '))).toBeNull();
      expect(await pdfPages(made('<</Type/ObjStm '))).toBeNull();
      expect(await pdfPages(made('<</Type/Pages /Count 1 '))).toBeNull();

      expect(performance.now() - started).toBeLessThan(4_000);
    });
  });
});

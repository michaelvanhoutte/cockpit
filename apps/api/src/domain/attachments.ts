import type { AddAttachmentCommand } from '@cockpit/shared';

/**
 * The R2 object key one attachment's bytes are stored under - account- and
 * item-scoped, the shape issue 441's own upload test case asks for.
 * Deterministic from the three ids alone, so nothing has to look it up
 * before naming it: the upload route computes this same key once before
 * writing to R2 (`apps/api/src/http/app.ts`) and once again here, for the
 * row that remembers it.
 */
export function attachmentR2Key(tenantId: string, itemId: string, attachmentId: string): string {
  return `${tenantId}/${itemId}/${attachmentId}`;
}

/**
 * Where the files of the assistant's conversation are kept in the same bucket
 * ("Assistant: a photo of a whiteboard or a PDF has to be typed over before it
 * can become Items: let the chat take pictures and PDFs", issue 2411): under the
 * account and a name no Item has, since an Item's id is a UUID, so nothing that
 * lists or deletes an Item's files reaches them, nor the other way round.
 */
export function conversationFilesPrefix(tenantId: string): string {
  return `${tenantId}/assistant/`;
}

/** The `n`th file of the message the reply `replyId` answers. */
export function conversationFileKey(tenantId: string, replyId: string, n: number): string {
  return `${conversationFilesPrefix(tenantId)}${replyId}/${n}`;
}

/**
 * Where an attachment's thumbnail copy is stored: beside the original, under
 * its key and a fixed suffix ("Item form: there is no way to mark which image
 * stands for an Item", issue 1863). A pick again writes the same object.
 */
export function thumbnailR2Key(r2Key: string): string {
  return `${r2Key}.thumbnail`;
}

/** One row of `attachments` (`accounts/schema.ts`), from the command that creates it. */
export interface AttachmentRow {
  id: string;
  tenantId: string;
  itemId: string;
  r2Key: string;
  filename: string;
  size: number;
  contentType: string;
  createdAt: string;
}

/**
 * What the download route reads (`apps/api/src/http/app.ts`) - an
 * `AttachmentRow` cut down to what serving the file back needs, named once
 * here and imported everywhere it is passed across a layer: `repo.ts`,
 * `store.ts`, `rpc.ts` and `index.ts`, the same way the other account-wide
 * types are.
 */
export type AttachmentForDownload = Pick<
  AttachmentRow,
  'id' | 'itemId' | 'r2Key' | 'filename' | 'contentType'
>;

export function attachmentFromCommand(cmd: AddAttachmentCommand, tenantId: string): AttachmentRow {
  return {
    id: cmd.attachmentId,
    tenantId,
    itemId: cmd.itemId,
    r2Key: attachmentR2Key(tenantId, cmd.itemId, cmd.attachmentId),
    filename: cmd.filename,
    size: cmd.size,
    contentType: cmd.contentType,
    createdAt: cmd.issuedAt,
  };
}

/** Bytes as base64, in slices so a large image does not overflow the argument list of `fromCharCode`. */
export function base64Of(bytes: Uint8Array): string {
  return btoa(oneCharacterPerByte(bytes));
}

/** Bytes as a string of one character each, in slices so a large file does not overflow the argument list of `fromCharCode`. */
function oneCharacterPerByte(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return binary;
}

/** The most bytes the object streams of one PDF are unpacked to while its pages are counted, so a small file cannot unpack to fill the Worker. */
const PDF_UNPACKED_BYTES = 40 * 1024 * 1024;

/**
 * About how many pages a PDF has, **never fewer than it has**, or null where that
 * cannot be told: what the assistant counts a PDF's cost by ("Assistant: a photo
 * of a whiteboard or a PDF has to be typed over before it can become Items: let
 * the chat take pictures and PDFs"). The more of each page object and page tree
 * count, looked for in the file and in the object streams most writers pack them
 * in. A file saved over several times can count a page more than once. One whose
 * object streams cannot be unpacked (encrypted, another filter, too large) is null.
 */
export async function pdfPages(bytes: Uint8Array): Promise<number | null> {
  const text = oneCharacterPerByte(bytes);
  const found = [pagesIn(text)];
  let unpacked = 0;
  let streams = 0;
  for (const packed of objectStreamsIn(text)) {
    streams += 1;
    if (packed === null) return null;
    const inside = await inflated(bytes.subarray(packed.from, packed.to), PDF_UNPACKED_BYTES - unpacked);
    if (inside === null) return null;
    unpacked += inside.length;
    found.push(pagesIn(oneCharacterPerByte(inside)));
  }
  // An object stream not found where it is named could hold pages not counted.
  if (streams !== (text.match(/\/Type\s*\/ObjStm(?![A-Za-z])/g)?.length ?? 0)) return null;
  const pages = Math.max(found.reduce((sum, one) => sum + one.leaves, 0), ...found.map((one) => one.counted));
  return pages > 0 ? pages : null;
}

/** The page objects in some of a PDF, and the largest count a page tree there gives. */
function pagesIn(text: string): { leaves: number; counted: number } {
  const leaves = text.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  const counted = [...text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map((match) => Number(match[1] ?? match[2]));
  return { leaves, counted: Math.max(0, ...counted) };
}

/** Where each object stream's bytes are, or null for one packed in a way this does not unpack. */
function* objectStreamsIn(text: string): Generator<{ from: number; to: number } | null> {
  for (const match of text.matchAll(/<<((?:(?!<<|>>)[\s\S])*?\/Type\s*\/ObjStm[\s\S]*?)>>\s*stream\r?\n/g)) {
    const dictionary = match[1]!;
    if (!/\/Filter\s*\/FlateDecode(?![A-Za-z])/.test(dictionary) || /\/DecodeParms/.test(dictionary)) {
      yield null;
      continue;
    }
    const from = match.index + match[0].length;
    const end = text.indexOf('endstream', from);
    if (end === -1) {
      yield null;
      continue;
    }
    // The end of line before `endstream` is not part of the stream.
    let to = end;
    if (text[to - 1] === '\n') to -= 1;
    if (text[to - 1] === '\r') to -= 1;
    yield { from, to };
  }
}

/** Deflated bytes unpacked, or null where they cannot be or would pass `most` bytes. */
async function inflated(bytes: Uint8Array, most: number): Promise<Uint8Array | null> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > most) {
        await reader.cancel();
        return null;
      }
      pieces.push(value);
    }
  } catch {
    return null;
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}

/**
 * Splits `items` into groups of at most `size`, order kept - what
 * `resetGuest` chunks a guest's orphaned R2 keys to (`store.ts`), since R2's
 * own bulk `delete()` accepts at most 1000 keys in one call.
 */
export function inGroupsOf<T>(items: readonly T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let from = 0; from < items.length; from += size) {
    groups.push(items.slice(from, from + size));
  }
  return groups;
}

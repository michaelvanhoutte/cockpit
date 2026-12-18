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
 * What every file kept for an account begins with: its Items' files, their
 * thumbnails and the assistant's. The slash is part of it, since one account's
 * name can begin with another's.
 */
export function accountFilesPrefix(tenantId: string): string {
  return `${tenantId}/`;
}

/**
 * Where the files of the assistant's conversation are kept in the same bucket
 * ("Assistant: a photo of a whiteboard or a PDF has to be typed over before it
 * can become Items: let the chat take pictures and PDFs", issue 2411): under the
 * account and a name no Item has, since an Item's id is a UUID, so nothing that
 * lists or deletes an Item's files reaches them, nor the other way round.
 */
export function conversationFilesPrefix(tenantId: string): string {
  return `${accountFilesPrefix(tenantId)}assistant/`;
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

/** The most bytes the object streams of one PDF are unpacked to while its pages are counted, so a small file cannot unpack to fill the Worker's memory. */
const PDF_UNPACKED_BYTES = 10 * 1024 * 1024;

/**
 * About how many pages a PDF has, **never fewer than it has**, or null where that
 * cannot be told: what the assistant counts a PDF's cost by ("Assistant: a photo
 * of a whiteboard or a PDF has to be typed over before it can become Items: let
 * the chat take pictures and PDFs"). The more of each page object and page tree
 * count, looked for in the file and in the object streams most writers pack them
 * in. A file saved over several times can count a page more than once. One whose
 * object streams cannot be unpacked (encrypted, another filter, too large) is null.
 * Every look through the file is one pass, so a file made to be slow to read is not.
 */
export async function pdfPages(bytes: Uint8Array): Promise<number | null> {
  try {
    const text = oneCharacterPerByte(bytes);
    const found = [pagesIn(text)];
    let unpacked = 0;
    for (const packed of objectStreamsIn(text)) {
      // An object stream this cannot read could hold pages not counted.
      if (packed === null) return null;
      const inside = await inflated(bytes.subarray(packed.from, packed.to), PDF_UNPACKED_BYTES - unpacked);
      if (inside === null) return null;
      unpacked += inside.length;
      found.push(pagesIn(oneCharacterPerByte(inside)));
    }
    const pages = Math.max(found.reduce((sum, one) => sum + one.leaves, 0), ...found.map((one) => one.counted));
    return pages > 0 ? pages : null;
  } catch {
    return null;
  }
}

/** The page objects in some of a PDF, and the largest count a page tree there gives: the first `/Count` in its dictionary. */
function pagesIn(text: string): { leaves: number; counted: number } {
  const leaves = text.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  const dictionaryAt = dictionaries(text);
  const count = /\/Count\s+(\d+)/g;
  // The first count at or after where the last tree's dictionary began; those only move on through the file.
  let next: { at: number; value: number } | null = { at: -1, value: 0 };
  let counted = 0;
  for (const tree of text.matchAll(/\/Type\s*\/Pages(?![A-Za-z])/g)) {
    const dictionary = dictionaryAt(tree.index);
    if (dictionary === null) continue;
    if (next !== null && next.at < dictionary.from) {
      count.lastIndex = dictionary.from;
      const match = count.exec(text);
      next = match && { at: match.index, value: Number(match[1]) };
    }
    if (next !== null && next.at < dictionary.to) counted = Math.max(counted, next.value);
  }
  return { leaves, counted };
}

/** Where each object stream's bytes are, or null for one packed or placed in a way this does not unpack. */
function* objectStreamsIn(text: string): Generator<{ from: number; to: number } | null> {
  const dictionaryAt = dictionaries(text);
  const stream = /\s*stream\r?\n/y;
  let after = 0;
  for (const mark of text.matchAll(/\/Type\s*\/ObjStm(?![A-Za-z])/g)) {
    const dictionary = dictionaryAt(mark.index);
    // One inside another dictionary, or inside the bytes of the stream before it, is not read.
    if (dictionary === null || dictionary.holdsAnother || dictionary.from < after) {
      yield null;
      continue;
    }
    const named = text.slice(dictionary.from, dictionary.to);
    if (!/\/Filter\s*\/FlateDecode(?![A-Za-z])/.test(named) || /\/DecodeParms/.test(named)) {
      yield null;
      continue;
    }
    stream.lastIndex = dictionary.to + 2;
    const end = stream.test(text) ? text.indexOf('endstream', stream.lastIndex) : -1;
    if (end === -1) {
      yield null;
      continue;
    }
    // The end of line before `endstream` is not part of the stream.
    let to = end;
    if (text[to - 1] === '\n') to -= 1;
    if (text[to - 1] === '\r') to -= 1;
    after = end;
    yield { from: stream.lastIndex, to };
  }
}

/**
 * Finds the dictionary, `<<` to `>>`, a mark in a PDF stands in, for marks asked
 * about in the order they come in the file: one pass over it in all. Null where
 * the mark is in none.
 */
function dictionaries(text: string): (at: number) => { from: number; to: number; holdsAnother: boolean } | null {
  let read = 0;
  let open = -1;
  let closed = -1;
  let nextOpen = -1;
  let nextClose = -1;
  const firstFrom = (mark: string, at: number): number => {
    const found = text.indexOf(mark, at);
    return found === -1 ? Number.POSITIVE_INFINITY : found;
  };
  return (at) => {
    for (; read < at; read += 1) {
      const code = text.charCodeAt(read);
      if ((code === 60 || code === 62) && text.charCodeAt(read + 1) === code) {
        if (code === 60) open = read;
        else closed = read;
        read += 1;
      }
    }
    if (open === -1 || closed > open) return null;
    if (nextClose < at) nextClose = firstFrom('>>', at);
    if (nextOpen < at) nextOpen = firstFrom('<<', at);
    return nextClose === Number.POSITIVE_INFINITY ? null : { from: open, to: nextClose, holdsAnother: nextOpen < nextClose };
  };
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

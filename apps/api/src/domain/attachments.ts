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
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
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

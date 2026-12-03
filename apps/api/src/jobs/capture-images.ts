import type { Env } from '../env.js';
import { readAttachmentBytes, type Account } from '../accounts/index.js';
import type { ImageToRead } from '../ai/index.js';
import type { AttachmentForDownload } from '../domain/attachments.js';

/**
 * The images of a capture the clean-up reads ("Capture: a captured chat screenshot is never seen by the reading", issue 2149):
 * which of the files a capture announced are read, how long the reading waits for one that has not been uploaded yet, and
 * how they are fetched from the attachment bucket. The decisions are pure and proved at L1; the fetch is the Worker's, proved
 * at L2 against a real bucket.
 */

/** The first this many images of a capture are read, in the order they were announced; later ones stay attachments. */
export const MOST_IMAGES_READ = 3;

/**
 * An image over this is not sent, and nothing resizes it. The model's limit is 5 MB per image **as it is sent**, which is
 * base64, a third larger than the file, so the file's own limit is three quarters of it: one between the two would be
 * refused by the model and fail the whole call, words included.
 */
export const MOST_IMAGE_BYTES = ((5 * 1024 * 1024) / 4) * 3;

/**
 * How long, in seconds, the reading waits before looking again for an image that is not stored yet: one wait per entry, so
 * at most six times and about ten minutes in all, the delays growing. A wait is a message of its own on the queue, so it
 * spends none of the retries a failed call has (`QUEUE_RETRIES`, jobs/index.ts).
 */
export const WAITS_FOR_AN_IMAGE_SECONDS = [5, 15, 40, 100, 200, 240] as const;

/** The types the model reads as images, which are the image types an attachment may be. */
const READABLE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

type ReadableType = (typeof READABLE_TYPES)[number];

const readable = (type: string): type is ReadableType => (READABLE_TYPES as readonly string[]).includes(type);

/**
 * The ids a capture's reading is sent with: its first images among the files it announced, in order, at most three. A PDF, a
 * video or a text file is never one, whatever its place in the list.
 */
export function imagesToRead(files: readonly { id: string; type: string }[] | undefined): string[] {
  return (files ?? [])
    .filter((file) => readable(file.type))
    .slice(0, MOST_IMAGES_READ)
    .map((file) => file.id);
}

/**
 * Whether to look again for images still missing, and after how many seconds: the next wait while one is left, null once
 * every one has been used. Counted by `waited` alone, never by how many times the queue delivered the message, which is what
 * keeps waiting and failing apart.
 */
export function nextWait(waited: number): number | null {
  return WAITS_FOR_AN_IMAGE_SECONDS[waited] ?? null;
}

/** The announced images an account holds a row for, and how many it does not hold one for yet. */
export interface ImagesStored {
  /** The rows of the images that can be read: the Item's own, of a readable type, in the order they were announced. */
  rows: AttachmentForDownload[];
  /** How many announced images are not stored yet. */
  notYet: number;
}

/**
 * Looks up the announced images of one Item in its account, which costs a row each and no bytes, so a reading that is about to
 * wait fetches nothing. **An image is waited for only where the account holds no row for it yet**: the upload writes the bytes
 * first and the row after, so a row means the bytes are there. One that is another Item's, or not a readable type, is left
 * out for good.
 */
export async function imagesStored(account: Account, itemId: string, ids: readonly string[]): Promise<ImagesStored> {
  const rows: AttachmentForDownload[] = [];
  let notYet = 0;
  for (const id of ids.slice(0, MOST_IMAGES_READ)) {
    const attachment = await account.attachmentForDownload(id);
    if (attachment === null) notYet += 1;
    else if (attachment.itemId === itemId && readable(attachment.contentType)) rows.push(attachment);
  }
  return { rows, notYet };
}

/**
 * Fetches the bytes of images `imagesStored` found. One over `MOST_IMAGE_BYTES` is left out, its size read from the object
 * before its bytes are, so it is never read into memory; so is one the bucket has lost.
 */
export async function readImages(env: Env, rows: readonly AttachmentForDownload[]): Promise<ImageToRead[]> {
  const images: ImageToRead[] = [];
  for (const row of rows) {
    const bytes = await readAttachmentBytes(env, row, MOST_IMAGE_BYTES);
    if (bytes === null) continue;
    // The type the bytes show, not the one the upload claimed: the model refuses an image whose bytes are not its stated type,
    // which would fail the whole call. One whose bytes are no readable image is left out.
    const mediaType = typeOfImageBytes(bytes);
    if (mediaType !== null) images.push({ mediaType, base64: base64Of(bytes) });
  }
  return images;
}

/** The readable image type a file's first bytes show, or null where they show none. */
export function typeOfImageBytes(bytes: Uint8Array): ImageToRead['mediaType'] | null {
  const starts = (...head: number[]) => head.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

/** Bytes as base64, in slices so a large image does not overflow the argument list of `fromCharCode`. */
export function base64Of(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

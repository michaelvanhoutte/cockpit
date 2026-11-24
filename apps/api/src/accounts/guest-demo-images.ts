/**
 * The pictures the guest demo ships with ("Guest demo: the seed can't hold
 * whiteboards, stages, nesting, waits, finished or repeating Items, sections or
 * attachments", issue 1972): each one a file and its thumbnail, bundled with
 * the Worker as text so no asset binding or build rule is needed to read them.
 *
 * `resetGuest` (store.ts) copies them into the guest's attachment storage after
 * its transaction commits, under the keys the attachment rows name. **Small on
 * purpose**: together they stay under `GUEST_DEMO_IMAGES_AT_MOST` bytes, since
 * they travel in every deploy of the Worker.
 */

/** The pictures an Item of the seed can be given, by name. */
export const GUEST_DEMO_IMAGE_NAMES = ['parcel-slip'] as const;
export type GuestDemoImageName = (typeof GUEST_DEMO_IMAGE_NAMES)[number];

/** What the pictures may weigh together, thumbnails included. */
export const GUEST_DEMO_IMAGES_AT_MOST = 100 * 1024;

export interface GuestDemoImage {
  /** The file, and the type the attachment row and its object carry. */
  readonly contentType: 'image/png';
  readonly file: Uint8Array;
  /** The small copy that stands for the Item (`thumbnailR2Key`), a PNG too. */
  readonly thumbnail: Uint8Array;
}

const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

export const GUEST_DEMO_IMAGES: Readonly<Record<GuestDemoImageName, GuestDemoImage>> = {
  'parcel-slip': {
    contentType: 'image/png',
    file: bytesOf('iVBORw0KGgoAAAANSUhEUgAAAPAAAACgCAMAAAAFBRFXAAAAD1BMVEX28OHEoGI8NCzIRjT////ckasUAAAA2ElEQVR42u3cKRaAMAxAwbLc/8wIMBh47AmZ7+oY1fJoaF2xGjAwMHAqsCRJkiRpv/7hrjzbcDJgYGBg4PfA44GAgYGBgYFzgSO3Bm8dNYCBgYGBgYGBI4IjXy4CBgYGBrYPAwMDAwMD13pbAgYGrgi+6WNaOXCebQkYGBgYOCL45sul5cCRx9CBgYFzgx/JvzMkSZIkSZIk6dP6tsytz/Prv1gCAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwNHAkuSJEmS5rpiAQMDA6dqAqsUaj00GGWGAAAAAElFTkSuQmCC'),
    thumbnail: bytesOf('iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAMAAADS6oI8AAAAD1BMVEX28OHEoGI8NCzIRjT////ckasUAAAAaklEQVR42u3YwQqAIAyA4aW9/zOLdAksTLfBFv/foZN8h0Fqcjgn7gCRVeVTb6vrY7mAcwhgFdB1Abf5AmwAus0kAsCQjWfwV8D9W5QbmG6ZujOmO0BEQe4H/Sm2LwAAAACAfACRpvR/3xv01hD6Z8JCDwAAAABJRU5ErkJggg=='),
  },
};

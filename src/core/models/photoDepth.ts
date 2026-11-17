/** Signed photo-space Z, in oriented image short-side units, +Z toward viewer.
 * The old positive range remains valid, including its upper endpoint. */
export const PHOTO_DEPTH_MIN = -0.66;
export const PHOTO_DEPTH_MAX = 2;

export function isPhotoDepth(value: unknown): value is number {
  // Native archives store Float32. Its representation of -0.66 is slightly lower
  // than the JS literal; accept that exact endpoint when reopening a native save.
  return typeof value === 'number' && Number.isFinite(value) && value >= Math.fround(PHOTO_DEPTH_MIN) && value <= PHOTO_DEPTH_MAX;
}

/** Phone photos are 4-12 MB; for the report and the site record 2048 px on the long side is plenty (roughly 0.4-0.8 MB). */
export const MAX_SIDE_PX = 2048;
const JPEG_QUALITY = 0.82;
/** Smaller files are uploaded as they are. */
const SKIP_BELOW_BYTES = 500_000;

export function targetSize(width: number, height: number, maxSide = MAX_SIDE_PX): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export function jpegName(name: string): string {
  return `${name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`;
}

/** Returns a smaller JPEG of the photo, or the original when it is already small, is not a photo format the browser can
 * open, or would not get smaller. Never throws. */
export async function compressImage(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || file.size < SKIP_BELOW_BYTES) return file;
  try {
    // from-image: turns the picture the way the phone was held (that note is lost when the file is re-encoded)
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const { width, height } = targetSize(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY));
    canvas.width = canvas.height = 0; // phones keep the memory otherwise
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  }
}

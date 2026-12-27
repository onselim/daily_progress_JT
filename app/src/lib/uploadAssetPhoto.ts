import exifr from 'exifr';
import { compressImage } from './compressImage';
import { isNetworkError } from './offline/net';
import { queuePhoto, sendPhoto } from './offline/sync';
import type { PhotoPayload } from './offline/queueCore';

/** Most phone photos carry GPS EXIF; this reads it so the photo can show up on the
 * geotagged-photos map layer. Returns null on any failure (no GPS tag, unsupported
 * format, corrupt EXIF) -- never blocks the upload itself. */
async function readGps(file: File): Promise<{ lat: number; lng: number } | null> {
  try {
    const gps = await exifr.gps(file);
    if (!gps || typeof gps.latitude !== 'number' || typeof gps.longitude !== 'number') return null;
    return { lat: gps.latitude, lng: gps.longitude };
  } catch {
    return null;
  }
}

/** Sends the photo, or keeps it on the device when there is no connection. */
export async function uploadAssetPhoto(params: {
  projectId: string;
  assetCode: string;
  assetId: string;
  file: File;
  uploadedBy: string;
  category?: string;
  caption?: string;
}): Promise<'sent' | 'queued'> {
  const { projectId, assetCode, assetId, file, uploadedBy, category = 'site', caption } = params;

  // The position has to be read first: the smaller copy no longer carries it.
  const gps = await readGps(file);
  const small = await compressImage(file);
  const safeName = small.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
  const payload: PhotoPayload = {
    path: `${projectId}/${assetCode}/${category}/${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safeName}`,
    blob: small,
    contentType: small.type || 'image/jpeg',
    category,
    caption: caption?.trim() || null,
    gps,
    takenAt: new Date().toISOString(),
  };

  if (navigator.onLine !== false) {
    const { error } = await sendPhoto({ projectId, assetId, userId: uploadedBy, payload });
    if (!error) return 'sent';
    if (!isNetworkError(error)) throw new Error(error.message);
  }
  await queuePhoto({ userId: uploadedBy, projectId, assetId, assetCode }, payload);
  return 'queued';
}

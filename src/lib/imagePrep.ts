/**
 * Client-side image preparation for uploads. Phone photos are 3–8 MB and
 * Netlify caps function bodies at 6 MB, so everything is shrunk to JPEG in
 * the browser first. Thumbnails are produced here too, so the server never
 * needs an image library.
 */

export interface DownscaleOptions {
  maxEdge: number
  quality: number
  /** Re-encode even when the image already fits the edge cap. Default: only when bigger than `keepBelowBytes`. */
  keepBelowBytes?: number
}

export interface DownscaledImage {
  blob: Blob
  mediaType: string
  width: number
  height: number
}

const canUseCanvas = () => typeof createImageBitmap === 'function' && typeof document !== 'undefined'

/** Returns the original when the browser can't decode it or the image is already small enough. */
export async function downscaleImage(file: Blob, opts: DownscaleOptions): Promise<DownscaledImage> {
  const original = { blob: file, mediaType: file.type, width: 0, height: 0 }
  if (!canUseCanvas()) return original
  let bmp: ImageBitmap
  try {
    // from-image applies the EXIF orientation, so portrait phone shots stay upright.
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return original
  }
  try {
    const scale = Math.min(1, opts.maxEdge / Math.max(bmp.width, bmp.height))
    const keepBelow = opts.keepBelowBytes ?? 0
    if (scale === 1 && keepBelow > 0 && file.size < keepBelow) {
      return { blob: file, mediaType: file.type, width: bmp.width, height: bmp.height }
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return { ...original, width: bmp.width, height: bmp.height }
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', opts.quality))
    if (!blob) return { ...original, width: bmp.width, height: bmp.height }
    return { blob, mediaType: 'image/jpeg', width: canvas.width, height: canvas.height }
  } finally {
    bmp.close()
  }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(r.error)
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.readAsDataURL(blob)
  })
}

export const PHOTO_MAX_EDGE = 1600
export const PHOTO_QUALITY = 0.82
export const THUMB_MAX_EDGE = 320
export const THUMB_QUALITY = 0.7

export interface PreparedPhoto {
  mediaType: string
  /** base64 of the full (downscaled) image */
  data: string
  /** base64 JPEG thumbnail, or null when the browser couldn't render one */
  thumb: string | null
  width: number | null
  height: number | null
  /** Object URL for a local preview; revoke it when done. */
  previewUrl: string
  /** Last-modified time of the picked file, which for a fresh camera capture is when it was taken. */
  takenAt: string
}

/** Shrinks a picked photo to the upload size and renders a thumbnail. */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const full = await downscaleImage(file, { maxEdge: PHOTO_MAX_EDGE, quality: PHOTO_QUALITY, keepBelowBytes: 600_000 })
  const thumbSource = full.width > 0 ? full.blob : file
  let thumb: string | null = null
  try {
    const t = await downscaleImage(thumbSource, { maxEdge: THUMB_MAX_EDGE, quality: THUMB_QUALITY })
    if (t.mediaType === 'image/jpeg' && t.blob !== thumbSource) thumb = await blobToBase64(t.blob)
  } catch {
    thumb = null
  }
  const takenAt = Number.isFinite(file.lastModified) && file.lastModified > 0 ? new Date(file.lastModified).toISOString() : new Date().toISOString()
  return {
    mediaType: full.mediaType || 'image/jpeg',
    data: await blobToBase64(full.blob),
    thumb,
    width: full.width || null,
    height: full.height || null,
    previewUrl: URL.createObjectURL(full.blob),
    takenAt,
  }
}

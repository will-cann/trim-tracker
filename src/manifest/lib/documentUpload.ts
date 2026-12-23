/**
 * Turns a picked file into the body the document-reading functions
 * (parse-invoice, parse-pick-list) accept: raw text for CSV/TXT, base64 for
 * PDFs and images, with phone photos downsized to fit Netlify's body cap.
 */

import { blobToBase64, downscaleImage } from '../../lib/imagePrep'

const IMAGE_MAX_EDGE = 2000
const IMAGE_QUALITY = 0.85
/** Phone photos are 3–8 MB; the function body cap is 6 MB, so shrink before upload. */
const IMAGE_KEEP_BELOW_BYTES = 2_500_000
const TEXT_TYPES = new Set(['text/csv', 'text/plain', 'application/vnd.ms-excel'])

export interface DocumentBody {
  fileName: string
  mediaType?: string
  data?: string
  text?: string
}

export function isTextFile(file: File): boolean {
  return TEXT_TYPES.has(file.type) || /\.(csv|txt)$/i.test(file.name)
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

export async function fileToDocumentBody(file: File): Promise<DocumentBody> {
  if (isTextFile(file)) return { fileName: file.name, text: await file.text() }
  if (file.type.startsWith('image/')) {
    const { blob, mediaType } = await downscaleImage(file, { maxEdge: IMAGE_MAX_EDGE, quality: IMAGE_QUALITY, keepBelowBytes: IMAGE_KEEP_BELOW_BYTES })
    return { fileName: file.name, mediaType, data: await blobToBase64(blob) }
  }
  const mediaType = isPdfFile(file) ? 'application/pdf' : file.type || 'application/pdf'
  return { fileName: file.name, mediaType, data: await blobToBase64(file) }
}

export type DocumentResult<T> = { ok: true; data: T } | { ok: false; message: string }

/** POST a document body to a reading function and unwrap its JSON or error. */
export async function postDocument<T>(fn: string, headers: HeadersInit, body: DocumentBody, label: string): Promise<DocumentResult<T>> {
  let res: Response
  try {
    res = await fetch(`/.netlify/functions/${fn}`, { method: 'POST', headers, body: JSON.stringify(body) })
  } catch {
    return { ok: false, message: 'No connection. Try again when you have signal.' }
  }

  let payload: { error?: string } = {}
  try {
    payload = await res.json()
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const fallback = res.status === 404 ? `${label} reading is not available on this server.` : `Could not read ${label.toLowerCase()} (${res.status}).`
    return { ok: false, message: payload.error ?? fallback }
  }
  return { ok: true, data: payload as T }
}

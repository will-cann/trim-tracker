/**
 * Turns a picked file into the body the document-reading functions
 * (parse-invoice, parse-pick-list, import-sop) accept: raw text for CSV/TXT,
 * base64 for PDFs and images, with phone photos downsized to fit Netlify's
 * body cap. Shared by the manifest picker and the SOP importer.
 */

import { blobToBase64, downscaleImage } from './imagePrep'

const IMAGE_MAX_EDGE = 2000
const IMAGE_QUALITY = 0.85
/** Phone photos are 3–8 MB; the function body cap is 6 MB, so shrink before upload. */
const IMAGE_KEEP_BELOW_BYTES = 2_500_000
const TEXT_TYPES = new Set(['text/csv', 'text/plain', 'text/markdown', 'application/vnd.ms-excel'])

export interface DocumentBody {
  fileName: string
  mediaType?: string
  data?: string
  text?: string
}

export function isTextFile(file: File): boolean {
  return TEXT_TYPES.has(file.type) || /\.(csv|txt|md)$/i.test(file.name)
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
}

/** Word files: nothing reads them yet, so callers tell the user to export as PDF. */
export function isWordFile(file: File): boolean {
  return /wordprocessingml|msword/.test(file.type) || /\.docx?$/i.test(file.name)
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

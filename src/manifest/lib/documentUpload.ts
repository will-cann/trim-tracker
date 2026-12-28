/**
 * Manifest-side wrapper around the shared document body helpers
 * (src/lib/documentBody.ts) plus the POST helper the picker's readers use.
 */

export { fileToDocumentBody, isPdfFile, isTextFile, type DocumentBody } from '../../lib/documentBody'
import type { DocumentBody } from '../../lib/documentBody'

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

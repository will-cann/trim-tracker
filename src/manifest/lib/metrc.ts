/**
 * Metrc package/plant tags are 24 alphanumeric characters starting with
 * "1A4" (every US Metrc state: MO 1A40C…, CO 1A401…, OK 1A40A…, CA 1A4FF…).
 * Requiring the "4" catches keyboard-wedge garbles like "1AC03…19540",
 * where characters 3–4 of a real tag landed at the end.
 */
export const TAG_PREFIX = '1A4'
const TAG_RE = /^1A4[0-9A-Z]{21}$/
export const TAG_HINT = `Tags are 24 characters starting with ${TAG_PREFIX}.`

export function normalizeTag(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^0-9A-Z]/g, '')
}

export function isMetrcTag(raw: string): boolean {
  return TAG_RE.test(normalizeTag(raw))
}

export function extractTags(text: string): string[] {
  const found = text.toUpperCase().match(/1A4[0-9A-Z]{21}/g) ?? []
  return Array.from(new Set(found))
}

/**
 * How many trailing characters a picker actually reads. Proper's vault picks
 * off the last digits of the lot number and settled on seven (Chris Wade,
 * Nov 2026): six always disambiguates today, seven leaves room to grow.
 */
export const TAG_SUFFIX_LEN = 7

/** "…B55000135918" -> "…0135918" for dense mobile display. */
export function shortTag(tag: string, keep = TAG_SUFFIX_LEN): string {
  return tag.length > keep ? `…${tag.slice(-keep)}` : tag
}

export interface TagParts {
  /** Everything before the suffix: the part nobody reads. */
  head: string
  /** Leading zeros inside the suffix, shown muted so the eye lands on the digits. */
  zeros: string
  /** The significant trailing digits the picker looks for (never empty). */
  digits: string
}

/** "1A40C030000038B000008955" -> { head: "1A40C030000038B00", zeros: "000", digits: "8955" }. */
export function splitTag(tag: string, keep = TAG_SUFFIX_LEN): TagParts {
  const t = tag.trim()
  const cut = Math.max(0, t.length - keep)
  const head = t.slice(0, cut)
  const suffix = t.slice(cut)
  const m = suffix.match(/^(0*)(.*)$/) as RegExpMatchArray
  const zeros = m[2] ? m[1] : m[1].slice(0, -1)
  const digits = m[2] || m[1].slice(-1)
  return { head, zeros, digits }
}

/**
 * Per-unit weight in grams from an Apex product name, e.g.
 * "Proper - Pre-Roll - .5g - Legend OG" -> 0.5, "Eighths - 3.5g" -> 3.5.
 * Ignores milligram potency figures like "100mg".
 */
export function parseUnitWeightG(productName: string): number | null {
  const m = productName.match(/(?:^|[\s-])(\d*\.?\d+)\s*g(?![a-z])/i)
  if (!m) return null
  const v = parseFloat(m[1])
  return Number.isFinite(v) && v > 0 ? v : null
}

/**
 * Apex taxonomy terms (Product Type / Category) that belong to manufacturing.
 * These columns never contain strain names, so words like "mint", "sugar",
 * "chocolate" and "diamond" are safe here.
 */
const MANUFACTURING_TAXONOMY_RE =
  /infused|edible|vape|cart|concentrate|extract|badder|budder|shatter|wax|sugar|sauce|diamond|distillate|\brso\b|kief|resin|rosin|hash|tincture|topical|beverage|drink|elixir|syrup|gumdrop|gumm|chocolate|\bmints?\b|all[\s-]in[\s-]one|\baio\b|disposable|\bpod\b|capsule|balm|lotion/

/**
 * Unambiguous manufacturing product descriptors safe to match against
 * `productName` (excludes words that commonly appear in flower strain names,
 * like "Kush Mints", "Sugar Cane", "Black Diamond", "Chocolate Thai").
 */
const MANUFACTURING_NAME_RE =
  /\binfused\b|\blive\s+(?:rosin|resin)\b|\bsolventless\s+rosin\b|\bbadder\b|\bbudder\b|\bshatter\b|\bdistillate\b|\bliquid\s+diamonds?\b|\brso\b|\bgumdrops?\b|\bgumm(?:y|ies)\b|all[\s-]in[\s-]one|\baio\b|\bcartridge\b|\bcarts?\b|\bvapes?\b|\bsauce\+|\bsauced\b|\btincture\b|\btopical\b|\bbeverage\b/

/**
 * Best-effort origin licence guess by product type, category, and (optionally)
 * product name. Proper ships whole-flower products from the cultivation licence
 * and infused/extracted/manufactured products from the manufacturing licence.
 * Editable in the review screen.
 */
export function guessLicenseKind(productType: string, category: string, productName = ''): 'cultivation' | 'manufacturing' {
  const taxonomy = `${productType} ${category}`.toLowerCase()
  if (MANUFACTURING_TAXONOMY_RE.test(taxonomy)) return 'manufacturing'
  if (productName && MANUFACTURING_NAME_RE.test(productName.toLowerCase())) return 'manufacturing'
  return 'cultivation'
}

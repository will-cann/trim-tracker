export {
  TAG_PREFIX,
  TAG_HINT,
  TAG_SUFFIX_LEN,
  normalizeTag,
  isMetrcTag,
  extractTags,
  shortTag,
  splitTag,
  type TagParts,
} from '../../../shared/metrcTag'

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

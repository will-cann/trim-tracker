/**
 * Legal identity for the public site, policies and billing receipts.
 *
 * Everything that names the operating entity reads from here so a change
 * (formation completes, entity renamed, address moves) is a one-line edit.
 */

/** Legal entity that contracts with customers. Formation in progress. */
export const LEGAL_ENTITY_NAME = 'NeuroCann Software LLC' as const;
export const LEGAL_ENTITY_DESCRIPTION = 'a New York limited liability company' as const;
/** Short form used in running prose ("NeuroCann", "we", "us"). */
export const BRAND_NAME = 'NeuroCann' as const;

export const SUPPORT_EMAIL = 'will@neurocann.app' as const;
export const SITE_ORIGIN = 'https://neurocann.app' as const;

export const MAILING_ADDRESS = {
  lines: ['4 Pilot Rock Ln'],
  city: 'Riverside',
  region: 'CT',
  postalCode: '06878',
  country: 'USA',
} as const;

export function formatMailingAddress(separator = ', '): string {
  return [...MAILING_ADDRESS.lines, `${MAILING_ADDRESS.city}, ${MAILING_ADDRESS.region} ${MAILING_ADDRESS.postalCode}`, MAILING_ADDRESS.country].join(separator);
}

/** Effective date shared by the terms, privacy and refund policies (ISO date). */
export const LEGAL_EFFECTIVE_DATE = '2026-12-26' as const;

export const GOVERNING_LAW_STATE = 'New York' as const;

/** Target first-response time quoted on the contact page and in the terms. */
export const SUPPORT_RESPONSE_TIME = 'one business day' as const;

export function formatLegalDate(iso: string = LEGAL_EFFECTIVE_DATE): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

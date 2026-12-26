/**
 * Pathnames of the public (unauthenticated) site.
 *
 * Shared between the client router (`src/lib/publicRouter.ts`) and the build,
 * which emits `sitemap.xml` from `STATIC_PUBLIC_PATHS` plus the blog posts.
 */

export const BLOG_BASE_PATH = '/blog';
export const DEMO_PATH = '/demo';
export const PRICING_PATH = '/pricing';
export const TERMS_PATH = '/terms';
export const PRIVACY_PATH = '/privacy';
export const REFUNDS_PATH = '/refunds';
export const CONTACT_PATH = '/contact';

export type LegalPageKind = 'terms' | 'privacy' | 'refunds';

export const LEGAL_PATHS: Record<LegalPageKind, string> = {
  terms: TERMS_PATH,
  privacy: PRIVACY_PATH,
  refunds: REFUNDS_PATH,
};

/** Every crawlable public page that is not a blog post. */
export const STATIC_PUBLIC_PATHS: readonly string[] = [
  '/',
  PRICING_PATH,
  DEMO_PATH,
  BLOG_BASE_PATH,
  CONTACT_PATH,
  TERMS_PATH,
  PRIVACY_PATH,
  REFUNDS_PATH,
];

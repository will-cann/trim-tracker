import { describe, it, expect } from 'vitest';
import { matchPublicRoute, blogPostPath, demoPath, PRICING_PATH, CONTACT_PATH, LEGAL_PATHS } from '../publicRouter';
import { STATIC_PUBLIC_PATHS } from '../../../shared/site/publicPaths';

describe('matchPublicRoute', () => {
  it('matches the blog index with or without a trailing slash', () => {
    expect(matchPublicRoute('/blog')).toEqual({ kind: 'blog-index' });
    expect(matchPublicRoute('/blog/')).toEqual({ kind: 'blog-index' });
  });

  it('matches a blog post slug and decodes it', () => {
    expect(matchPublicRoute('/blog/harvest-day')).toEqual({ kind: 'blog-post', slug: 'harvest-day' });
    expect(matchPublicRoute('/blog/harvest-day/')).toEqual({ kind: 'blog-post', slug: 'harvest-day' });
    expect(matchPublicRoute('/blog/caf%C3%A9')).toEqual({ kind: 'blog-post', slug: 'café' });
  });

  it('does not match nested paths or unrelated routes', () => {
    expect(matchPublicRoute('/blog/a/b')).toBeNull();
    expect(matchPublicRoute('/')).toBeNull();
    expect(matchPublicRoute('/blogger')).toBeNull();
    expect(matchPublicRoute('/settings')).toBeNull();
  });
});

describe('blogPostPath', () => {
  it('round-trips through matchPublicRoute', () => {
    const path = blogPostPath('where-every-gram-goes');
    expect(path).toBe('/blog/where-every-gram-goes');
    expect(matchPublicRoute(path)).toEqual({ kind: 'blog-post', slug: 'where-every-gram-goes' });
  });
});

describe('demo route', () => {
  it('matches /demo with or without a trailing slash', () => {
    expect(matchPublicRoute('/demo')).toEqual({ kind: 'demo' });
    expect(matchPublicRoute('/demo/')).toEqual({ kind: 'demo' });
    expect(matchPublicRoute('/demos')).toBeNull();
  });

  it('builds CTA links tagged with their source', () => {
    expect(demoPath('hero')).toBe('/demo?from=hero');
    expect(demoPath('blog post')).toBe('/demo?from=blog%20post');
  });
});

describe('pricing route', () => {
  it('matches /pricing with or without a trailing slash', () => {
    expect(PRICING_PATH).toBe('/pricing');
    expect(matchPublicRoute('/pricing')).toEqual({ kind: 'pricing' });
    expect(matchPublicRoute('/pricing/')).toEqual({ kind: 'pricing' });
  });

  it('does not match look-alike paths', () => {
    expect(matchPublicRoute('/pricing/plans')).toBeNull();
    expect(matchPublicRoute('/prices')).toBeNull();
  });
});

describe('legal and contact routes', () => {
  it('matches each policy page with or without a trailing slash', () => {
    expect(LEGAL_PATHS).toEqual({ terms: '/terms', privacy: '/privacy', refunds: '/refunds' });
    expect(matchPublicRoute('/terms')).toEqual({ kind: 'legal', page: 'terms' });
    expect(matchPublicRoute('/privacy/')).toEqual({ kind: 'legal', page: 'privacy' });
    expect(matchPublicRoute('/refunds')).toEqual({ kind: 'legal', page: 'refunds' });
  });

  it('matches /contact', () => {
    expect(CONTACT_PATH).toBe('/contact');
    expect(matchPublicRoute('/contact')).toEqual({ kind: 'contact' });
    expect(matchPublicRoute('/contact/')).toEqual({ kind: 'contact' });
  });

  it('does not match look-alike or nested paths', () => {
    expect(matchPublicRoute('/terms-of-service')).toBeNull();
    expect(matchPublicRoute('/privacy/cookies')).toBeNull();
    expect(matchPublicRoute('/contacts')).toBeNull();
  });

  it('lists every static public path in the sitemap source', () => {
    for (const path of STATIC_PUBLIC_PATHS) {
      if (path === '/') continue;
      expect(matchPublicRoute(path), path).not.toBeNull();
    }
    expect(STATIC_PUBLIC_PATHS).toEqual(expect.arrayContaining(['/pricing', '/terms', '/privacy', '/refunds', '/contact']));
  });
});

import React, { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/authContext';
import { NeurocannLogo } from './NeurocannLogo';
import { Link } from './Link';
import { useStartTrial } from './useStartTrial';
import { BLOG_BASE_PATH, PRICING_PATH, demoPath } from '../../lib/publicRouter';

interface PublicNavProps {
  /**
   * `transparent` fades in a white background on scroll (landing hero).
   * `solid` is always opaque (content pages like the blog).
   */
  variant?: 'transparent' | 'solid';
  /** Which nav item to highlight as current. */
  active?: 'blog' | 'pricing';
}

export const PublicNav: React.FC<PublicNavProps> = ({ variant = 'transparent', active }) => {
  const { user, login } = useAuth();
  const { startTrial, ctaLabel } = useStartTrial();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    if (variant !== 'transparent') return;
    const onScroll = () => setScrolled(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [variant]);

  const opaque = variant === 'solid' || scrolled;
  const linkClass = (isActive: boolean) =>
    `hidden md:block text-sm font-medium transition-colors ${isActive ? 'text-gray-900' : 'text-gray-500 hover:text-gray-900'}`;

  return (
    <nav
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        opaque ? 'bg-white/95 backdrop-blur-sm border-b border-gray-100' : 'bg-transparent'
      }`}
    >
      {/* Under Safari page zoom the viewport can be ~230 CSS px wide, and with a larger
          root font the same happens in rem terms: tighter gaps, nowrap labels and an
          icon-only logo when the bar is narrow (`.public-nav` container query in
          index.css) keep the CTA on screen. */}
      <div className="public-nav max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-3 h-16">
        <Link href="/" className="flex items-center gap-2.5 shrink-0" aria-label="NeuroCann home">
          <NeurocannLogo className="w-7 h-7 shrink-0" stroke="#3BB570" />
          <span className="public-nav-wordmark text-base font-black text-gray-900 tracking-tight whitespace-nowrap">
            neuro<span className="text-gray-400">cann</span>
          </span>
        </Link>
        <div className="flex items-center gap-3 sm:gap-5 lg:gap-7 min-w-0">
          <Link href="/#platform" className={linkClass(false)}>
            Platform
          </Link>
          <Link href="/#how-it-works" className={linkClass(false)}>
            How it works
          </Link>
          <Link href={PRICING_PATH} className={linkClass(active === 'pricing')} aria-current={active === 'pricing' ? 'page' : undefined}>
            Pricing
          </Link>
          <Link href={BLOG_BASE_PATH} className={linkClass(active === 'blog')} aria-current={active === 'blog' ? 'page' : undefined}>
            Blog
          </Link>
          <Link href={demoPath('nav')} className={`${linkClass(false)} hidden lg:block`}>
            Book a demo
          </Link>
          {user ? (
            <Link href="/" className="hidden sm:block text-sm font-bold text-gray-900 hover:text-emerald-600 transition-colors">
              Open app
            </Link>
          ) : (
            <button
              onClick={() => login()}
              className="text-sm font-bold text-gray-900 hover:text-emerald-600 transition-colors whitespace-nowrap"
            >
              Sign in
            </button>
          )}
          <button
            type="button"
            onClick={() => startTrial()}
            className="shrink-0 whitespace-nowrap bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold px-3 sm:px-5 py-2 rounded-lg transition-colors shadow-sm shadow-emerald-500/20"
          >
            {ctaLabel}
          </button>
        </div>
      </div>
    </nav>
  );
};

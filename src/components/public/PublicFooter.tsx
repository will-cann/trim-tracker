import React from 'react';
import { NeurocannLogo } from './NeurocannLogo';
import { Link } from './Link';
import { BLOG_BASE_PATH, CONTACT_PATH, PRICING_PATH, PRIVACY_PATH, REFUNDS_PATH, TERMS_PATH, demoPath } from '../../lib/publicRouter';
import { LEGAL_ENTITY_NAME } from '../../../shared/legal/company';

const COLUMNS: { heading: string; links: { label: string; href: string }[] }[] = [
  {
    heading: 'Product',
    links: [
      { label: 'Ask the facility', href: '/#ai' },
      { label: 'How it fits together', href: '/#platform' },
      { label: 'Plant map', href: '/#cultivation' },
      { label: 'SOPs', href: '/#sops' },
      { label: 'Tasks', href: '/#tasks' },
      { label: 'Metrc', href: '/#metrc' },
    ],
  },
  {
    heading: 'Get started',
    links: [
      { label: 'Pricing', href: PRICING_PATH },
      { label: 'How it works', href: '/#how-it-works' },
      { label: 'Book a demo', href: demoPath('footer') },
      { label: 'Questions', href: '/#faq' },
    ],
  },
  {
    heading: 'Company',
    links: [
      { label: 'Blog', href: BLOG_BASE_PATH },
      { label: 'Contact', href: CONTACT_PATH },
    ],
  },
  {
    heading: 'Legal',
    links: [
      { label: 'Terms of Service', href: TERMS_PATH },
      { label: 'Privacy Policy', href: PRIVACY_PATH },
      { label: 'Refunds & cancellation', href: REFUNDS_PATH },
    ],
  },
];

const HOMEPAGE_LINK_LABELS: Record<string, string> = {
  '/#ai': 'Voice and chat',
  '/#platform': 'Cultivation workflow',
};

export const PublicFooter: React.FC<{ homepage?: boolean }> = ({ homepage = false }) => (
  <footer className="bg-gray-950 border-t border-gray-800 py-14 px-6 lg:px-8">
    <div className="max-w-7xl mx-auto">
      <div className="grid gap-10 sm:grid-cols-2 md:grid-cols-[1.4fr_repeat(4,1fr)]">
        <div>
          <Link href="/" className="inline-flex items-center gap-2.5" aria-label="NeuroCann home">
            <NeurocannLogo className="w-6 h-6" stroke="#4B5563" />
            <span className="text-sm font-bold text-gray-400 tracking-tight">
              neuro<span className="text-gray-600">cann</span>
            </span>
          </Link>
          <p className="text-sm text-gray-500 leading-relaxed mt-4 max-w-xs">
            {homepage
              ? 'Cultivation and operations software for licensed cannabis growers.'
              : <>The plant map, the SOPs, the crew&apos;s tasks and an AI you can ask why, for licensed cultivators. Built by operators.</>}
          </p>
        </div>
        {COLUMNS.map((col) => (
          <div key={col.heading}>
            <h3 className="text-xs font-bold uppercase tracking-[0.18em] text-gray-500 mb-4">{col.heading}</h3>
            <ul className="space-y-2.5">
              {col.links.map((l) => (
                <li key={l.label}>
                  <Link href={l.href} className="text-sm text-gray-400 hover:text-white transition-colors">
                    {(homepage && HOMEPAGE_LINK_LABELS[l.href]) || l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mt-12 pt-6 border-t border-gray-800/80 flex flex-col sm:flex-row items-center justify-between gap-3">
        <p className="text-xs text-gray-600">
          &copy; {new Date().getFullYear()} {LEGAL_ENTITY_NAME}. All rights reserved.
        </p>
        <p className="text-xs text-gray-600 flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
          <span>Operations and compliance software. NeuroCann never touches the plant.</span>
          <span className="flex items-center gap-x-3">
            <Link href={TERMS_PATH} className="hover:text-gray-300 transition-colors">Terms</Link>
            <Link href={PRIVACY_PATH} className="hover:text-gray-300 transition-colors">Privacy</Link>
            <Link href={REFUNDS_PATH} className="hover:text-gray-300 transition-colors">Refunds</Link>
            <Link href={CONTACT_PATH} className="hover:text-gray-300 transition-colors">Contact</Link>
          </span>
        </p>
      </div>
    </div>
  </footer>
);

import React from 'react';
import { NeurocannLogo } from './NeurocannLogo';
import { Link } from './Link';
import { BLOG_BASE_PATH, PRICING_PATH, demoPath } from '../../lib/publicRouter';

const COLUMNS: { heading: string; links: { label: string; href: string }[] }[] = [
  {
    heading: 'Platform',
    links: [
      { label: 'Cultivation management', href: '/#cultivation' },
      { label: 'SOPs', href: '/#sops' },
      { label: 'Tasks', href: '/#tasks' },
      { label: 'Conversational AI', href: '/#ai' },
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
      { label: 'Contact', href: 'mailto:will@neurocann.app' },
    ],
  },
];

export const PublicFooter: React.FC = () => (
  <footer className="bg-gray-950 border-t border-gray-800 py-14 px-6 lg:px-8">
    <div className="max-w-7xl mx-auto">
      <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <Link href="/" className="inline-flex items-center gap-2.5" aria-label="NeuroCann home">
            <NeurocannLogo className="w-6 h-6" stroke="#4B5563" />
            <span className="text-sm font-bold text-gray-400 tracking-tight">
              neuro<span className="text-gray-600">cann</span>
            </span>
          </Link>
          <p className="text-sm text-gray-500 leading-relaxed mt-4 max-w-xs">
            Connected cultivation management, SOPs, tasks and a conversational AI for cannabis facilities. Built by operators.
          </p>
        </div>
        {COLUMNS.map((col) => (
          <div key={col.heading}>
            <h3 className="text-xs font-bold uppercase tracking-[0.18em] text-gray-500 mb-4">{col.heading}</h3>
            <ul className="space-y-2.5">
              {col.links.map((l) => (
                <li key={l.label}>
                  <Link href={l.href} className="text-sm text-gray-400 hover:text-white transition-colors">{l.label}</Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mt-12 pt-6 border-t border-gray-800/80 flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-xs text-gray-600">
          <a href="/privacy" className="hover:text-gray-400 transition-colors">Privacy Policy</a>
          <a href="/terms" className="hover:text-gray-400 transition-colors">Terms of Service</a>
          <p>&copy; {new Date().getFullYear()} NeuroCann. All rights reserved.</p>
        </div>
        <p className="text-xs text-gray-600">Operations and compliance software. NeuroCann never touches the plant.</p>
      </div>
    </div>
  </footer>
);

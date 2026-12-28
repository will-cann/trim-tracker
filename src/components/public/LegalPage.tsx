import React from 'react';
import { useDocumentHead } from '../../lib/documentHead';
import { CONTACT_PATH, LEGAL_PATHS, type LegalPageKind } from '../../lib/publicRouter';
import { formatLegalDate, LEGAL_ENTITY_DESCRIPTION, LEGAL_ENTITY_NAME } from '../../../shared/legal/company';
import { PublicNav } from './PublicNav';
import { PublicFooter } from './PublicFooter';
import { Eyebrow } from './Eyebrow';
import { Link } from './Link';

export interface LegalSection {
  id: string;
  heading: string;
  body: React.ReactNode;
}

interface LegalPageProps {
  page: LegalPageKind;
  /** Short label above the title ("Terms of Service"). */
  label: string;
  title: string;
  description: string;
  /** One-paragraph plain-language summary shown before the sections. */
  summary: React.ReactNode;
  sections: LegalSection[];
}

const SIBLINGS: { page: LegalPageKind; label: string }[] = [
  { page: 'terms', label: 'Terms of Service' },
  { page: 'privacy', label: 'Privacy Policy' },
  { page: 'refunds', label: 'Refund & Cancellation Policy' },
];

/** Tailwind classes for the running text of a policy section. */
export const legalProse = {
  p: 'text-[15px] text-gray-600 leading-relaxed mb-4 last:mb-0',
  ul: 'list-disc pl-5 space-y-2 text-[15px] text-gray-600 leading-relaxed mb-4 last:mb-0',
  strong: 'font-bold text-gray-900',
  a: 'font-bold text-emerald-700 hover:text-emerald-800 underline underline-offset-2',
};

/**
 * Shell for the three policy pages: same nav and footer as the landing page,
 * a sticky table of contents, numbered sections, and a "related policies" row.
 */
export const LegalPage: React.FC<LegalPageProps> = ({ page, label, title, description, summary, sections }) => {
  const path = LEGAL_PATHS[page];
  useDocumentHead({ title: `${title} — NeuroCann`, description, path, ogType: 'website' });

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <PublicNav variant="solid" />

      <main className="flex-1">
        <header className="relative overflow-hidden border-b border-gray-100 bg-gray-50/70">
          <div className="absolute top-0 right-0 w-[700px] h-[700px] -translate-y-1/2 translate-x-1/3 pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(59,181,112,0.08) 0%, rgba(59,181,112,0) 65%)' }} />
          <div className="relative max-w-7xl mx-auto px-6 lg:px-8 pt-32 pb-14 lg:pt-40 lg:pb-16">
            <div className="text-emerald-600">
              <Eyebrow accent="bg-emerald-500" label={label} />
            </div>
            <h1 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight leading-[1.05] mb-5">{title}</h1>
            <p className="text-sm text-gray-500">
              Effective {formatLegalDate()} · {LEGAL_ENTITY_NAME}, {LEGAL_ENTITY_DESCRIPTION}
            </p>
          </div>
        </header>

        <div className="max-w-7xl mx-auto px-6 lg:px-8 py-14 lg:py-20 grid lg:grid-cols-[240px_1fr] gap-12 lg:gap-20">
          <nav aria-label="On this page" className="hidden lg:block">
            <div className="sticky top-24">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-gray-400 mb-4">On this page</p>
              <ol className="space-y-2.5">
                {sections.map((s, i) => (
                  <li key={s.id}>
                    <a href={`#${s.id}`} className="flex gap-2.5 text-sm text-gray-500 hover:text-gray-900 transition-colors">
                      <span className="tabular-nums text-gray-300 font-bold">{String(i + 1).padStart(2, '0')}</span>
                      <span>{s.heading}</span>
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          </nav>

          <article className="max-w-3xl min-w-0 break-words">
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-6 py-5 mb-12 text-[15px] text-emerald-900 leading-relaxed">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-700 mb-2">In plain language</p>
              {summary}
            </div>

            {sections.map((s, i) => (
              <section key={s.id} id={s.id} className="scroll-mt-24 mb-12 last:mb-0">
                <h2 className="flex items-baseline gap-3 text-xl font-black text-gray-900 tracking-tight mb-4">
                  <span className="text-sm tabular-nums text-emerald-600">{String(i + 1).padStart(2, '0')}</span>
                  {s.heading}
                </h2>
                {s.body}
              </section>
            ))}

            <div className="mt-16 pt-8 border-t border-gray-100">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-gray-400 mb-3">Related</p>
              <ul className="flex flex-wrap gap-x-6 gap-y-2">
                {SIBLINGS.filter((s) => s.page !== page).map((s) => (
                  <li key={s.page}>
                    <Link href={LEGAL_PATHS[s.page]} className="text-sm font-bold text-gray-700 hover:text-emerald-700 transition-colors">{s.label} →</Link>
                  </li>
                ))}
                <li>
                  <Link href={CONTACT_PATH} className="text-sm font-bold text-gray-700 hover:text-emerald-700 transition-colors">Contact →</Link>
                </li>
              </ul>
            </div>
          </article>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
};

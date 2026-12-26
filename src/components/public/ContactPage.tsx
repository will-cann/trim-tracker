import React from 'react';
import { ArrowRight, CalendarDays, Clock, Mail, MapPin } from 'lucide-react';
import { useDocumentHead } from '../../lib/documentHead';
import { CONTACT_PATH, LEGAL_PATHS, PRICING_PATH, demoPath } from '../../lib/publicRouter';
import {
  BRAND_NAME,
  LEGAL_ENTITY_DESCRIPTION,
  LEGAL_ENTITY_NAME,
  MAILING_ADDRESS,
  SUPPORT_EMAIL,
  SUPPORT_RESPONSE_TIME,
} from '../../../shared/legal/company';
import { PublicNav } from './PublicNav';
import { PublicFooter } from './PublicFooter';
import { Eyebrow } from './Eyebrow';
import { Link } from './Link';

const TOPICS: { title: string; body: string }[] = [
  { title: 'Support', body: 'Something broken, a sync that looks wrong, a question about a screen. Include your workspace name and, if it helps, a screenshot.' },
  { title: 'Billing', body: 'Invoices, seats, credits, refunds and cancellations. Write from the billing or director email on the workspace so we can act straight away.' },
  { title: 'Privacy and data', body: 'Access, export or deletion requests, and questions about how data is handled. See the Privacy Policy for what to expect.' },
  { title: 'Sales and partnerships', body: 'Multi-site operators, enterprise terms, integrators and consultants. A demo is usually the fastest way to start.' },
];

export const ContactPage: React.FC = () => {
  useDocumentHead({
    title: `Contact — ${BRAND_NAME}`,
    description: `Reach ${BRAND_NAME} support and billing at ${SUPPORT_EMAIL}. We reply within ${SUPPORT_RESPONSE_TIME}. Mailing address and demo booking.`,
    path: CONTACT_PATH,
    ogType: 'website',
  });

  const cardClass = 'rounded-2xl border border-gray-100 bg-white p-6 shadow-sm shadow-gray-900/[0.03]';

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <PublicNav variant="solid" />

      <main className="flex-1 relative overflow-hidden">
        <div className="absolute top-0 right-0 w-[800px] h-[800px] -translate-y-1/3 translate-x-1/3 pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(59,181,112,0.07) 0%, rgba(59,181,112,0) 65%)' }} />
        <div className="relative max-w-7xl mx-auto px-6 lg:px-8 pt-32 pb-24 lg:pt-40 lg:pb-32 grid lg:grid-cols-[1fr_1.1fr] gap-14 lg:gap-20">
          <div>
            <div className="text-emerald-600">
              <Eyebrow accent="bg-emerald-500" label="Contact" />
            </div>
            <h1 className="text-5xl sm:text-6xl font-black text-gray-900 leading-[1.02] tracking-tight mb-6">
              Talk to a person<br />who has run a room.
            </h1>
            <p className="text-lg text-gray-500 leading-relaxed mb-10 max-w-md">
              One inbox for support, billing, privacy and sales. It is read by the people who build {BRAND_NAME}, and we answer within {SUPPORT_RESPONSE_TIME}.
            </p>

            <dl className="space-y-6">
              {TOPICS.map((t) => (
                <div key={t.title}>
                  <dt className="text-sm font-bold text-gray-900 mb-1">{t.title}</dt>
                  <dd className="text-sm text-gray-500 leading-relaxed">{t.body}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="grid sm:grid-cols-2 gap-4 content-start">
            <a href={`mailto:${SUPPORT_EMAIL}`} className={`${cardClass} sm:col-span-2 group hover:border-emerald-300 transition-colors`}>
              <div className="flex items-start gap-4">
                <span className="flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-emerald-100 text-emerald-700">
                  <Mail className="h-5 w-5" strokeWidth={2.5} />
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-[0.18em] text-gray-400 mb-1">Email</p>
                  <p className="text-xl font-black text-gray-900 tracking-tight break-all group-hover:text-emerald-700 transition-colors">{SUPPORT_EMAIL}</p>
                  <p className="text-sm text-gray-500 mt-1">Support, billing, privacy and sales.</p>
                </div>
              </div>
            </a>

            <div className={cardClass}>
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-100 text-amber-700 mb-4">
                <Clock className="h-5 w-5" strokeWidth={2.5} />
              </span>
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-gray-400 mb-1">Response time</p>
              <p className="text-base font-bold text-gray-900">Within {SUPPORT_RESPONSE_TIME}</p>
              <p className="text-sm text-gray-500 mt-1 leading-relaxed">Monday to Friday, 9 am to 6 pm Eastern. Outages and data issues get answered sooner, including weekends.</p>
            </div>

            <div className={cardClass}>
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-100 text-violet-700 mb-4">
                <MapPin className="h-5 w-5" strokeWidth={2.5} />
              </span>
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-gray-400 mb-1">Mailing address</p>
              <address className="not-italic text-sm text-gray-700 leading-relaxed">
                <span className="font-bold text-gray-900">{LEGAL_ENTITY_NAME}</span><br />
                {MAILING_ADDRESS.lines.map((line) => <React.Fragment key={line}>{line}<br /></React.Fragment>)}
                {MAILING_ADDRESS.city}, {MAILING_ADDRESS.region} {MAILING_ADDRESS.postalCode}<br />
                {MAILING_ADDRESS.country}
              </address>
              <p className="text-xs text-gray-400 mt-2">{LEGAL_ENTITY_DESCRIPTION.charAt(0).toUpperCase() + LEGAL_ENTITY_DESCRIPTION.slice(1)}. Correspondence only.</p>
            </div>

            <Link href={demoPath('contact')} className="sm:col-span-2 group rounded-2xl border border-gray-900 bg-gray-950 hover:bg-gray-900 p-6 transition-colors">
              <div className="flex items-center gap-4">
                <span className="flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-300">
                  <CalendarDays className="h-5 w-5" strokeWidth={2.5} />
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold uppercase tracking-[0.18em] text-gray-500 mb-1">Want to see it first?</p>
                  <p className="text-base font-bold text-white">Book a 30-minute demo on your own rooms and crew.</p>
                </div>
                <ArrowRight className="h-5 w-5 text-emerald-300 transition-transform group-hover:translate-x-0.5" strokeWidth={2.5} />
              </div>
            </Link>

            <p className="sm:col-span-2 text-xs text-gray-400 leading-relaxed">
              Looking for the fine print? <Link href={LEGAL_PATHS.terms} className="font-bold text-gray-600 hover:text-gray-900">Terms of Service</Link>, <Link href={LEGAL_PATHS.privacy} className="font-bold text-gray-600 hover:text-gray-900">Privacy Policy</Link>, <Link href={LEGAL_PATHS.refunds} className="font-bold text-gray-600 hover:text-gray-900">Refund &amp; Cancellation Policy</Link> and <Link href={PRICING_PATH} className="font-bold text-gray-600 hover:text-gray-900">Pricing</Link>.
            </p>
          </div>
        </div>
      </main>

      <PublicFooter />
    </div>
  );
};

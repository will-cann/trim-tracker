import React from 'react';
import { LegalPage, legalProse as c, type LegalSection } from './LegalPage';
import { Link } from './Link';
import { CONTACT_PATH, TERMS_PATH } from '../../lib/publicRouter';
import {
  BRAND_NAME,
  formatMailingAddress,
  LEGAL_ENTITY_DESCRIPTION,
  LEGAL_ENTITY_NAME,
  SUPPORT_EMAIL,
} from '../../../shared/legal/company';

const PROCESSORS: { name: string; purpose: string; data: string }[] = [
  { name: 'Auth0 (Okta)', purpose: 'Sign-in and account security', data: 'Email, name, sign-in events, password hash or identity-provider token' },
  { name: 'Neon', purpose: 'Database hosting (PostgreSQL, US region)', data: 'Account data and facility operational data' },
  { name: 'Netlify', purpose: 'Application hosting and serverless functions', data: 'Request logs including IP address; data in transit' },
  { name: 'Anthropic', purpose: 'AI model for chat, document parsing, schematic reading and reports', data: 'The text, documents and facility context sent with each AI request' },
  { name: 'Deepgram', purpose: 'Speech-to-text for voice features', data: 'Audio you choose to record in the app' },
  { name: 'Stripe', purpose: 'Payments, invoices and the billing portal', data: 'Billing contact, payment method (held by Stripe, never by us), invoice history' },
  { name: 'SendGrid (Twilio)', purpose: 'Transactional email and supplier email threads', data: 'Email addresses, message content of emails sent or received through the app' },
  { name: 'Track & Trace Tools (T3)', purpose: 'Licensed API access to Metrc', data: 'Metrc credentials or API keys you connect; Metrc records for your licences' },
  { name: 'Sentry', purpose: 'Error monitoring', data: 'Stack traces, browser and device details, user id when signed in' },
];

const SECTIONS: LegalSection[] = [
  {
    id: 'scope',
    heading: 'Who we are and what this covers',
    body: (
      <>
        <p className={c.p}>
          This Privacy Policy explains how {LEGAL_ENTITY_NAME}, {LEGAL_ENTITY_DESCRIPTION} (<strong className={c.strong}>{BRAND_NAME}</strong>, <strong className={c.strong}>we</strong>), collects, uses and shares information when you visit neurocann.app, create or use a {BRAND_NAME} workspace, connect integrations, or contact us.
        </p>
        <p className={c.p}>
          {BRAND_NAME} is business software. For the operational data a customer puts into its workspace, the customer is the controller and we process it on the customer's instructions under our <Link href={TERMS_PATH} className={c.a}>Terms of Service</Link>. If you are a member of a customer's team and have questions about how your employer uses the platform, contact your employer first; we will help them respond.
        </p>
      </>
    ),
  },
  {
    id: 'what-we-collect',
    heading: 'What we collect',
    body: (
      <>
        <ul className={c.ul}>
          <li><strong className={c.strong}>Account data.</strong> Name, work email, role and department, the workspace you belong to, sign-in records and the settings you choose. Sign-in is handled by Auth0; we never see your password.</li>
          <li><strong className={c.strong}>Facility operational data.</strong> What your team records in the app: rooms, plants and batches, harvests and weights, trim sessions and trimmer productivity, extraction runs, packages and tags, supplies and orders, SOPs, tasks, notes, uploaded documents (for example invoices and room schematics) and reports.</li>
          <li><strong className={c.strong}>Metrc data.</strong> When a director connects a Metrc account, we pull the licence's items, strains, locations, packages, plant batches, harvests and plants through Track &amp; Trace Tools (T3), a licensed Metrc integrator, and mirror them into your workspace. Credentials and API keys are stored encrypted. Writes to Metrc are made under the named user's own Metrc login.</li>
          <li><strong className={c.strong}>Voice and AI inputs.</strong> Audio you record in voice modes, the text you type to the assistant, and the facility context (open harvests, tasks, plant map summary) sent with each request so the assistant can answer. Recent conversation history is also kept in your browser so the chat survives a reload.</li>
          <li><strong className={c.strong}>Billing data.</strong> Plan, seats, credit balance and usage, invoices and the billing email. Card and bank details are collected and stored by Stripe, not by us.</li>
          <li><strong className={c.strong}>Email and contacts.</strong> If you use the supplier email feature, the supplier contacts you add and the messages sent and received through the app.</li>
          <li><strong className={c.strong}>Technical data.</strong> IP address, browser and device type, pages viewed, timestamps and error reports, collected through standard server logs and Sentry.</li>
          <li><strong className={c.strong}>Prospect data.</strong> If you request a demo or email us, the contact and company details you provide plus publicly available information about your business (for example state licence registry listings) that we use to prepare.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'how-we-use',
    heading: 'How we use it',
    body: (
      <>
        <ul className={c.ul}>
          <li>to provide, operate, secure and support the Service and the integrations you connect;</li>
          <li>to run the AI features you invoke: your inputs and relevant facility context are sent to the model provider to produce a response, and nothing is written to your records until a person confirms it;</li>
          <li>to meter AI usage, bill you, send receipts and detect fraud or abuse;</li>
          <li>to send service messages (trial reminders, payment problems, security notices) and, if you opt in, product news you can unsubscribe from at any time;</li>
          <li>to understand how the product is used in aggregate so we can improve it;</li>
          <li>to comply with law and enforce our Terms.</li>
        </ul>
        <p className={c.p}>
          We do <strong className={c.strong}>not</strong> use your facility data or AI inputs to train general-purpose AI models, and we contract with our model providers on terms under which they do not train on your data either.
        </p>
      </>
    ),
  },
  {
    id: 'sharing',
    heading: 'Who we share it with',
    body: (
      <>
        <p className={c.p}>
          We do not sell personal information, and we do not share it for cross-context behavioural advertising. We share data only with the service providers below, who process it on our behalf and under contract; with a successor if we are acquired or merge (we will tell you first); and when required by law, a court order or to protect rights and safety.
        </p>
        {/* Stacks one provider per block on phones (incl. Safari page zoom); a table from `sm` up. */}
        <div className="overflow-x-auto mb-4 rounded-xl border border-gray-200">
          <table className="w-full text-left text-sm">
            <thead className="hidden sm:table-header-group bg-gray-50 text-xs font-bold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-3">Provider</th>
                <th className="px-4 py-3">Purpose</th>
                <th className="px-4 py-3">Data involved</th>
              </tr>
            </thead>
            <tbody className="block sm:table-row-group divide-y divide-gray-100 text-gray-600">
              {PROCESSORS.map((p) => (
                <tr key={p.name} className="block sm:table-row px-4 py-3 sm:p-0 align-top">
                  <td className="block sm:table-cell sm:px-4 sm:py-3 font-bold text-gray-900 sm:whitespace-nowrap">{p.name}</td>
                  <td className="block sm:table-cell sm:px-4 sm:py-3">{p.purpose}</td>
                  <td className="block sm:table-cell sm:px-4 sm:py-3 mt-1 sm:mt-0 text-gray-500 sm:text-gray-600">
                    <span className="sm:hidden text-xs font-bold uppercase tracking-wide text-gray-400">Data: </span>
                    {p.data}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={c.p}>
          Within a workspace, your teammates see the data their role and licence scope allow. If your workspace connects {BRAND_NAME} to an external assistant (ChatGPT, Claude or Cursor through our MCP endpoint), the facility data those tools request is sent to that assistant's provider under your agreement with it.
        </p>
      </>
    ),
  },
  {
    id: 'cookies',
    heading: 'Cookies and local storage',
    body: (
      <>
        <p className={c.p}>
          We use only the cookies and browser storage needed to run the app: the Auth0 session, your current view and settings, and recent AI conversations kept locally so the chat persists between visits. We do not use advertising cookies or third-party tracking pixels. Clearing your browser storage removes locally held conversation history.
        </p>
      </>
    ),
  },
  {
    id: 'retention',
    heading: 'How long we keep it',
    body: (
      <>
        <ul className={c.ul}>
          <li><strong className={c.strong}>Workspace data</strong> is kept for as long as the workspace exists. A trial that ends or a subscription that lapses stays in read-only mode so you can export it; we delete it on request, or in the ordinary course after an extended period of inactivity following notice to the billing email.</li>
          <li><strong className={c.strong}>Billing records</strong> (invoices, credit ledger) are kept for seven years to meet tax and accounting obligations.</li>
          <li><strong className={c.strong}>Voice audio</strong> is processed to text and not stored by us after transcription; the transcript is kept as part of the record it created.</li>
          <li><strong className={c.strong}>AI request logs</strong> (token counts, model, credits charged) are kept for billing; prompt contents are not retained beyond what the model provider's zero-retention or short-retention terms allow.</li>
          <li><strong className={c.strong}>Server and error logs</strong> are kept for up to 90 days.</li>
          <li><strong className={c.strong}>Prospect data</strong> is kept until you ask us to remove it or we have had no contact for 24 months.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'your-rights',
    heading: 'Your choices and rights',
    body: (
      <>
        <p className={c.p}>
          You can view and correct most account data in Settings, export your facility data from Reports, and disconnect integrations at any time. Depending on where you live you may also have the right to access, correct, delete or receive a copy of your personal information, to object to or restrict certain processing, and to complain to a supervisory authority.
        </p>
        <p className={c.p}>
          <strong className={c.strong}>Deletion on request.</strong> A workspace director can ask us to delete the workspace and all of its data by emailing <a href={`mailto:${SUPPORT_EMAIL}`} className={c.a}>{SUPPORT_EMAIL}</a> from the workspace's billing or director email. We confirm the request, then delete within 30 days, except for billing records we must keep and data already passed to Metrc, which remains in the state system under your licence. Individuals can ask us to delete their personal information the same way; where we process it on a customer's behalf we will refer the request to that customer.
        </p>
        <p className={c.p}>We will not discriminate against you for exercising any of these rights.</p>
      </>
    ),
  },
  {
    id: 'security',
    heading: 'Security',
    body: (
      <>
        <p className={c.p}>
          Data is encrypted in transit (TLS) and at rest. Metrc credentials are additionally encrypted at the application layer. Access to production systems is limited to the people who operate the Service, and every query is scoped to the workspace that owns the data. No system is perfectly secure; if we learn of a breach affecting your data we will notify you without undue delay and as the law requires.
        </p>
      </>
    ),
  },
  {
    id: 'location',
    heading: 'Where data is processed',
    body: (
      <>
        <p className={c.p}>
          We are based in the United States and our providers process data in the United States. If you use the Service from elsewhere, you are transferring information to the United States, where privacy law may differ from your own.
        </p>
      </>
    ),
  },
  {
    id: 'children',
    heading: 'Children',
    body: (
      <>
        <p className={c.p}>
          The Service is for licensed businesses and their adult staff. We do not knowingly collect personal information from anyone under 21, and will delete it if we learn we have.
        </p>
      </>
    ),
  },
  {
    id: 'changes',
    heading: 'Changes and contact',
    body: (
      <>
        <p className={c.p}>
          We will post any changes here and update the effective date; for material changes we will also notify the billing email on your workspace. Questions, requests and complaints: <a href={`mailto:${SUPPORT_EMAIL}`} className={c.a}>{SUPPORT_EMAIL}</a>, or by post to {LEGAL_ENTITY_NAME}, {formatMailingAddress()}. See also our <Link href={CONTACT_PATH} className={c.a}>contact page</Link>.
        </p>
      </>
    ),
  },
];

export const PrivacyPage: React.FC = () => (
  <LegalPage
    page="privacy"
    label="Privacy Policy"
    title="Privacy Policy"
    description={`How ${BRAND_NAME} handles account data, facility operational data, Metrc data, AI and voice inputs, payments and email. No sale of data. Deletion on request.`}
    summary={
      <p>
        We collect what it takes to run your workspace: your account, the facility records your team enters, the Metrc data you connect, and the text and audio you send to the assistant. AI requests go to Anthropic and Deepgram, payments to Stripe, email through SendGrid, Metrc through Track &amp; Trace Tools. We never sell data, never train models on it, keep it while your workspace exists, and delete it when you ask.
      </p>
    }
    sections={SECTIONS}
  />
);

import React from 'react';
import { LegalPage, legalProse as c, type LegalSection } from './LegalPage';
import { Link } from './Link';
import { CONTACT_PATH, PRICING_PATH, PRIVACY_PATH, REFUNDS_PATH } from '../../lib/publicRouter';
import {
  BRAND_NAME,
  formatMailingAddress,
  GOVERNING_LAW_STATE,
  LEGAL_ENTITY_DESCRIPTION,
  LEGAL_ENTITY_NAME,
  SUPPORT_EMAIL,
} from '../../../shared/legal/company';
import { GRACE_PERIOD_DAYS, TOPUP_EXPIRY_MONTHS, TRIAL_DAYS } from '../../../shared/billing/plans';

const SECTIONS: LegalSection[] = [
  {
    id: 'agreement',
    heading: 'The agreement',
    body: (
      <>
        <p className={c.p}>
          These Terms of Service (the <strong className={c.strong}>Terms</strong>) are a contract between {LEGAL_ENTITY_NAME}, {LEGAL_ENTITY_DESCRIPTION} (<strong className={c.strong}>{BRAND_NAME}</strong>, <strong className={c.strong}>we</strong>, <strong className={c.strong}>us</strong>), and the business that creates a workspace or otherwise uses the {BRAND_NAME} software, websites and related services (the <strong className={c.strong}>Service</strong>). That business is the <strong className={c.strong}>Customer</strong> or <strong className={c.strong}>you</strong>.
        </p>
        <p className={c.p}>
          The Service is offered to businesses only. By creating a workspace, clicking to accept, or using the Service, the individual doing so confirms that they are authorised to bind the Customer to these Terms. If you do not agree, do not use the Service.
        </p>
        <p className={c.p}>
          Pricing, plan limits and credit rules on the <Link href={PRICING_PATH} className={c.a}>pricing page</Link>, our <Link href={PRIVACY_PATH} className={c.a}>Privacy Policy</Link> and our <Link href={REFUNDS_PATH} className={c.a}>Refund &amp; Cancellation Policy</Link> are part of these Terms. A signed order form or enterprise agreement with us controls over these Terms where the two conflict.
        </p>
      </>
    ),
  },
  {
    id: 'software-only',
    heading: 'Software only: we never touch the plant',
    body: (
      <>
        <p className={c.p}>
          {BRAND_NAME} is operations and compliance software. We do not cultivate, process, possess, transport, sell or otherwise handle cannabis or cannabis products, and nothing in the Service is an offer to do so. We are not a licensee under any state cannabis programme and do not act as your agent before any regulator.
        </p>
        <p className={c.p}>
          You are solely responsible for holding every licence and permit your operation requires, for the accuracy and timeliness of every record you are required to keep or submit, and for complying with the laws of each jurisdiction in which you operate. Information the Service displays, including synced state track-and-trace data, AI-generated summaries and suggested actions, is a convenience and does not replace your own review or the official system of record.
        </p>
      </>
    ),
  },
  {
    id: 'accounts',
    heading: 'Workspaces, users and security',
    body: (
      <>
        <p className={c.p}>
          A workspace belongs to the Customer. The Customer decides who may join it, what role each person holds and which licences and data each person may see. You must keep sign-in credentials confidential, promptly remove people who leave your organisation, and tell us at <a href={`mailto:${SUPPORT_EMAIL}`} className={c.a}>{SUPPORT_EMAIL}</a> if you suspect unauthorised access.
        </p>
        <p className={c.p}>
          Where a user connects their own state track-and-trace credentials or an API key from a third-party integrator, that user and the Customer are responsible for being entitled to use those credentials and for every action taken under them.
        </p>
      </>
    ),
  },
  {
    id: 'subscriptions',
    heading: 'Subscriptions, trials and renewal',
    body: (
      <>
        <ul className={c.ul}>
          <li><strong className={c.strong}>Trial.</strong> New workspaces start a {TRIAL_DAYS}-day free trial with a starter allotment of AI credits. No payment method is required. When the trial ends without a subscription the workspace becomes read-only; your data is kept and editing resumes as soon as you subscribe.</li>
          <li><strong className={c.strong}>Subscription.</strong> A paid workspace is billed in advance, monthly or annually, at the price shown when you subscribe. Per-user add-ons (such as Metrc writer seats) are billed monthly and prorated when they change.</li>
          <li><strong className={c.strong}>Automatic renewal.</strong> Subscriptions renew automatically for successive periods of the same length until cancelled. We charge the payment method on file on each renewal date.</li>
          <li><strong className={c.strong}>Cancellation.</strong> You may cancel at any time from Settings → Billing or the billing portal. Cancellation takes effect at the end of the current billing period; you keep access until then and are not charged again. We do not refund the remainder of a period except as described in the Refund &amp; Cancellation Policy.</li>
          <li><strong className={c.strong}>Failed payment.</strong> If a renewal charge fails we retry for {GRACE_PERIOD_DAYS} days and keep the workspace fully available during that time. After that the workspace becomes read-only until payment succeeds.</li>
          <li><strong className={c.strong}>Price changes.</strong> We may change prices with at least 30 days' notice by email; the new price applies from your next renewal after the notice period. Taxes are added where we are required to collect them.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'credits',
    heading: 'AI credits',
    body: (
      <>
        <p className={c.p}>
          AI workflows (chat, document parsing, schematic reading, voice transcription, generated reports) are metered in credits. Credits are a measure of usage, not money: they have no cash value, are not transferable between workspaces, and are <strong className={c.strong}>non-refundable</strong> once purchased or granted.
        </p>
        <ul className={c.ul}>
          <li>Credits included with a subscription reset at the start of each billing period and do not roll over.</li>
          <li>Trial credits expire when the trial ends.</li>
          <li>Purchased credit packs and auto-reload top-ups expire {TOPUP_EXPIRY_MONTHS} months after purchase and are consumed after any included credits.</li>
          <li>When a workspace has no credits, AI workflows pause; every other part of the Service keeps working.</li>
        </ul>
        <p className={c.p}>
          Per-workflow credit costs are estimates that depend on the underlying model and the size of the input. We may adjust the credit cost of a workflow as our own costs change; the change applies to future use only.
        </p>
      </>
    ),
  },
  {
    id: 'acceptable-use',
    heading: 'Acceptable use',
    body: (
      <>
        <p className={c.p}>You agree not to, and not to allow anyone using your workspace to:</p>
        <ul className={c.ul}>
          <li>use the Service in violation of any law, licence condition or regulatory order that applies to you, or to falsify any record;</li>
          <li>upload content you do not have the right to share, or content that is unlawful, infringing or malicious;</li>
          <li>attempt to gain unauthorised access to another customer's workspace, our systems or our suppliers' systems;</li>
          <li>probe, scrape, overload or interfere with the Service, or circumvent usage limits, credit metering or security measures;</li>
          <li>reverse engineer, copy, resell or sublicense the Service except as these Terms expressly allow;</li>
          <li>use the Service to build a competing product, or use AI output to train a model that competes with the Service.</li>
        </ul>
        <p className={c.p}>We may suspend a workspace or a user that we reasonably believe is violating this section, and will tell you why unless the law prevents it.</p>
      </>
    ),
  },
  {
    id: 'customer-data',
    heading: 'Your data',
    body: (
      <>
        <p className={c.p}>
          Everything you enter into or connect to the Service (plant, harvest, trim, inventory and task records, documents, voice recordings, team details and data synced from a state track-and-trace system) is <strong className={c.strong}>Customer Data</strong>. You own it. You grant us a limited licence to host, process, transmit and display Customer Data only as needed to provide, secure and improve the Service, to support you, and as you direct.
        </p>
        <p className={c.p}>
          You can export your data at any time, and a workspace that lapses stays available in read-only mode so you can retrieve it. We do not sell Customer Data, and we do not use it to train general-purpose AI models. How we handle personal information is described in the <Link href={PRIVACY_PATH} className={c.a}>Privacy Policy</Link>.
        </p>
        <p className={c.p}>
          We may produce aggregated or de-identified statistics from use of the Service (for example, average dry-down ratios) provided they never identify you, your facility or any individual.
        </p>
      </>
    ),
  },
  {
    id: 'ai-output',
    heading: 'AI features',
    body: (
      <>
        <p className={c.p}>
          The Service uses large language and speech models from third-party providers to interpret what you type or say and to propose actions. AI output can be wrong or incomplete. Proposed actions are previews: nothing is recorded until a person on your team confirms it, and you are responsible for reviewing output before relying on it, especially for anything you submit to a regulator. We make no representation that AI output is accurate, complete or compliant.
        </p>
      </>
    ),
  },
  {
    id: 'our-ip',
    heading: 'Our intellectual property',
    body: (
      <>
        <p className={c.p}>
          The Service, including its software, design, documentation and the {BRAND_NAME} name and logo, is owned by us or our licensors and protected by intellectual-property laws. Subject to these Terms we grant you a non-exclusive, non-transferable right to access and use the Service for your internal business operations during your subscription. Feedback you give us may be used without obligation to you.
        </p>
      </>
    ),
  },
  {
    id: 'third-parties',
    heading: 'Third-party services',
    body: (
      <>
        <p className={c.p}>
          The Service connects to services we do not control, including state track-and-trace systems reached through licensed third-party integrators, payment processing, email delivery and AI model providers. Their availability, accuracy and terms are outside our control, and those providers are not parties to these Terms. Where you connect your own account with a third party, that provider's terms govern your relationship with it.
        </p>
      </>
    ),
  },
  {
    id: 'warranties',
    heading: 'Disclaimer of warranties',
    body: (
      <>
        <p className={c.p}>
          THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE". TO THE FULLEST EXTENT PERMITTED BY LAW WE DISCLAIM ALL WARRANTIES, EXPRESS OR IMPLIED, INCLUDING MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON-INFRINGEMENT AND ANY WARRANTY ARISING FROM COURSE OF DEALING. WE DO NOT WARRANT THAT THE SERVICE WILL BE UNINTERRUPTED OR ERROR-FREE, THAT AI OUTPUT WILL BE ACCURATE, OR THAT USE OF THE SERVICE WILL SATISFY ANY REGULATORY REQUIREMENT.
        </p>
      </>
    ),
  },
  {
    id: 'liability',
    heading: 'Limitation of liability',
    body: (
      <>
        <p className={c.p}>
          TO THE FULLEST EXTENT PERMITTED BY LAW, NEITHER PARTY WILL BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, OR FOR LOST PROFITS, REVENUE, CROPS, INVENTORY, DATA OR GOODWILL, OR FOR REGULATORY FINES OR LICENCE ACTIONS, HOWEVER CAUSED AND UNDER ANY THEORY OF LIABILITY, EVEN IF ADVISED OF THE POSSIBILITY.
        </p>
        <p className={c.p}>
          OUR TOTAL LIABILITY ARISING OUT OF OR RELATING TO THE SERVICE OR THESE TERMS WILL NOT EXCEED THE AMOUNTS YOU PAID US FOR THE SERVICE IN THE TWELVE MONTHS BEFORE THE EVENT GIVING RISE TO THE CLAIM. THESE LIMITS DO NOT APPLY TO A PARTY'S INDEMNIFICATION OBLIGATIONS, TO A PARTY'S BREACH OF THE OTHER'S INTELLECTUAL PROPERTY RIGHTS, OR TO LIABILITY THAT CANNOT BE LIMITED BY LAW.
        </p>
      </>
    ),
  },
  {
    id: 'indemnity',
    heading: 'Indemnification',
    body: (
      <>
        <p className={c.p}>
          You will defend and indemnify us against third-party claims, and regulatory fines or penalties, arising from Customer Data, your use of the Service in violation of law or these Terms, or your cultivation, processing or sales activities. We will defend and indemnify you against third-party claims that the Service, as provided by us, infringes that party's intellectual-property rights, excluding claims based on Customer Data, third-party services or use in breach of these Terms.
        </p>
      </>
    ),
  },
  {
    id: 'termination',
    heading: 'Suspension and termination',
    body: (
      <>
        <p className={c.p}>
          You may stop using the Service and cancel at any time. We may suspend or terminate your access if you materially breach these Terms and do not cure the breach within 15 days of notice, if your account is unpaid after the grace period, or if we are required to by law. On termination your right to use the Service ends; we keep Customer Data available for export for at least 60 days and then delete it in the ordinary course unless the law requires us to keep it. Sections that by their nature should survive (payment obligations, data ownership, disclaimers, limitation of liability, indemnification and governing law) survive termination.
        </p>
      </>
    ),
  },
  {
    id: 'governing-law',
    heading: 'Governing law and disputes',
    body: (
      <>
        <p className={c.p}>
          These Terms are governed by the laws of the State of {GOVERNING_LAW_STATE}, without regard to its conflict-of-laws rules. The state and federal courts located in {GOVERNING_LAW_STATE} have exclusive jurisdiction over any dispute arising out of or relating to these Terms or the Service, and each party consents to personal jurisdiction there. Before filing a claim, each party agrees to contact the other and try in good faith to resolve the dispute for 30 days. Nothing in this section prevents either party from seeking injunctive relief to protect its intellectual property or confidential information.
        </p>
      </>
    ),
  },
  {
    id: 'general',
    heading: 'Changes and general terms',
    body: (
      <>
        <p className={c.p}>
          We may update these Terms. For material changes we will give at least 30 days' notice by email or in the app; continued use after the effective date is acceptance. These Terms, with the policies they incorporate, are the entire agreement between us regarding the Service. If any part is unenforceable the rest remains in effect. Neither party may assign these Terms without the other's consent, except to a successor in a merger or sale of substantially all assets. Neither party is liable for delay caused by events beyond its reasonable control. Notices to us go to <a href={`mailto:${SUPPORT_EMAIL}`} className={c.a}>{SUPPORT_EMAIL}</a> or {LEGAL_ENTITY_NAME}, {formatMailingAddress()}; notices to you go to the billing email on your workspace.
        </p>
        <p className={c.p}>
          Questions about these Terms: <Link href={CONTACT_PATH} className={c.a}>contact us</Link>.
        </p>
      </>
    ),
  },
];

export const TermsPage: React.FC = () => (
  <LegalPage
    page="terms"
    label="Terms of Service"
    title="Terms of Service"
    description={`The agreement between ${LEGAL_ENTITY_NAME} and the businesses that use ${BRAND_NAME}: subscriptions, AI credits, acceptable use, data ownership and liability.`}
    summary={
      <p>
        {BRAND_NAME} is business software for cannabis operators. Your subscription renews each month or year until you cancel, and cancelling stops the next charge rather than refunding the current one. AI credits are usage, not money, and are not refundable. You own your data. We never handle the plant, and you stay responsible for your licences and your records.
      </p>
    }
    sections={SECTIONS}
  />
);

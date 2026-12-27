import React from 'react';
import { LegalPage, legalProse as c, type LegalSection } from './LegalPage';
import { Link } from './Link';
import { CONTACT_PATH, PRICING_PATH, TERMS_PATH } from '../../lib/publicRouter';
import { BRAND_NAME, LEGAL_ENTITY_NAME, SUPPORT_EMAIL, SUPPORT_RESPONSE_TIME } from '../../../shared/legal/company';
import { GRACE_PERIOD_DAYS, TOPUP_EXPIRY_MONTHS, TRIAL_DAYS, TRIAL_MICROCREDITS, formatCredits } from '../../../shared/billing/plans';

const SECTIONS: LegalSection[] = [
  {
    id: 'trial',
    heading: 'The free trial',
    body: (
      <>
        <p className={c.p}>
          Every new workspace starts with a {TRIAL_DAYS}-day free trial and {formatCredits(TRIAL_MICROCREDITS)} starter AI credits. <strong className={c.strong}>No card is required</strong>, so there is nothing to refund: if you decide {BRAND_NAME} is not for you, simply stop using it. When the trial ends without a subscription the workspace switches to read-only mode, your data stays put, and you can export it or activate later.
        </p>
      </>
    ),
  },
  {
    id: 'cancel',
    heading: 'Cancelling a subscription',
    body: (
      <>
        <p className={c.p}>
          You can cancel at any time, no call and no notice period. Go to <strong className={c.strong}>Settings → Billing</strong> in the app and choose <em>Manage billing</em>, or use the link in any invoice email to open the billing portal and cancel there.
        </p>
        <ul className={c.ul}>
          <li>Cancellation takes effect at the <strong className={c.strong}>end of the current billing period</strong> (the month or year you have already paid for).</li>
          <li>You keep full access until that date, and you will not be charged again.</li>
          <li>After that date the workspace becomes read-only. Nothing is deleted; reactivating restores editing immediately.</li>
          <li>You can undo a pending cancellation from the same page at any time before the period ends.</li>
        </ul>
        <p className={c.p}>
          Reducing Metrc writer seats works the same way as any plan change: the new quantity is prorated on your next invoice, and a removed seat's write access ends when you remove it.
        </p>
      </>
    ),
  },
  {
    id: 'subscription-refunds',
    heading: 'Refunds on subscriptions',
    body: (
      <>
        <p className={c.p}>
          Subscription fees are paid in advance and are <strong className={c.strong}>not refunded or prorated</strong> when you cancel part-way through a period, downgrade, remove seats, or do not use the Service. This applies to monthly and annual workspaces and to Metrc writer seats alike. An annual plan that is cancelled keeps running until the end of its year.
        </p>
        <p className={c.p}>We make exceptions for our mistakes. We refund in full, to the original payment method:</p>
        <ul className={c.ul}>
          <li><strong className={c.strong}>Billing errors</strong>: a duplicate charge, a charge after you cancelled, a charge at the wrong price or for the wrong number of seats.</li>
          <li><strong className={c.strong}>Renewals you did not intend</strong>, if you tell us within 7 days of the charge and the workspace was not used during the new period.</li>
          <li><strong className={c.strong}>Extended outages</strong> where the Service was unavailable to you for a material part of a period, as a prorated credit or refund at our discretion.</li>
        </ul>
        <p className={c.p}>
          Failed renewals are retried for {GRACE_PERIOD_DAYS} days before the workspace becomes read-only; an unpaid period is not owed once the subscription lapses.
        </p>
      </>
    ),
  },
  {
    id: 'credits',
    heading: 'AI credit packs and auto-reload',
    body: (
      <>
        <p className={c.p}>
          Credit packs and auto-reload top-ups are prepaid usage. Once <strong className={c.strong}>any credit from a pack has been used</strong>, the pack is non-refundable. A pack that is entirely unused may be refunded if you ask within 14 days of purchase.
        </p>
        <ul className={c.ul}>
          <li>Credits included with a subscription reset each period and are never refundable or payable in cash.</li>
          <li>Purchased credits expire {TOPUP_EXPIRY_MONTHS} months after purchase; expired credits are not refunded.</li>
          <li>Credits remaining when a workspace is cancelled stay on the account and are available if you reactivate before they expire.</li>
          <li>Auto-reload charges only when your balance drops below the threshold you set, and never above the monthly cap you set. Turning auto-reload off stops future charges but does not refund packs already bought.</li>
          <li>If an AI workflow fails because of an error on our side, the credits it reserved are released automatically; if you believe you were charged for a failed request, tell us and we will restore them.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'how-to-request',
    heading: 'How to request a refund',
    body: (
      <>
        <p className={c.p}>
          Email <a href={`mailto:${SUPPORT_EMAIL}`} className={c.a}>{SUPPORT_EMAIL}</a> from the workspace's billing or director email with the invoice number (Settings → Billing → Invoices) and what went wrong. We reply within {SUPPORT_RESPONSE_TIME} and, when a refund is due, issue it within 5 business days. Stripe returns it to the original payment method; banks typically take 5 to 10 business days to show it.
        </p>
        <p className={c.p}>
          Please contact us before opening a chargeback. Disputes filed with your bank take weeks and can suspend the workspace while they are investigated; we resolve genuine billing errors much faster directly.
        </p>
      </>
    ),
  },
  {
    id: 'enterprise',
    heading: 'Enterprise and invoiced accounts',
    body: (
      <>
        <p className={c.p}>
          Workspaces billed under a signed order form follow the cancellation and refund terms in that agreement. Where the agreement is silent, this policy applies.
        </p>
        <p className={c.p}>
          This policy is part of our <Link href={TERMS_PATH} className={c.a}>Terms of Service</Link>. Current prices are on the <Link href={PRICING_PATH} className={c.a}>pricing page</Link>; questions go to our <Link href={CONTACT_PATH} className={c.a}>contact page</Link>.
        </p>
      </>
    ),
  },
];

export const RefundPolicyPage: React.FC = () => (
  <LegalPage
    page="refunds"
    label="Refund & Cancellation Policy"
    title="Refund & Cancellation Policy"
    description={`Cancel ${BRAND_NAME} any time from Settings → Billing, effective at the end of the period. No prorated refunds on subscriptions except billing errors; credit packs are non-refundable once used. ${TRIAL_DAYS}-day trial needs no card.`}
    summary={
      <p>
        Cancel whenever you like from Settings → Billing or the Stripe portal; it takes effect when the period you paid for ends. We do not prorate subscriptions, but we refund our own billing errors in full. Credit packs cannot be refunded once a single credit is used. The {TRIAL_DAYS}-day trial takes no card, so there is nothing to refund. Anything unclear: email {SUPPORT_EMAIL} before you open a dispute. {LEGAL_ENTITY_NAME} issues every refund to the original payment method.
      </p>
    }
    sections={SECTIONS}
  />
);

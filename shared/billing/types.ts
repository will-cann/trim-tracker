import type { AiWorkflow, CreditPackCode, PlanCode } from './plans';

export type BillingMode = 'self_serve' | 'enterprise_manual' | 'grandfathered' | 'internal';
export type PaymentProviderId = 'stripe' | 'polypay' | 'manual' | 'mock';
export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'trial_expired' | 'canceled' | 'unpaid';
export type BillingInvoiceKind = 'subscription' | 'seat_proration' | 'credit_topup' | 'auto_reload';
export type BillingInvoiceStatus = 'draft' | 'open' | 'paid' | 'failed' | 'void' | 'refunded';
export type CreditSourceType = 'trial' | 'plan_monthly' | 'topup_pack' | 'auto_reload' | 'admin_adjustment';
export type LedgerEntryType = 'grant' | 'reserve' | 'settle' | 'release' | 'expire' | 'refund';

/** Structured codes returned with HTTP 402 (billing) — the frontend switches on these. */
export type BillingErrorCode =
  | 'TRIAL_EXPIRED' | 'SUBSCRIPTION_INACTIVE' | 'INSUFFICIENT_CREDITS'
  | 'METRC_SEAT_REQUIRED' | 'METRC_CONNECTION_REQUIRED' | 'METRC_SYNC_UNBILLABLE' | 'PAYMENT_METHOD_REQUIRED';
export interface BillingErrorBody {
  error: string;                      // human sentence
  code: BillingErrorCode;
  billing?: { subscriptionStatus: SubscriptionStatus; trialEndsAt: string | null; availableMicrocredits?: number; requiredMicrocredits?: number; workflow?: AiWorkflow; };
  /** Where the UI should send a director: always '/settings?section=billing' for now. */
  upgradePath: string;
}

export interface PaymentMethodSummary { type: 'card' | 'ach'; brand?: string; last4?: string; expMonth?: number; expYear?: number; }
export interface AutoReloadConfig { enabled: boolean; thresholdMicrocredits: number | null; packCode: CreditPackCode | null; monthlyCapCents: number | null; spentThisPeriodCents: number; }
export interface CreditBalance {
  availableMicrocredits: number;            // sum(remaining) of unexpired grants minus open reservations
  reservedMicrocredits: number;
  trialRemainingMicrocredits: number;
  includedRemainingMicrocredits: number;    // plan_monthly grants for the current period
  purchasedRemainingMicrocredits: number;   // topup_pack + auto_reload
  includedMonthlyMicrocredits: number;
  lowCredit: boolean;
  nextResetAt: string | null;               // current_period_end
}
export interface BillingEnforcement { shadowMode: boolean; writesAllowed: boolean; aiAllowed: boolean; metrcMutationsAllowed: boolean; }
export interface BillingStatus {
  companyId: string;
  billingMode: BillingMode;
  paymentProvider: PaymentProviderId;
  planCode: PlanCode;
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt: string | null;
  trialDaysLeft: number | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  basePriceCents: number;
  metrcSeatPriceCents: number;
  paidMetrcSeats: number;
  assignedMetrcSeats: number;
  paymentMethod: PaymentMethodSummary | null;
  billingEmail: string | null;
  credits: CreditBalance;
  autoReload: AutoReloadConfig;
  enforcement: BillingEnforcement;
  canManage: boolean;        // caller is director/admin
  portalAvailable: boolean;  // provider has a customer + portal
  checkoutAvailable: boolean; // provider configured (keys present)
}

export interface CreditLedgerEntry {
  id: string; createdAt: string; entryType: LedgerEntryType; workflow: AiWorkflow | null; model: string | null;
  userId: string | null; userName: string | null; deltaMicrocredits: number; balanceAfterMicrocredits: number;
  inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null;
}
export interface CreditUsageBreakdown {
  periodStart: string; periodEnd: string; totalMicrocredits: number;
  byWorkflow: Array<{ workflow: AiWorkflow; microcredits: number; calls: number }>;
  byUser: Array<{ userId: string | null; userName: string | null; microcredits: number; calls: number }>;
  byDay: Array<{ date: string; microcredits: number }>;
  ledger: CreditLedgerEntry[];   // most recent first, capped 200
}

export interface MetrcWriter { userId: string; name: string; email: string | null; role: string; grantedAt: string | null; hasPersonalConnection: boolean; }
export interface MetrcSeatSummary { paidSeats: number; assignedSeats: number; seatPriceCents: number; writers: MetrcWriter[]; syncBillable: boolean; syncBillableReason: string; }
export interface ProrationPreview { seatsBefore: number; seatsAfter: number; immediateChargeCents: number; nextInvoiceCents: number; nextInvoiceAt: string | null; currency: 'usd'; }

/** POST billing-checkout */
export type CheckoutRequest =
  | { kind: 'subscription'; planCode: 'workspace_monthly' | 'workspace_annual'; metrcSeats?: number; successPath?: string; cancelPath?: string }
  | { kind: 'credit_pack'; packCode: CreditPackCode; successPath?: string; cancelPath?: string };
export interface CheckoutResponse { checkoutUrl: string; }
/** POST billing-portal */
export interface PortalResponse { portalUrl: string; }
/** billing-metrc-seats: GET → MetrcSeatSummary; POST {seats} → ProrationPreview; PATCH → MetrcSeatChangeResponse */
export interface MetrcSeatPreviewRequest { seats: number; }
export interface MetrcSeatChangeRequest { userId: string; enabled: boolean; }
export interface MetrcSeatChangeResponse { seats: MetrcSeatSummary; invoiceId: string | null; paidImmediately: boolean; }
/** billing-credits: GET ?from&to → CreditUsageBreakdown & { balance: CreditBalance }; PATCH → AutoReloadConfig */
export type AutoReloadPatch = Partial<Pick<AutoReloadConfig, 'enabled' | 'thresholdMicrocredits' | 'packCode' | 'monthlyCapCents'>>;
export interface BillingInvoiceDto {
  id: string; kind: BillingInvoiceKind; status: BillingInvoiceStatus; invoiceNumber: string | null;
  subtotalCents: number | null; creditAppliedCents: number; taxCents: number; totalCents: number | null;
  lineItems: Array<{ description: string; quantity: number; unitCents: number; totalCents: number }>;
  hostedInvoiceUrl: string | null; periodStart: string | null; periodEnd: string | null; paidAt: string | null; createdAt: string; failureReason: string | null;
}

/** Provider-neutral webhook event (utils/payments/*.parseWebhook → utils/billing.applyBillingEvent). */
export type NormalizedBillingEventType =
  | 'checkout_completed' | 'subscription_updated' | 'subscription_deleted'
  | 'invoice_paid' | 'invoice_payment_failed' | 'payment_method_updated' | 'charge_refunded' | 'ignored';
export interface NormalizedBillingEvent {
  provider: PaymentProviderId;
  providerEventId: string;
  type: NormalizedBillingEventType;
  occurredAt: string;
  companyId: string | null;               // from metadata / client_reference_id when present
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  data: {
    checkoutKind?: 'subscription' | 'credit_pack';
    packCode?: CreditPackCode;
    planCode?: PlanCode;
    subscriptionStatus?: SubscriptionStatus;
    currentPeriodStart?: string; currentPeriodEnd?: string; cancelAtPeriodEnd?: boolean;
    metrcSeatQuantity?: number;
    providerItems?: Record<string, string>; // e.g. { workspaceItemId, seatItemId }
    invoice?: { providerInvoiceId: string; providerChargeId: string | null; invoiceNumber: string | null; kind: BillingInvoiceKind; status: BillingInvoiceStatus; subtotalCents: number | null; taxCents: number; totalCents: number | null; lineItems: BillingInvoiceDto['lineItems']; hostedInvoiceUrl: string | null; periodStart: string | null; periodEnd: string | null; paidAt: string | null; failureReason: string | null; attemptCount: number | null; nextRetryAt: string | null };
    paymentMethod?: PaymentMethodSummary | null;
    paymentMethodToken?: string | null;
    raw?: unknown;
  };
}

/** Input to utils/aiCredits.grantCredits (WS-B) — also used by WS-C when invoices pay. */
export interface GrantCreditsInput {
  companyId: string; sourceType: CreditSourceType; microcredits: number;
  idempotencyKey: string;               // 'trial:<companyId>' | 'inv:<providerInvoiceId>' | 'cs:<checkoutSessionId>' | 'adj:<uuid>'
  expiresAt: string | null; invoiceId?: string | null; userId?: string | null; metadata?: Record<string, unknown>;
}
export type GrantCreditsFn = (input: GrantCreditsInput) => Promise<{ granted: boolean; grantId: string | null }>;

export interface CreditReservation { requestId: string; companyId: string; userId: string | null; workflow: AiWorkflow; reservedMicrocredits: number; shadow: boolean; createdAt: string; }

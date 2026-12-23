import type { Handler } from '@netlify/functions';
import { authorize, resolveContext } from './utils/auth';
import { invoiceDto, jsonResponse as json } from './utils/billing';
import { listInvoices } from './utils/billingStore';
import { captureError } from './utils/sentry';
import type { BillingInvoiceDto } from '../../shared/billing/types';

/** GET → `BillingInvoiceDto[]` newest first (director or admin). `?limit=` up to 500, default 50. */

const MANAGE_ROLE = 'director';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        if (authorize(ctx, MANAGE_ROLE)) return json(403, { error: `Viewing invoices needs the ${MANAGE_ROLE} or admin role; you are ${ctx.role}.`, code: 'ROLE' });
        const rawLimit = Number(event.queryStringParameters?.limit);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 50;
        const rows = await listInvoices(ctx.companyId, limit);
        const response: BillingInvoiceDto[] = rows.map(invoiceDto);
        return json(200, response);
    } catch (error) {
        console.error('billing-invoices error:', error);
        captureError(error, { function: 'billing-invoices' });
        return json(500, { error: 'Internal server error' });
    }
};

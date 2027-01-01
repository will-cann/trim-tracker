import { Handler } from '@netlify/functions';
import { pool } from './utils/db';
import { resolveContext } from './utils/auth';
import {
    ensureConeSupplies,
    ensurePrerollProducts,
    ensurePrerollTemplate,
    loadOpenPrerollRuns,
    loadPrerollSourcePackages,
} from './utils/prerollRuns';

// ─────────────────────────────────────────────────────────────────────────────
// preroll-run-setup (GET)
//
// Everything the "Pre-roll run" sheet needs in one round trip: the company's
// pre-roll SOPs (seeded on first use), the two pre-roll products with their
// fill weights, cone / tube supply items, flower & shake packages to grind,
// and any pre-roll run still open so the sheet can resume it. Self-healing
// by design: a company created after the SOP library shipped gets the
// template and cone items created here rather than a "nothing to do" screen.
// ─────────────────────────────────────────────────────────────────────────────

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const products = await ensurePrerollProducts(client, context.companyId);
            const preroll = await ensurePrerollTemplate(client, context.companyId, 'preroll');
            const infused = await ensurePrerollTemplate(client, context.companyId, 'preroll_infused');
            const coneSupplies = await ensureConeSupplies(client, context.companyId);
            await client.query('COMMIT');

            const infusionTypes = ['rosin', 'bubble_hash', 'distillate', 'kief', 'bho_concentrate', 'live_resin'];
            const sourcePackages = await loadPrerollSourcePackages(client, context.companyId);
            const infusionPackages = await loadPrerollSourcePackages(client, context.companyId, infusionTypes);
            const openRuns = await loadOpenPrerollRuns(client, context.companyId);

            return {
                statusCode: 200,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    templates: { preroll, preroll_infused: infused },
                    products,
                    coneSupplies,
                    sourcePackages,
                    infusionPackages,
                    openRuns,
                }),
            };
        } catch (err) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('Error loading pre-roll run setup:', error);
        return { statusCode: 500, body: JSON.stringify({ error: 'Failed to load pre-roll setup' }) };
    }
};

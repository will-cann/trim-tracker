import type { Handler } from '@netlify/functions';
import { authorizeManifestRequest, jsonResponse as json } from './utils/manifestAuth';
import { normalizeSessionSnapshot, recordManifestEvent, upsertManifestSession } from './utils/manifestTelemetry';
import type { ManifestEventType, ManifestTelemetryRequest } from '../../shared/manifest/telemetry';

/**
 * POST /.netlify/functions/manifest-telemetry
 *
 * Receives non-blocking session snapshots and lifecycle milestones from the
 * standalone manifest picker (`/manifest`) and stores them in `manifest_sessions`
 * and `manifest_events` (migration 071). Auth matches every other manifest
 * endpoint; telemetry failures degrade cleanly instead of blocking the picker.
 */

const ALLOWED_CLIENT_EVENTS = new Set<ManifestEventType>([
    'order_loaded',
    'scan_checkpoint',
    'reconcile_completed',
    't3csv_exported',
    't3csv_copied',
    'order_reset',
]);

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const auth = await authorizeManifestRequest(event.headers);
        if (!auth.ok) return json(auth.status, { error: auth.error });

        let body: ManifestTelemetryRequest;
        try {
            body = JSON.parse(event.body || '{}') as ManifestTelemetryRequest;
        } catch {
            return json(400, { error: 'Invalid JSON body.' });
        }

        const snapshot = body.session ? normalizeSessionSnapshot(body.session) : null;
        if (body.session && !snapshot) {
            return json(400, { error: 'Invalid session payload (session id must be a UUID).' });
        }

        let sessionSaved = false;
        let migrationPending = false;
        if (snapshot) {
            const res = await upsertManifestSession(auth.ctx.companyId, auth.ctx.userId, snapshot);
            sessionSaved = res.saved;
            migrationPending = Boolean(res.migrationPending);
        }

        let eventSaved = false;
        if (body.event) {
            const evType = body.event.eventType;
            if (!ALLOWED_CLIENT_EVENTS.has(evType)) {
                return json(400, { error: `Unsupported event type: ${String(evType)}` });
            }
            eventSaved = await recordManifestEvent({
                companyId: auth.ctx.companyId,
                userId: auth.ctx.userId,
                sessionId: snapshot?.id ?? null,
                eventType: evType,
                orderNumber: body.event.orderNumber ?? snapshot?.orderNumber ?? null,
                licenseNumber: body.event.licenseNumber ?? null,
                ok: body.event.ok !== false,
                durationMs: body.event.durationMs ?? null,
                errorCode: body.event.errorCode ?? null,
                details: body.event.details ?? {},
            });
        }

        if (!snapshot && !body.event) {
            return json(400, { error: 'Provide a session snapshot or event.' });
        }

        return json(200, {
            ok: true,
            sessionSaved,
            eventSaved,
            ...(migrationPending ? { migrationPending: true } : {}),
        });
    } catch (error) {
        console.error('manifest-telemetry error:', error);
        return json(500, { error: 'Internal server error' });
    }
};

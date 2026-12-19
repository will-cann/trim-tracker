import { Handler } from '@netlify/functions';
import { authorizeManifestRequest, jsonResponse as json } from './utils/manifestAuth';
import { grantsAction, t3Licenses, t3PackagePermissions, withT3, T3Error, t3WhoAmI } from './utils/t3';
import { recordManifestEvent, sessionIdFromHeaders } from './utils/manifestTelemetry';
import type { T3License, T3Status } from '../../shared/manifest/t3';

/**
 * Reports whether NeuroCann can talk to Metrc through T3 for the caller's
 * company: which Metrc login the key is bound to, its T3+ subscription, the
 * licences it can see, and whether Metrc lets it create transfers on each.
 * Read-only; used by the manifest picker's Settings and Review screens.
 */

const MAX_PERMISSION_CHECKS = 6;

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const auth = await authorizeManifestRequest(event.headers);
        if (!auth.ok) return json(auth.status, { error: auth.error });

        const startedAt = Date.now();
        const sessionId = sessionIdFromHeaders(event.headers);
        if (!auth.t3) {
            const body: T3Status = { configured: false, mode: 'read-only', connected: false };
            await recordManifestEvent({
                companyId: auth.ctx.companyId,
                userId: auth.ctx.userId,
                sessionId,
                eventType: 't3_status_checked',
                ok: false,
                durationMs: Date.now() - startedAt,
                errorCode: 'NOT_CONFIGURED',
                details: { configured: false, connected: false, mode: 'read-only' },
            });
            return json(200, body);
        }
        const creds = auth.t3;
        const mode = creds.mode;

        return await withT3(creds, async () => {
            let who;
            try {
                who = await t3WhoAmI();
            } catch (err) {
                const message = err instanceof T3Error ? err.message : 'Could not reach T3.';
                const body: T3Status = { configured: true, mode, connected: false, error: message };
                await recordManifestEvent({
                    companyId: auth.ctx.companyId,
                    userId: auth.ctx.userId,
                    sessionId,
                    eventType: 't3_status_checked',
                    ok: false,
                    durationMs: Date.now() - startedAt,
                    errorCode: err instanceof T3Error ? err.code ?? 'T3_ERROR' : 'UNREACHABLE',
                    details: { configured: true, connected: false, mode },
                });
                return json(200, body);
            }

            let licenses: T3License[] = [];
            let error: string | undefined;
            try {
                const list = await t3Licenses();
                licenses = list.map(l => ({ licenseNumber: l.licenseNumber, licenseName: l.licenseName, canCreateTransfer: null }));
                await Promise.all(
                    licenses.slice(0, MAX_PERMISSION_CHECKS).map(async l => {
                        try {
                            l.canCreateTransfer = grantsAction(await t3PackagePermissions(l.licenseNumber), 'new_transfer');
                        } catch {
                            l.canCreateTransfer = null;
                        }
                    }),
                );
            } catch (err) {
                error = err instanceof T3Error ? err.message : 'Could not list licences.';
            }

            const body: T3Status = {
                configured: true,
                mode,
                connected: true,
                username: who.username,
                hostname: who.hostname,
                hasT3plus: who.hasT3plus,
                subscriptionTier: who.t3plusSubscriptionTier ?? null,
                subscriptionStatus: who.subscriptionStatus ?? null,
                apiAccessLevel: who.t3plusApiAccessLevel ?? null,
                licenses,
                error,
            };
            await recordManifestEvent({
                companyId: auth.ctx.companyId,
                userId: auth.ctx.userId,
                sessionId,
                eventType: 't3_status_checked',
                ok: true,
                durationMs: Date.now() - startedAt,
                details: { configured: true, connected: true, mode, licenseCount: licenses.length },
            });
            return json(200, body);
        });
    } catch (error) {
        console.error('t3-status error:', error);
        return json(500, { error: 'Internal server error' });
    }
};

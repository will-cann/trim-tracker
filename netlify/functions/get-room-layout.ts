import { Handler } from '@netlify/functions';
import { resolveContext } from './utils/auth';
import { buildRoomLayout, findPlantsByTag } from './utils/plantMap';

/**
 * GET /get-room-layout?roomId=…
 *   Everything the map view needs for one room: the grid, every live plant
 *   with its cell and strain traits, the health-event history for the room,
 *   the hot-spot surface computed from that history, and the move planner's
 *   suggestions (which may point at empty cells in sibling rooms).
 *
 * GET /get-room-layout?tag=…
 *   Lightweight cross-room Metrc tag lookup for live plants in the caller's
 *   company (full 24-char Metrc tag or trailing 4–12 digits).
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const tag = event.queryStringParameters?.tag;
        if (typeof tag === 'string' && tag.trim().length > 0) {
            const lookup = await findPlantsByTag(context.companyId, tag);
            return {
                statusCode: 200,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(lookup),
            };
        }

        const roomId = event.queryStringParameters?.roomId;
        if (!roomId) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Missing roomId or tag parameter.' }) };
        }

        const layout = await buildRoomLayout(context.companyId, roomId);
        if (!layout) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Room not found.' }) };
        }

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(layout),
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error fetching room layout:', msg);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to fetch room layout', detail: msg }),
        };
    }
};

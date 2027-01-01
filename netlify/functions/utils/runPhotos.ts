import { missingRequiredPhotos, type MissingStepPhotos } from '../../../shared/extraction/runPhotos';

/** The slice of a pg client the gate needs, so it runs inside the caller's transaction. */
export interface Queryable {
    query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

interface PhotoGateRow {
    id: string;
    name: string;
    step_order: number | string;
    status: string;
    requires_photo: boolean;
    photo_min_count: number | string | null;
    photo_count: number | string;
}

/**
 * Steps of a run whose photo requirement (snapshotted on extraction_run_steps
 * at run creation) is not met yet. Empty means Finalize may proceed. Called
 * from update-extraction-run inside the completion transaction, so every
 * path that completes a run (Finish modal, Kanban drag, AI, MCP) is covered.
 */
export async function missingRequiredPhotosForRun(client: Queryable, runId: string): Promise<MissingStepPhotos[]> {
    const { rows } = await client.query(
        `SELECT s.id, s.name, s.step_order, s.status, s.requires_photo, s.photo_min_count,
                (SELECT COUNT(*) FROM extraction_run_photos p WHERE p.run_step_id = s.id)::int AS photo_count
         FROM extraction_run_steps s
         WHERE s.run_id = $1 AND s.requires_photo = true`,
        [runId],
    );
    const counts = new Map<string, number>();
    const steps = (rows as unknown as PhotoGateRow[]).map(r => {
        counts.set(String(r.id), Number(r.photo_count) || 0);
        return {
            id: String(r.id),
            name: String(r.name),
            stepOrder: Number(r.step_order),
            status: String(r.status),
            requiresPhoto: r.requires_photo === true,
            photoMinCount: r.photo_min_count != null ? Number(r.photo_min_count) : 1,
        };
    });
    return missingRequiredPhotos(steps, counts);
}

/**
 * Photos on extraction run steps: wire shape and the Finalize gate rule.
 *
 * Shared by the run UI (RunDetail, FinishRunModal) and the server
 * (update-extraction-run) so both sides agree on when a run may finish.
 * Dependency-free (see shared/README.md).
 */

/** A photo attached to a run, as carried by get-extraction-runs and extraction-run-photos. */
export interface RunPhoto {
    id: string;
    runId: string;
    /** null = run-level photo (not tied to a step). */
    runStepId: string | null;
    /** Signed, expiring URL to the full image. */
    url: string;
    /** Signed, expiring URL to the thumbnail (falls back to the full image server-side). */
    thumbUrl: string;
    width: number | null;
    height: number | null;
    caption: string | null;
    takenAt: string;
}

/** What the gate needs to know about one run step. */
export interface PhotoGateStep {
    id: string;
    name: string;
    stepOrder: number;
    status: string;
    requiresPhoto?: boolean | null;
    photoMinCount?: number | null;
}

/** One step that still blocks Finalize. */
export interface MissingStepPhotos {
    stepId: string;
    name: string;
    stepOrder: number;
    have: number;
    need: number;
}

/** Error code on the 409 update-extraction-run returns when photos are missing. */
export const PHOTOS_REQUIRED_CODE = 'PHOTOS_REQUIRED' as const;

/** Body of that 409 (also the shape the client re-throws). */
export interface PhotosRequiredBody {
    error: string;
    code: typeof PHOTOS_REQUIRED_CODE;
    missingSteps: MissingStepPhotos[];
}

/** Upper bound on photos per step; matches photo_min_count's CHECK in migration 080. */
export const MAX_PHOTOS_PER_STEP = 6;
/** Upper bound on run-level (step-less) photos. */
export const MAX_RUN_LEVEL_PHOTOS = 12;

/** How many photos a step needs when it requires any. */
export function photosNeeded(step: Pick<PhotoGateStep, 'requiresPhoto' | 'photoMinCount'>): number {
    if (!step.requiresPhoto) return 0;
    const n = Number(step.photoMinCount);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_PHOTOS_PER_STEP) : 1;
}

/**
 * Steps whose photo requirement is not yet met. A skipped step never blocks;
 * everything else that requires photos must have at least photo_min_count.
 */
export function missingRequiredPhotos(
    steps: readonly PhotoGateStep[],
    photoCountByStep: ReadonlyMap<string, number> | Record<string, number>,
): MissingStepPhotos[] {
    const count = (id: string) => {
        const v = photoCountByStep instanceof Map ? photoCountByStep.get(id) : (photoCountByStep as Record<string, number>)[id];
        return typeof v === 'number' && v > 0 ? v : 0;
    };
    return [...steps]
        .sort((a, b) => a.stepOrder - b.stepOrder)
        .filter(s => s.status !== 'skipped')
        .map(s => ({ stepId: s.id, name: s.name, stepOrder: s.stepOrder, have: count(s.id), need: photosNeeded(s) }))
        .filter(m => m.need > 0 && m.have < m.need);
}

/** Human sentence for a refusal or a hint: "Press (0/1), Package (1/2)". */
export function describeMissingPhotos(missing: readonly MissingStepPhotos[]): string {
    return missing.map(m => `${m.name} (${m.have}/${m.need})`).join(', ');
}

export function photosRequiredBody(missing: readonly MissingStepPhotos[]): PhotosRequiredBody {
    return {
        error: `Photos are required before this run can be finalized: ${describeMissingPhotos(missing)}.`,
        code: PHOTOS_REQUIRED_CODE,
        missingSteps: [...missing],
    };
}

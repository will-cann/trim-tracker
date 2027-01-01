import { pool } from './db';
import {
    CULTIVATION_PRESET_SOPS,
    type CultivationPresetSOP,
} from '../../../shared/cultivation/presetSops';

/**
 * Idempotently seed the default cultivation SOP library for a company.
 *
 * Uses a per-company transactional advisory lock so concurrent first-load
 * requests for a brand-new workspace never race or duplicate presets. Any
 * preset whose name already exists for the company (active or archived) is
 * skipped, so archived presets are never resurrected.
 */
export async function seedCultivationPresets(
    companyId: string,
    presets: readonly CultivationPresetSOP[] = CULTIVATION_PRESET_SOPS,
): Promise<{ inserted: number; skipped: number }> {
    const client = await pool.connect();
    let inserted = 0;
    let skipped = 0;

    try {
        await client.query('BEGIN');

        await client.query(
            `SELECT pg_advisory_xact_lock(hashtext('seed_cultivation_sops:' || $1))`,
            [companyId],
        );

        const existingResult = await client.query(
            `SELECT name FROM process_templates
             WHERE company_id = $1 AND domain = 'cultivation' AND is_preset = true`,
            [companyId],
        );
        const existingNames = new Set<string>(
            existingResult.rows.map((r: { name: string }) => r.name),
        );

        for (const preset of presets) {
            if (existingNames.has(preset.name)) {
                skipped++;
                continue;
            }

            const { rows: [tmpl] } = await client.query(
                `INSERT INTO process_templates (
                    company_id, name, description, process_type,
                    domain, phase_durations, is_preset
                )
                VALUES ($1, $2, $3, 'custom', 'cultivation', $4, true)
                RETURNING id`,
                [
                    companyId,
                    preset.name,
                    preset.description,
                    JSON.stringify(preset.phaseDurations),
                ],
            );

            for (let i = 0; i < preset.steps.length; i++) {
                const step = preset.steps[i];
                await client.query(
                    `INSERT INTO process_steps (
                        template_id, step_order, name, description,
                        est_hands_on_hours, is_optional,
                        track, phase, phase_week, phase_day,
                        is_span, span_end_week, env_targets,
                        task_category, requires_supplies, is_critical, recurrence
                    )
                    VALUES (
                        $1, $2, $3, $4,
                        $5, false,
                        $6, $7, $8, $9,
                        $10, $11, $12,
                        $13, $14, $15, $16
                    )`,
                    [
                        tmpl.id,
                        i + 1,
                        step.name,
                        step.description,
                        step.estHandsOnHours ?? null,
                        step.track,
                        step.phase,
                        step.phaseWeek,
                        step.phaseDay ?? null,
                        step.isSpan ?? false,
                        step.spanEndWeek ?? null,
                        step.envTargets ? JSON.stringify(step.envTargets) : null,
                        step.taskCategory,
                        step.requiresSupplies ?? null,
                        step.isCritical ?? false,
                        step.recurrence ? JSON.stringify(step.recurrence) : null,
                    ],
                );
            }

            inserted++;
        }

        await client.query('COMMIT');
        return { inserted, skipped };
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Fail-open wrapper called during brand-new company provisioning in `auth.ts`.
 * Never fails sign-in if the SOP tables/columns haven't been migrated yet —
 * `get-process-templates` will also lazily seed on first read.
 */
export async function provisionDefaultSopsForNewCompany(companyId: string): Promise<number> {
    try {
        const { inserted } = await seedCultivationPresets(companyId);
        return inserted;
    } catch (err) {
        console.error(
            `[sops] could not provision default cultivation SOPs for company=${companyId}:`,
            err instanceof Error ? err.message : err,
        );
        return 0;
    }
}

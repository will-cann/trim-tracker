/**
 * Department → synced-entity read matrix (brief §2.D) and financial redaction.
 *
 *     npx vitest run shared/rbac/__tests__/readMatrix.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
    DEPARTMENT_READ_MATRIX,
    FINANCIAL_FIELDS,
    SYNCED_ENTITIES,
    canReadEntity,
    defaultCanViewFinancials,
    isFinancialKey,
    readableEntities,
    redactFinancialRecord,
    redactFinancials,
} from '../readMatrix';

describe('DEPARTMENT_READ_MATRIX', () => {
    it('matches brief §2.D', () => {
        expect(DEPARTMENT_READ_MATRIX.cultivation).toEqual(['plants', 'plant_batches', 'harvests', 'rooms', 'strains']);
        expect(DEPARTMENT_READ_MATRIX.post_harvest).toEqual(['harvests', 'packages', 'rooms']);
        expect(DEPARTMENT_READ_MATRIX.trim).toEqual(['harvests', 'packages', 'rooms']);
        expect(DEPARTMENT_READ_MATRIX.extraction).toEqual(['packages', 'metrc_items', 'extraction_logs']);
        expect(DEPARTMENT_READ_MATRIX.lab).toEqual(['packages', 'metrc_items', 'extraction_logs']);
        expect(DEPARTMENT_READ_MATRIX.procurement).toEqual(['packages', 'metrc_items']);
        expect(DEPARTMENT_READ_MATRIX.compliance).toEqual(SYNCED_ENTITIES);
    });

    it('every entity has a FINANCIAL_FIELDS entry', () => {
        for (const e of SYNCED_ENTITIES) expect(Array.isArray(FINANCIAL_FIELDS[e])).toBe(true);
    });
});

describe('canReadEntity', () => {
    it('admin and director read everything regardless of departments', () => {
        for (const e of SYNCED_ENTITIES) {
            expect(canReadEntity('admin', [], e, { strict: true })).toBe(true);
            expect(canReadEntity('director', ['trim'], e, { strict: true })).toBe(true);
        }
    });

    it('a trim technician cannot read the plant map but can read packages', () => {
        expect(canReadEntity('technician', ['trim'], 'plants')).toBe(false);
        expect(canReadEntity('technician', ['trim'], 'packages')).toBe(true);
        expect(canReadEntity('department_manager', ['trim'], 'plants')).toBe(false);
    });

    it('a cultivation manager reads plants, rooms and harvests but not packages', () => {
        expect(canReadEntity('department_manager', ['cultivation'], 'plants')).toBe(true);
        expect(canReadEntity('department_manager', ['cultivation'], 'rooms')).toBe(true);
        expect(canReadEntity('department_manager', ['cultivation'], 'harvests')).toBe(true);
        expect(canReadEntity('department_manager', ['cultivation'], 'packages')).toBe(false);
        expect(canReadEntity('department_manager', ['cultivation'], 'manifest_analytics')).toBe(false);
    });

    it('departments union: cultivation + extraction reads both sets', () => {
        expect(readableEntities('technician', ['cultivation', 'extraction'])).toEqual([
            'plants', 'plant_batches', 'harvests', 'rooms', 'strains', 'packages', 'metrc_items', 'extraction_logs',
        ]);
    });

    it('compliance reads sync status and manifest analytics', () => {
        expect(canReadEntity('department_manager', ['compliance'], 'sync_status')).toBe(true);
        expect(canReadEntity('technician', ['compliance'], 'manifest_analytics')).toBe(true);
    });

    it('legacy rule: zero departments keeps full read unless strict', () => {
        expect(canReadEntity('technician', [], 'plants')).toBe(true);
        expect(canReadEntity('technician', null, 'packages')).toBe(true);
        expect(canReadEntity('technician', [], 'plants', { strict: true })).toBe(false);
        expect(readableEntities('department_manager', [], { strict: true })).toEqual([]);
    });

    it('ignores unknown department strings', () => {
        expect(canReadEntity('technician', ['marketing'], 'plants', { strict: true })).toBe(false);
        expect(canReadEntity('technician', ['marketing', 'trim'], 'packages', { strict: true })).toBe(true);
    });
});

describe('defaultCanViewFinancials', () => {
    it('follows brief §2.C.3', () => {
        expect(defaultCanViewFinancials('admin', [])).toBe(true);
        expect(defaultCanViewFinancials('director', [])).toBe(true);
        expect(defaultCanViewFinancials('department_manager', ['procurement'])).toBe(true);
        expect(defaultCanViewFinancials('department_manager', ['compliance', 'trim'])).toBe(true);
        expect(defaultCanViewFinancials('department_manager', ['cultivation'])).toBe(false);
        expect(defaultCanViewFinancials('technician', ['procurement'])).toBe(false);
        expect(defaultCanViewFinancials('technician', [])).toBe(false);
    });
});

describe('redactFinancials', () => {
    const rows = [
        { id: 'p1', label: 'ABC', quantity: 12, wholesale_value: '1200.00', wholesaleUnitPrice: 40, costBasis: 10, notes: 'keep', contaminants: ['pm'] },
        { id: 'p2', label: 'DEF', quantity: 3, wholesale_value: null, notes: null },
    ];

    it('returns rows untouched (copied) when the caller may view financials', () => {
        const out = redactFinancials(rows, 'packages', true);
        expect(out).toEqual(rows);
        expect(out).not.toBe(rows);
    });

    it('strips financial keys and leaves non-financial keys intact', () => {
        const out = redactFinancials(rows, 'packages', false);
        expect(out[0]).toEqual({ id: 'p1', label: 'ABC', quantity: 12, notes: 'keep', contaminants: ['pm'] });
        expect(out[1]).toEqual({ id: 'p2', label: 'DEF', quantity: 3, notes: null });
        // input not mutated
        expect(rows[0]).toHaveProperty('wholesale_value');
    });

    it('redacts nested summary blocks and row arrays (manifest analytics)', () => {
        const analytics = {
            windowDays: 30,
            summary: { ordersTotal: 4, wholesaleValue: 9000, casesPerMinute: 1.2 },
            recentSessions: [{ id: 's1', orderNumber: 'A1', wholesaleValue: 200 }, { id: 's2', orderNumber: 'A2', wholesaleValue: null }],
            bySource: [{ kind: 'pdf', count: 4 }],
        };
        const out = redactFinancialRecord(analytics, 'manifest_analytics', false);
        expect(out.summary).toEqual({ ordersTotal: 4, casesPerMinute: 1.2 });
        expect(out.recentSessions).toEqual([{ id: 's1', orderNumber: 'A1' }, { id: 's2', orderNumber: 'A2' }]);
        expect(out.bySource).toEqual([{ kind: 'pdf', count: 4 }]);
        expect(out.windowDays).toBe(30);
    });

    it('isFinancialKey covers entity lists, generic keys and cost_/wholesale prefixes only', () => {
        expect(isFinancialKey('wholesale_value', 'manifest_analytics')).toBe(true);
        expect(isFinancialKey('unit_price')).toBe(true);
        expect(isFinancialKey('lineTotal')).toBe(true);
        expect(isFinancialKey('cost_per_g', 'extraction_logs')).toBe(true);
        expect(isFinancialKey('costume')).toBe(false);
        expect(isFinancialKey('contaminants')).toBe(false);
        expect(isFinancialKey('quantity')).toBe(false);
        expect(isFinancialKey('totalWetWeight', 'harvests')).toBe(false);
    });
});

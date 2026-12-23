import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext } from './utils/auth';
import { licenseScopeParam, loadReadScope, requireRead } from './utils/readScope';
import { redactFinancials } from '../../shared/rbac/readMatrix';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const denied = requireRead(context, 'packages');
        if (denied) return denied;
        const scope = await loadReadScope(context);
        const lic = licenseScopeParam(scope);

        const params = event.queryStringParameters || {};
        const status = params.status;
        const packageType = params.type;

        let result;

        if (status && packageType) {
            result = await sql`
                SELECT p.*, t.tag_number
                FROM packages p
                LEFT JOIN tags t ON p.tag_id = t.id
                WHERE p.company_id = ${context.companyId}
                  AND p.status = ${status}
                  AND p.package_type = ${packageType}
                  AND (${lic}::text[] IS NULL OR p.license_number = ANY(${lic}::text[]))
                ORDER BY p.packaged_date DESC
            `;
        } else if (status) {
            result = await sql`
                SELECT p.*, t.tag_number
                FROM packages p
                LEFT JOIN tags t ON p.tag_id = t.id
                WHERE p.company_id = ${context.companyId}
                  AND p.status = ${status}
                  AND (${lic}::text[] IS NULL OR p.license_number = ANY(${lic}::text[]))
                ORDER BY p.packaged_date DESC
            `;
        } else if (packageType) {
            result = await sql`
                SELECT p.*, t.tag_number
                FROM packages p
                LEFT JOIN tags t ON p.tag_id = t.id
                WHERE p.company_id = ${context.companyId}
                  AND p.status != 'archived'
                  AND p.package_type = ${packageType}
                  AND (${lic}::text[] IS NULL OR p.license_number = ANY(${lic}::text[]))
                ORDER BY p.packaged_date DESC
            `;
        } else {
            result = await sql`
                SELECT p.*, t.tag_number
                FROM packages p
                LEFT JOIN tags t ON p.tag_id = t.id
                WHERE p.company_id = ${context.companyId}
                  AND p.status != 'archived'
                  AND (${lic}::text[] IS NULL OR p.license_number = ANY(${lic}::text[]))
                ORDER BY p.packaged_date DESC
            `;
        }

        const packages = redactFinancials(result.rows.map((row: any) => formatPackage(row)), 'packages', scope.canViewFinancials);

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(packages),
        };
    } catch (error) {
        console.error('Error fetching packages:', error);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to fetch packages' }),
        };
    }
};

function formatPackage(row: any) {
    return {
        id: row.id,
        harvestId: row.harvest_id,
        trimEntryId: row.trim_entry_id,
        tagId: row.tag_id,
        tagNumber: row.tag_number || null,
        sourcePackageId: row.source_package_id || null,
        metrcItemId: row.metrc_item_id || null,
        inputQuantity: row.input_quantity ? parseFloat(row.input_quantity) : null,
        label: row.label,
        packageType: row.package_type,
        itemName: row.item_name,
        strain: row.strain,
        licenseNumber: row.license_number,
        quantity: parseFloat(row.quantity) || 0,
        unit: row.unit,
        wasteWeight: parseFloat(row.waste_weight) || 0,
        location: row.location,
        notes: row.notes,
        contaminants: row.contaminants || [],
        status: row.status,
        labTestingState: row.lab_testing_state,
        isProductionBatch: row.is_production_batch || false,
        isTradeSample: row.is_trade_sample || false,
        isDonation: row.is_donation || false,
        sourceHarvestNames: row.source_harvest_names || [],
        sourcePackageLabels: row.source_package_labels || [],
        metrcSyncedAt: row.metrc_synced_at || null,
        metrcId: row.metrc_id != null ? Number(row.metrc_id) : null,
        metrcLicense: row.metrc_license || null,
        metrcLabState: row.metrc_lab_state || null,
        packagedDate: row.packaged_date,
        finishedDate: row.finished_date,
        createdAt: row.created_at,
    };
}

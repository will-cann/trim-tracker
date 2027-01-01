import { Handler } from '@netlify/functions';
import { pool } from './utils/db';
import { resolveContext } from './utils/auth';
import { isKnownPackageType, knownPackageTypeNames, loadProductCatalog, packageUnitFor } from './utils/productCatalog';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const data = JSON.parse(event.body || '{}');

        // Support single or batch creation
        const packages = Array.isArray(data.packages) ? data.packages : [data];

        if (packages.length === 0) {
            return { statusCode: 400, body: JSON.stringify({ error: 'At least one package is required' }) };
        }

        for (const pkg of packages) {
            if (!pkg.label || !pkg.packageType || !pkg.strain || !pkg.licenseNumber || !pkg.quantity) {
                return {
                    statusCode: 400,
                    body: JSON.stringify({ error: 'label, packageType, strain, licenseNumber, and quantity are required' }),
                };
            }
        }

        const client = await pool.connect();
        try {
            // Any active type in the company's product catalog is a valid package
            // type (pre-rolls, edibles, …); the unit follows the catalog too.
            const catalog = await loadProductCatalog(client, context.companyId);
            for (const pkg of packages) {
                if (!isKnownPackageType(catalog, pkg.packageType)) {
                    return {
                        statusCode: 400,
                        body: JSON.stringify({ error: `Invalid packageType "${pkg.packageType}". Known types: ${knownPackageTypeNames(catalog).join(', ')}` }),
                    };
                }
            }

            await client.query('BEGIN');

            const created = [];

            for (const pkg of packages) {
                // Inherit contaminants from harvest for fresh_frozen packages
                let contaminants = pkg.contaminants || [];
                if (pkg.packageType === 'fresh_frozen' && pkg.harvestId && contaminants.length === 0) {
                    const { rows: [harvest] } = await client.query(
                        `SELECT contaminants FROM harvests WHERE id = $1`,
                        [pkg.harvestId]
                    );
                    if (harvest?.contaminants?.length > 0) {
                        contaminants = harvest.contaminants;
                    }
                }

                // Resolve source harvest names from harvestId if not provided
                let sourceHarvestNames = pkg.sourceHarvestNames || [];
                if (sourceHarvestNames.length === 0 && pkg.harvestId) {
                    const { rows: [h] } = await client.query(
                        `SELECT name FROM harvests WHERE id = $1`,
                        [pkg.harvestId]
                    );
                    if (h?.name) sourceHarvestNames = [h.name];
                }

                // Resolve source package labels from sourcePackageId if not provided
                let sourcePackageLabels = pkg.sourcePackageLabels || [];
                if (sourcePackageLabels.length === 0 && pkg.sourcePackageId) {
                    const { rows: [sp] } = await client.query(
                        `SELECT label FROM packages WHERE id = $1`,
                        [pkg.sourcePackageId]
                    );
                    if (sp?.label) sourcePackageLabels = [sp.label];
                }

                const { rows: [row] } = await client.query(`
                    INSERT INTO packages (
                        company_id, created_by, harvest_id, trim_entry_id, tag_id,
                        source_package_id, input_quantity, metrc_item_id,
                        label, package_type, item_name, strain, license_number,
                        quantity, waste_weight, location, notes, contaminants,
                        is_production_batch, is_trade_sample, is_donation,
                        source_harvest_names, source_package_labels, packaged_date, unit
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)
                    RETURNING *
                `, [
                    context.companyId,
                    context.userId,
                    pkg.harvestId || null,
                    pkg.trimEntryId || null,
                    pkg.tagId || null,
                    pkg.sourcePackageId || null,
                    pkg.inputQuantity || null,
                    pkg.metrcItemId || null,
                    pkg.label,
                    pkg.packageType,
                    pkg.itemName || null,
                    pkg.strain,
                    pkg.licenseNumber,
                    pkg.quantity,
                    pkg.wasteWeight || 0,
                    pkg.location || null,
                    pkg.notes || null,
                    contaminants,
                    pkg.isProductionBatch || false,
                    pkg.isTradeSample || false,
                    pkg.isDonation || false,
                    sourceHarvestNames.length > 0 ? sourceHarvestNames : null,
                    sourcePackageLabels.length > 0 ? sourcePackageLabels : null,
                    pkg.packagedDate || new Date().toISOString(),
                    pkg.unit || packageUnitFor(catalog, pkg.packageType),
                ]);

                // If a tag was specified, mark it as assigned
                if (pkg.tagId) {
                    await client.query(`
                        UPDATE tags SET status = 'assigned', assigned_at = NOW()
                        WHERE id = $1 AND company_id = $2
                    `, [pkg.tagId, context.companyId]);
                }

                created.push(formatPackage(row));
            }

            await client.query('COMMIT');

            return {
                statusCode: 201,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(created.length === 1 ? created[0] : created),
            };
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('Error creating package:', error);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to create package' }),
        };
    }
};

function formatPackage(row: any) {
    return {
        id: row.id,
        harvestId: row.harvest_id,
        trimEntryId: row.trim_entry_id,
        tagId: row.tag_id,
        sourcePackageId: row.source_package_id,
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

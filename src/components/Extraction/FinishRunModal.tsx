import { useState, useMemo, useEffect } from 'react';
import { Check, Plus, Trash2, AlertCircle, AlertTriangle, Loader2, Camera } from 'lucide-react';
import { Modal, Button } from '../ui';
import { apiService, ExtractionRunError, type FinalizeRunOutput, type FinalizeRunCheckIn, type FinalizeRunSupply } from '../../services/apiService';
import type { ExtractionRun, ProductType, RunPhoto, SupplyItem } from '../../types/definitions';
import { computeYield, isEachUnitName, isGramUnitName, parsePrerollSpec, conesNeeded } from '../../../shared/production/preroll';
import { StepPhotoCapture } from './StepPhotoCapture';
import { PHOTOS_REQUIRED_CODE, describeMissingPhotos, missingRequiredPhotos, photosNeeded } from '../../../shared/extraction/runPhotos';

// ─────────────────────────────────────────────────────────────────────────────
// FinishRunModal — schedule-driven run finalization
//
// Opens from two entry points:
//   1. "Finalize Run" button in RunDetail
//   2. Drag-to-Completed in RunKanban
//
// Five sections:
//   1. Check-in summary — every step with requires_weight=true. Pre-filled
//      from check_in_value if the operator already entered it during the run.
//      Blank ones get inline inputs. Finalize is disabled until all are filled.
//   2. Required photos — every step with requires_photo=true (migration 080),
//      with its photos and a camera picker for the blanks. Photos upload as
//      they're picked. Finalize is disabled until each has photo_min_count;
//      the server enforces the same rule (409 PHOTOS_REQUIRED) for every
//      other completion path.
//   3. Outputs produced — pre-filled with one line derived from the run's
//      target_product + final weight check-in. Operator can edit, add, or
//      remove lines. At least one output with quantity > 0 is required.
//   4. Waste & supplies — grams lost during the run, and consumables (cones,
//      tubes …) to debit from the extraction supply pool. A pre-roll run
//      pre-fills its cone item and count (packed + rejects) from the spec.
//   5. Sources to decrement — read-only display of what the completion hook
//      will consume, with the each-unit aware yield the run will record.
//
// On Finalize: submits { status: 'completed', outputs, checkIns, wasteG,
// supplies } to the update-extraction-run endpoint. The completion hook runs
// server-side in a transaction, and the modal closes on success.
// ─────────────────────────────────────────────────────────────────────────────

interface FinishRunModalProps {
    run: ExtractionRun;
    onClose: () => void;
    onCompleted: () => void;
    /** Photos were added or removed inside the modal; the run list should refetch. */
    onPhotosChanged?: () => void;
}

interface OutputLine {
    _key: string;
    packageType: string;
    quantity: string; // string for controlled input
    unit: string;
    label: string;
}

let _lineKey = 0;
const nextLineKey = () => `out_${++_lineKey}`;

function makeDefaultOutputLine(run: ExtractionRun, productTypes: ProductType[]): OutputLine {
    // Derive the initial output line from the run's target_product (if set)
    // and the final step's check_in_value (the last weight the operator entered).
    const targetType = run.targetProduct || '';
    const catalogEntry = productTypes.find(p => p.name === targetType);
    const defaultUnit = catalogEntry?.defaultUnit || 'g';

    // Find the last weight check-in in the run as the default quantity
    const weightSteps = (run.steps || [])
        .filter(s => s.requiresWeight && s.checkInValue != null)
        .sort((a, b) => a.stepOrder - b.stepOrder);
    const lastWeight = weightSteps[weightSteps.length - 1];
    const defaultQty = lastWeight?.checkInValue != null ? String(lastWeight.checkInValue) : '';
    const defaultUnitFromStep = lastWeight?.checkInUnit || defaultUnit;

    const todayStr = new Date().toISOString().slice(0, 10);
    const strainLabel = run.strain || 'Unknown';
    const displayType = catalogEntry?.displayName
        || (targetType ? targetType.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Output');
    const label = targetType
        ? `${strainLabel} - ${displayType} - ${todayStr}`
        : '';

    return {
        _key: nextLineKey(),
        packageType: targetType,
        quantity: defaultQty,
        unit: defaultUnitFromStep,
        label,
    };
}

export const FinishRunModal: React.FC<FinishRunModalProps> = ({ run, onClose, onCompleted, onPhotosChanged }) => {
    const [productTypes, setProductTypes] = useState<ProductType[]>([]);
    // Photos per step, seeded from the run and kept current as the operator
    // adds or removes photos here, so the gate reacts without a refetch.
    const [photosByStep, setPhotosByStep] = useState<Record<string, RunPhoto[]>>(() =>
        Object.fromEntries((run.steps || []).map(s => [s.id, s.photos ?? []]))
    );
    const [templateOutputs, setTemplateOutputs] = useState<string[]>([]); // producibleOutputs from the run's SOP
    const [belowParItems, setBelowParItems] = useState<SupplyItem[]>([]);
    const [supplyItems, setSupplyItems] = useState<SupplyItem[]>([]);
    const [loadingCatalog, setLoadingCatalog] = useState(true);
    const [outputs, setOutputs] = useState<OutputLine[]>([]);
    // Check-in values — map of stepId → numeric string being edited
    const [checkInValues, setCheckInValues] = useState<Record<string, string>>({});
    const [wasteG, setWasteG] = useState('');
    const [supplyLines, setSupplyLines] = useState<Array<{ _key: string; supplyItemId: string; quantity: string }>>([]);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const prerollSpec = useMemo(() => parsePrerollSpec(run.spec), [run.spec]);

    // Load the product catalog + template's producible outputs
    useEffect(() => {
        let cancelled = false;
        const loadCatalog = async () => {
            const [types, templates, lowStock, allSupplies] = await Promise.all([
                apiService.getProductTypes(),
                run.templateId ? apiService.getProcessTemplates('extraction') : Promise.resolve([]),
                apiService.getSupplyItems('extraction', true),
                apiService.getSupplyItems('extraction').catch(() => [] as SupplyItem[]),
            ]);
            if (cancelled) return;
            setProductTypes(types);
            setBelowParItems(lowStock);
            setSupplyItems(allSupplies.filter(s => s.isActive !== false));
            const tmpl = templates.find(t => t.id === run.templateId);
            if (tmpl?.producibleOutputs?.length) setTemplateOutputs(tmpl.producibleOutputs);
            return types;
        };
        loadCatalog()
            .then(types => {
                if (cancelled || !types) return;
                // Seed one default output line once the catalog is loaded
                const first = makeDefaultOutputLine(run, types);
                if (prerollSpec && !first.packageType) first.packageType = prerollSpec.product;
                if (prerollSpec) first.unit = 'each';
                setOutputs([first]);
                // Seed check-in values from existing run data
                const seed: Record<string, string> = {};
                for (const step of run.steps || []) {
                    if (step.requiresWeight) {
                        seed[step.id] = step.checkInValue != null ? String(step.checkInValue) : '';
                    }
                }
                setCheckInValues(seed);
                // A pre-roll run knows its cone item; one line per pre-roll packed.
                if (prerollSpec?.coneSupplyItemId) {
                    setSupplyLines([{ _key: nextLineKey(), supplyItemId: prerollSpec.coneSupplyItemId, quantity: first.quantity || '' }]);
                }
                setLoadingCatalog(false);
            })
            .catch(() => {
                if (cancelled) return;
                setLoadingCatalog(false);
                setError('Failed to load product catalog');
            });
        return () => { cancelled = true; };
    }, [run, prerollSpec]);

    // The pre-roll cone line follows the packed count until the operator edits it by hand.
    const [coneLineTouched, setConeLineTouched] = useState(false);
    const effectiveSupplyLines = useMemo(() => {
        if (!prerollSpec?.coneSupplyItemId || coneLineTouched) return supplyLines;
        const packed = outputs.reduce((sum, o) => sum + (parseFloat(o.quantity) || 0), 0);
        return supplyLines.map(l =>
            l.supplyItemId === prerollSpec.coneSupplyItemId ? { ...l, quantity: packed > 0 ? String(conesNeeded(packed, 0)) : '' } : l
        );
    }, [supplyLines, outputs, prerollSpec, coneLineTouched]);

    // Weight-requiring steps, sorted by order, so the UI reads naturally
    const checkInSteps = useMemo(
        () => (run.steps || [])
            .filter(s => s.requiresWeight)
            .sort((a, b) => a.stepOrder - b.stepOrder),
        [run.steps]
    );

    // Output type options: constrained to SOP's producibleOutputs if set,
    // otherwise all intermediate+finished from the catalog.
    const outputTypeOptions = useMemo(() => {
        const base = productTypes.filter(p => p.category === 'intermediate' || p.category === 'finished');
        if (templateOutputs.length === 0) return base;
        const allowed = new Set(templateOutputs);
        return base.filter(p => allowed.has(p.name));
    }, [productTypes, templateOutputs]);

    const allCheckInsFilled = useMemo(
        () => checkInSteps.every(s => {
            const v = checkInValues[s.id];
            return v !== undefined && v !== '' && !isNaN(parseFloat(v)) && parseFloat(v) >= 0;
        }),
        [checkInSteps, checkInValues]
    );

    // Photo-requiring steps, sorted by order
    const photoSteps = useMemo(
        () => (run.steps || [])
            .filter(s => photosNeeded(s) > 0 && s.status !== 'skipped')
            .sort((a, b) => a.stepOrder - b.stepOrder),
        [run.steps]
    );

    const missingPhotos = useMemo(
        () => missingRequiredPhotos(run.steps || [], Object.fromEntries(Object.entries(photosByStep).map(([id, list]) => [id, list.length]))),
        [run.steps, photosByStep]
    );
    const allPhotosTaken = missingPhotos.length === 0;

    const handleStepPhotos = (stepId: string, photos: RunPhoto[]) => {
        setPhotosByStep(prev => ({ ...prev, [stepId]: photos }));
        onPhotosChanged?.();
    };

    const hasValidOutput = useMemo(
        () => outputs.some(o => o.packageType.trim() && parseFloat(o.quantity) > 0),
        [outputs]
    );

    const canFinalize = !loadingCatalog && allCheckInsFilled && allPhotosTaken && hasValidOutput && !submitting;

    // Source packages to decrement — read-only display
    const sources = useMemo(() => run.sourcePackages || [], [run.sourcePackages]);

    // Yield preview: grams of cannabis in vs. the first output, each-unit aware.
    const yieldPreview = useMemo(() => {
        const first = outputs.find(o => o.packageType.trim() && parseFloat(o.quantity) > 0);
        if (!first) return null;
        const entry = productTypes.find(p => p.name === first.packageType);
        if (entry && entry.isCannabis === false) return null;
        let inputGrams = 0;
        for (const src of sources) {
            const srcEntry = productTypes.find(p => p.name === src.packageType);
            if (srcEntry && srcEntry.isCannabis === false) continue;
            const used = src.quantityUsed != null ? src.quantityUsed : src.quantity;
            if (used == null) continue;
            if (isGramUnitName(src.unit)) inputGrams += used;
            else if (isEachUnitName(src.unit) && srcEntry?.gramWeight) inputGrams += used * srcEntry.gramWeight;
        }
        const unit = first.unit || entry?.defaultUnit || 'g';
        const gramWeight = prerollSpec && (first.packageType === 'preroll' || first.packageType === 'preroll_infused')
            ? prerollSpec.unitWeightG
            : entry?.gramWeight ?? null;
        const result = computeYield({ inputGrams, outputQuantity: parseFloat(first.quantity), outputUnit: unit, outputGramWeight: gramWeight });
        return { ...result, inputGrams, counted: isEachUnitName(unit), gramWeight };
    }, [outputs, productTypes, sources, prerollSpec]);

    const handleAddSupplyLine = () => {
        setSupplyLines(prev => [...prev, { _key: nextLineKey(), supplyItemId: '', quantity: '' }]);
    };
    const handleUpdateSupplyLine = (key: string, field: 'supplyItemId' | 'quantity', value: string) => {
        setConeLineTouched(true);
        setSupplyLines(effectiveSupplyLines.map(l => (l._key === key ? { ...l, [field]: value } : l)));
    };
    const handleRemoveSupplyLine = (key: string) => {
        setConeLineTouched(true);
        setSupplyLines(effectiveSupplyLines.filter(l => l._key !== key));
    };

    const handleAddOutputLine = () => {
        setOutputs(prev => [...prev, {
            _key: nextLineKey(),
            packageType: '',
            quantity: '',
            unit: 'g',
            label: '',
        }]);
    };

    const handleRemoveOutputLine = (key: string) => {
        setOutputs(prev => prev.filter(o => o._key !== key));
    };

    const handleUpdateOutput = (key: string, field: keyof OutputLine, value: string) => {
        setOutputs(prev => prev.map(o => {
            if (o._key !== key) return o;
            const updated = { ...o, [field]: value };
            // When packageType changes, auto-update the unit to the catalog default
            // and regenerate the label if the user hasn't customized it.
            if (field === 'packageType' && value !== o.packageType) {
                const entry = productTypes.find(p => p.name === value);
                if (entry) {
                    updated.unit = entry.defaultUnit;
                    const todayStr = new Date().toISOString().slice(0, 10);
                    const strainLabel = run.strain || 'Unknown';
                    updated.label = `${strainLabel} - ${entry.displayName} - ${todayStr}`;
                }
            }
            return updated;
        }));
    };

    const handleFinalize = async () => {
        if (!canFinalize) return;
        setSubmitting(true);
        setError(null);
        try {
            const finalOutputs: FinalizeRunOutput[] = outputs
                .filter(o => o.packageType.trim() && parseFloat(o.quantity) > 0)
                .map(o => ({
                    packageType: o.packageType,
                    quantity: parseFloat(o.quantity),
                    unit: o.unit || undefined,
                    label: o.label || undefined,
                }));

            const finalCheckIns: FinalizeRunCheckIn[] = [];
            for (const s of checkInSteps) {
                const v = checkInValues[s.id];
                if (v === undefined || v === '') continue;
                const num = parseFloat(v);
                if (isNaN(num)) continue;
                const checkIn: FinalizeRunCheckIn = { stepId: s.id, value: num };
                if (s.weightUnit) checkIn.unit = s.weightUnit;
                finalCheckIns.push(checkIn);
            }

            const finalSupplies: FinalizeRunSupply[] = effectiveSupplyLines
                .filter(l => l.supplyItemId && parseFloat(l.quantity) > 0)
                .map(l => ({ supplyItemId: l.supplyItemId, quantity: parseFloat(l.quantity) }));
            const waste = parseFloat(wasteG);

            await apiService.updateExtractionRun(run.id, {
                status: 'completed',
                outputs: finalOutputs,
                checkIns: finalCheckIns,
                wasteG: !isNaN(waste) && waste > 0 ? waste : undefined,
                supplies: finalSupplies.length > 0 ? finalSupplies : undefined,
            });

            onCompleted();
        } catch (err) {
            if (err instanceof ExtractionRunError && err.code === PHOTOS_REQUIRED_CODE) {
                // Someone removed a photo since this modal loaded (or the run was
                // edited elsewhere). Name the steps so the operator knows where to go.
                setError(`Still missing photos: ${describeMissingPhotos(err.missingSteps)}. Add them above, then finalize.`);
                onPhotosChanged?.();
            } else {
                setError(err instanceof Error ? err.message : 'Failed to finalize run');
            }
            setSubmitting(false);
        }
    };

    return (
        <Modal
            title={`Finalize: ${run.name}`}
            contentClassName="creation-modal finish-run-modal"
            onClose={onClose}
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={submitting}>
                        Cancel
                    </Button>
                    <Button variant="primary" onClick={handleFinalize} disabled={!canFinalize}>
                        {submitting ? (
                            <>
                                <Loader2 size={14} className="animate-spin" /> Finalizing…
                            </>
                        ) : (
                            <>
                                <Check size={14} /> Finalize Run
                            </>
                        )}
                    </Button>
                </>
            }
        >
            {loadingCatalog ? (
                <div className="finish-run-loading">
                    <Loader2 size={16} className="animate-spin" /> Loading…
                </div>
            ) : (
                <div className="finish-run-body">
                    {error && (
                        <div className="finish-run-error">
                            <AlertCircle size={14} /> {error}
                        </div>
                    )}

                    {/* ── Below-par supply alert ───────────────────────────────── */}
                    {belowParItems.length > 0 && (
                        <div style={{
                            display: 'flex', alignItems: 'flex-start', gap: '8px',
                            padding: '10px 12px', borderRadius: 'var(--r-card)',
                            background: 'rgba(250, 158, 82, 0.08)', border: '1px solid rgba(250, 158, 82, 0.2)',
                            fontSize: '12px', color: '#8B6914', marginBottom: '12px',
                        }}>
                            <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
                            <div>
                                <strong>{belowParItems.length} supply {belowParItems.length === 1 ? 'item is' : 'items are'} below par level</strong>
                                <div style={{ marginTop: '4px', color: '#A07D1C' }}>
                                    {belowParItems.slice(0, 5).map(si => (
                                        <div key={si.id}>{si.name}: {si.quantityOnHand} {si.unit} on hand{si.parLevel != null ? ` (par: ${si.parLevel} ${si.unit})` : ''}</div>
                                    ))}
                                    {belowParItems.length > 5 && <div>...and {belowParItems.length - 5} more</div>}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* ── Section 1: check-ins ────────────────────────────────── */}
                    {checkInSteps.length > 0 && (
                        <section className="finish-run-section">
                            <h4 className="finish-run-section-title">Check your check-ins</h4>
                            <div className="finish-run-checkins">
                                {checkInSteps.map(step => {
                                    const val = checkInValues[step.id] ?? '';
                                    const filled = val !== '' && !isNaN(parseFloat(val));
                                    return (
                                        <div
                                            key={step.id}
                                            className={`finish-run-checkin-row ${filled ? 'finish-run-checkin-row--filled' : 'finish-run-checkin-row--missing'}`}
                                        >
                                            <span className="finish-run-checkin-step">
                                                Step {step.stepOrder}: {step.name}
                                            </span>
                                            <div className="finish-run-checkin-input">
                                                <input
                                                    type="number"
                                                    className="field-input"
                                                    value={val}
                                                    onChange={e => setCheckInValues(prev => ({ ...prev, [step.id]: e.target.value }))}
                                                    placeholder="—"
                                                    min="0"
                                                    step="0.01"
                                                />
                                                <span className="finish-run-checkin-unit">
                                                    {step.weightUnit || 'g'}
                                                </span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    )}

                    {/* ── Section 2: required photos ──────────────────────────── */}
                    {photoSteps.length > 0 && (
                        <section className="finish-run-section" aria-label="Required photos">
                            <h4 className="finish-run-section-title">
                                Required photos
                                {!allPhotosTaken && (
                                    <span className="finish-run-section-hint">
                                        <Camera size={11} /> {missingPhotos.length} step{missingPhotos.length !== 1 ? 's' : ''} still need{missingPhotos.length === 1 ? 's' : ''} a photo
                                    </span>
                                )}
                            </h4>
                            <div className="finish-run-checkins">
                                {photoSteps.map(step => {
                                    const have = (photosByStep[step.id] ?? []).length;
                                    const need = photosNeeded(step);
                                    const filled = have >= need;
                                    return (
                                        <div
                                            key={step.id}
                                            className={`finish-run-checkin-row finish-run-photo-row ${filled ? 'finish-run-checkin-row--filled' : 'finish-run-checkin-row--missing'}`}
                                        >
                                            <div className="finish-run-photo-row-head">
                                                <span className="finish-run-checkin-step">
                                                    Step {step.stepOrder}: {step.name}
                                                    {step.photoPrompt && <span className="finish-run-photo-prompt"> — {step.photoPrompt}</span>}
                                                </span>
                                                <span className={`finish-run-photo-count ${filled ? 'ok' : 'missing'}`}>{have}/{need}</span>
                                            </div>
                                            <StepPhotoCapture
                                                runId={run.id}
                                                stepId={step.id}
                                                photos={photosByStep[step.id]}
                                                requiresPhoto={false}
                                                photoMinCount={need}
                                                canEdit
                                                compact
                                                onPhotosChange={photos => handleStepPhotos(step.id, photos)}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    )}

                    {/* ── Section 3: outputs ──────────────────────────────────── */}
                    <section className="finish-run-section">
                        <h4 className="finish-run-section-title">Outputs produced</h4>
                        <div className="finish-run-outputs">
                            {outputs.map(output => {
                                const catalogEntry = productTypes.find(p => p.name === output.packageType);
                                return (
                                    <div key={output._key} className="finish-run-output-row">
                                        <div className="finish-run-output-fields">
                                            <select
                                                className="field-input"
                                                value={output.packageType}
                                                onChange={e => handleUpdateOutput(output._key, 'packageType', e.target.value)}
                                            >
                                                <option value="">— Select type —</option>
                                                {outputTypeOptions.map(p => (
                                                        <option key={p.id} value={p.name}>
                                                            {p.displayName}
                                                        </option>
                                                    ))}
                                            </select>
                                            <input
                                                type="number"
                                                className="field-input finish-run-output-qty"
                                                value={output.quantity}
                                                onChange={e => handleUpdateOutput(output._key, 'quantity', e.target.value)}
                                                placeholder="Qty"
                                                min="0"
                                                step="0.01"
                                            />
                                            <span className="finish-run-output-unit">
                                                {output.unit || catalogEntry?.defaultUnit || 'g'}
                                            </span>
                                            {outputs.length > 1 && (
                                                <button
                                                    className="finish-run-output-remove"
                                                    onClick={() => handleRemoveOutputLine(output._key)}
                                                    title="Remove output"
                                                >
                                                    <Trash2 size={12} />
                                                </button>
                                            )}
                                        </div>
                                        <input
                                            type="text"
                                            className="field-input finish-run-output-label"
                                            value={output.label}
                                            onChange={e => handleUpdateOutput(output._key, 'label', e.target.value)}
                                            placeholder="Package label (auto-generated if blank)"
                                        />
                                    </div>
                                );
                            })}
                            <button
                                className="finish-run-add-output"
                                onClick={handleAddOutputLine}
                                type="button"
                            >
                                <Plus size={12} /> Add another output
                            </button>
                        </div>
                    </section>

                    {/* ── Section 4: waste & supplies consumed ────────────────── */}
                    <section className="finish-run-section">
                        <h4 className="finish-run-section-title">Waste &amp; supplies used</h4>
                        <div className="finish-run-checkins">
                            <div className="finish-run-checkin-row finish-run-checkin-row--filled">
                                <span className="finish-run-checkin-step">Material lost (spillage, stems, rejects)</span>
                                <div className="finish-run-checkin-input">
                                    <input
                                        type="number"
                                        className="field-input"
                                        value={wasteG}
                                        onChange={e => setWasteG(e.target.value)}
                                        placeholder="0"
                                        min="0"
                                        step="0.01"
                                    />
                                    <span className="finish-run-checkin-unit">g</span>
                                </div>
                            </div>
                        </div>
                        <div className="finish-run-outputs" style={{ marginTop: '8px' }}>
                            {effectiveSupplyLines.map(line => {
                                const item = supplyItems.find(s => s.id === line.supplyItemId);
                                const qty = parseFloat(line.quantity) || 0;
                                const short = item && qty > item.quantityOnHand;
                                return (
                                    <div key={line._key} className="finish-run-output-row">
                                        <div className="finish-run-output-fields">
                                            <select
                                                className="field-input"
                                                value={line.supplyItemId}
                                                onChange={e => handleUpdateSupplyLine(line._key, 'supplyItemId', e.target.value)}
                                            >
                                                <option value="">— Supply item —</option>
                                                {supplyItems.map(s => (
                                                    <option key={s.id} value={s.id}>
                                                        {s.name} ({s.quantityOnHand} {s.unit} on hand)
                                                    </option>
                                                ))}
                                            </select>
                                            <input
                                                type="number"
                                                className="field-input finish-run-output-qty"
                                                value={line.quantity}
                                                onChange={e => handleUpdateSupplyLine(line._key, 'quantity', e.target.value)}
                                                placeholder="Qty"
                                                min="0"
                                                step="1"
                                            />
                                            <span className="finish-run-output-unit">{item?.unit || 'ea'}</span>
                                            <button
                                                className="finish-run-output-remove"
                                                onClick={() => handleRemoveSupplyLine(line._key)}
                                                title="Remove supply line"
                                                type="button"
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                        {short && (
                                            <div style={{ fontSize: '11px', color: '#A07D1C', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                <AlertTriangle size={11} /> Only {item.quantityOnHand} {item.unit} on hand — stock will go negative until it's received.
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                            <button className="finish-run-add-output" onClick={handleAddSupplyLine} type="button">
                                <Plus size={12} /> Add supply used{prerollSpec ? ' (tubes, labels…)' : ''}
                            </button>
                        </div>
                    </section>

                    {/* ── Section 5: sources to decrement (read-only) + yield ──── */}
                    {sources.length > 0 && (
                        <section className="finish-run-section">
                            <h4 className="finish-run-section-title">Sources to decrement</h4>
                            <div className="finish-run-sources">
                                {sources.map(src => {
                                    const used = src.quantityUsed != null ? src.quantityUsed : src.quantity;
                                    return (
                                        <div key={src.packageId} className="finish-run-source-row">
                                            <span className="finish-run-source-label">{src.label}</span>
                                            <span className="finish-run-source-delta">
                                                {src.quantity != null ? `${src.quantity}${src.unit || 'g'}` : '—'}
                                                {' → '}
                                                {src.quantity != null && used != null
                                                    ? `${Math.max(0, src.quantity - used)}${src.unit || 'g'}`
                                                    : '—'}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                            {yieldPreview && yieldPreview.inputGrams > 0 && (
                                <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--detail-text)' }}>
                                    {yieldPreview.yieldPct != null ? (
                                        <>
                                            Yield <strong>{yieldPreview.yieldPct}%</strong>
                                            {yieldPreview.counted && yieldPreview.outputGrams != null && (
                                                <> — {yieldPreview.outputGrams} g of product at {yieldPreview.gramWeight} g/unit from {yieldPreview.inputGrams} g in</>
                                            )}
                                            {yieldPreview.counted && yieldPreview.gramsPerUnit != null && (
                                                <>; {yieldPreview.gramsPerUnit} g of input per unit</>
                                            )}
                                        </>
                                    ) : yieldPreview.counted ? (
                                        <>
                                            {yieldPreview.gramsPerUnit != null && <>{yieldPreview.gramsPerUnit} g of input per unit. </>}
                                            No fill weight on this product type, so no yield % will be recorded (set one in Settings → Product catalog).
                                        </>
                                    ) : null}
                                </div>
                            )}
                        </section>
                    )}
                </div>
            )}
        </Modal>
    );
};

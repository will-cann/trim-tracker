import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Cigarette, Loader2, Search } from 'lucide-react';
import { BottomSheet } from '../PlantMap/BottomSheet';
import { apiService, type PrerollRunSetup } from '../../services/apiService';
import { CenteredSpinner } from '../Spinner';
import { ErrorRetry } from '../ErrorRetry';
import {
    CONE_SIZES_G,
    computeYield,
    conesNeeded,
    parsePrerollSpec,
    plannedUnitCount,
    type PrerollProduct,
    type PrerollRunSpec,
} from '../../../shared/production/preroll';

// ─────────────────────────────────────────────────────────────────────────────
// PrerollRunSheet — the 3-screen "make a batch of pre-rolls" flow.
//
//   1. Material  — product, cone size, flower/shake package(s) and grams (or a
//                  target count that derives the grams), optional infusion.
//   2. Start     — review: expected count, cones needed vs. on hand, run name.
//                  Creates an active extraction run on the pre-roll SOP with a
//                  `spec` (cone size, product, cone item). Nothing is consumed.
//   3. Finish    — packed count, rejects, waste. Runs the ordinary completion
//                  hook: creates the counted pre-roll package, decrements the
//                  flower, debits cones (packed + rejects), logs the yield.
//
// Open pre-roll runs are listed on screen 1 so a run started yesterday (or by
// the AI) can be finished here. Reachable from Packages and AI home — it does
// not need the extraction workspace flag or the extraction department.
// ─────────────────────────────────────────────────────────────────────────────

interface PrerollRunSheetProps {
    isOpen: boolean;
    onClose: () => void;
    /** A run was started or finished; callers refresh packages / runs. */
    onChanged?: () => void;
}

type Screen = 'material' | 'start' | 'finish' | 'done';

type SourcePick = { id: string; grams: string };

interface ActiveRun {
    id: string;
    name: string;
    strain: string | null;
    spec: PrerollRunSpec;
    inputGrams: number;
    fillStepId: string | null;
}

type OpenRun = PrerollRunSetup['openRuns'][number];

const round2 = (n: number) => Math.round(n * 100) / 100;
const fmtG = (n: number) => `${round2(n)} g`;

export const PrerollRunSheet: React.FC<PrerollRunSheetProps> = ({ isOpen, onClose, onChanged }) =>
    isOpen ? <PrerollRunSheetInner onClose={onClose} onChanged={onChanged} /> : null;

const PrerollRunSheetInner: React.FC<Omit<PrerollRunSheetProps, 'isOpen'>> = ({ onClose, onChanged }) => {
    const [setup, setSetup] = useState<PrerollRunSetup | null>(null);
    const [setupError, setSetupError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [screen, setScreen] = useState<Screen>('material');

    // Screen 1 state
    const [product, setProduct] = useState<PrerollProduct>('preroll');
    const [sizeChoice, setSizeChoice] = useState<string>('1');
    const [customSize, setCustomSize] = useState('');
    const [targetCount, setTargetCount] = useState('');
    const [query, setQuery] = useState('');
    const [picks, setPicks] = useState<SourcePick[]>([]);
    const [infusionId, setInfusionId] = useState('');
    const [infusionGrams, setInfusionGrams] = useState('');

    // Screen 2 state
    const [runName, setRunName] = useState('');
    const [coneItemId, setConeItemId] = useState('');
    const [starting, setStarting] = useState(false);

    // Screen 3 state
    const [active, setActive] = useState<ActiveRun | null>(null);
    const [packed, setPacked] = useState('');
    const [rejects, setRejects] = useState('');
    const [wasteG, setWasteG] = useState('');
    const [finishing, setFinishing] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);
    const [doneSummary, setDoneSummary] = useState<{ title: string; detail: string } | null>(null);

    useEffect(() => {
        let cancelled = false;
        setSetup(null);
        setSetupError(null);
        apiService.getPrerollRunSetup()
            .then(s => { if (!cancelled) setSetup(s); })
            .catch((e: unknown) => { if (!cancelled) setSetupError(e instanceof Error ? e.message : 'Failed to load'); });
        return () => { cancelled = true; };
    }, [attempt]);

    const unitWeightG = useMemo(() => {
        if (sizeChoice === 'custom') {
            const n = parseFloat(customSize);
            return Number.isFinite(n) && n > 0 ? n : 0;
        }
        return parseFloat(sizeChoice) || 1;
    }, [sizeChoice, customSize]);

    const sourcePackages = useMemo(() => setup?.sourcePackages ?? [], [setup]);
    const filteredSources = useMemo(() => {
        const q = query.trim().toLowerCase();
        return sourcePackages.filter(p => !q || `${p.strain ?? ''} ${p.label} ${p.packageType}`.toLowerCase().includes(q));
    }, [sourcePackages, query]);

    const pickedSources = picks
        .map(p => ({ pick: p, pkg: sourcePackages.find(s => s.id === p.id) }))
        .filter((x): x is { pick: SourcePick; pkg: PrerollRunSetup['sourcePackages'][number] } => !!x.pkg);

    const flowerGrams = pickedSources.reduce((sum, { pick }) => sum + (parseFloat(pick.grams) || 0), 0);
    const overdrawn = pickedSources.find(({ pick, pkg }) => (parseFloat(pick.grams) || 0) > pkg.quantity + 1e-9);
    const plannedCount = plannedUnitCount(flowerGrams, unitWeightG);
    const target = parseInt(targetCount, 10);
    const hasTarget = Number.isFinite(target) && target > 0;
    const gramsForTarget = hasTarget ? round2(target * unitWeightG) : 0;

    const togglePick = (id: string) => {
        setPicks(prev => {
            if (prev.some(p => p.id === id)) return prev.filter(p => p.id !== id);
            const pkg = sourcePackages.find(s => s.id === id);
            if (!pkg) return prev;
            // First pick with a target count draws exactly what the target needs (capped at the package).
            const wanted = prev.length === 0 && hasTarget ? Math.min(gramsForTarget, pkg.quantity) : pkg.quantity;
            return [...prev, { id, grams: String(round2(wanted)) }];
        });
    };
    const setPickGrams = (id: string, grams: string) => setPicks(prev => prev.map(p => (p.id === id ? { ...p, grams } : p)));

    // When the operator types a target count and has exactly one package picked, follow it.
    useEffect(() => {
        if (!hasTarget || picks.length !== 1) return;
        const pkg = sourcePackages.find(s => s.id === picks[0].id);
        if (!pkg) return;
        const wanted = round2(Math.min(gramsForTarget, pkg.quantity));
        setPicks(prev => prev.map(p => (p.id === pkg.id ? { ...p, grams: String(wanted) } : p)));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [gramsForTarget]);

    const primaryStrain = pickedSources[0]?.pkg.strain ?? null;
    const template = setup?.templates[product];
    const cones = useMemo(() => setup?.coneSupplies ?? [], [setup]);
    const coneMatch = useMemo(() => {
        const coneItems = cones.filter(c => /cone/i.test(c.name));
        return coneItems.find(c => c.sizeG != null && Math.abs(c.sizeG - unitWeightG) < 1e-6) || coneItems[0] || null;
    }, [cones, unitWeightG]);

    const goToStart = () => {
        const d = new Date();
        const dateStr = `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getFullYear()).slice(-2)}`;
        setRunName(`${primaryStrain || 'Mixed'} - ${product === 'preroll_infused' ? 'Infused Pre-Rolls' : 'Pre-Rolls'} ${unitWeightG}g - ${dateStr}`);
        setConeItemId(coneMatch?.id || '');
        setActionError(null);
        setScreen('start');
    };

    const canContinue = !!setup && unitWeightG > 0 && pickedSources.length > 0 && flowerGrams > 0 && !overdrawn
        && (product !== 'preroll_infused' || !infusionId || (parseFloat(infusionGrams) || 0) > 0);

    const startRun = async () => {
        if (!template || starting) return;
        setStarting(true);
        setActionError(null);
        try {
            const sourceIds = pickedSources.map(({ pkg }) => pkg.id);
            const quantities: Record<string, number> = {};
            for (const { pick, pkg } of pickedSources) quantities[pkg.id] = parseFloat(pick.grams) || 0;
            if (product === 'preroll_infused' && infusionId) {
                sourceIds.push(infusionId);
                quantities[infusionId] = parseFloat(infusionGrams) || 0;
            }
            const spec: PrerollRunSpec = {
                kind: 'preroll',
                product,
                unitWeightG,
                coneSupplyItemId: coneItemId || null,
                infusionPackageId: product === 'preroll_infused' && infusionId ? infusionId : null,
            };
            const created = await apiService.createExtractionRun({
                templateId: template.id,
                name: runName.trim() || `${primaryStrain || 'Mixed'} pre-rolls`,
                strain: primaryStrain || undefined,
                targetProduct: product,
                sourcePackageIds: sourceIds,
                sourcePackageQuantities: quantities,
                status: 'active',
                spec,
            });
            const fillStep = Array.isArray(created?.steps)
                ? created.steps.find((s: { name?: string }) => /cone/i.test(s.name || ''))
                : null;
            setActive({
                id: created.id,
                name: created.name,
                strain: created.strain ?? primaryStrain,
                spec,
                inputGrams: flowerGrams,
                fillStepId: fillStep?.id || null,
            });
            setPacked(plannedCount > 0 ? String(plannedCount) : '');
            setRejects('');
            setWasteG('');
            onChanged?.();
            setScreen('finish');
        } catch (e) {
            setActionError(e instanceof Error ? e.message : 'Failed to start run');
        } finally {
            setStarting(false);
        }
    };

    const resumeRun = (run: OpenRun) => {
        const spec = parsePrerollSpec(run.spec) || { kind: 'preroll' as const, product: 'preroll' as const, unitWeightG: 1, coneSupplyItemId: null, infusionPackageId: null };
        setActive({
            id: run.id,
            name: run.name,
            strain: run.strain,
            spec,
            inputGrams: run.inputGrams,
            fillStepId: run.fillStepId,
        });
        const expected = plannedUnitCount(run.inputGrams, spec.unitWeightG);
        setPacked(expected > 0 ? String(expected) : '');
        setRejects('');
        setWasteG('');
        setActionError(null);
        setScreen('finish');
    };

    const packedN = Math.max(0, Math.floor(parseFloat(packed) || 0));
    const rejectsN = Math.max(0, Math.floor(parseFloat(rejects) || 0));
    const wasteN = Math.max(0, parseFloat(wasteG) || 0);
    const conesUsed = conesNeeded(packedN, rejectsN);
    const activeCone = active?.spec.coneSupplyItemId ? cones.find(c => c.id === active.spec.coneSupplyItemId) || null : null;
    const finishYield = active
        ? computeYield({ inputGrams: active.inputGrams || null, outputQuantity: packedN, outputUnit: 'each', outputGramWeight: active.spec.unitWeightG })
        : null;
    const accountedG = active ? round2(packedN * active.spec.unitWeightG + wasteN) : 0;
    const unaccountedG = active ? round2(active.inputGrams - accountedG) : 0;

    const finishRun = async () => {
        if (!active || finishing || packedN <= 0) return;
        setFinishing(true);
        setActionError(null);
        try {
            const res = await apiService.updateExtractionRun(active.id, {
                status: 'completed',
                outputs: [{ packageType: active.spec.product, quantity: packedN, unit: 'each', strain: active.strain || undefined }],
                checkIns: active.fillStepId ? [{ stepId: active.fillStepId, value: packedN, unit: 'each' }] : undefined,
                wasteG: wasteN > 0 ? wasteN : undefined,
                supplies: active.spec.coneSupplyItemId && conesUsed > 0
                    ? [{ supplyItemId: active.spec.coneSupplyItemId, quantity: conesUsed, notes: 'Cones used (packed + rejects)' }]
                    : undefined,
            });
            const out = Array.isArray(res?.outputs) ? res.outputs[0] : null;
            const yieldPct = out?.yieldPct ?? finishYield?.yieldPct ?? null;
            setDoneSummary({
                title: `${packedN} ${active.spec.product === 'preroll_infused' ? 'infused pre-roll' : 'pre-roll'}${packedN === 1 ? '' : 's'} packaged`,
                detail: [
                    out?.label ? `Package "${out.label}"` : null,
                    yieldPct != null ? `${yieldPct}% yield` : null,
                    wasteN > 0 ? `${fmtG(wasteN)} waste` : null,
                    activeCone ? `${conesUsed} cones from ${activeCone.name}` : null,
                ].filter(Boolean).join(' · '),
            });
            onChanged?.();
            setScreen('done');
        } catch (e) {
            setActionError(e instanceof Error ? e.message : 'Failed to finish run');
        } finally {
            setFinishing(false);
        }
    };

    const startAnother = useCallback(() => {
        setScreen('material');
        setPicks([]);
        setTargetCount('');
        setInfusionId('');
        setInfusionGrams('');
        setActive(null);
        setDoneSummary(null);
        setActionError(null);
        setAttempt(n => n + 1);
    }, []);

    const stepIndex: Record<Screen, number> = { material: 1, start: 2, finish: 3, done: 4 };
    const step = stepIndex[screen];
    const subtitle = screen === 'material'
        ? 'What are we rolling?'
        : screen === 'start'
            ? 'Check the plan, then start'
            : screen === 'finish'
                ? active?.name ?? 'Finish the run'
                : doneSummary?.title ?? 'Done';

    const footer = (() => {
        if (screen === 'material') {
            return (
                <div className="pm-quicklog-footer">
                    <button type="button" className="btn-cancel pm-tap-btn" onClick={onClose}>Cancel</button>
                    <button type="button" className="btn-primary pm-tap-btn flex-1 justify-center" disabled={!canContinue} onClick={goToStart}>
                        Review <ArrowRight size={16} />
                    </button>
                </div>
            );
        }
        if (screen === 'start') {
            return (
                <div className="pm-quicklog-footer">
                    <button type="button" className="btn-cancel pm-tap-btn" onClick={() => setScreen('material')} disabled={starting}>
                        <ArrowLeft size={16} /> Back
                    </button>
                    <button type="button" className="btn-primary pm-tap-btn flex-1 justify-center" disabled={starting || !template} onClick={startRun}>
                        {starting ? <><Loader2 size={16} className="animate-spin" /> Starting…</> : <>Start run <ArrowRight size={16} /></>}
                    </button>
                </div>
            );
        }
        if (screen === 'finish') {
            return (
                <div className="pm-quicklog-footer">
                    <button type="button" className="btn-cancel pm-tap-btn" onClick={onClose} disabled={finishing} title="The run stays active; finish it later from here or the AI">
                        Finish later
                    </button>
                    <button type="button" className="btn-primary pm-tap-btn flex-1 justify-center" disabled={finishing || packedN <= 0} onClick={finishRun}>
                        {finishing ? <><Loader2 size={16} className="animate-spin" /> Finishing…</> : <><Check size={16} /> Finish &amp; create package</>}
                    </button>
                </div>
            );
        }
        return (
            <div className="pm-quicklog-footer">
                <button type="button" className="btn-cancel pm-tap-btn" onClick={onClose}>Done</button>
                <button type="button" className="btn-primary pm-tap-btn flex-1 justify-center" onClick={startAnother}>
                    Start another <ArrowRight size={16} />
                </button>
            </div>
        );
    })();

    return (
        <BottomSheet isOpen title="Pre-roll run" subtitle={subtitle} onClose={onClose} footer={footer} disableBackdropClose={starting || finishing}>
            {screen !== 'done' && (
                <ol className="pm-steps" aria-label="Pre-roll run steps">
                    {([[1, 'Material'], [2, 'Start'], [3, 'Finish']] as const).map(([num, label]) => (
                        <li key={num} className={`pm-step${step === num ? ' active' : step > num ? ' done' : ''}`}>
                            <span className="pm-step-num">{num}</span>
                            <span>{label}</span>
                        </li>
                    ))}
                </ol>
            )}

            {actionError && (
                <div className="finish-run-error" role="alert" style={{ marginBottom: 10 }}>{actionError}</div>
            )}

            {setupError ? (
                <ErrorRetry message={setupError} onRetry={() => setAttempt(n => n + 1)} />
            ) : !setup ? (
                <CenteredSpinner height="h-40" />
            ) : screen === 'material' ? (
                <div className="pm-quicklog-step" data-testid="preroll-material">
                    {setup.openRuns.length > 0 && (
                        <section style={{ marginBottom: 14 }}>
                            <div className="pm-bench-section">In progress</div>
                            <div className="pm-quicklog-list">
                                {setup.openRuns.map(run => {
                                    const spec = parsePrerollSpec(run.spec);
                                    const expected = spec ? plannedUnitCount(run.inputGrams, spec.unitWeightG) : 0;
                                    return (
                                        <button key={run.id} type="button" className="pm-bench-row" onClick={() => resumeRun(run)} data-testid="preroll-resume">
                                            <span className="pm-bench-coord"><Cigarette size={16} /></span>
                                            <span className="pm-bench-main">
                                                <span className="pm-bench-title">{run.name}</span>
                                                <span className="pm-bench-sub">
                                                    {spec ? `${spec.unitWeightG}g ${spec.product === 'preroll_infused' ? 'infused' : 'cones'}` : 'pre-rolls'}
                                                    {run.inputGrams > 0 ? ` · ${fmtG(run.inputGrams)} in` : ''}
                                                    {expected > 0 ? ` · ≈${expected} units` : ''}
                                                </span>
                                            </span>
                                            <span className="pm-bench-action-hint">Finish</span>
                                            <ArrowRight size={16} className="pm-bench-chev" />
                                        </button>
                                    );
                                })}
                            </div>
                        </section>
                    )}

                    <div className="field">
                        <label className="field-label">Product</label>
                        <div className="chip-group">
                            {setup.products.map(p => (
                                <button key={p.name} type="button" className={`chip ${product === p.name ? 'chip-active' : ''}`} onClick={() => setProduct(p.name)}>
                                    {p.displayName}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="field">
                        <label className="field-label">Cone size</label>
                        <div className="chip-group">
                            {CONE_SIZES_G.map(s => (
                                <button key={s} type="button" className={`chip ${sizeChoice === String(s) ? 'chip-active' : ''}`} onClick={() => setSizeChoice(String(s))}>
                                    {s} g
                                </button>
                            ))}
                            <button type="button" className={`chip ${sizeChoice === 'custom' ? 'chip-active' : ''}`} onClick={() => setSizeChoice('custom')}>Custom</button>
                            {sizeChoice === 'custom' && (
                                <div className="field-input-wrap" style={{ width: 110 }}>
                                    <input type="number" className="field-input" value={customSize} onChange={e => setCustomSize(e.target.value)} min="0.1" step="0.05" placeholder="0.7" aria-label="Custom cone size in grams" />
                                    <span className="field-input-unit">g</span>
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="field">
                        <label className="field-label">Target count <span style={{ fontWeight: 400, color: '#9A968B' }}>(optional)</span></label>
                        <div className="field-input-wrap" style={{ maxWidth: 200 }}>
                            <input type="number" className="field-input" value={targetCount} onChange={e => setTargetCount(e.target.value)} min="1" step="1" placeholder="e.g. 200" />
                            <span className="field-input-unit">units</span>
                        </div>
                        {hasTarget && unitWeightG > 0 && (
                            <p className="field-hint">{target} × {unitWeightG} g = {fmtG(gramsForTarget)} of flower needed.</p>
                        )}
                    </div>

                    <div className="field">
                        <label className="field-label">Flower / shake to grind</label>
                        {sourcePackages.length === 0 ? (
                            <p className="text-sm text-gray-500 py-4">No active flower or shake packages. Create one in Packages first.</p>
                        ) : (
                            <>
                                {sourcePackages.length > 6 && (
                                    <div className="pm-search-wrap">
                                        <Search size={16} className="pm-search-icon" />
                                        <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Filter by strain or label…" className="field-input pm-search-input" aria-label="Filter packages" />
                                    </div>
                                )}
                                <div className="pm-quicklog-list" data-testid="preroll-sources">
                                    {filteredSources.length === 0 ? (
                                        <p className="text-xs text-gray-500 text-center py-4">No matching packages.</p>
                                    ) : filteredSources.map(pkg => {
                                        const pick = picks.find(p => p.id === pkg.id);
                                        const over = pick && (parseFloat(pick.grams) || 0) > pkg.quantity + 1e-9;
                                        return (
                                            <div key={pkg.id} className={`pm-bench-row${pick ? ' selected' : ''}`} style={{ cursor: 'default' }}>
                                                <button type="button" onClick={() => togglePick(pkg.id)} className="pm-bench-main" style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer' }} aria-pressed={!!pick}>
                                                    <span className="pm-bench-title">{pkg.strain || 'Unknown strain'} · {pkg.packageType.replace(/_/g, ' ')}</span>
                                                    <span className="pm-bench-sub">{pkg.label} · {fmtG(pkg.quantity)} available</span>
                                                </button>
                                                {pick ? (
                                                    <div className="field-input-wrap" style={{ width: 120, margin: 0 }}>
                                                        <input type="number" className="field-input" value={pick.grams} onChange={e => setPickGrams(pkg.id, e.target.value)} min="0.1" step="0.1" max={pkg.quantity} aria-label={`Grams to use from ${pkg.label}`} style={over ? { borderColor: '#C44442' } : undefined} />
                                                        <span className="field-input-unit">g</span>
                                                    </div>
                                                ) : (
                                                    <span className="pm-bench-action-hint">Tap to use</span>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </>
                        )}
                        {overdrawn && <p className="field-hint" style={{ color: '#C44442' }}>"{overdrawn.pkg.label}" only has {fmtG(overdrawn.pkg.quantity)}.</p>}
                    </div>

                    {product === 'preroll_infused' && (
                        <div className="field">
                            <label className="field-label">Infusion <span style={{ fontWeight: 400, color: '#9A968B' }}>(optional)</span></label>
                            {setup.infusionPackages.length === 0 ? (
                                <p className="field-hint">No concentrate packages on hand; the run will still be marked infused.</p>
                            ) : (
                                <div className="field-row">
                                    <select className="field-input" value={infusionId} onChange={e => {
                                        setInfusionId(e.target.value);
                                        const pkg = setup.infusionPackages.find(p => p.id === e.target.value);
                                        if (pkg && !infusionGrams) setInfusionGrams(String(Math.min(pkg.quantity, round2(Math.max(plannedCount, 1) * 0.1))));
                                    }}>
                                        <option value="">— none —</option>
                                        {setup.infusionPackages.map(p => (
                                            <option key={p.id} value={p.id}>{p.strain || 'Unknown'} {p.packageType.replace(/_/g, ' ')} · {p.label} · {fmtG(p.quantity)}</option>
                                        ))}
                                    </select>
                                    {infusionId && (
                                        <div className="field-input-wrap" style={{ width: 120 }}>
                                            <input type="number" className="field-input" value={infusionGrams} onChange={e => setInfusionGrams(e.target.value)} min="0.1" step="0.1" aria-label="Grams of concentrate" />
                                            <span className="field-input-unit">g</span>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {flowerGrams > 0 && unitWeightG > 0 && (
                        <div className="finish-run-source-row" style={{ marginTop: 6 }} data-testid="preroll-plan-summary">
                            <span className="finish-run-source-label">Plan</span>
                            <span className="finish-run-source-delta">
                                {fmtG(flowerGrams)} ÷ {unitWeightG} g ≈ <strong>{plannedCount}</strong> pre-rolls
                                {hasTarget && plannedCount < target ? ` (short of ${target})` : ''}
                            </span>
                        </div>
                    )}
                </div>
            ) : screen === 'start' ? (
                <div className="pm-quicklog-step" data-testid="preroll-start">
                    <div className="field">
                        <label className="field-label">Run name</label>
                        <input type="text" className="field-input" value={runName} onChange={e => setRunName(e.target.value)} />
                    </div>

                    <div className="finish-run-sources" style={{ marginBottom: 12 }}>
                        <div className="finish-run-source-row">
                            <span className="finish-run-source-label">SOP</span>
                            <span className="finish-run-source-delta">{template?.name ?? '—'}</span>
                        </div>
                        {pickedSources.map(({ pick, pkg }) => (
                            <div key={pkg.id} className="finish-run-source-row">
                                <span className="finish-run-source-label">{pkg.label}</span>
                                <span className="finish-run-source-delta">{fmtG(pkg.quantity)} → {fmtG(Math.max(0, pkg.quantity - (parseFloat(pick.grams) || 0)))}</span>
                            </div>
                        ))}
                        {product === 'preroll_infused' && infusionId && (
                            <div className="finish-run-source-row">
                                <span className="finish-run-source-label">Infusion</span>
                                <span className="finish-run-source-delta">{fmtG(parseFloat(infusionGrams) || 0)} {setup.infusionPackages.find(p => p.id === infusionId)?.packageType.replace(/_/g, ' ')}</span>
                            </div>
                        )}
                        <div className="finish-run-source-row">
                            <span className="finish-run-source-label">Expected</span>
                            <span className="finish-run-source-delta"><strong>{plannedCount}</strong> × {unitWeightG} g {product === 'preroll_infused' ? 'infused pre-rolls' : 'pre-rolls'}</span>
                        </div>
                    </div>

                    <div className="field">
                        <label className="field-label">Cones</label>
                        {cones.length === 0 ? (
                            <p className="field-hint">No cone supply items yet; cones won't be tracked on this run.</p>
                        ) : (
                            <>
                                <select className="field-input" value={coneItemId} onChange={e => setConeItemId(e.target.value)}>
                                    <option value="">Don't track cones</option>
                                    {cones.map(c => (
                                        <option key={c.id} value={c.id}>{c.name} · {c.quantityOnHand} {c.unit} on hand</option>
                                    ))}
                                </select>
                                {(() => {
                                    const c = cones.find(x => x.id === coneItemId);
                                    if (!c) return null;
                                    const short = plannedCount > c.quantityOnHand;
                                    return (
                                        <p className="field-hint" style={short ? { color: '#B45309' } : undefined}>
                                            Needs about {plannedCount}; {c.quantityOnHand} on hand{short ? ' — short, stock will go negative until received' : ''}.
                                        </p>
                                    );
                                })()}
                            </>
                        )}
                    </div>
                    <p className="field-hint">Nothing is consumed until you finish. Cones are debited for every unit rolled (packed + rejects).</p>
                </div>
            ) : screen === 'finish' && active ? (
                <div className="pm-quicklog-step" data-testid="preroll-finish">
                    <div className="finish-run-sources" style={{ marginBottom: 12 }}>
                        <div className="finish-run-source-row">
                            <span className="finish-run-source-label">Flower in</span>
                            <span className="finish-run-source-delta">{active.inputGrams > 0 ? fmtG(active.inputGrams) : '—'} · {active.spec.unitWeightG} g cones</span>
                        </div>
                    </div>
                    <div className="field-row">
                        <div className="field">
                            <label className="field-label">Packed (good units)</label>
                            <div className="field-input-wrap">
                                <input type="number" className="field-input" value={packed} onChange={e => setPacked(e.target.value)} min="1" step="1" inputMode="numeric" autoFocus />
                                <span className="field-input-unit">units</span>
                            </div>
                        </div>
                        <div className="field">
                            <label className="field-label">Rejects</label>
                            <div className="field-input-wrap">
                                <input type="number" className="field-input" value={rejects} onChange={e => setRejects(e.target.value)} min="0" step="1" inputMode="numeric" placeholder="0" />
                                <span className="field-input-unit">units</span>
                            </div>
                        </div>
                    </div>
                    <div className="field">
                        <label className="field-label">Waste (spillage, stems, reject fill)</label>
                        <div className="field-input-wrap" style={{ maxWidth: 200 }}>
                            <input type="number" className="field-input" value={wasteG} onChange={e => setWasteG(e.target.value)} min="0" step="0.1" inputMode="decimal" placeholder="0" />
                            <span className="field-input-unit">g</span>
                        </div>
                    </div>

                    <div className="finish-run-sources" data-testid="preroll-finish-summary">
                        {finishYield && finishYield.yieldPct != null && (
                            <div className="finish-run-source-row">
                                <span className="finish-run-source-label">Yield</span>
                                <span className="finish-run-source-delta"><strong>{finishYield.yieldPct}%</strong>{finishYield.gramsPerUnit != null ? ` · ${finishYield.gramsPerUnit} g in per unit` : ''}</span>
                            </div>
                        )}
                        {active.inputGrams > 0 && packedN > 0 && (
                            <div className="finish-run-source-row">
                                <span className="finish-run-source-label">Accounted</span>
                                <span className="finish-run-source-delta">
                                    {fmtG(accountedG)} of {fmtG(active.inputGrams)}
                                    {Math.abs(unaccountedG) >= 0.5 ? (unaccountedG > 0 ? ` · ${fmtG(unaccountedG)} unaccounted (waste?)` : ` · ${fmtG(-unaccountedG)} over`) : ''}
                                </span>
                            </div>
                        )}
                        {activeCone && (
                            <div className="finish-run-source-row">
                                <span className="finish-run-source-label">Cones</span>
                                <span className="finish-run-source-delta">−{conesUsed} {activeCone.name} ({activeCone.quantityOnHand} on hand)</span>
                            </div>
                        )}
                    </div>
                    <p className="field-hint" style={{ marginTop: 8 }}>Creates a {packedN || '…'}-unit {active.spec.product === 'preroll_infused' ? 'infused pre-roll' : 'pre-roll'} package, decrements the flower and logs the yield.</p>
                </div>
            ) : screen === 'done' && doneSummary ? (
                <div className="flex flex-col items-center text-center gap-2 py-8" data-testid="preroll-done">
                    <CheckCircle2 size={40} className="text-emerald-500" />
                    <p className="text-base font-semibold text-gray-900">{doneSummary.title}</p>
                    {doneSummary.detail && <p className="text-sm text-gray-500">{doneSummary.detail}</p>}
                    <p className="text-xs text-gray-400">It's in Packages; the run is in the extraction history.</p>
                </div>
            ) : null}
        </BottomSheet>
    );
};

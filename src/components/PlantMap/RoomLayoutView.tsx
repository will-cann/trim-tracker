import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Camera, ClipboardList, FileSpreadsheet, Flame, Grid3x3, Layers, List, MousePointerClick, ScanBarcode, ShieldAlert, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { MapPlant, RoomLayout, HotspotSummary, CohortSortKey, Placement, CellScore, RoomTable, PlantHealthEvent } from '../../types/plantMap';
import { scoreHotspots, proposeLayout, cellKey, CONTAMINANT_MAP, SPREADING_CONTAMINANTS, floweringWeek, contaminantLabel, riskLevel, severityToRotScore, rotScoreLabel, formatFoundLocation, formatPlantCell } from '../../types/plantMap';
import { ImportRoomSheetModal } from './ImportRoomSheetModal';
import { apiService } from '../../services/apiService';
import { RoomGrid } from './RoomGrid';
import type { OverlayMode } from './RoomGrid';
import { LogHealthEventModal } from './LogHealthEventModal';
import { MovePlannerPanel } from './MovePlannerPanel';
import { CohortPanel, cohortValue } from './CohortPanel';
import { HealthEventLog } from './HealthEventLog';
import { PhotoStrip } from './EventPhotos';
import { TableRoomMap } from './TableRoomMap';
import { BottomSheet } from './BottomSheet';
import { MobileBenchList } from './MobileBenchList';
import { QuickLogSheet, type QuickLogTarget } from './QuickLogSheet';
import { MetrcTagFinder, type ScannedPlantMatch } from './MetrcTagFinder';
import { useIsMobilePlantMap } from './usePlantMapLayout';
import { categoryColor, RISK_LABEL, RISK_TEXT_COLOR } from './plantMapColors';
import { CenteredSpinner } from '../Spinner';
import { ErrorRetry } from '../ErrorRetry';
import { consumeViewSelection, type PlantMapSelection } from '../../lib/viewSelection';

type RoomOption = { id: string; name: string; room_type: string; layout_rows?: number | null; layout_cols?: number | null };

interface RoomLayoutViewProps {
    rooms: RoomOption[];
    /** Names of rooms that currently hold plants; when given, only these are offered. */
    roomsWithPlants?: ReadonlySet<string>;
    refreshKey?: number;
    /** Called after any mutation so the card/table views stay in sync. */
    onChanged: () => void;
}

type PanelTab = 'plan' | 'plant' | 'cohorts' | 'log';
type HeatWindow = 30 | 90 | 365 | 'all';

const HEAT_WINDOWS: Array<{ value: HeatWindow; label: string }> = [
    { value: 30, label: '30d' }, { value: 90, label: '90d' }, { value: 365, label: '1y' }, { value: 'all', label: 'All' },
];

const OVERLAYS: Array<{ value: OverlayMode; label: string }> = [
    { value: 'hotspots', label: 'Hot spots' },
    { value: 'health', label: 'Health' },
    { value: 'feed', label: 'Feed' },
    { value: 'flower', label: 'Flower length' },
    { value: 'stretch', label: 'Stretch' },
];

const ROOM_TYPE_ORDER: Record<string, number> = { flower: 0, veg: 1, nursery: 2 };

/** Grid presets read from the facility's bench templates (Airflow Maps workbook): two levels of five benches. */
const GRID_PRESETS: Array<{ key: string; label: string; rows: number; cols: number; meta: { sections: Array<{ name: string; rowStart: number; rowCount: number }>; colStartLabel: string; colEndLabel: string } }> = [
    { key: 'legacy', label: 'Legacy building', rows: 10, cols: 9, meta: { sections: [{ name: 'Upper Level', rowStart: 0, rowCount: 5 }, { name: 'Lower Level', rowStart: 5, rowCount: 5 }], colStartLabel: 'East', colEndLabel: 'West' } },
    { key: 'expansion', label: 'Expansion building', rows: 10, cols: 15, meta: { sections: [{ name: 'Upper Level', rowStart: 0, rowCount: 5 }, { name: 'Lower Level', rowStart: 5, rowCount: 5 }], colStartLabel: 'East', colEndLabel: 'West' } },
];

export const RoomLayoutView: React.FC<RoomLayoutViewProps> = ({ rooms, roomsWithPlants, refreshKey, onChanged }) => {
    const isMobile = useIsMobilePlantMap();
    const mappable = useMemo(() => rooms
        .filter(r => ['flower', 'veg', 'vegetative', 'nursery', 'general', ''].includes(r.room_type || ''))
        .filter(r => !roomsWithPlants || roomsWithPlants.has(r.name))
        .sort((a, b) => (ROOM_TYPE_ORDER[a.room_type] ?? 9) - (ROOM_TYPE_ORDER[b.room_type] ?? 9) || a.name.localeCompare(b.name)),
    [rooms, roomsWithPlants]);

    const [roomId, setRoomId] = useState<string | null>(() => sessionStorage.getItem('plantMap.room'));
    const [layout, setLayout] = useState<RoomLayout | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [hotspots, setHotspots] = useState<HotspotSummary | null>(null);

    const [overlay, setOverlay] = useState<OverlayMode>('hotspots');
    const [heatContaminant, setHeatContaminant] = useState<string>('botrytis');
    const [heatWindow, setHeatWindow] = useState<HeatWindow>('all');
    const [panelTab, setPanelTab] = useState<PanelTab>('plan');
    const [cohortOrder, setCohortOrder] = useState<CohortSortKey[]>(['feed', 'flower', 'stretch']);

    // Mobile-specific state: bench-by-bench vs scrollable grid, zoom, bottom sheet, 3-screen quick log
    const [mobileView, setMobileView] = useState<'benches' | 'grid'>('benches');
    const [gridZoom, setGridZoom] = useState(1);
    const [mobileSheet, setMobileSheet] = useState<PanelTab | null>(null);
    const [quickLogTarget, setQuickLogTarget] = useState<{ open: boolean; target: QuickLogTarget | null }>({ open: false, target: null });

    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [movingId, setMovingId] = useState<string | null>(null);
    const [preview, setPreview] = useState<{ placements: Placement[]; unplaced: string[]; label: string } | null>(null);
    const [showLog, setShowLog] = useState(false);
    const [showImport, setShowImport] = useState(false);
    const [showTagScan, setShowTagScan] = useState(false);
    const [pendingScanFocus, setPendingScanFocus] = useState<{ plantId: string; roomId: string } | null>(null);
    // "Score Flower 1 · bench 3" from a home widget: select that cell once its room has loaded.
    const [pendingSelection, setPendingSelection] = useState<PlantMapSelection | null>(() => consumeViewSelection<PlantMapSelection>('plant-map'));
    const [selectedTable, setSelectedTable] = useState<RoomTable | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [gridDraft, setGridDraft] = useState<{ rows: string; cols: string }>({ rows: '4', cols: '8' });

    // Pick a sensible room on first load.
    useEffect(() => {
        if (mappable.length === 0) return;
        if (roomId && mappable.some(r => r.id === roomId)) return;
        const preferred = mappable.find(r => r.room_type === 'flower' && r.layout_rows && r.layout_cols)
            ?? mappable.find(r => r.layout_rows && r.layout_cols)
            ?? mappable[0];
        setRoomId(preferred.id);
    }, [mappable, roomId]);

    const load = useCallback(async () => {
        if (!roomId) return;
        setLoading(true);
        setError(null);
        try {
            const data = await apiService.getRoomLayout(roomId);
            setLayout(data);
            setGridDraft({ rows: String(data.room.layoutRows ?? 4), cols: String(data.room.layoutCols ?? 8) });
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Failed to load room');
        } finally {
            setLoading(false);
        }
    }, [roomId]);

    useEffect(() => { load(); }, [load, refreshKey]);
    useEffect(() => { if (roomId) sessionStorage.setItem('plantMap.room', roomId); }, [roomId]);

    useEffect(() => {
        let cancelled = false;
        apiService.getHotspots({ days: heatWindow === 'all' ? 'all' : heatWindow, contaminant: heatContaminant })
            .then(d => { if (!cancelled) setHotspots(d); })
            .catch(() => { if (!cancelled) setHotspots(null); });
        return () => { cancelled = true; };
    }, [heatWindow, heatContaminant, refreshKey, layout]);

    const refresh = useCallback(() => {
        load();
        onChanged();
    }, [load, onChanged]);

    const scrollPlantIntoView = useCallback((plantId: string) => {
        const scroll = () => {
            const el = document.querySelector(`[data-plant-id="${plantId}"]`) as HTMLElement | null;
            if (el && typeof el.scrollIntoView === 'function') {
                el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
            }
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll);
        else setTimeout(scroll, 0);
    }, []);

    // After switching rooms for a cross-room Metrc scan, focus & highlight the plant once its layout loads.
    useEffect(() => {
        if (!pendingScanFocus || !layout || layout.room.id !== pendingScanFocus.roomId) return;
        const found = layout.plants.find(p => p.id === pendingScanFocus.plantId);
        setPendingScanFocus(null);
        if (!found) return;
        setSelectedTable(null);
        setMovingId(null);
        setPreview(null);
        setSelected(new Set([found.id]));
        setPanelTab('plant');
        if (isMobile) setMobileSheet('plant');
        scrollPlantIntoView(found.id);
    }, [layout, pendingScanFocus, isMobile, scrollPlantIntoView]);

    useEffect(() => {
        if (!pendingSelection || !layout) return;
        if (pendingSelection.roomId && layout.room.id !== pendingSelection.roomId) {
            if (mappable.some(r => r.id === pendingSelection.roomId)) return; // still switching rooms
            setPendingSelection(null);
            return;
        }
        setPendingSelection(null);
        const { row, col, log } = pendingSelection;
        if (row == null || col == null) return;
        const occupants = layout.plants.filter(p => p.row === row && p.col === col);
        const table = layout.tables.find(t => t.row === row && t.col === col) ?? null;
        setMovingId(null);
        setPreview(null);
        if (occupants.length) {
            setSelectedTable(null);
            setSelected(new Set(occupants.map(p => p.id)));
            setPanelTab('plant');
            if (occupants.length === 1) scrollPlantIntoView(occupants[0].id);
        } else if (table) {
            setSelected(new Set());
            setSelectedTable(table);
            setPanelTab('plant');
        } else {
            return;
        }
        if (!log) { if (isMobile) setMobileSheet('plant'); return; }
        if (isMobile) {
            setMobileSheet(null);
            setQuickLogTarget({ open: true, target: occupants.length === 1 ? { kind: 'plant', plant: occupants[0] } : table ? { kind: 'table', table } : null });
        } else {
            setShowLog(true);
        }
    }, [pendingSelection, layout, mappable, isMobile, scrollPlantIntoView]);

    const handleTagScanFound = useCallback((match: ScannedPlantMatch) => {
        setShowTagScan(false);
        const locationMsg = match.isOtherRoom
            ? formatFoundLocation(match.plant, match.roomName, true)
            : `Found ${match.plant.label} · ${formatPlantCell(match.plant)}`;

        if (!match.isOtherRoom && (!match.roomId || match.roomId === roomId)) {
            setSelectedTable(null);
            setMovingId(null);
            setPreview(null);
            setSelected(new Set([match.plant.id]));
            setPanelTab('plant');
            if (isMobile) setMobileSheet('plant');
            setNotice(locationMsg);
            scrollPlantIntoView(match.plant.id);
            return;
        }

        if (match.roomId && mappable.some(r => r.id === match.roomId)) {
            setSelected(new Set());
            setSelectedTable(null);
            setMovingId(null);
            setPreview(null);
            setMobileSheet(null);
            setNotice(locationMsg);
            setPendingScanFocus({ plantId: match.plant.id, roomId: match.roomId });
            setRoomId(match.roomId);
            return;
        }

        // Plant belongs to a room not listed on the map (or unassigned): jump straight into logging.
        setNotice(locationMsg);
        setQuickLogTarget({
            open: true,
            target: {
                kind: 'plant',
                plant: match.plant,
                roomName: match.roomName,
                isOtherRoom: true,
                foundByScan: true,
            },
        });
    }, [roomId, mappable, isMobile, scrollPlantIntoView]);

    // Heat surface for the overlay (client-side, so filters are instant).
    const heatCells: CellScore[] = useMemo(() => {
        if (!layout?.room.layoutRows || !layout.room.layoutCols) return [];
        return scoreHotspots(
            layout.events.map(e => ({ row: e.row, col: e.col, contaminant: e.contaminant, severity: e.severity, observedAt: e.observedAt, status: e.status })),
            {
                rows: layout.room.layoutRows,
                cols: layout.room.layoutCols,
                contaminants: heatContaminant === 'all' ? null : [heatContaminant],
                windowDays: heatWindow === 'all' ? null : heatWindow,
            },
        ).cells;
    }, [layout, heatContaminant, heatWindow]);

    const plants = layout?.plants ?? [];
    const tables = layout?.tables ?? [];
    const isTableRoom = tables.length > 0;
    // Latest active bud-rot score per table cell, for the chips.
    const tableScores = useMemo(() => {
        const m = new Map<string, number>();
        const seen = new Set<string>();
        for (const e of layout?.events ?? []) {
            if (e.status !== 'active' || e.contaminant !== 'botrytis' || e.row == null || e.col == null) continue;
            const key = cellKey(e.row, e.col);
            if (seen.has(key)) continue;   // events are newest first
            seen.add(key);
            m.set(key, e.rotScore ?? severityToRotScore(e.severity));
        }
        return m;
    }, [layout]);
    const selectedTableLive = selectedTable ? tables.find(t => t.row === selectedTable.row && t.col === selectedTable.col) ?? null : null;
    const placed = plants.filter(p => p.row != null && p.col != null);
    const unplaced = plants.filter(p => p.row == null || p.col == null);
    const hasLayout = !!(layout?.room.layoutRows && layout?.room.layoutCols);

    const colorBy: 'feed' | 'flower' | 'stretch' = overlay === 'flower' ? 'flower' : overlay === 'stretch' ? 'stretch' : 'feed';
    const cohortColorIndex = useMemo(() => {
        const values = [...new Set(plants.map(p => cohortValue(p, colorBy)))].sort();
        return new Map(values.map((v, i) => [v, i]));
    }, [plants, colorBy]);
    const cohortColor = useCallback((p: MapPlant) => {
        if (overlay !== 'feed' && overlay !== 'flower' && overlay !== 'stretch') return undefined;
        return categoryColor(cohortColorIndex.get(cohortValue(p, colorBy)) ?? 0);
    }, [overlay, cohortColorIndex, colorBy]);

    const selectedPlants = plants.filter(p => selected.has(p.id));
    const focusPlant = selectedPlants.length === 1 ? selectedPlants[0] : null;

    const handlePlantClick = (plant: MapPlant, e?: React.MouseEvent) => {
        if (movingId) {
            // Clicking an occupied cell while moving = swap.
            if (plant.id !== movingId && plant.row != null && plant.col != null) {
                placeMoving(plant.row, plant.col, plant);
            }
            return;
        }
        setSelectedTable(null);
        setSelected(prev => {
            const multi = !!(e && (e.metaKey || e.ctrlKey || e.shiftKey));
            const next = multi ? new Set(prev) : new Set<string>();
            if (prev.has(plant.id) && multi) next.delete(plant.id);
            else next.add(plant.id);
            return next;
        });
        setPanelTab('plant');
        if (isMobile) setMobileSheet('plant');
    };

    const handleTableClick = (table: RoomTable) => {
        if (movingId) return;
        setSelected(new Set());
        setSelectedTable(prev => prev && prev.row === table.row && prev.col === table.col ? null : table);
        setPanelTab('plant');
        if (isMobile) setMobileSheet('plant');
    };

    const openQuickLog = (target: QuickLogTarget | null = null) => {
        setMobileSheet(null);
        setQuickLogTarget({ open: true, target });
    };

    const placeMoving = async (row: number, col: number, occupant: MapPlant | null) => {
        if (!movingId || !layout) return;
        const mover = plants.find(p => p.id === movingId);
        if (!mover) return;
        setBusy(true);
        setNotice(null);
        try {
            const placements: Placement[] = [{ plantId: movingId, row, col }];
            // Swap: the occupant takes the mover's old cell (if it had one).
            if (occupant && mover.row != null && mover.col != null) {
                placements.push({ plantId: occupant.id, row: mover.row, col: mover.col });
            }
            const res = await apiService.setPlantPositions({ roomId: layout.room.id, placements });
            if (res.bumped.length) setNotice(`${res.bumped.join(', ')} taken off the grid — place again.`);
            setMovingId(null);
            refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : 'Failed to place plant');
        } finally {
            setBusy(false);
        }
    };

    const handleCellClick = (row: number, col: number, occupant: MapPlant | null) => {
        if (movingId) {
            placeMoving(row, col, occupant);
            return;
        }
        if (!occupant) { setSelected(new Set()); setSelectedTable(null); }
    };

    const startMove = (plantId: string) => {
        setMovingId(plantId);
        setPreview(null);
        setNotice('Click a cell to place it. Clicking an occupied cell swaps the two plants.');
    };

    const clearPosition = async (plantIds: string[]) => {
        setBusy(true);
        try {
            await apiService.setPlantPositions({ clearPlantIds: plantIds });
            setSelected(new Set());
            refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : 'Failed to clear position');
        } finally {
            setBusy(false);
        }
    };

    const buildPreview = (subject: MapPlant[], keepOthers: boolean, label: string) => {
        if (!layout?.room.layoutRows || !layout.room.layoutCols) return;
        const occupied = new Set<string>();
        if (keepOthers) {
            const subjectIds = new Set(subject.map(p => p.id));
            for (const p of placed) if (!subjectIds.has(p.id)) occupied.add(cellKey(p.row!, p.col!));
        }
        const result = proposeLayout(
            subject.map(p => ({ id: p.id, label: p.label, strainName: p.strainName, feedProfile: p.feedProfile, floweringDays: p.floweringDays, stretchTrait: p.stretchTrait })),
            { rows: layout.room.layoutRows, cols: layout.room.layoutCols, cells: layout.cells, occupied, order: cohortOrder },
        );
        // Keep untouched plants where they are so the preview shows the whole room.
        const placements = keepOthers
            ? [...result.placements, ...placed.filter(p => !subject.some(s => s.id === p.id)).map(p => ({ plantId: p.id, row: p.row!, col: p.col! }))]
            : result.placements;
        setMovingId(null);
        setSelected(new Set());
        setPreview({ placements, unplaced: result.unplaced, label });
        const moves = result.placements.filter(pl => {
            const p = plants.find(x => x.id === pl.plantId);
            return !p || p.row !== pl.row || p.col !== pl.col;
        }).length;
        setNotice(`${label}: ${moves} plant${moves === 1 ? '' : 's'} would move${result.unplaced.length ? `, ${result.unplaced.length} don't fit` : ''}${result.avoidedCells.length ? `, ${result.avoidedCells.length} hot cell${result.avoidedCells.length === 1 ? '' : 's'} left empty` : ''}.`);
    };

    const applyPreview = async () => {
        if (!preview || !layout) return;
        setBusy(true);
        try {
            const changed = preview.placements.filter(pl => {
                const p = plants.find(x => x.id === pl.plantId);
                return !p || p.row !== pl.row || p.col !== pl.col;
            });
            if (changed.length) {
                // Send the whole arrangement so swaps resolve in one transaction.
                await apiService.setPlantPositions({ roomId: layout.room.id, placements: preview.placements });
            }
            setPreview(null);
            setNotice(null);
            refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : 'Failed to apply arrangement');
        } finally {
            setBusy(false);
        }
    };

    const saveGrid = async (preset?: typeof GRID_PRESETS[number]) => {
        if (!layout) return;
        const rows = preset ? preset.rows : parseInt(gridDraft.rows, 10);
        const cols = preset ? preset.cols : parseInt(gridDraft.cols, 10);
        if (!rows || !cols || rows < 1 || cols < 1) { setNotice('Rows and columns must be at least 1.'); return; }
        setBusy(true);
        try {
            await apiService.updateRoom(layout.room.id, { layoutRows: rows, layoutCols: cols, ...(preset ? { layoutMeta: preset.meta } : {}) });
            setNotice(null);
            refresh();
        } catch (e) {
            setNotice(e instanceof Error ? e.message : 'Failed to save grid');
        } finally {
            setBusy(false);
        }
    };

    const targetCells = useMemo(() => (layout?.plan.suggestions ?? [])
        .filter(s => s.to && s.to.roomId === layout?.room.id)
        .map(s => ({ row: s.to!.row, col: s.to!.col })), [layout]);

    const roomSummary = hotspots?.rooms.find(r => r.roomId === roomId) ?? null;

    if (mappable.length === 0) {
        return (
            <div className="room-map-empty mt-6">
                <Grid3x3 size={18} className="text-gray-300" />
                <p>{rooms.length ? 'No room holds plants yet. Add a planting and it will show up here.' : 'Add a flower or veg room in Settings → Rooms to start mapping plants.'}</p>
            </div>
        );
    }

    const activeEventsCount = layout ? layout.events.filter(e => e.status === 'active').length : 0;

    return (
        <div className={`room-map${isMobile ? ' room-map--mobile' : ''}`}>
            {/* ── Toolbar ─────────────────────────────────────────────── */}
            <div className="room-map-toolbar">
                <select className="field-input room-map-room-select" value={roomId ?? ''} onChange={e => { setRoomId(e.target.value); setSelected(new Set()); setSelectedTable(null); setMovingId(null); setPreview(null); setMobileSheet(null); }}>
                    {mappable.map(r => {
                        const hs = hotspots?.rooms.find(h => h.roomId === r.id);
                        return (
                            <option key={r.id} value={r.id}>
                                {r.name}{hs?.activeEvents ? ` · ${hs.activeEvents} active` : ''}{!r.layout_rows ? ' · no grid' : ''}
                            </option>
                        );
                    })}
                </select>

                {isMobile && !isTableRoom && (
                    <button
                        type="button"
                        className="pm-scan-toolbar-btn"
                        onClick={() => setShowTagScan(true)}
                    >
                        <ScanBarcode size={16} /> Scan Metrc tag
                    </button>
                )}

                {isMobile && !isTableRoom && hasLayout && (
                    <div className="room-map-seg pm-view-seg" role="tablist" aria-label="Mobile room view">
                        <button type="button" role="tab" aria-selected={mobileView === 'benches'} className={`room-map-seg-btn ${mobileView === 'benches' ? 'active' : ''}`} onClick={() => setMobileView('benches')}>
                            <List size={14} className="inline mr-1" />Benches
                        </button>
                        <button type="button" role="tab" aria-selected={mobileView === 'grid'} className={`room-map-seg-btn ${mobileView === 'grid' ? 'active' : ''}`} onClick={() => setMobileView('grid')}>
                            <Grid3x3 size={14} className="inline mr-1" />Grid
                        </button>
                    </div>
                )}

                {!isTableRoom && (
                    <div className="room-map-seg room-map-seg--scroll">
                        {OVERLAYS.map(o => (
                            <button key={o.value} className={`room-map-seg-btn ${overlay === o.value ? 'active' : ''}`} onClick={() => setOverlay(o.value)}>{o.label}</button>
                        ))}
                    </div>
                )}

                {!isTableRoom && overlay === 'hotspots' && (
                    <>
                        <select className="field-input room-map-small-select" value={heatContaminant} onChange={e => setHeatContaminant(e.target.value)} title="Which issue to map">
                            <option value="botrytis">Bud rot (botrytis)</option>
                            <option value="all">All spreading issues</option>
                            {SPREADING_CONTAMINANTS.filter(k => k !== 'botrytis').map(k => (
                                <option key={k} value={k}>{CONTAMINANT_MAP[k].label}</option>
                            ))}
                        </select>
                        <div className="room-map-seg">
                            {HEAT_WINDOWS.map(w => (
                                <button key={String(w.value)} className={`room-map-seg-btn ${heatWindow === w.value ? 'active' : ''}`} onClick={() => setHeatWindow(w.value)}>{w.label}</button>
                            ))}
                        </div>
                    </>
                )}

                {!isMobile && <div className="flex-1" />}

                {!isTableRoom && !isMobile && (
                    <button
                        type="button"
                        className="btn-secondary text-xs px-2.5 py-1.5"
                        onClick={() => setShowTagScan(true)}
                        title="Scan a Metrc tag to quickly find and highlight a plant cell"
                    >
                        <ScanBarcode size={13} /> Scan tag
                    </button>
                )}
                {!isTableRoom && (
                    <button className="btn-secondary text-xs px-2.5 py-1.5" onClick={() => setShowImport(true)} title="Import a room map + health report workbook">
                        <FileSpreadsheet size={13} /> Import sheet
                    </button>
                )}
                {!isTableRoom && !isMobile && (
                <button
                    className="btn-new-batch text-xs px-2.5 py-1.5"
                    onClick={() => setShowLog(true)}
                    disabled={selectedPlants.length === 0 && !selectedTableLive}
                    title={selectedTableLive ? 'Score the selected table' : selectedPlants.length ? 'Log an issue on the selected plants' : 'Select plants or a table on the grid first'}
                >
                    <AlertTriangle size={13} /> {selectedTableLive ? 'Score table' : `Log issue${selectedPlants.length ? ` (${selectedPlants.length})` : ''}`}
                </button>
                )}
            </div>

            {/* ── Facility strip ──────────────────────────────────────── */}
            {hotspots && hotspots.rooms.some(r => r.activeEvents > 0 || r.eventsInWindow > 0) && (
                <div className="room-map-strip">
                    <Flame size={12} className="text-orange-500 shrink-0" />
                    <span className="text-[11px] text-gray-500 shrink-0">
                        {hotspots.contaminant ? contaminantLabel(hotspots.contaminant) : 'Spreading issues'}{hotspots.windowDays ? `, ${hotspots.windowDays}d` : ''}:
                    </span>
                    {hotspots.rooms.filter(r => r.activeEvents > 0 || r.eventsInWindow > 0).map(r => (
                        <button key={r.roomId} className={`room-map-strip-chip ${r.roomId === roomId ? 'active' : ''}`} onClick={() => setRoomId(r.roomId)}>
                            {r.roomName}
                            {r.activeEvents > 0 && <span className="room-map-strip-active">{r.activeEvents} active</span>}
                            {r.hottestCells[0] && <span className="text-gray-400"> · hottest R{r.hottestCells[0].row + 1}·{r.hottestCells[0].col + 1}</span>}
                        </button>
                    ))}
                </div>
            )}

            {(notice || preview || movingId) && (
                <div className={`room-map-notice ${preview ? 'preview' : ''}`}>
                    <MousePointerClick size={13} />
                    <span className="flex-1">{notice}</span>
                    {preview && (
                        <>
                            <button className="btn-primary text-xs px-2 py-1" onClick={applyPreview} disabled={busy}>Apply arrangement</button>
                            <button className="btn-cancel text-xs px-2 py-1" onClick={() => { setPreview(null); setNotice(null); }}>Cancel</button>
                        </>
                    )}
                    {movingId && (
                        <button className="btn-cancel text-xs px-2 py-1" onClick={() => { setMovingId(null); setNotice(null); }}>Cancel move</button>
                    )}
                    {!preview && !movingId && focusPlant && (
                        <button
                            type="button"
                            className="btn-primary text-xs px-2 py-1"
                            onClick={() => (isMobile ? openQuickLog({ kind: 'plant', plant: focusPlant }) : setShowLog(true))}
                        >
                            Log issue
                        </button>
                    )}
                    {!preview && !movingId && (
                        <button className="room-map-icon-btn" onClick={() => setNotice(null)}><X size={12} /></button>
                    )}
                </div>
            )}

            {/* ── Body ────────────────────────────────────────────────── */}
            <div className={`room-map-body${isTableRoom ? ' room-map-body--single' : ''}`}>
                <div className={`room-map-main${isTableRoom ? ' room-map-main--flush' : ''}`}>
                    {loading && !layout ? (
                        <CenteredSpinner label="Loading room…" height="py-16" />
                    ) : error ? (
                        <ErrorRetry message={error} onRetry={load} />
                    ) : layout && !hasLayout ? (
                        <div className="room-map-setup">
                            <Grid3x3 size={20} className="text-gray-300" />
                            <h3 className="text-sm font-semibold text-gray-800">Set up the grid for {layout.room.name}</h3>
                            <p className="text-xs text-gray-500 max-w-md">
                                Rows are benches or tables, columns are positions along the bench. Match how your team already refers to spots ("bench 3, fourth from the left").
                            </p>
                            <div className="flex items-center gap-2">
                                <input type="number" min={1} max={60} value={gridDraft.rows} onChange={e => setGridDraft(d => ({ ...d, rows: e.target.value }))} className="field-input w-20" placeholder="Rows" />
                                <span className="text-gray-400">×</span>
                                <input type="number" min={1} max={60} value={gridDraft.cols} onChange={e => setGridDraft(d => ({ ...d, cols: e.target.value }))} className="field-input w-20" placeholder="Columns" />
                                <button className="btn-primary text-xs px-3 py-1.5" onClick={() => saveGrid()} disabled={busy}>Save grid</button>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap justify-center">
                                <span className="text-[11px] text-gray-400">Presets:</span>
                                {GRID_PRESETS.map(p => (
                                    <button key={p.key} className="btn-secondary text-xs px-2.5 py-1" onClick={() => saveGrid(p)} disabled={busy} title={`${p.rows} benches × ${p.cols} positions, ${p.meta.sections.map(s => s.name).join(' / ')}, ${p.meta.colStartLabel} → ${p.meta.colEndLabel}`}>
                                        {p.label} · {p.rows}×{p.cols}
                                    </button>
                                ))}
                            </div>
                            <p className="text-[11px] text-gray-400">or</p>
                            <button className="btn-secondary text-xs px-3 py-1.5" onClick={() => setShowImport(true)}>
                                <FileSpreadsheet size={13} /> Import a room sheet (tables + scores)
                            </button>
                            {plants.length > 0 && <p className="text-[11px] text-gray-400">{plants.length} plant{plants.length === 1 ? '' : 's'} in this room will be ready to place.</p>}
                        </div>
                    ) : layout && isTableRoom ? (
                        // Rooms scored by table (sheet imports): one-line tiles tinted by
                        // score, with the hover card and side panel inside the component.
                        <TableRoomMap
                            room={{ name: layout.room.name, layoutRows: layout.room.layoutRows!, layoutCols: layout.room.layoutCols!, layoutMeta: layout.room.layoutMeta }}
                            tables={tables}
                            events={layout.events.filter(e => e.plantId == null)}
                            onScoreTable={(table) => { setSelected(new Set()); setSelectedTable(table); setShowLog(true); }}
                            onQuickScore={(table) => openQuickLog(table ? { kind: 'table', table } : null)}
                            onResolve={async (eventIds) => {
                                setBusy(true);
                                try { await apiService.resolvePlantHealthEvents({ eventIds }); refresh(); }
                                catch (e) { setNotice(e instanceof Error ? e.message : 'Failed to resolve'); }
                                finally { setBusy(false); }
                            }}
                            onImportSheet={() => setShowImport(true)}
                        />
                    ) : layout ? (
                        <>
                            {isMobile && mobileView === 'benches' ? (
                                <MobileBenchList
                                    rows={layout.room.layoutRows!}
                                    cols={layout.room.layoutCols!}
                                    plants={plants}
                                    tables={tables}
                                    tableScores={tableScores}
                                    layoutMeta={layout.room.layoutMeta}
                                    heatCells={heatCells}
                                    selectedPlantIds={selected}
                                    selectedTableKey={selectedTableLive ? cellKey(selectedTableLive.row, selectedTableLive.col) : null}
                                    movingId={movingId}
                                    onPlantTap={p => handlePlantClick(p)}
                                    onTableTap={handleTableClick}
                                    onEmptyCellTap={(r, c) => handleCellClick(r, c, null)}
                                />
                            ) : (
                                <>
                                    {isMobile && (
                                        <div className="pm-zoom-bar">
                                            <span className="text-[11px] text-gray-500">Scroll or zoom grid</span>
                                            <div className="pm-zoom-controls">
                                                <button type="button" className="pm-zoom-btn" onClick={() => setGridZoom(z => Math.max(0.75, +(z - 0.25).toFixed(2)))} disabled={gridZoom <= 0.75} aria-label="Zoom out"><ZoomOut size={15} /></button>
                                                <span className="pm-zoom-val">{Math.round(gridZoom * 100)}%</span>
                                                <button type="button" className="pm-zoom-btn" onClick={() => setGridZoom(z => Math.min(1.5, +(z + 0.25).toFixed(2)))} disabled={gridZoom >= 1.5} aria-label="Zoom in"><ZoomIn size={15} /></button>
                                            </div>
                                        </div>
                                    )}
                                    <RoomGrid
                                        rows={layout.room.layoutRows!}
                                        cols={layout.room.layoutCols!}
                                        plants={plants}
                                        tables={tables}
                                        tableScores={tableScores}
                                        layoutMeta={layout.room.layoutMeta}
                                        cells={heatCells}
                                        overlay={overlay}
                                        cohortColor={cohortColor}
                                        selectedIds={selected}
                                        selectedTableKey={selectedTableLive ? cellKey(selectedTableLive.row, selectedTableLive.col) : null}
                                        movingId={movingId}
                                        onTableClick={handleTableClick}
                                        preview={preview?.placements ?? null}
                                        avoidCells={layout.plan.avoidCells}
                                        targetCells={targetCells}
                                        onPlantClick={handlePlantClick}
                                        onCellClick={handleCellClick}
                                        zoom={isMobile ? gridZoom : 1}
                                    />
                                </>
                            )}
                            <div className="room-map-legend">
                                {overlay === 'hotspots' && (
                                    <>
                                        <span className="room-map-legend-item"><i style={{ background: 'hsla(45,85%,52%,0.35)' }} /> Low</span>
                                        <span className="room-map-legend-item"><i style={{ background: 'hsla(20,85%,52%,0.55)' }} /> Hot spot</span>
                                        <span className="room-map-legend-item"><i style={{ background: 'hsla(0,85%,52%,0.8)' }} /> Severe</span>
                                        <span className="room-map-legend-item"><i className="legend-avoid">✕</i> Leave empty</span>
                                        <span className="room-map-legend-item"><i className="legend-target" /> Planner destination</span>
                                        <span className="text-gray-400 ml-auto">{layout.events.filter(e => e.status === 'active').length} active · {layout.events.length} logged here</span>
                                    </>
                                )}
                                {(overlay === 'feed' || overlay === 'flower' || overlay === 'stretch') && (
                                    <>
                                        {[...cohortColorIndex.entries()].map(([value, idx]) => (
                                            <span key={value} className="room-map-legend-item"><i style={{ background: categoryColor(idx) }} /> {value}</span>
                                        ))}
                                    </>
                                )}
                                {overlay === 'health' && (
                                    <>
                                        <span className="room-map-legend-item"><i style={{ background: '#3BB570' }} /> 100</span>
                                        <span className="room-map-legend-item"><i style={{ background: '#F0BF00' }} /> 68–99</span>
                                        <span className="room-map-legend-item"><i style={{ background: '#C44442' }} /> ≤67</span>
                                    </>
                                )}
                            </div>
                            {unplaced.length > 0 && (
                                <div className="room-map-unplaced">
                                    <span className="text-[11px] uppercase tracking-wider text-gray-400 shrink-0">Not on grid ({unplaced.length})</span>
                                    {unplaced.map(p => (
                                        <button
                                            key={p.id}
                                            className={`room-map-unplaced-chip ${movingId === p.id ? 'moving' : ''} ${selected.has(p.id) ? 'selected' : ''}`}
                                            onClick={() => (movingId === p.id ? setMovingId(null) : startMove(p.id))}
                                            title="Click, then click a cell"
                                        >
                                            {p.label} <span className="text-gray-400">{p.strainName}</span>
                                        </button>
                                    ))}
                                    <button className="room-map-link-btn" onClick={() => buildPreview(unplaced, true, 'Place unplaced')}>Auto-place by cohort</button>
                                </div>
                            )}
                        </>
                    ) : null}
                </div>

                {/* ── Side panel (desktop) ────────────────────────────── */}
                {layout && hasLayout && !isTableRoom && !isMobile && (
                    <aside className="room-map-panel">
                        <div className="room-map-tabs">
                            {([
                                ['plan', `Plan${layout.plan.suggestions.length ? ` (${layout.plan.suggestions.length})` : ''}`],
                                ['plant', selectedTableLive ? 'Table' : focusPlant ? focusPlant.label : `Plant${selectedPlants.length > 1 ? `s (${selectedPlants.length})` : ''}`],
                                ['cohorts', 'Sort'],
                                ['log', `Log${activeEventsCount ? ` (${activeEventsCount})` : ''}`],
                            ] as Array<[PanelTab, string]>).map(([key, label]) => (
                                <button key={key} className={`room-map-tab ${panelTab === key ? 'active' : ''}`} onClick={() => setPanelTab(key)}>{label}</button>
                            ))}
                        </div>

                        {panelTab === 'plan' && (
                            <MovePlannerPanel
                                roomName={layout.room.name}
                                plan={layout.plan}
                                hotspots={hotspots}
                                onApplied={refresh}
                                onFocusPlant={(id) => { setSelected(new Set([id])); setPanelTab('plant'); }}
                            />
                        )}

                        {panelTab === 'plant' && selectedTableLive && (
                            <TablePanel
                                table={selectedTableLive}
                                events={layout.events.filter(e => e.row === selectedTableLive.row && e.col === selectedTableLive.col && e.plantId == null)}
                                heatCells={heatCells}
                                busy={busy}
                                onLog={() => setShowLog(true)}
                                onResolve={async (eventIds) => {
                                    setBusy(true);
                                    try { await apiService.resolvePlantHealthEvents({ eventIds }); refresh(); }
                                    finally { setBusy(false); }
                                }}
                            />
                        )}
                        {panelTab === 'plant' && !selectedTableLive && (
                            <PlantPanel
                                plants={selectedPlants}
                                heatCells={heatCells}
                                roomSummaryActive={roomSummary?.activeEvents ?? 0}
                                busy={busy}
                                onMove={startMove}
                                onClear={clearPosition}
                                onLog={() => setShowLog(true)}
                                onResolve={async (plantId) => {
                                    setBusy(true);
                                    try { await apiService.resolvePlantHealthEvents({ plantIds: [plantId] }); refresh(); }
                                    finally { setBusy(false); }
                                }}
                            />
                        )}

                        {panelTab === 'cohorts' && (
                            <CohortPanel
                                plants={plants}
                                order={cohortOrder}
                                onOrderChange={setCohortOrder}
                                onProposeLayout={() => buildPreview(plants, false, 'Arrange by cohort')}
                                onPlaceUnplaced={() => buildPreview(unplaced, true, 'Place unplaced')}
                                unplacedCount={unplaced.length}
                                hasLayout={hasLayout}
                                cohortColorIndex={cohortColorIndex}
                                colorBy={colorBy}
                            />
                        )}

                        {panelTab === 'log' && (
                            <HealthEventLog
                                events={layout.events}
                                onChanged={refresh}
                                onFocusPlant={(id) => { setSelected(new Set([id])); setPanelTab('plant'); }}
                            />
                        )}
                    </aside>
                )}
            </div>

            {/* ── Mobile sticky bar & BottomSheets ─────────────────────── */}
            {isMobile && layout && hasLayout && !isTableRoom && (
                <>
                    <div className="pm-mobile-bar" role="toolbar" aria-label="Room actions">
                        <button
                            type="button"
                            className="pm-mobile-bar-btn pm-mobile-bar-btn--primary"
                            onClick={() => openQuickLog(
                                selectedTableLive
                                    ? { kind: 'table', table: selectedTableLive }
                                    : focusPlant
                                        ? { kind: 'plant', plant: focusPlant }
                                        : null
                            )}
                        >
                            <Camera size={16} /> Quick log
                        </button>
                        <button type="button" className="pm-mobile-bar-btn" onClick={() => setMobileSheet('plan')}>
                            <ShieldAlert size={15} /> Plan{layout.plan.suggestions.length ? ` (${layout.plan.suggestions.length})` : ''}
                        </button>
                        <button type="button" className="pm-mobile-bar-btn" onClick={() => setMobileSheet('log')}>
                            <ClipboardList size={15} /> Log{activeEventsCount ? ` (${activeEventsCount})` : ''}
                        </button>
                        <button type="button" className="pm-mobile-bar-btn" onClick={() => setMobileSheet('cohorts')}>
                            <Layers size={15} /> Sort
                        </button>
                    </div>

                    <BottomSheet
                        isOpen={mobileSheet !== null}
                        title={
                            mobileSheet === 'plan' ? `Move plan · ${layout.room.name}` :
                            mobileSheet === 'cohorts' ? `Sort benches · ${layout.room.name}` :
                            mobileSheet === 'log' ? `Health log · ${layout.room.name}` :
                            selectedTableLive ? `${selectedTableLive.strains.map(s => s.strain).join('/')} table` :
                            focusPlant ? focusPlant.label :
                            `Selected plants (${selectedPlants.length})`
                        }
                        subtitle={
                            mobileSheet === 'plant' && focusPlant
                                ? `${focusPlant.strainName}${focusPlant.row != null && focusPlant.col != null ? ` · R${focusPlant.row + 1}·${focusPlant.col + 1}` : ''}`
                                : undefined
                        }
                        onClose={() => setMobileSheet(null)}
                    >
                        {mobileSheet === 'plan' && (
                            <MovePlannerPanel
                                roomName={layout.room.name}
                                plan={layout.plan}
                                hotspots={hotspots}
                                onApplied={() => { setMobileSheet(null); refresh(); }}
                                onFocusPlant={(id) => { setSelected(new Set([id])); setMobileSheet('plant'); }}
                            />
                        )}
                        {mobileSheet === 'plant' && selectedTableLive && (
                            <TablePanel
                                table={selectedTableLive}
                                events={layout.events.filter(e => e.row === selectedTableLive.row && e.col === selectedTableLive.col && e.plantId == null)}
                                heatCells={heatCells}
                                busy={busy}
                                onLog={() => openQuickLog({ kind: 'table', table: selectedTableLive })}
                                onResolve={async (eventIds) => {
                                    setBusy(true);
                                    try { await apiService.resolvePlantHealthEvents({ eventIds }); refresh(); }
                                    finally { setBusy(false); }
                                }}
                            />
                        )}
                        {mobileSheet === 'plant' && !selectedTableLive && (
                            <PlantPanel
                                plants={selectedPlants}
                                heatCells={heatCells}
                                roomSummaryActive={roomSummary?.activeEvents ?? 0}
                                busy={busy}
                                onMove={(id) => { setMobileSheet(null); startMove(id); }}
                                onClear={(ids) => { setMobileSheet(null); clearPosition(ids); }}
                                onLog={() => focusPlant ? openQuickLog({ kind: 'plant', plant: focusPlant }) : (setMobileSheet(null), setShowLog(true))}
                                onResolve={async (plantId) => {
                                    setBusy(true);
                                    try { await apiService.resolvePlantHealthEvents({ plantIds: [plantId] }); refresh(); }
                                    finally { setBusy(false); }
                                }}
                            />
                        )}
                        {mobileSheet === 'cohorts' && (
                            <CohortPanel
                                plants={plants}
                                order={cohortOrder}
                                onOrderChange={setCohortOrder}
                                onProposeLayout={() => { setMobileSheet(null); buildPreview(plants, false, 'Arrange by cohort'); }}
                                onPlaceUnplaced={() => { setMobileSheet(null); buildPreview(unplaced, true, 'Place unplaced'); }}
                                unplacedCount={unplaced.length}
                                hasLayout={hasLayout}
                                cohortColorIndex={cohortColorIndex}
                                colorBy={colorBy}
                            />
                        )}
                        {mobileSheet === 'log' && (
                            <HealthEventLog
                                events={layout.events}
                                onChanged={refresh}
                                onFocusPlant={(id) => { setSelected(new Set([id])); setMobileSheet('plant'); }}
                            />
                        )}
                    </BottomSheet>
                </>
            )}

            {showTagScan && (
                <BottomSheet
                    isOpen={showTagScan}
                    title="Scan Metrc tag"
                    subtitle={layout?.room.name ?? 'Find a plant cell in any room'}
                    onClose={() => setShowTagScan(false)}
                >
                    <MetrcTagFinder
                        currentRoomId={layout?.room.id ?? roomId}
                        currentRoomName={layout?.room.name ?? null}
                        currentRoomPlants={plants}
                        onFound={handleTagScanFound}
                        onBrowse={() => setShowTagScan(false)}
                        browseLabel="Browse cells"
                    />
                </BottomSheet>
            )}

            {quickLogTarget.open && layout && (
                <QuickLogSheet
                    key={`${layout.room.id}:${quickLogTarget.target ? (quickLogTarget.target.kind === 'plant' ? quickLogTarget.target.plant.id : quickLogTarget.target.table.id) : 'pick'}`}
                    isOpen={quickLogTarget.open}
                    roomId={layout.room.id}
                    roomName={layout.room.name}
                    plants={plants}
                    tables={tables}
                    initialTarget={quickLogTarget.target}
                    defaultContaminant={heatContaminant === 'all' ? 'botrytis' : heatContaminant}
                    onClose={() => setQuickLogTarget({ open: false, target: null })}
                    onLogged={() => { setQuickLogTarget({ open: false, target: null }); refresh(); }}
                />
            )}

            {showLog && layout && (
                <LogHealthEventModal
                    plants={selectedTableLive ? [] : selectedPlants.map(p => ({ id: p.id, label: p.label, strainName: p.strainName }))}
                    cell={selectedTableLive ? {
                        roomId: layout.room.id, row: selectedTableLive.row, col: selectedTableLive.col,
                        label: `${selectedTableLive.strains.map(s => s.strain).join('/')} table`,
                        strainName: selectedTableLive.strains[0]?.strain ?? null,
                    } : null}
                    defaultContaminant={heatContaminant === 'all' ? 'botrytis' : heatContaminant}
                    onClose={() => setShowLog(false)}
                    onLogged={() => { setShowLog(false); refresh(); }}
                />
            )}

            {showImport && (
                <ImportRoomSheetModal
                    rooms={mappable.map(r => ({ id: r.id, name: r.name }))}
                    currentRoomId={roomId}
                    onClose={() => setShowImport(false)}
                    onImported={(id) => { setShowImport(false); setSelectedTable(null); setSelected(new Set()); setRoomId(id); onChanged(); load(); }}
                />
            )}
        </div>
    );
};

// ── Selected table panel ──────────────────────────────────────────────────

const TablePanel: React.FC<{
    table: RoomTable;
    events: PlantHealthEvent[];
    heatCells: CellScore[];
    busy: boolean;
    onLog: () => void;
    onResolve: (eventIds: string[]) => void;
}> = ({ table, events, heatCells, busy, onLog, onResolve }) => {
    const cell = heatCells.find(c => c.row === table.row && c.col === table.col);
    const level = riskLevel(cell?.score ?? 0);
    const active = events.filter(e => e.status === 'active');
    const history = events.filter(e => e.status === 'resolved').slice(0, 6);
    return (
        <div className="room-map-panel-body">
            <h3 className="text-sm font-semibold text-gray-900">{table.strains.map(s => s.count != null && table.strains.length > 1 ? `${s.strain} ×${s.count}` : s.strain).join(' / ')}</h3>
            <p className="text-xs text-gray-500 mb-3">{table.plantCount} plants · R{table.row + 1} · {table.col + 1}{table.section ? ` · ${table.section}` : ''}</p>
            <dl className="room-map-dl">
                <dt>Cell risk</dt><dd style={{ color: RISK_TEXT_COLOR[level] }}>{RISK_LABEL[level]}{cell?.events ? ` · ${cell.events} logged here` : ''}</dd>
            </dl>
            {active.length > 0 && (
                <div className="mt-3">
                    <p className="text-[11px] uppercase tracking-wider text-gray-400 mb-1">Active</p>
                    <ul className="space-y-1">
                        {active.map(e => (
                            <li key={e.id} className="text-xs text-gray-800">
                                <div className="flex items-center gap-2">
                                    <span className="room-map-event-sev" style={{ background: e.severity >= 4 ? '#C44442' : e.severity >= 2 ? '#C44442' : '#F0BF00' }}>{e.rotScore ?? e.severity}</span>
                                    {e.contaminant === 'botrytis' && e.rotScore != null ? `Bud rot ${e.rotScore} · ${rotScoreLabel(e.rotScore)}` : contaminantLabel(e.contaminant)}
                                    <span className="text-gray-400">{e.observedAt.slice(0, 10)}</span>
                                </div>
                                <PhotoStrip photos={e.photos} size={44} className="mt-1 ml-6" />
                            </li>
                        ))}
                    </ul>
                    <button className="room-map-link-btn mt-1" onClick={() => onResolve(active.map(e => e.id))} disabled={busy}>Mark resolved</button>
                </div>
            )}
            {history.length > 0 && (
                <div className="mt-3">
                    <p className="text-[11px] uppercase tracking-wider text-gray-400 mb-1">Earlier</p>
                    <ul className="space-y-0.5">
                        {history.map(e => (
                            <li key={e.id} className="text-[11px] text-gray-500">{e.observedAt.slice(0, 10)} · {e.contaminant === 'botrytis' && e.rotScore != null ? `bud rot ${e.rotScore}` : contaminantLabel(e.contaminant)}</li>
                        ))}
                    </ul>
                </div>
            )}
            <div className="flex flex-col gap-2 mt-4">
                <button className="btn-primary text-xs px-2 py-1.5 justify-center" onClick={onLog}>Score this table</button>
            </div>
        </div>
    );
};

// ── Selected plant(s) panel ───────────────────────────────────────────────

const PlantPanel: React.FC<{
    plants: MapPlant[];
    heatCells: CellScore[];
    roomSummaryActive: number;
    busy: boolean;
    onMove: (plantId: string) => void;
    onClear: (plantIds: string[]) => void;
    onLog: () => void;
    onResolve: (plantId: string) => void;
}> = ({ plants, heatCells, busy, onMove, onClear, onLog, onResolve }) => {
    if (plants.length === 0) {
        return (
            <div className="room-map-panel-body">
                <div className="room-map-empty">
                    <MousePointerClick size={16} className="text-gray-300" />
                    <p>Click a plant on the grid. Shift-click to select several, then log an issue on all of them at once.</p>
                </div>
            </div>
        );
    }
    if (plants.length > 1) {
        return (
            <div className="room-map-panel-body">
                <p className="text-xs text-gray-500 mb-3">{plants.length} plants selected.</p>
                <div className="flex flex-col gap-2">
                    <button className="btn-primary text-xs px-2 py-1.5 justify-center" onClick={onLog}>Log issue on all</button>
                    <button className="btn-secondary text-xs px-2 py-1.5 justify-center" onClick={() => onClear(plants.map(p => p.id))} disabled={busy}>Take off grid</button>
                </div>
                <ul className="mt-3 space-y-1">
                    {plants.map(p => <li key={p.id} className="text-xs text-gray-700">{p.label} <span className="text-gray-400">· {p.strainName}</span></li>)}
                </ul>
            </div>
        );
    }
    const p = plants[0];
    const week = floweringWeek(p.floweringDate, Date.now());
    const cell = p.row != null && p.col != null ? heatCells.find(c => c.row === p.row && c.col === p.col) : undefined;
    const level = riskLevel(cell?.score ?? 0);
    return (
        <div className="room-map-panel-body">
            <h3 className="text-sm font-semibold text-gray-900">{p.label}</h3>
            <p className="text-xs text-gray-500 mb-3">{p.strainName}{p.tag ? ` · ${p.tag}` : ''}</p>

            <dl className="room-map-dl">
                <dt>Cell</dt><dd>{p.row != null && p.col != null ? `R${p.row + 1} · ${p.col + 1}` : 'Not placed'}</dd>
                <dt>Cell risk</dt><dd style={{ color: RISK_TEXT_COLOR[level] }}>{RISK_LABEL[level]}{cell?.events ? ` · ${cell.events} logged here` : ''}</dd>
                <dt>Phase</dt><dd>{p.growthPhase === 'flowering' ? `Flower${week ? `, week ${week}` : ''}` : 'Veg'}</dd>
                {p.targetHarvestDate && <><dt>Harvest</dt><dd>{p.targetHarvestDate}</dd></>}
                <dt>Health</dt><dd>{p.plantHealth}%</dd>
                <dt>Feed</dt><dd>{p.feedProfile ?? <span className="text-gray-400">not set</span>}</dd>
                <dt>Flower length</dt><dd>{p.floweringDays != null ? `${p.floweringDays} days` : <span className="text-gray-400">not set</span>}</dd>
                <dt>Stretch</dt><dd>{p.stretchTrait ?? <span className="text-gray-400">not set</span>}</dd>
            </dl>

            {p.activeIssues.length > 0 && (
                <div className="mt-3">
                    <p className="text-[11px] uppercase tracking-wider text-gray-400 mb-1">Active issues</p>
                    <ul className="space-y-1">
                        {p.activeIssues.map(i => (
                            <li key={i.contaminant} className="text-xs text-gray-800 flex items-center gap-2">
                                <span className="room-map-event-sev" style={{ background: i.severity >= 4 ? '#C44442' : '#C44442' }}>{i.severity}</span>
                                {contaminantLabel(i.contaminant)}
                                <span className="text-gray-400">{i.observedAt.slice(0, 10)}</span>
                            </li>
                        ))}
                    </ul>
                    <button className="room-map-link-btn mt-1" onClick={() => onResolve(p.id)} disabled={busy}>Mark all resolved</button>
                </div>
            )}

            <div className="flex flex-col gap-2 mt-4">
                <button className="btn-primary text-xs px-2 py-1.5 justify-center" onClick={onLog}>Log issue</button>
                <button className="btn-secondary text-xs px-2 py-1.5 justify-center" onClick={() => onMove(p.id)} disabled={busy}>Move to another cell</button>
                {p.row != null && (
                    <button className="btn-cancel text-xs px-2 py-1.5 justify-center" onClick={() => onClear([p.id])} disabled={busy}>Take off grid</button>
                )}
            </div>
        </div>
    );
};

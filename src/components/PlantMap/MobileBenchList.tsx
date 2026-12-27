import React, { useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { MapPlant, CellScore, RoomTable, RoomLayoutMeta } from '../../types/plantMap';
import { cellKey, riskLevel, contaminantAbbrev, rotScoreLabel } from '../../types/plantMap';
import { RISK_TEXT_COLOR, SEVERITY_COLOR } from './plantMapColors';

interface MobileBenchListProps {
    rows: number;
    cols: number;
    plants?: MapPlant[];
    tables?: RoomTable[];
    tableScores?: ReadonlyMap<string, number>;
    layoutMeta?: RoomLayoutMeta | null;
    heatCells?: CellScore[];
    selectedPlantIds?: ReadonlySet<string>;
    selectedTableKey?: string | null;
    movingId?: string | null;
    /** Hint shown on rows when quick-log mode is active. */
    quickLogMode?: boolean;
    onPlantTap?: (plant: MapPlant) => void;
    onTableTap?: (table: RoomTable) => void;
    onEmptyCellTap?: (row: number, col: number) => void;
}

const scoreColor = (score: number) =>
    score >= 3 ? SEVERITY_COLOR[5] : score >= 2 ? SEVERITY_COLOR[4] : score >= 1 ? SEVERITY_COLOR[2] : SEVERITY_COLOR[1];

/**
 * Bench-by-bench mobile view for narrow screens (< 768px). Groups plants or
 * tables by bench row (R1, R2, …) with 44px+ tap targets and quick bench-jump
 * pills so growers can walk down a bench one-handed.
 */
export const MobileBenchList: React.FC<MobileBenchListProps> = ({
    rows,
    cols,
    plants = [],
    tables = [],
    tableScores,
    layoutMeta,
    heatCells = [],
    selectedPlantIds,
    selectedTableKey,
    movingId,
    quickLogMode = false,
    onPlantTap,
    onTableTap,
    onEmptyCellTap,
}) => {
    const [activeBench, setActiveBench] = useState<number | 'all'>('all');

    const isTableMode = tables.length > 0 && plants.length === 0;

    const heatByCell = useMemo(() => {
        const map = new Map<string, CellScore>();
        for (const c of heatCells) map.set(cellKey(c.row, c.col), c);
        return map;
    }, [heatCells]);

    const sectionByRow = useMemo(() => {
        const map = new Map<number, string>();
        for (const s of layoutMeta?.sections ?? []) map.set(s.rowStart, s.name);
        return map;
    }, [layoutMeta]);

    const rowIndices = useMemo(() => {
        const all = Array.from({ length: rows }, (_, i) => i);
        if (activeBench === 'all') return all;
        return all.filter(r => r === activeBench);
    }, [rows, activeBench]);

    const plantsByRow = useMemo(() => {
        const map = new Map<number, MapPlant[]>();
        for (const p of plants) {
            if (p.row == null || p.col == null) continue;
            const list = map.get(p.row) ?? [];
            list.push(p);
            map.set(p.row, list);
        }
        for (const list of map.values()) list.sort((a, b) => (a.col ?? 0) - (b.col ?? 0));
        return map;
    }, [plants]);

    const tablesByRow = useMemo(() => {
        const map = new Map<number, RoomTable[]>();
        for (const t of tables) {
            const list = map.get(t.row) ?? [];
            list.push(t);
            map.set(t.row, list);
        }
        for (const list of map.values()) list.sort((a, b) => a.col - b.col);
        return map;
    }, [tables]);

    return (
        <div className="pm-bench-list" data-testid="mobile-bench-list">
            {rows > 1 && (
                <div className="pm-bench-pills" role="tablist" aria-label="Filter by bench">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeBench === 'all'}
                        className={`pm-bench-pill${activeBench === 'all' ? ' active' : ''}`}
                        onClick={() => setActiveBench('all')}
                    >
                        All benches
                    </button>
                    {Array.from({ length: rows }, (_, r) => {
                        const count = isTableMode
                            ? (tablesByRow.get(r)?.length ?? 0)
                            : (plantsByRow.get(r)?.length ?? 0);
                        return (
                            <button
                                key={r}
                                type="button"
                                role="tab"
                                aria-selected={activeBench === r}
                                className={`pm-bench-pill${activeBench === r ? ' active' : ''}`}
                                onClick={() => setActiveBench(r)}
                            >
                                R{r + 1}{count > 0 ? ` (${count})` : ''}
                            </button>
                        );
                    })}
                </div>
            )}

            <div className="pm-bench-groups">
                {rowIndices.map(r => {
                    const secName = activeBench === 'all' ? sectionByRow.get(r) : undefined;
                    const rowPlants = plantsByRow.get(r) ?? [];
                    const rowTables = tablesByRow.get(r) ?? [];
                    const occupiedCols = new Set(isTableMode ? rowTables.map(t => t.col) : rowPlants.map(p => p.col!));
                    const emptyCols = movingId
                        ? Array.from({ length: cols }, (_, c) => c).filter(c => !occupiedCols.has(c))
                        : [];

                    return (
                        <section key={r} className="pm-bench-group" aria-label={`Bench R${r + 1}`}>
                            {secName && <div className="pm-bench-section">{secName}</div>}
                            <div className="pm-bench-head">
                                <span className="pm-bench-name">Bench R{r + 1}</span>
                                <span className="pm-bench-count">
                                    {isTableMode
                                        ? `${rowTables.length} table${rowTables.length === 1 ? '' : 's'}`
                                        : `${rowPlants.length} / ${cols} placed`}
                                </span>
                            </div>

                            {isTableMode ? (
                                rowTables.length === 0 ? (
                                    <p className="pm-bench-empty">No tables on this bench.</p>
                                ) : (
                                    <div className="pm-bench-items">
                                        {rowTables.map(t => {
                                            const key = cellKey(t.row, t.col);
                                            const score = tableScores?.get(key) ?? null;
                                            const selected = selectedTableKey === key;
                                            const strainNames = t.strains
                                                .map(s => (s.count != null && t.strains.length > 1 ? `${s.strain} ×${s.count}` : s.strain))
                                                .join(' / ');
                                            return (
                                                <button
                                                    key={t.id}
                                                    type="button"
                                                    data-cell={key}
                                                    className={`pm-bench-row${selected ? ' selected' : ''}${score != null ? ' has-issue' : ''}`}
                                                    style={score != null ? { borderLeftColor: scoreColor(score) } : undefined}
                                                    onClick={() => onTableTap?.(t)}
                                                >
                                                    <span className="pm-bench-coord">R{t.row + 1}·{t.col + 1}</span>
                                                    <span className="pm-bench-main">
                                                        <span className="pm-bench-title">{strainNames}</span>
                                                        <span className="pm-bench-sub">
                                                            {t.plantCount} plants{t.section ? ` · ${t.section}` : ''}
                                                            {score != null ? ` · ${rotScoreLabel(score)}` : ''}
                                                        </span>
                                                    </span>
                                                    {score != null ? (
                                                        <span className="pm-bench-badge" style={{ background: scoreColor(score) }}>
                                                            {score}
                                                        </span>
                                                    ) : (
                                                        <span className="pm-bench-action-hint">{quickLogMode ? 'Score' : 'OK'}</span>
                                                    )}
                                                    <ChevronRight size={16} className="pm-bench-chev" />
                                                </button>
                                            );
                                        })}
                                    </div>
                                )
                            ) : (
                                <>
                                    {rowPlants.length === 0 && emptyCols.length === 0 ? (
                                        <p className="pm-bench-empty">No plants placed on bench R{r + 1}.</p>
                                    ) : (
                                        <div className="pm-bench-items">
                                            {rowPlants.map(p => {
                                                const key = cellKey(p.row!, p.col!);
                                                const heat = heatByCell.get(key);
                                                const level = riskLevel(heat?.score ?? 0);
                                                const selected = selectedPlantIds?.has(p.id) ?? false;
                                                const isMoving = movingId === p.id;
                                                const worst = p.activeIssues.reduce((m, i) => Math.max(m, i.severity), 0);
                                                return (
                                                    <button
                                                        key={p.id}
                                                        type="button"
                                                        data-plant-id={p.id}
                                                        className={`pm-bench-row${selected ? ' selected' : ''}${isMoving ? ' moving' : ''}${p.activeIssues.length ? ' has-issue' : ''}`}
                                                        style={p.activeIssues.length ? { borderLeftColor: worst >= 4 ? '#C53030' : '#E0604A' } : undefined}
                                                        onClick={() => onPlantTap?.(p)}
                                                    >
                                                        <span className="pm-bench-coord">R{p.row! + 1}·{p.col! + 1}</span>
                                                        <span className="pm-bench-main">
                                                            <span className="pm-bench-title">{p.label}</span>
                                                            <span className="pm-bench-sub">
                                                                <span>{p.strainName}</span>
                                                                {level !== 'none' && (
                                                                    <span style={{ color: RISK_TEXT_COLOR[level] }}>{level} risk</span>
                                                                )}
                                                            </span>
                                                        </span>
                                                        {p.activeIssues.length > 0 ? (
                                                            <span className="pm-bench-badge" style={{ background: worst >= 4 ? '#C53030' : '#E0604A' }}>
                                                                {[...new Set(p.activeIssues.map(i => contaminantAbbrev(i.contaminant)))].join(' ')}
                                                            </span>
                                                        ) : quickLogMode ? (
                                                            <span className="pm-bench-action-hint">Log</span>
                                                        ) : null}
                                                        <ChevronRight size={16} className="pm-bench-chev" />
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}
                                    {movingId && emptyCols.length > 0 && (
                                        <div className="pm-bench-empty-slots">
                                            <span className="pm-bench-empty-slots-label">Place in empty slot:</span>
                                            {emptyCols.map(c => (
                                                <button
                                                    key={c}
                                                    type="button"
                                                    className="pm-bench-slot-btn"
                                                    onClick={() => onEmptyCellTap?.(r, c)}
                                                >
                                                    R{r + 1}·{c + 1}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </>
                            )}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};

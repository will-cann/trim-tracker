import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { Leaf, Plus } from 'lucide-react';
import type { PlantPhase } from '../../types/plantMap';
import type { PlantListItem } from './cultivationScheduleAdapter';
import { PHASE_TABS } from '../../types/plantMap';
import { usePlantMap } from '../../hooks/usePlantMap';
import { PlantMapSummary } from './PlantMapSummary';
import { RoomCard } from './RoomCard';
import { ExpandedRoom } from './ExpandedRoom';
import { RoomGridSkeleton } from '../Skeleton';
import { CreatePlantingModal } from './CreatePlantingModal';
import { DataTable, ViewToggle, useViewMode, FilterToolbar, TypeChip, EmptyState, DashboardHeader } from '../ui';
import type { Column, FilterDef } from '../ui';
import { apiService } from '../../services/apiService';
import ResourceTimeline from '../ui/ResourceTimeline';
import ResourceCalendar from '../ui/ResourceCalendar';
import { buildCultivationSchedule } from './cultivationScheduleAdapter';
import { RoomLayoutView } from './RoomLayoutView';
import { MobileScheduleList } from './MobileScheduleList';
import { useIsMobilePlantMap } from './usePlantMapLayout';
import { useWideContent } from '../../lib/shell';

// ── Helpers ──────────────────────────────────────────────────────────────────

const healthDotColor = (h: number) =>
    h >= 80 ? 'var(--color-flower)' : h >= 50 ? 'var(--color-shake)' : 'var(--color-waste)';

const formatDate = (d: string | null) =>
    d ? new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

const phaseDate = (row: any) =>
    row.floweringDate || row.vegetativeDate || row.plantedDate || null;

// ── Column definitions ───────────────────────────────────────────────────────

const PLANT_COLUMNS: Column<any>[] = [
    {
        key: 'label', label: 'Label', sortable: true,
        render: (r) => (
            <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, fontSize: '0.8125rem' }}>
                {r.label}
                {r.batchCount && <span style={{ color: '#9A968B', fontWeight: 400 }}> ({r.batchCount})</span>}
            </span>
        ),
    },
    { key: 'strainName', label: 'Strain', sortable: true },
    {
        key: 'growthPhase', label: 'Phase', sortable: true, width: 120,
        render: (r) => <TypeChip palette="plantPhase" value={r.growthPhase} />,
    },
    { key: 'roomName', label: 'Room', sortable: true },
    {
        key: 'plantHealth', label: 'Health', sortable: true, width: 80, align: 'center',
        render: (r) => (
            <span className="flex items-center justify-center gap-1.5">
                <span className="data-table-dot" style={{ background: healthDotColor(r.plantHealth) }} />
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{r.plantHealth}</span>
            </span>
        ),
    },
    {
        key: 'phaseDate', label: 'Phase Date', sortable: true, width: 120,
        render: (r) => <span style={{ color: '#9A968B' }}>{formatDate(phaseDate(r))}</span>,
    },
    {
        key: 'targetHarvestDate', label: 'Target Harvest', sortable: true, width: 120,
        render: (r) => <span style={{ color: '#9A968B' }}>{formatDate(r.targetHarvestDate)}</span>,
    },
    // Cohort traits (per strain) — sort by these to see who should share a bench.
    {
        key: 'feedProfile', label: 'Feed', sortable: true, width: 100,
        render: (r) => r.feedProfile ? <span>{r.feedProfile}</span> : <span style={{ color: '#CFCAC0' }}>—</span>,
    },
    {
        key: 'floweringDays', label: 'Flower', sortable: true, width: 80, align: 'center',
        render: (r) => r.floweringDays ? <span style={{ fontVariantNumeric: 'tabular-nums' }}>{r.floweringDays}d</span> : <span style={{ color: '#CFCAC0' }}>—</span>,
    },
    {
        key: 'stretchTrait', label: 'Stretch', sortable: true, width: 90,
        render: (r) => r.stretchTrait ? <span style={{ textTransform: 'capitalize' }}>{r.stretchTrait}</span> : <span style={{ color: '#CFCAC0' }}>—</span>,
    },
    {
        key: 'cell', label: 'Cell', sortable: true, width: 80, align: 'center',
        render: (r) => r.row != null && r.col != null
            ? <span style={{ fontVariantNumeric: 'tabular-nums' }}>R{r.row + 1}·{r.col + 1}</span>
            : <span style={{ color: '#CFCAC0' }}>—</span>,
    },
];

const STRETCH_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };


// ── Main Component ──────────────────────────────────────────────────────────

interface PlantMapDashboardProps {
    refreshKey?: number;
    /** Lets the New Planting form send a brand-new facility to Settings → Strains / Rooms. */
    onOpenSettings?: (section: 'strains' | 'rooms') => void;
}

export const PlantMapDashboard: React.FC<PlantMapDashboardProps> = ({ refreshKey, onOpenSettings }) => {
    const isMobile = useIsMobilePlantMap();
    const [activePhase, setActivePhase] = useState<PlantPhase | 'all'>('all');
    const [expandedRoom, setExpandedRoom] = useState<string | null>(null);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [viewMode, setViewMode] = useViewMode('plant-map');
    // The room map needs the width: the sidebar folds to a rail while it is open.
    useWideContent(viewMode === 'map');
    const { data, loading, refetch } = usePlantMap(activePhase);

    // Table mode state — rows come paged and filtered from the server, since a
    // Metrc-synced facility can hold tens of thousands of plants.
    const [plantList, setPlantList] = useState<any[]>([]);
    const [plantTotal, setPlantTotal] = useState(0);
    const [tableLoading, setTableLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [tableStrains, setTableStrains] = useState<string[]>([]);
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [activeFilters, setActiveFilters] = useState<Record<string, string[]>>({});
    const [sortKey, setSortKey] = useState<string | null>(null);
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

    // Rooms list (shared between schedule and "all" phase detection)
    const [allRooms, setAllRooms] = useState<Array<{ id: string; name: string; room_type: string; layout_rows?: number | null; layout_cols?: number | null }>>([]);
    const [roomsLoaded, setRoomsLoaded] = useState(false);

    // Schedule mode state
    const [schedulePlants, setSchedulePlants] = useState<PlantListItem[]>([]);
    const [scheduleLoading, setScheduleLoading] = useState(false);
    const [scheduleLoaded, setScheduleLoaded] = useState(false);

    // Refetch when external actions modify plant data
    const prevRefreshKey = useRef(refreshKey);
    useEffect(() => {
        if (refreshKey !== undefined && refreshKey !== prevRefreshKey.current) {
            prevRefreshKey.current = refreshKey;
            refetch();
            if (viewMode === 'table') loadPlantList();
        }
    }, [refreshKey, refetch]);

    const PAGE_SIZE = 500;

    const tableQuery = useCallback((offset = 0) => ({
        phases: activeFilters.phase?.length ? activeFilters.phase : undefined,
        rooms: activeFilters.room?.length ? activeFilters.room : undefined,
        strains: activeFilters.strain?.length ? activeFilters.strain : undefined,
        q: debouncedSearch || undefined,
        limit: PAGE_SIZE,
        offset,
    }), [activeFilters, debouncedSearch]);

    // (Re)load the first page of the table whenever its filters change
    const loadPlantList = useCallback(async () => {
        setTableLoading(true);
        const { plants, total } = await apiService.getPlantsPage(tableQuery(0));
        setPlantList(plants);
        setPlantTotal(total);
        setTableLoading(false);
    }, [tableQuery]);

    const loadMorePlants = useCallback(async () => {
        setLoadingMore(true);
        const { plants, total } = await apiService.getPlantsPage(tableQuery(plantList.length));
        setPlantList(prev => [...prev, ...plants]);
        setPlantTotal(total);
        setLoadingMore(false);
    }, [tableQuery, plantList.length]);

    useEffect(() => {
        const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
        return () => clearTimeout(t);
    }, [search]);

    useEffect(() => {
        if (viewMode === 'table') loadPlantList();
    }, [viewMode, loadPlantList]);

    // Strain filter options for the table come from the catalog, not from the loaded page
    useEffect(() => {
        if (viewMode !== 'table' || tableStrains.length) return;
        apiService.getStrains().then(strains => setTableStrains(strains.map(s => s.name).sort())).catch(() => {});
    }, [viewMode, tableStrains.length]);

    // Load rooms when needed (for "all" phase detection, the table's room filter, schedule or map view)
    const loadRooms = useCallback(async () => {
        const rooms = await apiService.getRooms();
        setAllRooms(rooms as Array<{ id: string; name: string; room_type: string; layout_rows?: number | null; layout_cols?: number | null }>);
        setRoomsLoaded(true);
    }, []);

    useEffect(() => {
        if (roomsLoaded) return;
        if (activePhase !== 'all' && viewMode !== 'schedule' && viewMode !== 'calendar' && viewMode !== 'table' && viewMode !== 'map') return;
        loadRooms();
    }, [activePhase, viewMode, roomsLoaded, loadRooms]);

    // Load schedule data lazily
    useEffect(() => {
        if ((viewMode !== 'schedule' && viewMode !== 'calendar') || scheduleLoaded) return;
        let cancelled = false;
        setScheduleLoading(true);
        apiService.getPlantsSchedule().then(plants => {
            if (cancelled) return;
            setSchedulePlants(plants as PlantListItem[]);
            setScheduleLoaded(true);
            setScheduleLoading(false);
        }).catch(() => {
            if (!cancelled) setScheduleLoading(false);
        });
        return () => { cancelled = true; };
    }, [viewMode, scheduleLoaded]);

    const scheduleDataRaw = useMemo(
        () => buildCultivationSchedule(schedulePlants, allRooms),
        [schedulePlants, allRooms],
    );

    // Apply search/filters to schedule data
    const scheduleData = useMemo(() => {
        let { resources, blocks } = scheduleDataRaw;
        if (search) {
            const q = search.toLowerCase();
            blocks = blocks.filter(b =>
                b.label.toLowerCase().includes(q) || b.sublabel?.toLowerCase().includes(q)
            );
        }
        if (activeFilters.strain?.length) {
            blocks = blocks.filter(b => activeFilters.strain.some(s => b.label.toLowerCase().includes(s.toLowerCase())));
        }
        if (activeFilters.room?.length) {
            const roomIds = new Set(resources.filter(r => activeFilters.room.includes(r.name)).map(r => r.id));
            blocks = blocks.filter(b => roomIds.has(b.resourceId));
            resources = resources.filter(r => roomIds.has(r.id));
        }
        // Remove empty resources if filtering
        if (search || activeFilters.strain?.length) {
            const usedIds = new Set(blocks.map(b => b.resourceId));
            resources = resources.filter(r => usedIds.has(r.id));
        }
        return { resources, blocks };
    }, [scheduleDataRaw, search, activeFilters]);

    const currentTab = PHASE_TABS.find(t => t.key === activePhase) || { key: 'all' as const, label: 'All', entity: 'plants' as const };
    const rooms = data ? Object.entries(data) : [];

    // Room name → room type lookup for phase detection in "all" mode
    const roomTypeByName = useMemo(() => {
        const map = new Map<string, string>();
        for (const r of allRooms) map.set(r.name, r.room_type || '');
        return map;
    }, [allRooms]);

    // Filter rooms by search and active filters
    const filteredRooms = rooms.filter(([name, room]) => {
        if (search) {
            const q = search.toLowerCase();
            if (!name.toLowerCase().includes(q)
                && !(room as any).strains?.some((s: string) => s.toLowerCase().includes(q))) return false;
        }
        if (activeFilters.strain?.length) {
            if (!(room as any).strains?.some((s: string) => activeFilters.strain.includes(s))) return false;
        }
        if (activeFilters.room?.length) {
            if (!activeFilters.room.includes(name)) return false;
        }
        return true;
    });

    const handlePhaseChange = useCallback((phase: PlantPhase | 'all') => {
        setExpandedRoom(null);
        setActivePhase(phase);
    }, []);

    const handleRoomClick = useCallback((name: string) => {
        setExpandedRoom(prev => prev === name ? null : name);
    }, []);

    // Shared filter definitions across card and table views
    const allStrains = viewMode === 'table'
        ? (tableStrains.length ? tableStrains : [...new Set(plantList.map(p => p.strainName).filter(Boolean))].sort())
        : [...new Set(rooms.flatMap(([, r]) => (r as any).strains || []))].sort();

    const allRoomNames = viewMode === 'table'
        ? (allRooms.length ? allRooms.map(r => r.name).sort() : [...new Set(plantList.map(p => p.roomName).filter(Boolean))].sort())
        : rooms.map(([name]) => name).sort();

    const phaseFilter: FilterDef = {
        key: 'phase', label: 'Phase', multi: false,
        options: [
            { value: 'nursery', label: 'Nursery' },
            { value: 'vegetative', label: 'Veg' },
            { value: 'flowering', label: 'Flowering' },
            ...(viewMode === 'table' ? [{ value: 'harvested', label: 'Harvested' }] : []),
        ],
    };

    const strainFilter: FilterDef = {
        key: 'strain', label: 'Strain', multi: true,
        options: allStrains.map(s => ({ value: s, label: s })),
    };

    const roomFilter: FilterDef = {
        key: 'room', label: 'Room', multi: true,
        options: allRoomNames.map(r => ({ value: r, label: r })),
    };

    const filteredPlants = plantList.filter(p => {
        const q = search.toLowerCase();
        if (q && ![p.label, p.strainName, p.roomName].some(v => v?.toLowerCase().includes(q))) return false;
        if (activeFilters.phase?.length && !activeFilters.phase.includes(p.growthPhase)) return false;
        if (activeFilters.strain?.length && !activeFilters.strain.includes(p.strainName)) return false;
        if (activeFilters.room?.length && !activeFilters.room.includes(p.roomName)) return false;
        return true;
    });

    const sortedPlants = [...filteredPlants].sort((a, b) => {
        if (!sortKey) return 0;
        const pick = (r: any) => sortKey === 'phaseDate' ? phaseDate(r)
            : sortKey === 'stretchTrait' ? (r.stretchTrait ? STRETCH_RANK[r.stretchTrait] : null)
            : sortKey === 'cell' ? (r.row != null && r.col != null ? r.row * 1000 + r.col : null)
            : r[sortKey];
        const aVal = pick(a);
        const bVal = pick(b);
        if (aVal == null) return 1;
        if (bVal == null) return -1;
        if (typeof aVal === 'number' && typeof bVal === 'number') {
            return sortDir === 'asc' ? aVal - bVal : bVal - aVal;
        }
        const cmp = String(aVal).localeCompare(String(bVal));
        return sortDir === 'asc' ? cmp : -cmp;
    });

    const handleSort = (key: string) => {
        if (sortKey === key) {
            if (sortDir === 'asc') setSortDir('desc');
            else { setSortKey(null); setSortDir('asc'); }
        } else {
            setSortKey(key);
            setSortDir('asc');
        }
    };

    return (
        <div className="dashboard">
            <DashboardHeader
                eyebrow="Grow"
                title="Plants"
                density="compact"
                actions={
                    <button
                        onClick={() => setShowCreateModal(true)}
                        className="btn-new-batch"
                    >
                        <Plus size={16} />
                        New Planting
                    </button>
                }
            />

            <FilterToolbar
                    search={search}
                    onSearchChange={setSearch}
                    searchPlaceholder={viewMode === 'cards' ? 'Search rooms...' : viewMode === 'map' ? 'Search (cards & table)...' : 'Search plants...'}
                    filters={[phaseFilter, strainFilter, roomFilter]}
                    activeFilters={activeFilters}
                    onFilterChange={(key, values) => {
                        setActiveFilters(prev => ({ ...prev, [key]: values }));
                        // Drive the card view's phase fetch from the phase filter; the
                        // table filters server-side (and knows 'harvested', which the map does not)
                        if (key === 'phase' && viewMode === 'cards') {
                            if (values.length === 1) handlePhaseChange(values[0] as PlantPhase);
                            else handlePhaseChange('all');
                        }
                    }}
                    onClearFilters={() => { setActiveFilters({}); if (viewMode === 'cards') handlePhaseChange('all'); }}
                    trailing={
                        <ViewToggle mode={viewMode} onChange={setViewMode} showMap showSchedule showCalendar />
                    }
                />

            {viewMode === 'cards' && (
                <>

                    {loading ? (
                        <RoomGridSkeleton count={3} />
                    ) : filteredRooms.length === 0 ? (
                        (() => {
                            const hasFilters = !!search || Object.values(activeFilters).some(v => v.length);
                            return (
                                <EmptyState
                                    icon={Leaf}
                                    title={
                                        hasFilters
                                            ? 'No rooms match your filters'
                                            : activePhase === 'all' ? 'No plants yet' : `No ${currentTab.label.toLowerCase()} plants`
                                    }
                                    description={
                                        hasFilters
                                            ? 'Try adjusting your search or filters.'
                                            : activePhase === 'all'
                                                ? 'Rooms with plants will appear here once added.'
                                                : `Rooms with ${currentTab.label.toLowerCase()} plants will appear here once added.`
                                    }
                                    action={
                                        !hasFilters && (
                                            <button
                                                onClick={() => setShowCreateModal(true)}
                                                className="btn-new-batch"
                                            >
                                                <Plus size={16} />
                                                Add Plants
                                            </button>
                                        )
                                    }
                                />
                            );
                        })()
                    ) : (
                        <>
                        <PlantMapSummary data={data!} />
                        <div className="plant-map-grid">
                            {filteredRooms.map(([name, room]) => {
                                // For expanded room in "all" view, derive phase from room type
                                const rt = roomTypeByName.get(name) || '';
                                const roomPhase: PlantPhase = activePhase === 'all'
                                    ? (rt === 'nursery' ? 'nursery'
                                        : rt === 'veg' || rt === 'vegetative' ? 'vegetative'
                                        : 'flowering')
                                    : activePhase;
                                const roomPhaseLabel = activePhase === 'all'
                                    ? (roomPhase === 'nursery' ? 'Nursery' : roomPhase === 'vegetative' ? 'Vegetative' : 'Flowering')
                                    : currentTab.label;

                                return expandedRoom === name ? (
                                    <ExpandedRoom
                                        key={name}
                                        name={name}
                                        room={room}
                                        phase={roomPhase}
                                        phaseLabel={roomPhaseLabel}
                                        onCollapse={() => setExpandedRoom(null)}
                                        onRevalidate={refetch}
                                    />
                                ) : (
                                    <RoomCard
                                        key={name}
                                        name={name}
                                        room={room}
                                        phase={roomPhase}
                                        phaseLabel={roomPhaseLabel}
                                        onClick={() => handleRoomClick(name)}
                                    />
                                );
                            })}
                        </div>
                        </>
                    )}
                </>
            )}

            {viewMode === 'map' && (
                <div className="mt-3">
                    {!roomsLoaded ? (
                        <div className="data-table-empty">Loading rooms...</div>
                    ) : (
                        <RoomLayoutView
                            rooms={allRooms}
                            roomsWithPlants={data ? new Set(rooms.filter(([, r]) => (r as any).totalPlants > 0).map(([name]) => name)) : undefined}
                            refreshKey={refreshKey}
                            onChanged={() => { refetch(); loadRooms(); if (plantList.length) loadPlantList(); }}
                        />
                    )}
                </div>
            )}

            {viewMode === 'table' && (
                <>
                    <div className="mt-3">
                        {isMobile ? (
                            tableLoading ? (
                                <div className="data-table-empty">Loading plants…</div>
                            ) : sortedPlants.length === 0 ? (
                                <div className="data-table-empty">
                                    {search || Object.values(activeFilters).some(v => v.length) ? 'No plants match your filters.' : 'Add plantings from the AI chat or create them above to start tracking your canopy.'}
                                </div>
                            ) : (
                                <div className="pm-mobile-plant-cards" data-testid="mobile-plant-cards">
                                    {sortedPlants.map((r: any, idx: number) => (
                                        <div key={r.id ?? `${r.label}-${idx}`} className="pm-mobile-plant-card">
                                            <div className="pm-mobile-plant-card-head">
                                                <span className="pm-mobile-plant-card-label">
                                                    {r.label}
                                                    {r.batchCount && <span className="text-gray-400 font-normal"> ({r.batchCount})</span>}
                                                </span>
                                                <TypeChip palette="plantPhase" value={r.growthPhase} />
                                            </div>
                                            <div className="pm-mobile-plant-card-sub">
                                                <span>{r.strainName}</span>
                                                {r.roomName && <span> · {r.roomName}</span>}
                                                {r.row != null && r.col != null && <span> · R{r.row + 1}·{r.col + 1}</span>}
                                            </div>
                                            <div className="pm-mobile-plant-card-meta">
                                                <span className="inline-flex items-center gap-1.5">
                                                    <span className="data-table-dot" style={{ background: healthDotColor(r.plantHealth) }} />
                                                    <span className="tabular-nums font-semibold">{r.plantHealth}%</span>
                                                </span>
                                                {r.feedProfile && <span className="pm-meta-pill">{r.feedProfile}</span>}
                                                {r.floweringDays && <span className="pm-meta-pill">{r.floweringDays}d</span>}
                                                {r.stretchTrait && <span className="pm-meta-pill capitalize">{r.stretchTrait}</span>}
                                                {r.targetHarvestDate && <span className="text-gray-400 ml-auto">Harvest {formatDate(r.targetHarvestDate)}</span>}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )
                        ) : (
                            <DataTable
                                columns={PLANT_COLUMNS}
                                data={sortedPlants}
                                loading={tableLoading}
                                emptyMessage={search || Object.values(activeFilters).some(v => v.length) ? 'No plants match your filters.' : 'Add plantings from the AI chat or create them above to start tracking your canopy.'}
                                sortKey={sortKey}
                                sortDir={sortDir}
                                onSort={handleSort}
                            />
                        )}
                        {!tableLoading && plantTotal > 0 && (
                            <div className="flex items-center justify-between gap-3 px-1 py-2.5 text-xs text-[var(--detail-text)] flex-wrap">
                                <span>
                                    Showing {plantList.length.toLocaleString()} of {plantTotal.toLocaleString()}
                                    {activeFilters.phase?.includes('harvested') ? '' : ' · harvested plants hidden (use the Phase filter)'}
                                </span>
                                {plantList.length < plantTotal && (
                                    <button className="btn-cancel text-xs px-3 py-1" onClick={() => void loadMorePlants()} disabled={loadingMore}>
                                        {loadingMore ? 'Loading…' : `Load ${Math.min(PAGE_SIZE, plantTotal - plantList.length).toLocaleString()} more`}
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                </>
            )}

            {viewMode === 'schedule' && (
                <div className="mt-2">
                    {scheduleLoading ? (
                        <div className="data-table-empty">Loading schedule...</div>
                    ) : isMobile ? (
                        <MobileScheduleList
                            resources={scheduleData.resources}
                            blocks={scheduleData.blocks}
                        />
                    ) : (
                        <ResourceTimeline
                            resources={scheduleData.resources}
                            blocks={scheduleData.blocks}
                        />
                    )}
                </div>
            )}

            {viewMode === 'calendar' && (
                <div className="mt-2">
                    {scheduleLoading ? (
                        <div className="data-table-empty">Loading calendar...</div>
                    ) : isMobile ? (
                        <MobileScheduleList
                            resources={scheduleData.resources}
                            blocks={scheduleData.blocks}
                        />
                    ) : (
                        <ResourceCalendar
                            resources={scheduleData.resources}
                            blocks={scheduleData.blocks}
                        />
                    )}
                </div>
            )}

            {showCreateModal && (
                <CreatePlantingModal
                    activePhase={activePhase === 'all' ? 'flowering' : activePhase}
                    onClose={() => setShowCreateModal(false)}
                    onSuccess={() => { setShowCreateModal(false); refetch(); if (viewMode === 'table') loadPlantList(); }}
                    onOpenSettings={onOpenSettings && (section => { setShowCreateModal(false); onOpenSettings(section); })}
                />
            )}
        </div>
    );
};

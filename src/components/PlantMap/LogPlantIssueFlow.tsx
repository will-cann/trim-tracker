import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, DoorOpen, ScanBarcode, Search } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { QuickLogSheet } from './QuickLogSheet';
import { MetrcTagFinder, type ScannedPlantMatch } from './MetrcTagFinder';
import { apiService } from '../../services/apiService';
import type { RoomLayout } from '../../types/plantMap';
import { CenteredSpinner } from '../Spinner';
import { ErrorRetry } from '../ErrorRetry';

type RoomOption = { id: string; name: string; room_type: string; capacity?: number; layout_rows?: number | null; layout_cols?: number | null };

interface LogPlantIssueFlowProps {
    isOpen: boolean;
    onClose: () => void;
    /** Called after an event (and its photos) saved so the caller can refresh the plant map. The sheet stays open on a done screen. */
    onLogged: () => void;
}

/** Room types that hold living plants; mirrors RoomLayoutView's mappable filter. */
const PLANT_ROOM_TYPES = new Set(['flower', 'veg', 'vegetative', 'nursery', 'general', '']);
const ROOM_TYPE_ORDER: Record<string, number> = { flower: 0, veg: 1, vegetative: 1, nursery: 2 };
const ROOM_TYPE_LABEL: Record<string, string> = { flower: 'Flower', veg: 'Veg', vegetative: 'Veg', nursery: 'Nursery', general: 'General' };

const LAST_ROOM_KEY = 'plantMap.room';

type EntryMode = 'scan' | 'rooms';

/**
 * One-tap entry to plant health logging from anywhere in the app (sidebar,
 * AI home): defaults to scanning a Metrc tag to jump straight to that plant
 * in any room, with a 1-tap toggle to browse rooms (needed for table rooms or
 * browsing cells manually).
 */
export const LogPlantIssueFlow: React.FC<LogPlantIssueFlowProps> = ({ isOpen, onClose, onLogged }) =>
    // Mounted only while open, so every open starts with fresh state.
    isOpen ? <LogPlantIssueSheet onClose={onClose} onLogged={onLogged} /> : null;

/** Loads the room list on mount so switching to Browse rooms is instant. */
function useRoomList() {
    const [rooms, setRooms] = useState<RoomOption[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let cancelled = false;
        apiService.getRooms()
            .then(all => { if (!cancelled) { setRooms(all.filter(r => PLANT_ROOM_TYPES.has(r.room_type || ''))); setError(null); } })
            .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load rooms'); });
        return () => { cancelled = true; };
    }, [attempt]);
    const reload = useCallback(() => { setError(null); setAttempt(n => n + 1); }, []);
    return { rooms, error, reload };
}

const LogPlantIssueSheet: React.FC<Omit<LogPlantIssueFlowProps, 'isOpen'>> = ({ onClose, onLogged }) => {
    const { rooms, error: roomsError, reload: loadRooms } = useRoomList();
    const [entryMode, setEntryMode] = useState<EntryMode>('scan');
    const [query, setQuery] = useState('');
    const [roomId, setRoomId] = useState<string | null>(null);
    const [layout, setLayout] = useState<RoomLayout | null>(null);
    const [layoutError, setLayoutError] = useState<string | null>(null);
    const [scannedMatch, setScannedMatch] = useState<ScannedPlantMatch | null>(null);
    /** Room name of the event just saved; shows the done screen. */
    const [done, setDone] = useState<string | null>(null);
    const [lastRoomId] = useState(() => sessionStorage.getItem(LAST_ROOM_KEY));
    // Bumped on every room pick / back, so a slow layout response for an abandoned room is dropped.
    const layoutSeq = useRef(0);

    const loadLayout = useCallback(async (id: string) => {
        const seq = ++layoutSeq.current;
        setRoomId(id);
        setLayout(null);
        setLayoutError(null);
        try {
            const data = await apiService.getRoomLayout(id);
            if (seq === layoutSeq.current) setLayout(data);
        } catch (e) {
            if (seq === layoutSeq.current) setLayoutError(e instanceof Error ? e.message : 'Failed to load room');
        }
    }, []);

    const sorted = useMemo(() => {
        const q = query.trim().toLowerCase();
        return (rooms ?? [])
            .filter(r => !q || r.name.toLowerCase().includes(q))
            .sort((a, b) =>
                Number(b.id === lastRoomId) - Number(a.id === lastRoomId)
                || (ROOM_TYPE_ORDER[a.room_type] ?? 9) - (ROOM_TYPE_ORDER[b.room_type] ?? 9)
                || a.name.localeCompare(b.name));
    }, [rooms, query, lastRoomId]);

    const pickRoom = (id: string) => {
        sessionStorage.setItem(LAST_ROOM_KEY, id);
        void loadLayout(id);
    };

    const handleDirectScanFound = (match: ScannedPlantMatch) => {
        if (match.roomId) sessionStorage.setItem(LAST_ROOM_KEY, match.roomId);
        setScannedMatch(match);
    };

    const backToStart = () => {
        layoutSeq.current++;
        setRoomId(null);
        setLayout(null);
        setLayoutError(null);
        setScannedMatch(null);
        setDone(null);
    };

    if (scannedMatch) {
        const matchRoomName = scannedMatch.roomName ?? 'Plant Map';
        return (
            <QuickLogSheet
                key={`scan:${scannedMatch.plant.id}`}
                isOpen
                roomId={scannedMatch.roomId ?? ''}
                roomName={matchRoomName}
                plants={[]}
                tables={[]}
                initialTarget={{
                    kind: 'plant',
                    plant: scannedMatch.plant,
                    roomName: scannedMatch.roomName,
                    isOtherRoom: false,
                    foundByScan: true,
                }}
                onBack={() => setScannedMatch(null)}
                onClose={onClose}
                onLogged={(info) => {
                    onLogged();
                    setDone(info?.roomName || matchRoomName);
                    setScannedMatch(null);
                }}
            />
        );
    }

    if (roomId && layout) {
        return (
            <QuickLogSheet
                key={layout.room.id}
                isOpen
                roomId={layout.room.id}
                roomName={layout.room.name}
                plants={layout.plants}
                tables={layout.tables}
                onBack={() => {
                    setEntryMode('rooms');
                    backToStart();
                }}
                onClose={onClose}
                onLogged={(info) => {
                    onLogged();
                    setDone(info?.roomName || layout.room.name);
                    setRoomId(null);
                    setLayout(null);
                }}
            />
        );
    }

    const subtitle = done
        ? done
        : roomId
            ? 'Loading room…'
            : entryMode === 'scan'
                ? 'Scan a plant tag to jump straight to its cell'
                : 'Which room are you in?';

    return (
        <BottomSheet
            isOpen
            title="Log plant issue"
            subtitle={subtitle}
            onClose={onClose}
            footer={done ? (
                <div className="pm-quicklog-footer">
                    <button type="button" className="btn-cancel pm-tap-btn" onClick={onClose}>Done</button>
                    <button type="button" className="btn-primary pm-tap-btn flex-1 justify-center" onClick={backToStart}>
                        Log another <ArrowRight size={16} />
                    </button>
                </div>
            ) : undefined}
        >
            {done ? (
                <div className="flex flex-col items-center text-center gap-2 py-8" data-testid="log-issue-done">
                    <CheckCircle2 size={40} className="text-emerald-500" />
                    <p className="text-base font-semibold text-gray-900">Issue logged</p>
                    <p className="text-sm text-gray-500">It's on the {done} map and in the health log.</p>
                </div>
            ) : roomId ? (
                layoutError ? (
                    <div className="space-y-3">
                        <ErrorRetry message={layoutError} onRetry={() => loadLayout(roomId)} />
                        <button type="button" className="btn-cancel pm-tap-btn w-full justify-center" onClick={() => { setEntryMode('rooms'); backToStart(); }}>Pick another room</button>
                    </div>
                ) : <CenteredSpinner height="h-40" />
            ) : (
                <div className="pm-quicklog-step">
                    <div className="pm-mode-toggle" role="tablist" aria-label="Choose how to find plant">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={entryMode === 'scan'}
                            className={`pm-mode-toggle-btn${entryMode === 'scan' ? ' active' : ''}`}
                            onClick={() => setEntryMode('scan')}
                        >
                            <ScanBarcode size={15} /> Scan Metrc tag
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={entryMode === 'rooms'}
                            className={`pm-mode-toggle-btn${entryMode === 'rooms' ? ' active' : ''}`}
                            onClick={() => setEntryMode('rooms')}
                        >
                            <DoorOpen size={15} /> Browse rooms
                        </button>
                    </div>

                    {entryMode === 'scan' ? (
                        <MetrcTagFinder
                            onFound={handleDirectScanFound}
                            onBrowse={() => setEntryMode('rooms')}
                            browseLabel="Browse rooms"
                        />
                    ) : roomsError ? (
                        <ErrorRetry message={roomsError} onRetry={loadRooms} />
                    ) : rooms === null ? (
                        <CenteredSpinner height="h-40" />
                    ) : rooms.length === 0 ? (
                        <p className="text-sm text-gray-500 text-center py-8">No grow rooms yet. Add one in Settings → Rooms.</p>
                    ) : (
                        <div className="pm-quicklog-step" data-testid="log-issue-rooms">
                            {rooms.length > 6 && (
                                <div className="pm-search-wrap">
                                    <Search size={16} className="pm-search-icon" />
                                    <input
                                        type="search"
                                        value={query}
                                        onChange={e => setQuery(e.target.value)}
                                        placeholder="Filter rooms…"
                                        className="field-input pm-search-input"
                                        aria-label="Filter rooms"
                                    />
                                </div>
                            )}
                            <div className="pm-quicklog-list">
                                {sorted.length === 0 ? (
                                    <p className="text-xs text-gray-500 text-center py-6">No matching rooms.</p>
                                ) : sorted.map(r => (
                                    <button key={r.id} type="button" className="pm-bench-row" onClick={() => pickRoom(r.id)}>
                                        <span className="pm-bench-coord"><DoorOpen size={16} /></span>
                                        <span className="pm-bench-main">
                                            <span className="pm-bench-title">{r.name}</span>
                                            <span className="pm-bench-sub">
                                                {ROOM_TYPE_LABEL[r.room_type] ?? 'Room'}
                                                {r.layout_rows && r.layout_cols ? ` · ${r.layout_rows} × ${r.layout_cols}` : ''}
                                                {r.id === lastRoomId ? ' · last used' : ''}
                                            </span>
                                        </span>
                                        <ArrowRight size={16} className="pm-bench-chev" />
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}
        </BottomSheet>
    );
};

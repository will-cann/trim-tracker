import type { HotspotSummary, PlantHealthEvent, RoomLayout } from '../../../types/plantMap';
import { Dot, MiniGrid, Progress, type MiniCell } from '../charts';
import type { WidgetDefinition } from '../types';
import { benchLabel, compareRoomNames, daysBetween, isFlowerRoom, issueLabel, parseDay, plural, shortDate, startOfDay, whenLabel } from './helpers';

// ── Room health ─────────────────────────────────────────────────────────────

type RoomHealthRoom = {
    roomId: string;
    name: string;
    rows: number;
    cols: number;
    cells: MiniCell[];
    /** Active issues on plants or tables, worst first. */
    issues: Array<{ row: number; col: number; severity: number; contaminant: string }>;
};
type RoomHealthData = { rooms: RoomHealthRoom[] };

const MAX_MINI_ROWS = 6;
const MAX_MINI_COLS = 12;

function rank(cell: MiniCell): number {
    return cell === 'bad' ? 3 : cell === 'watch' ? 2 : cell === 'ok' ? 1 : 0;
}

/** Collapse a real bench grid onto at most 6 × 12 tiles, keeping each tile's worst state. */
function miniCells(rows: number, cols: number, state: (r: number, c: number) => MiniCell): { rows: number; cols: number; cells: MiniCell[] } {
    const mr = Math.min(rows, MAX_MINI_ROWS);
    const mc = Math.min(cols, MAX_MINI_COLS);
    const cells: MiniCell[] = Array.from({ length: mr * mc }, () => 'empty');
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const i = Math.floor((r * mr) / rows) * mc + Math.floor((c * mc) / cols);
            const s = state(r, c);
            if (rank(s) > rank(cells[i])) cells[i] = s;
        }
    }
    return { rows: mr, cols: mc, cells };
}

function roomFromLayout(layout: RoomLayout): RoomHealthRoom | null {
    const rows = layout.room.layoutRows ?? 0;
    const cols = layout.room.layoutCols ?? 0;
    if (!rows || !cols) return null;
    const occupied = new Set<string>();
    const worst = new Map<string, { severity: number; contaminant: string }>();
    const note = (r: number, c: number, severity: number, contaminant: string) => {
        const k = `${r}:${c}`;
        const cur = worst.get(k);
        if (!cur || severity > cur.severity) worst.set(k, { severity, contaminant });
    };
    for (const p of layout.plants) {
        if (p.row == null || p.col == null) continue;
        occupied.add(`${p.row}:${p.col}`);
        for (const issue of p.activeIssues ?? []) note(p.row, p.col, issue.severity, issue.contaminant);
    }
    for (const t of layout.tables) occupied.add(`${t.row}:${t.col}`);
    for (const e of layout.events) {
        if (e.status !== 'active' || e.row == null || e.col == null) continue;
        occupied.add(`${e.row}:${e.col}`);
        note(e.row, e.col, e.severity, e.contaminant);
    }
    const riskyCells = new Set(layout.cells.filter(c => c.score >= 0.35).map(c => `${c.row}:${c.col}`));
    // A room whose plants aren't placed on the grid yet reads as a plain bench map, not an empty one.
    const placed = occupied.size > 0;
    const grid = miniCells(rows, cols, (r, c) => {
        const k = `${r}:${c}`;
        const w = worst.get(k);
        if (w) return w.severity >= 3 ? 'bad' : 'watch';
        if (riskyCells.has(k) && (!placed || occupied.has(k))) return 'watch';
        return !placed || occupied.has(k) ? 'ok' : 'empty';
    });
    const issues = [...worst.entries()]
        .map(([k, v]) => { const [r, c] = k.split(':').map(Number); return { row: r, col: c, ...v }; })
        .sort((a, b) => b.severity - a.severity || a.row - b.row || a.col - b.col);
    return { roomId: layout.room.id, name: layout.room.name, ...grid, issues };
}

function roomNote(room: RoomHealthRoom): { text: string; bad: boolean } {
    if (!room.issues.length) return { text: 'Clear', bad: false };
    const top = room.issues[0];
    const same = room.issues.filter(i => i.contaminant === top.contaminant).length;
    return { text: `${same} ${issueLabel(top.contaminant).toLowerCase()} · ${benchLabel(top.row)}`, bad: top.severity >= 3 };
}

export const roomHealth: WidgetDefinition<RoomHealthData> = {
    id: 'room-health',
    title: 'Room health',
    to: { view: 'plant-map', mode: 'map' },
    size: 2,
    group: 'Grow',
    description: 'Bench heatmap per flower room',
    emptyText: 'No flower room has a bench layout yet.',
    async fetch(api) {
        const rooms = await api.getRooms();
        const flower = rooms
            .filter(r => isFlowerRoom(r.room_type, r.name) && r.layout_rows && r.layout_cols)
            .sort((a, b) => compareRoomNames(a.name, b.name))
            .slice(0, 3);
        const layouts = await Promise.all(flower.map(r => api.getRoomLayout(r.id).catch(() => null)));
        return { rooms: layouts.flatMap(l => (l ? roomFromLayout(l) ?? [] : [])) };
    },
    hasData: d => d.rooms.length > 0,
    Render: ({ data }) => (
        <div className="hw-rooms" style={{ gridTemplateColumns: `repeat(${Math.max(1, data.rooms.length)}, 1fr)` }}>
            {data.rooms.map(room => {
                const note = roomNote(room);
                return (
                    <div key={room.roomId} className="hw-room">
                        <div className="hw-room-name">{room.name}</div>
                        <MiniGrid rows={room.rows} cols={room.cols} cells={room.cells} ariaLabel={`${room.name}: ${note.text}`} />
                        <div className={`hw-room-note${note.bad ? ' is-bad' : ''}`}>{note.text}</div>
                    </div>
                );
            })}
        </div>
    ),
    action(data) {
        const flagged = data?.rooms.filter(r => r.issues.length).sort((a, b) => b.issues[0].severity - a.issues[0].severity)[0];
        if (flagged) {
            const { row, col } = flagged.issues[0];
            return { label: `Score ${flagged.name} · ${benchLabel(row)}`, view: 'plant-map', roomId: flagged.roomId, row, col, log: true, mode: 'map' };
        }
        if (data?.rooms.length) return { label: `Open ${data.rooms[0].name}`, view: 'plant-map', roomId: data.rooms[0].roomId, mode: 'map' };
        return { label: 'Set up a room layout', view: 'settings', section: 'rooms' };
    },
};

// ── Watch list ──────────────────────────────────────────────────────────────

type WatchRow = { key: string; where: string; what: string; severity: number; roomId: string | null; row: number | null; col: number | null };
type WatchData = { rows: WatchRow[]; total: number };

function groupEvents(events: PlantHealthEvent[]): WatchRow[] {
    const groups = new Map<string, { where: string; contaminant: string; severity: number; plants: Set<string>; count: number; roomId: string | null; row: number | null; col: number | null }>();
    for (const e of events) {
        const where = [e.roomName ?? 'Unplaced', e.row != null ? benchLabel(e.row) : null].filter(Boolean).join(' · ');
        const key = `${where}|${e.contaminant}`;
        let g = groups.get(key);
        if (!g) {
            g = { where, contaminant: e.contaminant, severity: 0, plants: new Set(), count: 0, roomId: e.roomId, row: e.row, col: e.col };
            groups.set(key, g);
        }
        g.severity = Math.max(g.severity, e.severity);
        g.count++;
        if (e.plantId) g.plants.add(e.plantId);
    }
    return [...groups.entries()]
        .map(([key, g]) => ({
            key, where: g.where, severity: g.severity, roomId: g.roomId, row: g.row, col: g.col,
            what: `${issueLabel(g.contaminant)} · ${g.plants.size ? plural(g.plants.size, 'plant') : plural(g.count, 'table')}`,
        }))
        .sort((a, b) => b.severity - a.severity);
}

export const watchList: WidgetDefinition<WatchData> = {
    id: 'watch-list',
    title: 'Watch list',
    to: { view: 'plant-map', mode: 'map' },
    size: 1,
    group: 'Grow',
    description: 'Open health events',
    emptyText: 'Nothing is flagged right now.',
    async fetch(api) {
        const events = await api.getPlantHealthEvents({ status: 'active', limit: 200 });
        const rows = groupEvents(events);
        return { rows: rows.slice(0, 3), total: rows.length };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data }) => (
        <div className="hw-list">
            {data.rows.map(r => (
                <div key={r.key} className="hw-list-row">
                    <Dot tone={r.severity >= 4 ? 'bad' : r.severity >= 3 ? 'warn' : 'info'} />
                    <span className="hw-list-strong">{r.where}</span>
                    <span className="hw-list-muted hw-list-end">{r.what}</span>
                </div>
            ))}
        </div>
    ),
    action: () => ({ label: 'Log an issue', view: 'log-plant-issue' }),
};

// ── Flowering timeline ──────────────────────────────────────────────────────

type TimelineRow = { key: string; name: string; start: Date; end: Date; kind: 'flower' | 'flip'; roomId: string };
type TimelineData = { rows: TimelineRow[]; from: Date; to: Date; today: Date };

const DEFAULT_FLOWER_DAYS = 63;

function timelineRows(flowering: Record<string, any>, veg: Record<string, any>, today: Date): TimelineRow[] {
    const rows: TimelineRow[] = [];
    for (const [name, room] of Object.entries(flowering)) {
        const starts = (room.phaseDates as string[] ?? []).map(parseDay).filter((d): d is Date => !!d);
        const harvests = (room.harvestDates as string[] ?? []).map(parseDay).filter((d): d is Date => !!d);
        const start = starts.length ? new Date(Math.min(...starts.map(d => d.getTime()))) : null;
        if (!start) continue;
        const end = harvests.length
            ? new Date(Math.max(...harvests.map(d => d.getTime())))
            : new Date(start.getTime() + DEFAULT_FLOWER_DAYS * 86_400_000);
        rows.push({ key: `f:${room.roomId}`, name, start, end, kind: 'flower', roomId: room.roomId });
    }
    for (const [name, room] of Object.entries(veg)) {
        const flips = (room.flipDates as string[] ?? []).map(parseDay).filter((d): d is Date => !!d && daysBetween(today, d) >= -1);
        if (!flips.length) continue;
        const flip = new Date(Math.min(...flips.map(d => d.getTime())));
        rows.push({ key: `v:${room.roomId}`, name, start: flip, end: new Date(flip.getTime() + DEFAULT_FLOWER_DAYS * 86_400_000), kind: 'flip', roomId: room.roomId });
    }
    return rows.sort((a, b) => a.end.getTime() - b.end.getTime()).slice(0, 5);
}

export const floweringTimeline: WidgetDefinition<TimelineData> = {
    id: 'flowering-timeline',
    title: 'Flowering timeline',
    to: { view: 'plant-map', mode: 'schedule' },
    size: 2,
    group: 'Grow',
    description: 'Rooms vs harvest dates',
    emptyText: 'No room is in flower.',
    async fetch(api) {
        const today = startOfDay(new Date());
        const [flowering, veg] = await Promise.all([api.getPlantMap('flowering'), api.getPlantMap('vegetative')]);
        const rows = timelineRows(flowering, veg, today);
        const times = rows.flatMap(r => [r.start.getTime(), r.end.getTime()]);
        const from = new Date(Math.min(today.getTime() - 14 * 86_400_000, ...times));
        const to = new Date(Math.max(today.getTime() + 14 * 86_400_000, ...times));
        return { rows, from, to, today };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data }) => {
        const span = Math.max(1, data.to.getTime() - data.from.getTime());
        const pct = (d: Date) => ((d.getTime() - data.from.getTime()) / span) * 100;
        return (
            <div className="hw-timeline">
                {data.rows.map(r => (
                    <div key={r.key} className="hw-timeline-row">
                        <span className="hw-timeline-name">{r.kind === 'flip' ? `${r.name} → flower` : r.name}</span>
                        <span className="hw-timeline-track">
                            <span className={`hw-timeline-bar${r.kind === 'flip' ? ' is-flip' : ''}`} style={{ left: `${pct(r.start)}%`, width: `${Math.max(1.5, pct(r.end) - pct(r.start))}%` }} />
                            <span className="hw-timeline-today" style={{ left: `${pct(data.today)}%` }} />
                        </span>
                        <span className="hw-timeline-date">{r.kind === 'flip' ? `flip ${shortDate(r.start)}` : `harvest ${shortDate(r.end)}`}</span>
                    </div>
                ))}
            </div>
        );
    },
    action(data) {
        const next = data?.rows.filter(r => r.kind === 'flower').sort((a, b) => a.end.getTime() - b.end.getTime())[0];
        if (next) return { label: `Plan the ${next.name} harvest`, view: 'harvests' };
        return { label: 'Open the schedule', view: 'plant-map', mode: 'schedule' };
    },
};

// ── Upcoming flips ──────────────────────────────────────────────────────────

type FlipRow = { roomId: string; name: string; plants: number; flip: Date };
type FlipData = { rows: FlipRow[] };

export const upcomingFlips: WidgetDefinition<FlipData> = {
    id: 'upcoming-flips',
    title: 'Upcoming flips',
    to: { view: 'plant-map', mode: 'schedule' },
    size: 1,
    group: 'Grow',
    description: 'Next flips to flower',
    emptyText: 'No veg room has a flip date.',
    async fetch(api) {
        const today = startOfDay(new Date());
        const veg = await api.getPlantMap('vegetative');
        const rows: FlipRow[] = [];
        for (const [name, room] of Object.entries<any>(veg)) {
            const flips = (room.flipDates as string[] ?? []).map(parseDay).filter((d): d is Date => !!d && daysBetween(today, d) >= -1);
            if (!flips.length) continue;
            rows.push({ roomId: room.roomId, name, plants: room.totalPlants ?? 0, flip: new Date(Math.min(...flips.map(d => d.getTime()))) });
        }
        return { rows: rows.sort((a, b) => a.flip.getTime() - b.flip.getTime()).slice(0, 4) };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data }) => (
        <div className="hw-list">
            {data.rows.map(r => (
                <div key={r.roomId} className="hw-list-row">
                    <span className="hw-list-strong">{r.name}</span>
                    <span className="hw-list-muted">{plural(r.plants, 'plant')}</span>
                    <span className="hw-list-end hw-list-when">{whenLabel(r.flip)}</span>
                </div>
            ))}
        </div>
    ),
    action(data) {
        const next = data?.rows[0];
        if (next) return { label: `Open ${next.name}`, view: 'plant-map', roomId: next.roomId, mode: 'map' };
        return { label: 'Open the schedule', view: 'plant-map', mode: 'schedule' };
    },
};

// ── Hot spots ───────────────────────────────────────────────────────────────

type HotRow = { roomId: string; name: string; events: number; active: number; hasLayout: boolean };
type HotData = { rows: HotRow[]; max: number };

export const hotSpots: WidgetDefinition<HotData> = {
    id: 'hot-spots',
    title: 'Hot spots',
    to: { view: 'plant-map', mode: 'map' },
    size: 1,
    group: 'Grow',
    description: 'Problem rooms, all cycles',
    emptyText: 'No room has a history of issues.',
    async fetch(api) {
        const summary: HotspotSummary = await api.getHotspots({ days: 'all' });
        const rows = summary.rooms
            .filter(r => r.eventsInWindow > 0 || r.activeEvents > 0)
            .map(r => ({ roomId: r.roomId, name: r.roomName, events: r.eventsInWindow, active: r.activeEvents, hasLayout: r.hasLayout }))
            .sort((a, b) => b.events - a.events || b.active - a.active)
            .slice(0, 4);
        return { rows, max: Math.max(1, ...rows.map(r => r.events)) };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data }) => (
        <div className="hw-bars-list">
            {data.rows.map(r => (
                <div key={r.roomId} className="hw-bars-row">
                    <span className="hw-bars-name">{r.name}</span>
                    <Progress value={(r.events / data.max) * 100} color={r.active ? 'var(--hw-bad)' : undefined} />
                    <span className="hw-bars-value">{r.events}</span>
                </div>
            ))}
        </div>
    ),
    action(data) {
        const worst = data?.rows[0];
        if (worst?.hasLayout) return { label: `Open ${worst.name}`, view: 'plant-map', roomId: worst.roomId, mode: 'map' };
        return { label: 'Open the plant map', view: 'plant-map', mode: 'map' };
    },
};

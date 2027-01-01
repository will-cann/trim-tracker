import type { Harvest, TrimSession } from '../../../types/definitions';
import { Bars, BigNumber, Progress } from '../charts';
import type { WidgetDefinition } from '../types';
import { daysBetween, startOfDay } from './helpers';

// ── Harvest pipeline ────────────────────────────────────────────────────────

type Stage = { key: 'planning' | 'active' | 'drying' | 'ready'; label: string; count: number };
type PipelineData = { open: number; stages: Stage[]; ready: Harvest | null; drying: Harvest | null };

function stageOf(h: Harvest): Stage['key'] | null {
    switch (h.status) {
        case 'planning': return 'planning';
        case 'active': case 'cutting': case 'hanging': case 'bucking': case 'submitted': return 'active';
        case 'drying': return 'drying';
        case 'ready': return 'ready';
        default: return null;
    }
}

const byNewest = (a: Harvest, b: Harvest) => (b.harvestEndDate ?? b.createdAt ?? '').localeCompare(a.harvestEndDate ?? a.createdAt ?? '');

export const harvestPipeline: WidgetDefinition<PipelineData> = {
    id: 'harvest-pipeline',
    title: 'Harvest pipeline',
    to: { view: 'harvests' },
    size: 1,
    group: 'Harvest & trim',
    description: 'Lots by stage',
    emptyText: 'No harvest is open.',
    live: true,
    async fetch(_api, ctx) {
        const counts: Record<Stage['key'], number> = { planning: 0, active: 0, drying: 0, ready: 0 };
        let open = 0;
        for (const h of ctx.harvests) {
            const s = stageOf(h);
            if (!s) continue;
            counts[s]++;
            open++;
        }
        const ready = ctx.harvests.filter(h => h.status === 'ready' && !h.isOnHold).sort(byNewest)[0] ?? null;
        const drying = ctx.harvests.filter(h => h.status === 'drying').sort(byNewest)[0] ?? null;
        return {
            open, ready, drying,
            stages: [
                { key: 'planning', label: 'Planning', count: counts.planning },
                { key: 'active', label: 'Active', count: counts.active },
                { key: 'drying', label: 'Drying', count: counts.drying },
                { key: 'ready', label: 'Ready', count: counts.ready },
            ],
        };
    },
    hasData: d => d.open > 0,
    Render: ({ data }) => (
        <div>
            <BigNumber value={data.open} unit={data.open === 1 ? 'open lot' : 'open lots'} />
            <div className="hw-stages" role="img" aria-label={data.stages.map(s => `${s.label} ${s.count}`).join(', ')}>
                {data.stages.filter(s => s.count > 0).map(s => <span key={s.key} className={`hw-stage is-${s.key}`} style={{ flex: s.count }} />)}
            </div>
            <div className="hw-stage-ends"><span>planning</span><span>ready</span></div>
        </div>
    ),
    action(data) {
        if (data?.ready) return { label: `Start trim · ${data.ready.strain}`, view: 'dashboard', harvestId: data.ready.id };
        if (data?.drying) return { label: `Check ${data.drying.strain} drying`, view: 'harvests' };
        return { label: 'Plan a harvest', view: 'harvests' };
    },
};

// ── Trim throughput ─────────────────────────────────────────────────────────

type ThroughputData = { days: Array<{ label: string; gPerHour: number; date: Date }>; latest: { gPerHour: number; label: string } | null; activeSession: boolean };

function shiftHours(start?: string | null, end?: string | null): number {
    if (!start || !end) return 0;
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    const h = (eh + em / 60) - (sh + sm / 60);
    return h > 0 ? h : 0;
}

function sessionStats(s: TrimSession, now: Date): { grams: number; hours: number; day: Date | null } {
    const grams = s.entries.reduce((sum, e) => sum + (e.flowerWeight || 0) + (e.shakeWeight || 0) + (e.trimWeight || 0), 0);
    let hours = 0;
    for (const e of s.entries) for (const t of e.trimmers ?? []) hours += shiftHours(t.startTime, t.endTime);
    if (!hours) {
        const start = new Date(s.startTime).getTime();
        const end = s.completedAt ?? s.endTime ? new Date((s.completedAt ?? s.endTime)!).getTime() : now.getTime();
        if (Number.isFinite(start) && end > start) hours = (end - start) / 3_600_000;
    }
    const d = new Date(s.startTime);
    return { grams, hours, day: Number.isNaN(d.getTime()) ? null : startOfDay(d) };
}

export const trimThroughput: WidgetDefinition<ThroughputData> = {
    id: 'trim-throughput',
    title: 'Trim throughput',
    to: { view: 'dashboard' },
    size: 1,
    group: 'Harvest & trim',
    description: 'g/hr, last 7 days',
    emptyText: 'No trim session in the last 7 days.',
    async fetch(api, ctx) {
        const now = new Date();
        const today = startOfDay(now);
        const sessions = await api.getCompletedSessionsStrict();
        if (ctx.session && !ctx.session.completedAt) sessions.push(ctx.session);
        const totals = new Map<number, { grams: number; hours: number }>();
        for (const s of sessions) {
            const { grams, hours, day } = sessionStats(s, now);
            if (!day) continue;
            const offset = daysBetween(day, today);
            if (offset < 0 || offset > 6) continue;
            const t = totals.get(offset) ?? { grams: 0, hours: 0 };
            t.grams += grams; t.hours += hours;
            totals.set(offset, t);
        }
        const days = Array.from({ length: 7 }, (_, i) => {
            const offset = 6 - i;
            const date = new Date(today.getTime() - offset * 86_400_000);
            const t = totals.get(offset);
            const gPerHour = t && t.hours > 0 ? Math.round(t.grams / t.hours) : 0;
            return { label: date.toLocaleDateString(undefined, { weekday: 'narrow' }), gPerHour, date };
        });
        const latestIndex = [...days].map((d, i) => ({ d, i })).reverse().find(x => x.d.gPerHour > 0)?.i;
        const latest = latestIndex == null ? null : {
            gPerHour: days[latestIndex].gPerHour,
            label: latestIndex === 6 ? 'g/hr today' : `g/hr ${days[latestIndex].date.toLocaleDateString(undefined, { weekday: 'long' })}`,
        };
        return { days, latest, activeSession: !!ctx.session && !ctx.session.completedAt };
    },
    hasData: d => d.latest !== null,
    Render: ({ data }) => {
        const hl = [...data.days].map((d, i) => ({ d, i })).reverse().find(x => x.d.gPerHour > 0)?.i;
        return (
            <div>
                <BigNumber value={data.latest?.gPerHour ?? 0} unit={data.latest?.label ?? 'g/hr'} />
                <Bars values={data.days.map(d => d.gPerHour)} labels={data.days.map(d => d.label)} highlight={hl} ariaLabel="Grams per hour by day, last 7 days" />
            </div>
        );
    },
    action: data => data?.activeSession
        ? { label: 'Continue the session', view: 'dashboard' }
        : { label: 'Start a session', view: 'dashboard' },
};

// ── Yield by strain ─────────────────────────────────────────────────────────

type YieldRow = { strain: string; dryPct: number; lots: number };
type YieldData = { rows: YieldRow[] };

export const yieldByStrain: WidgetDefinition<YieldData> = {
    id: 'yield-by-strain',
    title: 'Yield by strain',
    to: { view: 'reports' },
    size: 1,
    group: 'Harvest & trim',
    description: 'Wet → dry %, last 5 lots',
    emptyText: 'No finished lot has a dry weight yet.',
    live: true,
    async fetch(_api, ctx) {
        const lots = ctx.harvests
            .filter(h => h.status === 'completed' && h.dryWeight && h.totalWetWeight > 0)
            .sort(byNewest)
            .slice(0, 5);
        const byStrain = new Map<string, { wet: number; dry: number; lots: number }>();
        for (const h of lots) {
            const s = byStrain.get(h.strain) ?? { wet: 0, dry: 0, lots: 0 };
            s.wet += h.totalWetWeight; s.dry += h.dryWeight ?? 0; s.lots++;
            byStrain.set(h.strain, s);
        }
        const rows = [...byStrain.entries()]
            .map(([strain, s]) => ({ strain, dryPct: Math.round((s.dry / s.wet) * 1000) / 10, lots: s.lots }))
            .sort((a, b) => b.dryPct - a.dryPct)
            .slice(0, 4);
        return { rows };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data }) => (
        <div className="hw-bars-list">
            {data.rows.map(r => (
                <div key={r.strain} className="hw-bars-row">
                    <span className="hw-bars-name">{r.strain}</span>
                    <Progress value={Math.min(100, r.dryPct * 3)} />
                    <span className="hw-bars-value">{r.dryPct}%</span>
                </div>
            ))}
        </div>
    ),
    action: () => ({ label: 'Open reports', view: 'reports' }),
};

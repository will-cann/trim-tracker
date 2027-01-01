import { useState } from 'react';
import { Check } from 'lucide-react';
import type { HumanTask, SupplyItem } from '../../../types/definitions';
import { Progress } from '../charts';
import type { WidgetContext, WidgetDefinition } from '../types';
import { daysBetween, parseDay, plural, whenLabel } from './helpers';

// ── Today ───────────────────────────────────────────────────────────────────

type TodayData = { rows: HumanTask[]; dueToday: number; overdue: number; open: number };

function dueRank(t: HumanTask, today: Date): number {
    const due = parseDay(t.dueDate);
    if (!due) return 1e6;
    return daysBetween(today, due);
}

const PRIORITY: Record<HumanTask['priority'], number> = { urgent: 0, high: 1, medium: 2, low: 3 };

const TaskRow: React.FC<{ task: HumanTask; ctx: WidgetContext }> = ({ task, ctx }) => {
    const [busy, setBusy] = useState(false);
    const done = task.status === 'completed';
    const complete = async () => {
        if (!ctx.completeTask || busy || done) return;
        setBusy(true);
        try { await ctx.completeTask(task.id); } finally { setBusy(false); }
    };
    const when = whenLabel(parseDay(task.dueDate));
    return (
        <div className="hw-task">
            <button
                type="button"
                className={`hw-task-check${done ? ' is-done' : ''}`}
                aria-label={done ? `${task.title} is complete` : `Mark ${task.title} complete`}
                onClick={complete}
                disabled={!ctx.completeTask || busy || done}
            >
                {done && <Check size={11} strokeWidth={3} aria-hidden="true" />}
            </button>
            <span className="hw-task-title">{task.title}</span>
            <span className={`hw-task-when${when === 'Overdue' ? ' is-overdue' : ''}`}>{when}</span>
        </div>
    );
};

export const today: WidgetDefinition<TodayData> = {
    id: 'today',
    title: 'Today',
    to: { view: 'tasks' },
    size: 1,
    group: 'Operations',
    description: 'Tasks due, soonest first',
    emptyText: 'Nothing is due. Nice.',
    live: true,
    async fetch(_api, ctx) {
        const now = new Date();
        const open = ctx.tasks.filter(t => t.status !== 'completed');
        const sorted = [...open].sort((a, b) => dueRank(a, now) - dueRank(b, now) || PRIORITY[a.priority] - PRIORITY[b.priority]);
        return {
            rows: sorted.slice(0, 3),
            open: open.length,
            dueToday: open.filter(t => dueRank(t, now) === 0).length,
            overdue: open.filter(t => dueRank(t, now) < 0).length,
        };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data, ctx }) => (
        <div className="hw-tasks">
            {data.rows.map(t => <TaskRow key={t.id} task={t} ctx={ctx} />)}
        </div>
    ),
    action: data => ({ label: data && data.open > 3 ? `Open tasks · ${data.open}` : 'Open tasks', view: 'tasks' }),
};

// ── Supplies running low ────────────────────────────────────────────────────

type LowRow = { id: string; name: string; onHand: number; par: number; unit: string };
type LowData = { rows: LowRow[]; total: number };

function lowRows(items: SupplyItem[]): LowRow[] {
    return items
        .filter(i => i.isActive !== false && i.parLevel != null && i.parLevel > 0 && i.quantityOnHand < i.parLevel)
        .map(i => ({ id: i.id, name: i.name, onHand: i.quantityOnHand, par: i.parLevel ?? 0, unit: i.unit }))
        .sort((a, b) => a.onHand / a.par - b.onHand / b.par);
}

export const suppliesLow: WidgetDefinition<LowData> = {
    id: 'supplies-low',
    title: 'Supplies running low',
    to: { view: 'supplies' },
    size: 1,
    group: 'Operations',
    description: 'Under par level',
    emptyText: 'Everything is at or above par.',
    async fetch(api) {
        const rows = lowRows(await api.getSupplyItems(undefined, true));
        return { rows: rows.slice(0, 4), total: rows.length };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data }) => (
        <div className="hw-bars-list">
            {data.rows.map(r => (
                <div key={r.id} className="hw-bars-row">
                    <span className="hw-bars-name">{r.name}</span>
                    <Progress value={(r.onHand / r.par) * 100} color={r.onHand / r.par < 0.25 ? 'var(--hw-bad)' : 'var(--hw-warn)'} />
                    <span className="hw-bars-value">{r.onHand}</span>
                </div>
            ))}
        </div>
    ),
    action: data => data?.total
        ? { label: data.total === 1 ? 'Reorder 1 item' : `Reorder ${data.total} items`, view: 'supplies' }
        : { label: 'Open supplies', view: 'supplies' },
};

// ── Orders in flight ────────────────────────────────────────────────────────

type OrderRow = { status: string; count: number };
type OrdersData = { rows: OrderRow[]; total: number; vendors: string[] };

const IN_FLIGHT = ['draft', 'submitted', 'confirmed'] as const;
const ORDER_LABEL: Record<string, string> = { draft: 'Draft', submitted: 'Submitted', confirmed: 'Confirmed' };

export const ordersInFlight: WidgetDefinition<OrdersData> = {
    id: 'orders-in-flight',
    title: 'Orders in flight',
    to: { view: 'ordering' },
    size: 1,
    group: 'Operations',
    description: 'Vendor orders by status',
    emptyText: 'No order is open.',
    async fetch(api) {
        const orders: Array<{ status?: string; vendorName?: string }> = await api.getOrders();
        const open = orders.filter(o => (IN_FLIGHT as readonly string[]).includes(o.status ?? ''));
        const rows = IN_FLIGHT.map(status => ({ status, count: open.filter(o => o.status === status).length })).filter(r => r.count > 0);
        const vendors = [...new Set(open.map(o => o.vendorName).filter((v): v is string => !!v))];
        return { rows, total: open.length, vendors };
    },
    hasData: d => d.total > 0,
    Render: ({ data }) => (
        <div className="hw-bars-list">
            {data.rows.map(r => (
                <div key={r.status} className="hw-bars-row">
                    <span className="hw-bars-name">{ORDER_LABEL[r.status] ?? r.status}</span>
                    <Progress value={(r.count / data.total) * 100} color={r.status === 'draft' ? 'var(--hw-line-strong)' : r.status === 'submitted' ? 'var(--hw-info)' : undefined} />
                    <span className="hw-bars-value">{r.count}</span>
                </div>
            ))}
        </div>
    ),
    action: data => data?.total
        ? { label: `Follow up on ${plural(data.total, 'order')}`, view: 'ordering' }
        : { label: 'Start an order', view: 'ordering' },
};

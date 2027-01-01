import { formatCredits } from '../../../../shared/billing/plans';
import type { ConversationSummary, Package } from '../../../types/definitions';
import { Dot, Donut, Progress } from '../charts';
import type { WidgetDefinition } from '../types';
import { plural } from './helpers';

// ── Metrc ───────────────────────────────────────────────────────────────────

type MetrcData = { tagged: number; untagged: number; untaggedClones: number; pct: number };

export const metrc: WidgetDefinition<MetrcData> = {
    id: 'metrc',
    title: 'Metrc',
    to: { view: 'settings', section: 'metrc-sync' },
    size: 1,
    group: 'Compliance & account',
    description: 'Tagged vs untagged plants',
    emptyText: 'No plant is tracked yet.',
    availability: ctx => !!ctx.flags.metrcConnected,
    async fetch(api) {
        const { plants } = await api.getPlantsPage({ phases: ['nursery', 'vegetative', 'flowering'], limit: 2000 });
        let tagged = 0, untagged = 0, untaggedClones = 0;
        for (const p of plants) {
            const count = p.batchCount && p.batchCount > 0 ? p.batchCount : 1;
            if (p.tagNumber) tagged += count;
            else {
                untagged += count;
                if (p.batchCount) untaggedClones += count;
            }
        }
        const total = tagged + untagged;
        return { tagged, untagged, untaggedClones, pct: total ? Math.round((tagged / total) * 100) : 0 };
    },
    hasData: d => d.tagged + d.untagged > 0,
    Render: ({ data }) => (
        <div className="hw-donut-row">
            <Donut pct={data.pct} label={`${data.pct}% of plants tagged`} />
            <div className="hw-donut-text">
                <span className="hw-donut-value">{data.pct}%</span> tagged<br />
                <span className={data.untagged ? 'hw-warn-text' : 'hw-muted-text'}>{data.untagged ? `${data.untagged} untagged` : 'all tagged'}</span>
            </div>
        </div>
    ),
    action(data) {
        if (data?.untagged) {
            const what = data.untaggedClones === data.untagged ? 'clones' : 'plants';
            return { label: `Tag ${data.untagged} ${what}`, view: 'settings', section: 'tags' };
        }
        return { label: 'Open Metrc sync', view: 'settings', section: 'metrc-sync' };
    },
};

// ── Packages on hand ────────────────────────────────────────────────────────

type PackageRow = { type: string; count: number };
type PackagesData = { rows: PackageRow[]; total: number; holds: number; max: number };

const typeLabel = (t: string) => t.replace(/[_-]+/g, ' ').replace(/^\w/, c => c.toUpperCase());

export const packagesOnHand: WidgetDefinition<PackagesData> = {
    id: 'packages',
    title: 'Packages on hand',
    to: { view: 'packages' },
    size: 1,
    group: 'Compliance & account',
    description: 'By product type',
    emptyText: 'No active package.',
    async fetch(api) {
        // Counts only: package pricing never reaches the home, so financial redaction holds regardless of role.
        const packages: Package[] = await api.getPackages();
        const live = packages.filter(p => p.status === 'active' || p.status === 'on_hold');
        const byType = new Map<string, number>();
        for (const p of live) byType.set(p.packageType || 'other', (byType.get(p.packageType || 'other') ?? 0) + 1);
        const rows = [...byType.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count).slice(0, 4);
        return { rows, total: live.length, holds: live.filter(p => p.status === 'on_hold').length, max: Math.max(1, ...rows.map(r => r.count)) };
    },
    hasData: d => d.total > 0,
    Render: ({ data }) => (
        <div className="hw-bars-list">
            {data.rows.map(r => (
                <div key={r.type} className="hw-bars-row">
                    <span className="hw-bars-name">{typeLabel(r.type)}</span>
                    <Progress value={(r.count / data.max) * 100} />
                    <span className="hw-bars-value">{r.count}</span>
                </div>
            ))}
        </div>
    ),
    action: data => data?.holds
        ? { label: `Review ${plural(data.holds, 'hold')}`, view: 'packages' }
        : { label: 'Open packages', view: 'packages' },
};

// ── AI credits ──────────────────────────────────────────────────────────────

type CreditsData = { available: number; included: number; pctLeft: number; low: boolean; canManage: boolean };

export const aiCredits: WidgetDefinition<CreditsData> = {
    id: 'ai-credits',
    title: 'AI credits',
    to: { view: 'settings', section: 'billing' },
    size: 1,
    group: 'Compliance & account',
    description: 'Balance this period',
    emptyText: 'Billing is not set up for this workspace.',
    availability: ctx => !!ctx.flags.billingSelfServe,
    live: true,
    async fetch(_api, ctx) {
        const c = ctx.billing?.credits;
        if (!c) return { available: 0, included: 0, pctLeft: 0, low: false, canManage: false };
        const included = Math.max(c.includedMonthlyMicrocredits, c.availableMicrocredits);
        return {
            available: c.availableMicrocredits,
            included,
            pctLeft: included ? Math.round((Math.max(0, c.availableMicrocredits) / included) * 100) : 0,
            low: c.lowCredit,
            canManage: ctx.billing?.canManage ?? false,
        };
    },
    hasData: (d) => d.included > 0,
    Render: ({ data }) => (
        <div className="hw-donut-row">
            <Donut pct={data.pctLeft} color={data.low ? 'var(--hw-bad)' : undefined} track={data.low ? 'var(--hw-bad-soft)' : undefined} label={`${data.pctLeft}% of credits left`} />
            <div className="hw-donut-text">
                <span className="hw-donut-value">{formatCredits(data.available)}</span> left<br />
                <span className={data.low ? 'hw-warn-text' : 'hw-muted-text'}>of {formatCredits(data.included)} this period</span>
            </div>
        </div>
    ),
    action: data => data?.canManage
        ? { label: data.low ? 'Top up credits' : 'Manage billing', view: 'settings', section: 'billing' }
        : { label: 'View billing', view: 'settings', section: 'billing' },
};

// ── Recent conversations ────────────────────────────────────────────────────

type ConversationsData = { rows: ConversationSummary[] };

function relative(dateStr: string): string {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60_000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d`;
    return new Date(dateStr).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const recentConversations: WidgetDefinition<ConversationsData> = {
    id: 'recent-conversations',
    title: 'Recent conversations',
    to: { view: 'ai' },
    size: 1,
    group: 'Compliance & account',
    description: 'Pick up where you left off',
    emptyText: 'No conversation yet. Ask anything above.',
    live: true,
    async fetch(_api, ctx) {
        return { rows: ctx.conversations.slice(0, 3) };
    },
    hasData: d => d.rows.length > 0,
    Render: ({ data, ctx }) => (
        <div className="hw-list">
            {data.rows.map(c => (
                <button key={c.id} type="button" className="hw-list-row hw-list-button" onClick={() => ctx.openConversation?.(c.id)} disabled={!ctx.openConversation}>
                    <Dot tone={c.kind === 'ambient' ? 'info' : 'good'} size={7} />
                    <span className="hw-list-strong hw-ellipsis">{c.title}</span>
                    <span className="hw-list-muted hw-list-end">{relative(c.updatedAt)}</span>
                </button>
            ))}
        </div>
    ),
    action: () => ({ label: 'New conversation', view: 'ai' }),
};

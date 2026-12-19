import React, { useMemo } from 'react';
import { Calendar } from 'lucide-react';
import type { Resource, ResourceBlock } from '../ui/ResourceTimeline';

interface MobileScheduleListProps {
    resources: Resource[];
    blocks: ResourceBlock[];
}

const fmtDate = (d: Date) =>
    d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

const dayKey = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Day-grouped mobile replacement for the wide horizontal cultivation timeline
 * when the viewport is narrower than 768px.
 */
export const MobileScheduleList: React.FC<MobileScheduleListProps> = ({ resources, blocks }) => {
    const resourceById = useMemo(() => new Map(resources.map(r => [r.id, r])), [resources]);

    const groups = useMemo(() => {
        const sorted = [...blocks].sort((a, b) => a.blockStart.getTime() - b.blockStart.getTime());
        const byDay = new Map<string, { date: Date; items: ResourceBlock[] }>();
        for (const b of sorted) {
            const k = dayKey(b.blockStart);
            const entry = byDay.get(k);
            if (entry) entry.items.push(b);
            else byDay.set(k, { date: b.blockStart, items: [b] });
        }
        return [...byDay.entries()].map(([key, val]) => ({ key, ...val }));
    }, [blocks]);

    if (groups.length === 0) {
        return (
            <div className="pm-schedule-empty" data-testid="mobile-schedule-list">
                <Calendar size={18} className="text-gray-300" />
                <p>No scheduled cultivation cycles match your filters.</p>
            </div>
        );
    }

    return (
        <div className="pm-schedule-list" data-testid="mobile-schedule-list">
            {groups.map(group => (
                <section key={group.key} className="pm-schedule-day">
                    <h3 className="pm-schedule-day-head">{fmtDate(group.date)}</h3>
                    <ul className="pm-schedule-items">
                        {group.items.map(b => {
                            const res = resourceById.get(b.resourceId);
                            return (
                                <li key={b.id} className="pm-schedule-item" style={{ borderLeftColor: b.color }}>
                                    <div className="pm-schedule-item-top">
                                        <span className="pm-schedule-item-title">{b.label}</span>
                                        {res && <span className="pm-schedule-item-room">{res.name}</span>}
                                    </div>
                                    <div className="pm-schedule-item-meta">
                                        <span>{fmtDate(b.blockStart)} → {fmtDate(b.blockEnd)}</span>
                                        {b.sublabel && <span> · {b.sublabel}</span>}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            ))}
        </div>
    );
};

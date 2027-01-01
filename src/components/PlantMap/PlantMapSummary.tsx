import React from 'react';
import type { PlantMapData, PlantPhase } from '../../types/plantMap';
import { contaminantLabel } from '../../types/plantMap';
import { shortDate } from './shortDate';

interface PlantMapSummaryProps {
    data: PlantMapData;
    /** Phase a room is in (the dashboard knows it from the room type when showing every phase). */
    phaseFor: (roomName: string) => PlantPhase;
}

const MS_PER_DAY = 86400000;

const daysUntil = (iso: string): number => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(iso);
    target.setHours(0, 0, 0, 0);
    return Math.round((target.getTime() - today.getTime()) / MS_PER_DAY);
};

const relativeDays = (iso: string): string => {
    const days = daysUntil(iso);
    if (days < 0) return shortDate(iso);
    if (days === 0) return 'Today';
    if (days === 1) return 'Tomorrow';
    if (days <= 14) return `${days} days`;
    return shortDate(iso);
};

/** Earliest upcoming date across rooms (past dates count as overdue and sort first). */
const earliest = (rooms: [string, PlantMapData[string]][], pick: (r: PlantMapData[string]) => string[] | undefined) => {
    let best: { room: string; date: string } | null = null;
    for (const [room, meta] of rooms) {
        for (const date of pick(meta) ?? []) {
            if (!date || isNaN(new Date(date).getTime())) continue;
            if (!best || new Date(date) < new Date(best.date)) best = { room, date };
        }
    }
    return best;
};

/**
 * Facility strip above the room grid. Every number is read straight off
 * get-plant-map; a stat with nothing behind it is left out rather than guessed.
 */
export const PlantMapSummary: React.FC<PlantMapSummaryProps> = ({ data, phaseFor }) => {
    const rooms = Object.entries(data);
    const totalPlants = rooms.reduce((sum, [, r]) => sum + r.totalPlants, 0);

    const floweringRooms = rooms.filter(([name]) => phaseFor(name) === 'flowering');
    const floweringPlants = floweringRooms.reduce((sum, [, r]) => sum + r.totalPlants, 0);

    const flagged = rooms.filter(([, r]) => r.contaminants.length > 0);
    const flaggedIssues = [...new Set(flagged.flatMap(([, r]) => r.contaminants))].map(contaminantLabel);
    const flaggedRooms = flagged.map(([name]) => name);

    const nextHarvest = earliest(floweringRooms.length ? floweringRooms : rooms, r => r.harvestDates);
    const nextFlip = earliest(rooms, r => r.flipDates);

    const stats: Array<{ label: string; value: string; sub?: string; bad?: boolean } | null> = [
        { label: 'Live plants', value: totalPlants.toLocaleString(), sub: `${rooms.length} room${rooms.length === 1 ? '' : 's'}` },
        floweringRooms.length
            ? { label: 'Flowering', value: floweringPlants.toLocaleString(), sub: `${floweringRooms.length} room${floweringRooms.length === 1 ? '' : 's'}` }
            : null,
        {
            label: 'Flagged',
            value: flagged.length ? `${flagged.length} room${flagged.length === 1 ? '' : 's'}` : 'None',
            sub: flagged.length ? [flaggedIssues.slice(0, 2).join(', '), flaggedRooms.slice(0, 2).join(', ')].filter(Boolean).join(' · ') : 'No active issues',
            bad: flagged.length > 0,
        },
        nextHarvest ? {
            label: 'Next harvest',
            value: relativeDays(nextHarvest.date),
            sub: daysUntil(nextHarvest.date) < 0 ? `${nextHarvest.room} · past due` : `${nextHarvest.room} · ${shortDate(nextHarvest.date)}`,
        } : null,
        nextFlip ? {
            label: 'Next flip',
            value: relativeDays(nextFlip.date),
            sub: daysUntil(nextFlip.date) < 0 ? `${nextFlip.room} · past due` : nextFlip.room,
        } : null,
    ];

    return (
        <div className="mstat-strip" role="group" aria-label="Facility summary">
            {stats.filter((s): s is NonNullable<typeof s> => s !== null).map(stat => (
                <div key={stat.label} className="mstat">
                    <div className="mstat-label">{stat.label}</div>
                    <div className={`mstat-value ${stat.bad ? 'mstat-value--bad' : ''}`}>{stat.value}</div>
                    {stat.sub && <div className="mstat-sub" title={stat.sub}>{stat.sub}</div>}
                </div>
            ))}
        </div>
    );
};

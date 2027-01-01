import React from 'react';
import type { LocationMeta, PlantPhase } from '../../types/plantMap';
import { getHealthColor, contaminantLabel } from '../../types/plantMap';
import { TypeChip } from '../ui';
import { TONE_SOLID } from '../ui/tones';
import { shortDate } from './shortDate';

interface RoomCardProps {
    name: string;
    room: LocationMeta;
    phase: PlantPhase;
    phaseLabel: string;
    onClick: () => void;
}

const MS_PER_DAY = 86400000;
const STRAIN_LIMIT = 2;

/** Day x / y through a dated phase; undefined when the dates don't make a span. */
const dayProgress = (start?: string, end?: string): { day: number; total: number } | undefined => {
    if (!start || !end) return undefined;
    const s = new Date(start).getTime();
    const e = new Date(end).getTime();
    if (isNaN(s) || isNaN(e) || e <= s) return undefined;
    const total = Math.round((e - s) / MS_PER_DAY);
    const day = Math.max(0, Math.min(total, Math.floor((Date.now() - s) / MS_PER_DAY) + 1));
    return { day, total };
};

/**
 * One room, one card (the shared Card recipe: 16px padding, hairline, no
 * shadow): name + strains, phase chip, the plant count, Day x / y with a
 * progress bar, and a status line with a dot. Everything shown comes from
 * get-plant-map; nothing is estimated.
 */
export const RoomCard: React.FC<RoomCardProps> = ({ name, room, phase, onClick }) => {
    const isFlowering = phase === 'flowering';
    const isVeg = phase === 'vegetative';

    const span = isFlowering ? dayProgress(room.phaseDates[0], room.harvestDates[0]) : undefined;
    const pct = span ? Math.round((span.day / span.total) * 100) : undefined;

    let milestone: string | null = null;
    if (isFlowering && room.harvestDates.length > 0) {
        milestone = `Harvest ${shortDate(room.harvestDates[0])}${room.harvestDates.length > 1 ? ` +${room.harvestDates.length - 1}` : ''}`;
    } else if (isVeg && room.flipDates && room.flipDates.length > 0) {
        milestone = `Flip ${shortDate(room.flipDates[0])}${room.flipDates.length > 1 ? ` +${room.flipDates.length - 1}` : ''}`;
    }

    const contaminants = [...new Set(room.contaminants)];
    const healthKey = getHealthColor(room.plantHealth);
    const dot = contaminants.length ? TONE_SOLID.bad : healthKey === 'green' ? TONE_SOLID.good : TONE_SOLID.warn;
    const status = contaminants.length
        ? `${contaminants.map(contaminantLabel).join(', ')} · health ${room.plantHealth}%`
        : room.plantHealth === 100 ? 'Healthy' : `Health ${room.plantHealth}%`;

    const strains = room.strains.slice(0, STRAIN_LIMIT).join(', ') + (room.strains.length > STRAIN_LIMIT ? ` +${room.strains.length - STRAIN_LIMIT}` : '');

    return (
        <button
            type="button"
            onClick={onClick}
            className="nc-card plant-map-room-card"
            title={`Open ${name}`}
        >
            <div className="room-card-head">
                <div className="room-card-title">
                    <h3 className="room-card-name" title={name}>{name}</h3>
                    {strains && <div className="room-card-strain" title={room.strains.join(', ')}>{strains}</div>}
                </div>
                <TypeChip palette="plantPhase" value={phase} />
            </div>

            <div className="room-card-count">
                <span className="room-card-count-value">{room.totalPlants.toLocaleString()}</span>
                <span className="room-card-count-label">plant{room.totalPlants !== 1 ? 's' : ''}</span>
                {span ? (
                    <span className="room-card-day">Day <b>{span.day}</b> / {span.total}</span>
                ) : milestone ? (
                    <span className="room-card-day">{milestone}</span>
                ) : null}
            </div>

            <div className="room-card-progress-track" aria-hidden="true">
                {pct != null && <div className="room-card-progress-fill" style={{ width: `${pct}%` }} />}
            </div>

            <div className="room-card-status">
                <span className="room-card-status-text" title={status}>
                    <span className="data-table-dot" style={{ background: dot }} />
                    {status}
                </span>
                {span && milestone && <span className="room-card-status-right">{milestone}</span>}
            </div>
        </button>
    );
};

import React from 'react';
import type { Harvest, HumanTask } from '../../types/definitions';

export interface SituationInput {
    harvests?: Harvest[];
    humanTasks?: HumanTask[];
    plantMapSummary?: Array<{ roomName: string; contaminants: string[] }>;
    now?: Date;
}

const ROOM_LIMIT = 2;

const joinNames = (names: string[]) =>
    names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * One sentence about where the facility stands right now, built only from
 * state the app already has. Each clause is skipped when there's nothing
 * to say; `null` means just greet.
 */
export function describeSituation({ harvests = [], humanTasks = [], plantMapSummary = [], now = new Date() }: SituationInput): string | null {
    const clauses: string[] = [];

    const inProgress = harvests.filter(h => h.status === 'active' || h.status === 'cutting' || h.status === 'hanging' || h.status === 'bucking');
    const drying = harvests.filter(h => h.status === 'drying' || h.status === 'ready');
    const planned = harvests.filter(h => h.status === 'planning');
    if (inProgress.length) {
        const first = inProgress[0];
        clauses.push(inProgress.length === 1
            ? `${first.name || first.strain} is being harvested`
            : `${plural(inProgress.length, 'harvest')} are in progress`);
    } else if (planned.length) {
        const first = planned[0];
        clauses.push(planned.length === 1
            ? `${first.name || first.strain} is next to harvest`
            : `${plural(planned.length, 'harvest')} are planned`);
    }
    if (drying.length) clauses.push(`${plural(drying.length, 'lot')} ${drying.length === 1 ? 'is' : 'are'} drying`);

    const flaggedRooms = [...new Set(plantMapSummary.filter(r => r.contaminants.length > 0).map(r => r.roomName))];
    if (flaggedRooms.length) {
        const shown = joinNames(flaggedRooms.slice(0, ROOM_LIMIT));
        const more = flaggedRooms.length > ROOM_LIMIT ? ` and ${flaggedRooms.length - ROOM_LIMIT} more` : '';
        clauses.push(`${shown}${more} ${flaggedRooms.length === 1 && !more ? 'has' : 'have'} flagged plants`);
    }

    const endOfToday = new Date(now);
    endOfToday.setHours(23, 59, 59, 999);
    const open = humanTasks.filter(t => t.status !== 'completed' && t.dueDate);
    const overdue = open.filter(t => new Date(t.dueDate!) < new Date(now.getFullYear(), now.getMonth(), now.getDate())).length;
    const dueToday = open.filter(t => { const d = new Date(t.dueDate!); return d <= endOfToday; }).length - overdue;
    if (overdue) clauses.push(`${plural(overdue, 'task')} ${overdue === 1 ? 'is' : 'are'} overdue`);
    else if (dueToday) clauses.push(`${plural(dueToday, 'task')} ${dueToday === 1 ? 'is' : 'are'} due today`);

    if (!clauses.length) return null;
    const [first, ...rest] = clauses;
    const sentence = first.charAt(0).toUpperCase() + first.slice(1) + '.';
    if (!rest.length) return sentence;
    return `${sentence} ${rest.map(c => c.charAt(0).toUpperCase() + c.slice(1)).join('. ')}.`;
}

export function greetingFor(now: Date): string {
    const h = now.getHours();
    if (h < 5) return 'Working late';
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
}

export const firstNameOf = (name?: string | null, email?: string | null): string => {
    const source = (name || '').trim();
    if (source && !source.includes('@')) return source.split(/\s+/)[0];
    const local = (email || source).split('@')[0];
    return local ? local.charAt(0).toUpperCase() + local.slice(1) : '';
};

interface HomeGreetingProps {
    name?: string | null;
    email?: string | null;
    facility?: string | null;
    /** One-line situation sentence; omit to show just the greeting. */
    situation?: string | null;
    now?: Date;
    /** Right-aligned slot (e.g. the ambient status pill). */
    trailing?: React.ReactNode;
}

/**
 * Home header: "date · facility", then "Good morning, <first name>.", then a
 * one-line situation sentence. The sibling widget grid mounts under it.
 */
export const HomeGreeting: React.FC<HomeGreetingProps> = ({ name, email, facility, situation, now = new Date(), trailing }) => {
    const first = firstNameOf(name, email);
    const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    return (
        <div className="home-greeting">
            <div className="home-greeting-text">
                <div className="home-greeting-context">{[date, facility].filter(Boolean).join(' · ')}</div>
                <h1 className="home-greeting-title">{greetingFor(now)}{first ? `, ${first}` : ''}.</h1>
                {situation && <p className="home-greeting-situation">{situation}</p>}
            </div>
            {trailing && <div className="home-greeting-trailing">{trailing}</div>}
        </div>
    );
};

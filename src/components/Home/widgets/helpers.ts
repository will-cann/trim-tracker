import { contaminantLabel } from '../../../types/plantMap';

export const DAY_MS = 86_400_000;

/** Local calendar day at midnight. */
export function startOfDay(d: Date): Date {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** A YYYY-MM-DD (or ISO) string as a local date; null when unreadable. */
export function parseDay(value?: string | null): Date | null {
    if (!value) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : startOfDay(d);
}

export function daysBetween(a: Date, b: Date): number {
    return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
}

export function shortDate(d: Date): string {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "Today", "Tomorrow", "Overdue", "Mon" or "Jan 14". */
export function whenLabel(due: Date | null, now = new Date()): string {
    if (!due) return '';
    const diff = daysBetween(now, due);
    if (diff < 0) return 'Overdue';
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    if (diff < 7) return due.toLocaleDateString(undefined, { weekday: 'short' });
    return shortDate(due);
}

export function plural(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
}

export function benchLabel(row: number | null | undefined): string {
    return row == null ? '' : `bench ${row + 1}`;
}

export function issueLabel(key: string): string {
    return contaminantLabel(key);
}

/** Room names "Flower 1", "Veg A"… sort naturally; anything else falls back to locale order. */
export function compareRoomNames(a: string, b: string): number {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function isFlowerRoom(roomType?: string | null, roomName?: string | null): boolean {
    const t = (roomType ?? '').toLowerCase();
    if (t) return t.includes('flower') || t === 'bloom';
    return /flower|bloom/i.test(roomName ?? '');
}

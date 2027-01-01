import React from 'react';
import { LayoutGrid, List, GanttChart, CalendarDays, Columns3, Grid3x3 } from 'lucide-react';

export type ViewMode = 'cards' | 'table' | 'schedule' | 'calendar' | 'kanban' | 'map';

interface ViewToggleProps {
    mode: ViewMode;
    onChange: (mode: ViewMode) => void;
    showSchedule?: boolean;
    showCalendar?: boolean;
    showKanban?: boolean;
    /** Room grid / hot-spot map (plant map only). */
    showMap?: boolean;
    /** What the card view is called on this page ("Rooms" on Plants). */
    cardsLabel?: string;
    /** Icons only (tight toolbars); labels stay as tooltips. */
    iconsOnly?: boolean;
}

/**
 * Segmented view switcher: icon + label per segment, the active one tinted
 * accentSoft. One recipe for Plants / Packages / Harvests / Tasks.
 */
export const ViewToggle: React.FC<ViewToggleProps> = ({ mode, onChange, showSchedule, showCalendar, showKanban, showMap, cardsLabel = 'Cards', iconsOnly }) => {
    const segments: Array<{ key: ViewMode; label: string; icon: React.ReactNode; show: boolean }> = [
        { key: 'map', label: 'Map', icon: <Grid3x3 size={13} />, show: !!showMap },
        { key: 'kanban', label: 'Pipeline', icon: <Columns3 size={13} />, show: !!showKanban },
        { key: 'cards', label: cardsLabel, icon: <LayoutGrid size={13} />, show: true },
        { key: 'table', label: 'Table', icon: <List size={13} />, show: true },
        { key: 'schedule', label: 'Schedule', icon: <GanttChart size={13} />, show: !!showSchedule },
        { key: 'calendar', label: 'Calendar', icon: <CalendarDays size={13} />, show: !!showCalendar },
    ];
    return (
        <div className={`view-toggle ${iconsOnly ? 'view-toggle--icons' : ''}`} role="group" aria-label="View">
            {segments.filter(s => s.show).map(s => (
                <button
                    key={s.key}
                    type="button"
                    onClick={() => onChange(s.key)}
                    className={`view-toggle-btn ${mode === s.key ? 'active' : ''}`}
                    title={s.label}
                    aria-pressed={mode === s.key}
                >
                    {s.icon}
                    {!iconsOnly && <span className="view-toggle-label">{s.label}</span>}
                </button>
            ))}
        </div>
    );
};

/** Hook to persist view mode preference per view */
export function useViewMode(viewKey: string, defaultMode: ViewMode = 'cards'): [ViewMode, (mode: ViewMode) => void] {
    const storageKey = `viewMode_${viewKey}`;
    const [mode, setModeState] = React.useState<ViewMode>(() => {
        const saved = sessionStorage.getItem(storageKey);
        return saved === 'cards' || saved === 'table' || saved === 'schedule' || saved === 'calendar' || saved === 'kanban' || saved === 'map' ? saved : defaultMode;
    });

    const setMode = React.useCallback((newMode: ViewMode) => {
        sessionStorage.setItem(storageKey, newMode);
        setModeState(newMode);
    }, [storageKey]);

    return [mode, setMode];
}

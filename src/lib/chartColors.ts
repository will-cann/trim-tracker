import type { CSSProperties } from 'react';

/**
 * Reports chart palette.
 *
 * Reports gets its own categorical palette because charts need 6+ distinguishable
 * series without crowding the animal palette used by TypeChip. Values stay strictly
 * brand-anchored: the 4 animal accents, their darker variants, and rhino for neutral.
 *
 * Never inline hex in chart components — import from here.
 */

// ── Categorical palette (ordered by visual discrimination) ───────────────────

const CHAMELEON = '#3BB570';
const MACAW = '#2C6FB5';
const LION = '#C97A2B';
const CARDINAL = '#C44442';
const CHAMELEON_DEEP = '#1F5A3A';
const MACAW_DEEP = '#1B5EB5';
const LION_DEEP = '#8E4F12';
const RHINO = '#6B685F';

export const CHART_PALETTE: readonly string[] = [
    CHAMELEON,
    MACAW,
    LION,
    CARDINAL,
    CHAMELEON_DEEP,
    MACAW_DEEP,
    LION_DEEP,
    RHINO,
] as const;

/** Semantic accents for single-value fills (metric cards, hero lines). */
export const CHART_ACCENT = {
    flower:   CHAMELEON,
    trim:     MACAW,
    shake:    LION,
    waste:    CARDINAL,
    labor:    CARDINAL,
    neutral:  RHINO,
} as const;

/** Gridlines, axis labels, tooltip surround — keep uniform across every chart. */
export const CHART_CHROME = {
    gridline:  '#F6F5F0', // koala
    axisLabel: '#9A968B', // rhino
    axisTick:  { fontSize: 12, fill: '#9A968B' },
} as const;

/** Tooltip content style — drop-in for recharts <Tooltip contentStyle={...} />. */
export const CHART_TOOLTIP_STYLE: CSSProperties = {
    borderRadius: 10,
    border: 'none',
    boxShadow: 'var(--shadow-overlay)',
    fontSize: 13,
    padding: '8px 12px',
};

/** Pick the nth color from the categorical palette, wrapping if needed. */
export const chartColor = (index: number): string =>
    CHART_PALETTE[index % CHART_PALETTE.length];

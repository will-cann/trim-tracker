import React from 'react';

/** Inline SVG / CSS pictures for widgets. Colors come from the `--hw-*` variables in home.css. */

export const Donut: React.FC<{ pct: number; size?: number; color?: string; track?: string; label?: string }> = ({
    pct, size = 72, color = 'var(--hw-accent)', track = 'var(--hw-accent-soft)', label,
}) => {
    const r = 22;
    const circ = 2 * Math.PI * r;
    const clamped = Math.max(0, Math.min(100, pct));
    return (
        <svg width={size} height={size} viewBox="0 0 56 56" className="hw-donut" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
            <circle cx={28} cy={28} r={r} fill="none" stroke={track} strokeWidth={7} />
            {clamped > 0 && (
                <circle cx={28} cy={28} r={r} fill="none" stroke={color} strokeWidth={7}
                    strokeDasharray={`${(circ * clamped) / 100} ${circ}`} strokeLinecap="round" transform="rotate(-90 28 28)" />
            )}
        </svg>
    );
};

export const Bars: React.FC<{ values: number[]; labels: string[]; highlight?: number; ariaLabel?: string }> = ({ values, labels, highlight, ariaLabel }) => {
    const max = Math.max(...values, 1);
    return (
        <div className="hw-bars" role="img" aria-label={ariaLabel}>
            {values.map((v, i) => (
                <div key={i} className={`hw-bar${i === highlight ? ' is-hl' : ''}`}>
                    <span className="hw-bar-fill" style={{ height: Math.max(3, (v / max) * 46) }} />
                    <span className="hw-bar-label">{labels[i]}</span>
                </div>
            ))}
        </div>
    );
};

export type MiniCell = 'ok' | 'watch' | 'bad' | 'empty';

export const MiniGrid: React.FC<{ rows: number; cols: number; cells: MiniCell[]; ariaLabel?: string }> = ({ rows, cols, cells, ariaLabel }) => (
    <div className="hw-minigrid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }} role="img" aria-label={ariaLabel}>
        {Array.from({ length: rows * cols }, (_, i) => <span key={i} className={`hw-minicell is-${cells[i] ?? 'ok'}`} />)}
    </div>
);

export const Progress: React.FC<{ value: number; height?: number; color?: string }> = ({ value, height = 8, color }) => (
    <span className="hw-progress" style={{ height }}>
        <span className="hw-progress-fill" style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }} />
    </span>
);

export const Dot: React.FC<{ tone: 'bad' | 'warn' | 'info' | 'good' | 'muted'; size?: number }> = ({ tone, size = 9 }) => (
    <span className={`hw-dot is-${tone}`} style={{ width: size, height: size }} aria-hidden="true" />
);

export const BigNumber: React.FC<{ value: React.ReactNode; unit: React.ReactNode }> = ({ value, unit }) => (
    <div className="hw-big">
        <span className="hw-big-value">{value}</span>
        <span className="hw-big-unit">{unit}</span>
    </div>
);

/** Loading placeholder shaped like a typical widget body. */
export const Skeleton: React.FC<{ lines?: number; picture?: 'bars' | 'grid' | 'donut' | 'rows' }> = ({ picture = 'rows', lines = 3 }) => (
    <div className="hw-skeleton" aria-hidden="true">
        {picture === 'donut' && <div className="hw-skel hw-skel-donut" />}
        {picture === 'bars' && <div className="hw-skel hw-skel-bars" />}
        {picture === 'grid' && <div className="hw-skel hw-skel-grid" />}
        {picture === 'rows' && Array.from({ length: lines }, (_, i) => <div key={i} className="hw-skel hw-skel-row" style={{ width: `${88 - i * 14}%` }} />)}
    </div>
);

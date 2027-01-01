import React from 'react';
import { TONES, type Tone } from './tones';

type BadgeVariant = 'upcoming' | 'active' | 'complete' | 'outline' | 'custom';

interface BadgeProps {
    variant?: BadgeVariant;
    /**
     * Semantic tint. When set it wins over `variant`/`bg`/`color` and renders
     * the chip recipe (pill, 11px/700, soft tint + dark text).
     */
    tone?: Tone;
    /** For custom variant: Tailwind bg class (e.g. 'bg-blue-50') */
    bg?: string;
    /** For custom variant: Tailwind text class (e.g. 'text-blue-600') */
    color?: string;
    clickable?: boolean;
    className?: string;
    children: React.ReactNode;
    onClick?: () => void;
    title?: string;
    style?: React.CSSProperties;
}

const variantClasses: Record<Exclude<BadgeVariant, 'custom'>, string> = {
    upcoming: 'status-badge status-upcoming',
    active: 'status-badge status-active',
    complete: 'status-badge status-complete',
    outline: 'status-badge status-badge-outline',
};

export const chipStyle = (tone: Tone): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 8px',
    borderRadius: 999,
    fontSize: '0.6875rem',
    fontWeight: 700,
    lineHeight: 1.4,
    letterSpacing: '0.01em',
    whiteSpace: 'nowrap',
    background: TONES[tone].bg,
    color: TONES[tone].color,
});

export const Badge: React.FC<BadgeProps> = ({
    variant = 'active',
    tone,
    bg,
    color,
    clickable = false,
    className = '',
    children,
    onClick,
    title,
    style,
}) => {
    if (tone) {
        return (
            <span
                className={[clickable ? 'cursor-pointer' : '', className].filter(Boolean).join(' ')}
                style={{ ...chipStyle(tone), ...style }}
                onClick={onClick}
                title={title}
            >
                {children}
            </span>
        );
    }

    if (variant === 'custom') {
        const classes = [
            'text-xs px-1.5 py-0.5 rounded-full',
            bg,
            color,
            className,
        ].filter(Boolean).join(' ');

        return <span className={classes} onClick={onClick} title={title} style={style}>{children}</span>;
    }

    const classes = [
        variantClasses[variant],
        clickable ? 'clickable' : '',
        className,
    ].filter(Boolean).join(' ');

    return <span className={classes} onClick={onClick} title={title} style={style}>{children}</span>;
};

/** `Badge` with a required tone: the chip recipe from the design system. */
export const Chip: React.FC<Omit<BadgeProps, 'variant' | 'bg' | 'color' | 'tone'> & { tone?: Tone }> = ({ tone = 'neutral', ...rest }) => (
    <Badge tone={tone} {...rest} />
);

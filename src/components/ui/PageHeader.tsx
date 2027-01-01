import React from 'react';

export interface PageHeaderProps {
    title: React.ReactNode;
    /** Small uppercase line above the title, usually the sidebar group ("Grow"). */
    eyebrow?: string;
    subtitle?: React.ReactNode;
    /** Right-aligned controls (buttons, view switchers). */
    actions?: React.ReactNode;
    /** Heading level; views use h1, panels inside a page use h2. */
    as?: 'h1' | 'h2';
    /** `compact` drops the bottom hairline and halves the vertical footprint. */
    density?: 'default' | 'compact';
    className?: string;
}

/**
 * The one page header: 22px/800 title, optional eyebrow and 13px subtitle on
 * the left, actions on the right. Every top-level view renders this so the
 * title sits at the same place on every screen.
 */
export const PageHeader: React.FC<PageHeaderProps> = ({
    title,
    eyebrow,
    subtitle,
    actions,
    as: Heading = 'h1',
    density = 'default',
    className = '',
}) => (
    <header className={`page-header ${density === 'compact' ? 'page-header--compact' : ''} ${className}`.trim()}>
        <div className="page-header-text">
            {eyebrow && <div className="page-header-eyebrow">{eyebrow}</div>}
            <Heading className="page-header-title">{title}</Heading>
            {subtitle && <div className="page-header-subtitle">{subtitle}</div>}
        </div>
        {actions && <div className="page-header-actions">{actions}</div>}
    </header>
);

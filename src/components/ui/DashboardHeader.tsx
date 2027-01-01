import React from 'react';
import { PageHeader } from './PageHeader';

interface DashboardHeaderProps {
    title: string;
    subtitle?: string;
    actions?: React.ReactNode;
    /** Optional eyebrow label rendered above the title (e.g. section context). */
    eyebrow?: string;
    /** Visual density; `compact` halves the vertical footprint. */
    density?: 'default' | 'compact';
}

/** Kept for existing callers; renders the shared `PageHeader`. */
export const DashboardHeader: React.FC<DashboardHeaderProps> = (props) => <PageHeader {...props} />;

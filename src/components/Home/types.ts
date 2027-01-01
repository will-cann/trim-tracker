import type React from 'react';
import type { BillingStatus } from '../../../shared/billing/types';
import type { Access, HomeWidgetFlags, HomeWidgetId, HomeWidgetSize } from '../../../shared/workspace';
import type { ConversationSummary, Harvest, HumanTask, TrimSession } from '../../types/definitions';
import type { apiService } from '../../services/apiService';
import type { ViewSelection } from '../../lib/viewSelection';

export type WidgetApi = typeof apiService;

/** What every widget can see without fetching: App state plus who is looking. */
export type WidgetContext = {
    tasks: HumanTask[];
    harvests: Harvest[];
    session: TrimSession | null;
    conversations: ConversationSummary[];
    access: Access;
    flags: HomeWidgetFlags;
    billing: BillingStatus | null;
    /** Direct UI affordances a widget row may use (never required). */
    openConversation?: (id: string) => void;
    completeTask?: (id: string) => Promise<void> | void;
};

/** The one button under a widget. `view` is the destination; the selection pre-picks the thing to act on. */
export type WidgetAction =
    | ({ label: string } & ViewSelection)
    /** The quick "Log plant issue" flow; falls back to the plant map when it isn't offered. */
    | { label: string; view: 'log-plant-issue' };

export type WidgetGroup = 'Grow' | 'Harvest & trim' | 'Operations' | 'Compliance & account';

export type WidgetDefinition<T = unknown> = {
    id: HomeWidgetId;
    title: string;
    /** Where the header chevron goes. */
    to: ViewSelection;
    size: HomeWidgetSize;
    group: WidgetGroup;
    /** Catalogue line under the title. */
    description: string;
    /** Extra gate on top of the shared rules (`availableHomeWidgets`); focus never grants permissions. */
    availability?: (ctx: WidgetContext) => boolean;
    /** Loads the widget's data. Re-run on refresh; never polled. */
    fetch: (api: WidgetApi, ctx: WidgetContext) => Promise<T>;
    /** True when `fetch` reads only the context, so the widget follows App state without a refresh key. */
    live?: boolean;
    /** False when the data holds nothing worth a picture: the shell shows the empty state instead. */
    hasData: (data: T) => boolean;
    /** Shown in the empty state above the button. */
    emptyText: string;
    Render: React.FC<{ data: T; ctx: WidgetContext }>;
    action: (data: T | null, ctx: WidgetContext) => WidgetAction | null;
};

export type WidgetState<T> =
    | { status: 'loading'; data: null }
    | { status: 'ready'; data: T }
    | { status: 'error'; data: T | null; error: string };

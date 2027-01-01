import { useEffect, useRef, useState } from 'react';
import { apiService } from '../../services/apiService';
import type { WidgetContext, WidgetDefinition, WidgetState } from './types';

/**
 * One widget's data. Loads on mount, again whenever `reloadKey` changes
 * (confirmed AI action, tab focus) and, for `live` widgets, whenever the
 * App state they read changes. Earlier data stays on screen while a reload
 * runs so the grid never flashes back to skeletons.
 */
export function useWidgetData<T>(def: WidgetDefinition<T>, ctx: WidgetContext, reloadKey: string): WidgetState<T> {
    const [state, setState] = useState<WidgetState<T>>({ status: 'loading', data: null });
    const ctxRef = useRef(ctx);
    useEffect(() => { ctxRef.current = ctx; }, [ctx]);
    const seq = useRef(0);

    const live = def.live ?? false;
    const liveTasks = live ? ctx.tasks : null;
    const liveHarvests = live ? ctx.harvests : null;
    const liveSession = live ? ctx.session : null;
    const liveConversations = live ? ctx.conversations : null;
    const liveBilling = live ? ctx.billing : null;

    useEffect(() => {
        const mine = ++seq.current;
        let cancelled = false;
        (async () => {
            try {
                const data = await def.fetch(apiService, ctxRef.current);
                if (!cancelled && mine === seq.current) setState({ status: 'ready', data });
            } catch (error) {
                if (cancelled || mine !== seq.current) return;
                const message = error instanceof Error ? error.message : 'Could not load';
                setState(prev => ({ status: 'error', data: prev.data, error: message }));
            }
        })();
        return () => { cancelled = true; };
    }, [def, reloadKey, liveTasks, liveHarvests, liveSession, liveConversations, liveBilling]);

    return state;
}

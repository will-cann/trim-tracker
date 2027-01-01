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
    ctxRef.current = ctx;
    const seq = useRef(0);

    const live = def.live ?? false;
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
    }, [
        def, reloadKey,
        live ? ctx.tasks : null, live ? ctx.harvests : null, live ? ctx.session : null,
        live ? ctx.conversations : null, live ? ctx.billing : null,
    ]);

    return state;
}

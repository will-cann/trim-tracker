import { useEffect, useState } from 'react';

/** Breakpoint matching the plan's mobile layout switch (~768px). */
export const PLANT_MAP_MOBILE_QUERY = '(max-width: 767px)';

export type PlantMapLayoutMode = 'mobile' | 'desktop';

function matchesQuery(query: string): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/**
 * Resolves mobile vs desktop layout for the Plant Map.
 * Supports `?layout=phone|mobile|desktop|laptop` in the URL for quick testing,
 * mirroring the manifest picker's `resolveLayout`.
 */
export function resolvePlantMapLayout(
    narrow: boolean,
    search = typeof window !== 'undefined' ? window.location.search : '',
): PlantMapLayoutMode {
    const fromUrl = new URLSearchParams(search).get('layout')?.toLowerCase();
    if (fromUrl === 'phone' || fromUrl === 'mobile') return 'mobile';
    if (fromUrl === 'desktop' || fromUrl === 'laptop') return 'desktop';
    return narrow ? 'mobile' : 'desktop';
}

export function usePlantMapLayout(): PlantMapLayoutMode {
    const [narrow, setNarrow] = useState(() => matchesQuery(PLANT_MAP_MOBILE_QUERY));

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const mq = window.matchMedia(PLANT_MAP_MOBILE_QUERY);
        const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches);
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);

    return resolvePlantMapLayout(narrow);
}

export function useIsMobilePlantMap(): boolean {
    return usePlantMapLayout() === 'mobile';
}

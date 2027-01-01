import React from 'react';
import { UserRound, KeyRound, Leaf, LayoutGrid, Tag, Users, Wrench, Package, Plug, Cloud, CreditCard, Bug } from 'lucide-react';
import { ff } from '../../utils/featureFlags';

export type SettingsSection = 'profile' | 'licenses' | 'strains' | 'rooms' | 'tags' | 'equipment' | 'products' | 'team' | 'llm-plugin' | 'metrc-sync' | 'billing' | 'bug-reports';

const ALL_SECTIONS: readonly SettingsSection[] = ['profile', 'licenses', 'strains', 'rooms', 'tags', 'equipment', 'products', 'team', 'llm-plugin', 'metrc-sync', 'billing', 'bug-reports'];

export const isSettingsSection = (value: unknown): value is SettingsSection =>
    typeof value === 'string' && (ALL_SECTIONS as readonly string[]).includes(value);

const REQUESTED_SECTION_KEY = 'neurocann.settingsSection';

/**
 * Ask the Settings panel to open on a section the next time it mounts. Used by
 * in-app CTAs (trial banner, top-up card) together with `onViewChange('settings')`.
 */
export function requestSettingsSection(section: SettingsSection): void {
    try { sessionStorage.setItem(REQUESTED_SECTION_KEY, section); } catch { /* ignore */ }
}

/**
 * The section Settings should open on: a `/settings?section=billing` deep link
 * (the `upgradePath` in every 402 body and in billing emails) wins over a
 * pending in-app request. Both are consumed so a reload lands on the default.
 */
export function consumeRequestedSettingsSection(): SettingsSection | null {
    let fromUrl: SettingsSection | null = null;
    try {
        const url = new URL(window.location.href);
        const param = url.searchParams.get('section');
        if (isSettingsSection(param)) fromUrl = param;
        if (url.pathname === '/settings' || param) {
            url.searchParams.delete('section');
            if (url.pathname === '/settings') url.pathname = '/';
            window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        }
    } catch { /* no window */ }
    let fromStorage: SettingsSection | null = null;
    try {
        const stored = sessionStorage.getItem(REQUESTED_SECTION_KEY);
        if (isSettingsSection(stored)) fromStorage = stored;
        sessionStorage.removeItem(REQUESTED_SECTION_KEY);
    } catch { /* ignore */ }
    return fromUrl ?? fromStorage;
}

interface SettingsNavProps {
    active: SettingsSection;
    onChange: (section: SettingsSection) => void;
    counts: {
        licenses: number;
        strains: number;
        rooms: number;
        team: number;
    };
    /** Sections that do not apply here (e.g. Metrc when the functions are unreachable). */
    hidden?: SettingsSection[];
}

const NAV_ITEMS: { id: SettingsSection; label: string; icon: React.ElementType; countKey?: keyof SettingsNavProps['counts']; flag?: boolean }[] = [
    { id: 'profile', label: 'Profile', icon: UserRound },
    { id: 'licenses', label: 'Licenses', icon: KeyRound, countKey: 'licenses' },
    { id: 'strains', label: 'Strains', icon: Leaf, countKey: 'strains' },
    { id: 'rooms', label: 'Rooms', icon: LayoutGrid, countKey: 'rooms' },
    { id: 'tags', label: 'Plant Tags', icon: Tag },
    { id: 'equipment', label: 'Equipment', icon: Wrench, flag: ff.extractionWorkspace },
    { id: 'products', label: 'Product Catalog', icon: Package },
    { id: 'team', label: 'Team', icon: Users, countKey: 'team' },
    { id: 'llm-plugin', label: 'LLM Plugin', icon: Plug },
    { id: 'metrc-sync', label: 'Metrc', icon: Cloud },
    { id: 'billing', label: 'Billing', icon: CreditCard },
    { id: 'bug-reports', label: 'Bug reports', icon: Bug },
];

export const SettingsNav: React.FC<SettingsNavProps> = ({ active, onChange, counts, hidden = [] }) => {
    const items = NAV_ITEMS.filter(n => n.flag !== false && !hidden.includes(n.id));
    return (
        <>
            {/* Desktop sidebar */}
            <nav className="settings-nav">
                <div className="settings-nav-list">
                    {items.map(item => {
                        const Icon = item.icon;
                        const count = item.countKey ? counts[item.countKey] : undefined;
                        return (
                            <button
                                key={item.id}
                                onClick={() => onChange(item.id)}
                                className={`settings-nav-item ${active === item.id ? 'active' : ''}`}
                            >
                                <Icon size={16} />
                                <span className="settings-nav-label">{item.label}</span>
                                {count !== undefined && count > 0 && (
                                    <span className="settings-nav-count">{count}</span>
                                )}
                            </button>
                        );
                    })}
                </div>
            </nav>

            {/* Mobile pill bar */}
            <div className="settings-pills">
                {items.map(item => {
                    const Icon = item.icon;
                    return (
                        <button
                            key={item.id}
                            onClick={() => onChange(item.id)}
                            className={`settings-pill ${active === item.id ? 'active' : ''}`}
                        >
                            <Icon size={14} />
                            <span>{item.label}</span>
                        </button>
                    );
                })}
            </div>
        </>
    );
};

import React from 'react';
import { BarChart3, Sprout, LogOut, Scissors, Settings, ClipboardList, Map, Package, FlaskConical, BookOpen, ShoppingCart, Warehouse, ScanBarcode, Scale, Stethoscope } from 'lucide-react';
import { ff } from '../utils/featureFlags';
import { useAuth } from '../contexts/authContext';
import { UserAvatar } from './ui/UserAvatar';
import { requestSettingsSection } from './settings/SettingsNav';
import { navItemsForRole, normalizeRole, ROLE_LEVELS, type Department, type NavKey, type NavRule } from '../lib/navForRole';
import logo from '../assets/logo.png';

type ViewType = 'ai' | 'dashboard' | 'reports' | 'harvests' | 'harvest-day' | 'settings' | 'tasks' | 'plant-map' | 'packages' | 'extractions' | 'sops' | 'ordering' | 'supplies' | 'team' | 'tag-list';

interface NavItem extends NavRule {
    icon: (color: string) => React.ReactNode;
    label: string;
}

interface SidebarProps {
    currentView: ViewType;
    onViewChange: (view: ViewType) => void;
    onNewConversation: () => void;
    /** Opens the quick "Log plant issue" flow (room → plant/table → issue → save). */
    onLogPlantIssue?: () => void;
    taskCount?: number;
}

/**
 * The manifest picker (/manifest) is a separate page with the same login. Only
 * deploys set up for it (VITE_MANIFEST_DEPLOY_NAME, e.g. proper.neurocann.app)
 * link to it; elsewhere its functions refuse every company.
 */
const SHOW_MANIFEST_PICKER = Boolean(import.meta.env.VITE_MANIFEST_DEPLOY_NAME);

const LOG_ISSUE_COLOR = '#D97706';

/** Catalogue in display order; `src/lib/navForRole.ts` decides who sees what. */
const navItems: NavItem[] = [
    { key: 'log-plant-issue', icon: (color) => <Stethoscope size={18} color={color} />, label: 'Log issue', dept: ['cultivation'] },
    { key: 'plant-map', icon: (color) => <Map size={18} color={color} />, label: 'Plants', dept: ['cultivation'] },
    { key: 'harvests', icon: (color) => <Sprout size={18} color={color} />, label: 'Harvest', dept: ['cultivation'] },
    { key: 'harvest-day', icon: (color) => <Scale size={18} color={color} />, label: 'Harvest day', dept: ['cultivation'], cultivationOnly: true },
    { key: 'dashboard', icon: (color) => <Scissors size={18} color={color} />, label: 'Trim', dept: ['trim'] },
    { key: 'packages', icon: (color) => <Package size={18} color={color} />, label: 'Packages', dept: ['post_harvest', 'extraction', 'lab'] },
    { key: 'extractions', icon: (color) => <FlaskConical size={18} color={color} />, label: 'Extraction', flag: ff.extractionWorkspace, dept: ['extraction'] },
    { key: 'sops', icon: (color) => <BookOpen size={18} color={color} />, label: 'SOPs' },
    { key: 'ordering', icon: (color) => <ShoppingCart size={18} color={color} />, label: 'Ordering', dept: ['procurement'], minRole: ROLE_LEVELS.department_manager },
    { key: 'supplies', icon: (color) => <Warehouse size={18} color={color} />, label: 'Supplies' },
    { key: 'tasks', icon: (color) => <ClipboardList size={18} color={color} />, label: 'Tasks' },
    { key: 'reports', icon: (color) => <BarChart3 size={18} color={color} />, label: 'Reports', minRole: ROLE_LEVELS.department_manager },
];

const isView = (key: NavKey): key is ViewType => key !== 'log-plant-issue';

export const Sidebar: React.FC<SidebarProps> = ({
    currentView,
    onViewChange,
    onNewConversation,
    onLogPlantIssue,
    taskCount = 0,
}) => {
    const { user, logout } = useAuth();
    const role = normalizeRole(user?.role);
    const departments = (user?.departments ?? []) as Department[];
    const visible = navItemsForRole(navItems, role, departments)
        .filter(item => item.key !== 'log-plant-issue' || onLogPlantIssue);

    return (
        <div className="sidebar-rail">
            {/* Logo — navigate to AI / new conversation */}
            <button
                onClick={() => {
                    onNewConversation();
                    onViewChange('ai');
                }}
                className={`sidebar-rail-logo ${currentView === 'ai' ? 'active' : ''}`}
                title="New conversation"
            >
                <img src={logo} alt="Logo" className="w-5 h-5 object-contain brightness-0 invert" />
            </button>

            {/* Module icons */}
            <div className="sidebar-rail-nav">
                {visible.map(({ key, icon, label }) => {
                    if (!isView(key)) {
                        return (
                            <button
                                key={key}
                                type="button"
                                className="sidebar-rail-btn sidebar-rail-btn-accent"
                                onClick={onLogPlantIssue}
                                title="Log plant issue"
                                aria-label="Log plant issue"
                            >
                                {icon(LOG_ISSUE_COLOR)}
                                <span className="sidebar-label">{label}</span>
                            </button>
                        );
                    }
                    const isActive = currentView === key;
                    return (
                        <button
                            key={key}
                            className={`sidebar-rail-btn ${isActive ? 'active' : ''}`}
                            onClick={() => onViewChange(key)}
                            title={label}
                        >
                            <span className="relative">
                                {icon(isActive ? '#3BB570' : '#959595')}
                                {key === 'tasks' && taskCount > 0 && (
                                    <span className="absolute -top-1.5 -right-1.5 bg-emerald-500 text-white text-[9px] font-bold min-w-[16px] h-4 flex items-center justify-center rounded-full px-1">
                                        {taskCount > 99 ? '99+' : taskCount}
                                    </span>
                                )}
                            </span>
                            <span className="sidebar-label">{label}</span>
                        </button>
                    );
                })}
                {SHOW_MANIFEST_PICKER && (
                    <a className="sidebar-rail-btn" href="/manifest" title="Manifest picker">
                        <ScanBarcode size={18} color="#959595" />
                        <span className="sidebar-label">Manifest</span>
                    </a>
                )}
            </div>

            {/* Bottom: settings, user, logout */}
            <div className="sidebar-rail-bottom">
                <button
                    className={`sidebar-rail-btn ${currentView === 'settings' ? 'active' : ''}`}
                    onClick={() => onViewChange('settings')}
                    title="Settings"
                >
                    <Settings size={16} color={currentView === 'settings' ? '#3BB570' : '#959595'} />
                    <span className="sidebar-label">Settings</span>
                </button>
                {user && (
                    <button
                        type="button"
                        className="sidebar-rail-avatar"
                        title={[user.name || user.email || 'User', user.title, user.companyName].filter(Boolean).join(' · ')}
                        aria-label="Your profile"
                        onClick={() => {
                            requestSettingsSection('profile');
                            onViewChange('settings');
                        }}
                    >
                        <UserAvatar name={user.name} email={user.email} picture={user.picture} size={32} />
                    </button>
                )}
                <button
                    className="sidebar-rail-btn"
                    onClick={logout}
                    title="Logout"
                >
                    <LogOut size={18} color="#DF5B59" />
                </button>
            </div>
        </div>
    );
};

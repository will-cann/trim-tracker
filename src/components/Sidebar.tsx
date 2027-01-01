import React from 'react';
import { Bug, ChevronsUpDown, LogOut, PanelLeftClose, PanelLeftOpen, Settings, ScanBarcode, Stethoscope } from 'lucide-react';
import { MODULES, railViews, savedWorkspace, type PersonalWorkspace } from '../lib/workspace';
import { groupModules, type HomeView, type ModuleView } from '../../shared/workspace';
import { navProfileFor } from '../../shared/rbac/navForRole';
import { useAuth } from '../contexts/authContext';
import { UserAvatar } from './ui/UserAvatar';
import { requestSettingsSection } from './settings/SettingsNav';
import { canQuickLogPlantIssue, normalizeRole, type Department } from '../lib/navForRole';
import { useSidebarMode, type SidebarMode } from '../lib/shell';
import logo from '../assets/logo.png';

type ViewType = HomeView | 'settings' | 'team' | 'tag-list';

interface SidebarProps {
    workspace?: PersonalWorkspace | null;
    currentView: ViewType;
    onViewChange: (view: ViewType) => void;
    onNewConversation: () => void;
    /** Opens the quick "Log plant issue" flow (room → plant/table → issue → save). */
    onLogPlantIssue?: () => void;
    /** Opens the one-step "Report a bug" form (sidebar footer, every role). */
    onReportBug?: () => void;
    taskCount?: number;
    /** Second line under the workspace name, e.g. the active licence number. */
    licenseLabel?: string;
    /** Fixes the width mode (tests); by default `useSidebarMode` decides. */
    mode?: SidebarMode;
}

/**
 * The manifest picker (/manifest) is a separate page with the same login. Only
 * deploys set up for it (VITE_MANIFEST_DEPLOY_NAME, e.g. proper.neurocann.app)
 * link to it; elsewhere its functions refuse every company.
 */
const SHOW_MANIFEST_PICKER = Boolean(import.meta.env.VITE_MANIFEST_DEPLOY_NAME);

const ROLE_LABELS: Record<string, string> = {
    admin: 'Admin',
    director: 'Director',
    department_manager: 'Department manager',
    technician: 'Technician',
};

/**
 * App shell navigation: a 228px labeled column grouped Grow / Product /
 * Operate / Insight that folds to a 64px icon rail (see `src/lib/shell.ts`).
 * Which entries show is still decided by `shared/workspace.ts` + `navForRole`;
 * the short grow-floor list renders flat in its own order.
 */
export const Sidebar: React.FC<SidebarProps> = ({
    workspace: suggestedWorkspace,
    currentView,
    onViewChange,
    onNewConversation,
    onLogPlantIssue,
    onReportBug,
    taskCount = 0,
    licenseLabel,
    mode: modeOverride,
}) => {
    const { user, logout, profile } = useAuth();
    const shell = useSidebarMode();
    const mode = modeOverride ?? shell.mode;
    const rail = mode === 'rail';
    const workspace = suggestedWorkspace ?? savedWorkspace(profile);
    const role = normalizeRole(user?.role);
    const departments = (user?.departments ?? []) as Department[];
    const views = railViews(user ?? {}, workspace?.pins);
    const flat = navProfileFor(role, departments) === 'cultivation';
    const sections = flat ? [{ group: null, views }] : groupModules(views);

    const openHome = () => {
        onNewConversation();
        onViewChange('ai');
    };

    const quickLog = onLogPlantIssue && canQuickLogPlantIssue(role, departments) && (
        <button type="button" className="nc-nav-item nc-nav-item--accent"
            onClick={onLogPlantIssue} title="Log plant issue" aria-label="Log plant issue">
            <span className="nc-nav-icon"><Stethoscope size={16} /></span>
            <span className="sidebar-label">Log issue</span>
        </button>
    );

    const navItem = (view: ModuleView) => {
        const { icon: Icon, label } = MODULES[view];
        const isActive = currentView === view;
        const count = view === 'tasks' && taskCount > 0 ? (taskCount > 99 ? '99+' : String(taskCount)) : null;
        return (
            <button
                key={view}
                type="button"
                className={`nc-nav-item ${isActive ? 'active' : ''}`}
                onClick={() => onViewChange(view)}
                aria-current={isActive ? 'page' : undefined}
                data-pinned={workspace?.pins.includes(view) || undefined}
                title={label}
            >
                <span className="nc-nav-icon">
                    <Icon size={16} />
                    {count && <span className="nc-nav-dot" aria-hidden="true" />}
                </span>
                <span className="sidebar-label">{label}</span>
                {count && <span className="nc-nav-count">{count}</span>}
            </button>
        );
    };

    const userLabel = [user?.name || user?.email || 'User', user?.title, user?.companyName].filter(Boolean).join(' · ');
    const roleLabel = user?.title || (user?.role ? ROLE_LABELS[role] ?? user.role : '');

    return (
        <nav className={`nc-sidebar ${rail ? 'nc-sidebar--rail' : ''}`} aria-label="Main">
            <div className="nc-sidebar-head">
                <button
                    type="button"
                    className={`nc-logo ${currentView === 'ai' ? 'active' : ''}`}
                    onClick={openHome}
                    title="New conversation"
                    aria-label="New conversation"
                >
                    <img src={logo} alt="" className="w-4 h-4 object-contain brightness-0 invert" />
                </button>
                <button
                    type="button"
                    className="nc-workspace"
                    onClick={() => { requestSettingsSection('profile'); onViewChange('settings'); }}
                    title="Workspace · Settings → Profile"
                >
                    <span className="nc-workspace-name">{user?.companyName || 'NeuroCann'}</span>
                    {licenseLabel && <span className="nc-workspace-sub">{licenseLabel}</span>}
                    <ChevronsUpDown size={13} className="nc-workspace-chevron" aria-hidden="true" />
                </button>
            </div>

            <div className="nc-sidebar-scroll sidebar-rail-nav">
                {quickLog && <div className="nc-nav-group">{quickLog}</div>}
                {sections.map(({ group, views: groupViews }) => (
                    <div key={group ?? 'flat'} className="nc-nav-group">
                        {group && <div className="nc-nav-group-label">{group}</div>}
                        {groupViews.map(navItem)}
                    </div>
                ))}
                {SHOW_MANIFEST_PICKER && (
                    <div className="nc-nav-group">
                        <a className="nc-nav-item" href="/manifest" title="Manifest picker">
                            <span className="nc-nav-icon"><ScanBarcode size={16} /></span>
                            <span className="sidebar-label">Manifest</span>
                        </a>
                    </div>
                )}
            </div>

            <div className="nc-sidebar-foot">
                {onReportBug && (
                    <button type="button" className="nc-nav-item" onClick={onReportBug} title="Report a bug" aria-label="Report a bug">
                        <span className="nc-nav-icon"><Bug size={16} /></span>
                        <span className="sidebar-label">Report a bug</span>
                    </button>
                )}
                <button
                    type="button"
                    className={`nc-nav-item ${currentView === 'settings' ? 'active' : ''}`}
                    onClick={() => onViewChange('settings')}
                    title="Settings"
                    aria-current={currentView === 'settings' ? 'page' : undefined}
                >
                    <span className="nc-nav-icon"><Settings size={16} /></span>
                    <span className="sidebar-label">Settings</span>
                </button>
                {!shell.forced && !modeOverride && (
                    <button
                        type="button"
                        className="nc-nav-item nc-collapse"
                        onClick={shell.toggle}
                        title={rail ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
                        aria-pressed={shell.collapsed}
                    >
                        <span className="nc-nav-icon">{rail ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</span>
                        <span className="sidebar-label">Collapse</span>
                    </button>
                )}
                {user && (
                    <div className="nc-user">
                        <button
                            type="button"
                            className="nc-user-main"
                            title={userLabel}
                            aria-label="Your profile"
                            onClick={() => {
                                requestSettingsSection('profile');
                                onViewChange('settings');
                            }}
                        >
                            <UserAvatar name={user.name} email={user.email} picture={user.picture} size={26} />
                            <span className="nc-user-text">
                                <span className="nc-user-name">{user.name || user.email}</span>
                                {roleLabel && <span className="nc-user-role">{roleLabel}</span>}
                            </span>
                        </button>
                        <button type="button" className="nc-signout" onClick={logout} title="Sign out" aria-label="Sign out">
                            <LogOut size={14} />
                        </button>
                    </div>
                )}
            </div>
        </nav>
    );
};

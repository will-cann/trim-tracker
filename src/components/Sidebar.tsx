import React from 'react';
import { Bug, LogOut, Settings, ScanBarcode, Stethoscope } from 'lucide-react';
import { MODULES, railViews, savedWorkspace, type PersonalWorkspace } from '../lib/workspace';
import type { HomeView } from '../../shared/workspace';
import { useAuth } from '../contexts/authContext';
import { UserAvatar } from './ui/UserAvatar';
import { requestSettingsSection } from './settings/SettingsNav';
import { canQuickLogPlantIssue, normalizeRole, type Department } from '../lib/navForRole';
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
}

/**
 * The manifest picker (/manifest) is a separate page with the same login. Only
 * deploys set up for it (VITE_MANIFEST_DEPLOY_NAME, e.g. proper.neurocann.app)
 * link to it; elsewhere its functions refuse every company.
 */
const SHOW_MANIFEST_PICKER = Boolean(import.meta.env.VITE_MANIFEST_DEPLOY_NAME);

const LOG_ISSUE_COLOR = '#C97A2B';

export const Sidebar: React.FC<SidebarProps> = ({
    workspace: suggestedWorkspace,
    currentView,
    onViewChange,
    onNewConversation,
    onLogPlantIssue,
    onReportBug,
    taskCount = 0,
}) => {
    const { user, logout, profile } = useAuth();
    const workspace = suggestedWorkspace ?? savedWorkspace(profile);
    const views = railViews(user ?? {}, workspace?.pins);
    const quickLog = onLogPlantIssue && canQuickLogPlantIssue(normalizeRole(user?.role), (user?.departments ?? []) as Department[]) && (
        <button type="button" className="sidebar-rail-btn sidebar-rail-btn-accent"
            onClick={onLogPlantIssue} title="Log plant issue" aria-label="Log plant issue">
            <Stethoscope size={18} color={LOG_ISSUE_COLOR} />
            <span className="sidebar-label">Log issue</span>
        </button>
    );
    const logFirst = !workspace || views.includes('harvest-day') || workspace.focus === 'cultivation';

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
                {logFirst && quickLog}
                {views.map((view, index) => {
                    const { icon: Icon, label } = MODULES[view];
                    const isActive = currentView === view;
                    return (
                        <button
                            key={view}
                            className={`sidebar-rail-btn ${isActive ? 'active' : ''} ${index === workspace?.pins.length ? 'after-pins' : ''}`}
                            onClick={() => onViewChange(view)}
                            aria-current={isActive ? 'page' : undefined}
                            title={label}
                        >
                            <span className="relative">
                                <Icon size={18} color={isActive ? '#3BB570' : '#9A968B'} />
                                {view === 'tasks' && taskCount > 0 && (
                                    <span className="absolute -top-1.5 -right-1.5 bg-emerald-500 text-white text-[11px] font-bold min-w-[16px] h-4 flex items-center justify-center rounded-full px-1">
                                        {taskCount > 99 ? '99+' : taskCount}
                                    </span>
                                )}
                            </span>
                            <span className="sidebar-label">{label}</span>
                        </button>
                    );
                })}
                {!logFirst && quickLog}
                {SHOW_MANIFEST_PICKER && (
                    <a className="sidebar-rail-btn" href="/manifest" title="Manifest picker">
                        <ScanBarcode size={18} color="#9A968B" />
                        <span className="sidebar-label">Manifest</span>
                    </a>
                )}
            </div>

            {/* Bottom: report a bug, settings, user, logout */}
            <div className="sidebar-rail-bottom">
                {onReportBug && (
                    <button
                        type="button"
                        className="sidebar-rail-btn"
                        onClick={onReportBug}
                        title="Report a bug"
                        aria-label="Report a bug"
                    >
                        <Bug size={16} color="#9A968B" />
                        <span className="sidebar-label">Report</span>
                    </button>
                )}
                <button
                    className={`sidebar-rail-btn ${currentView === 'settings' ? 'active' : ''}`}
                    onClick={() => onViewChange('settings')}
                    title="Settings"
                >
                    <Settings size={16} color={currentView === 'settings' ? '#3BB570' : '#9A968B'} />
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
                    <LogOut size={18} color="#C44442" />
                </button>
            </div>
        </div>
    );
};

import { useEffect, useState, useCallback, useRef } from 'react';
import type { TrimSession, CreateTrimSessionDTO, TrimmerProfile, Harvest, License } from './types/definitions';
import { apiService } from './services/apiService';
import { AIHome } from './components/AIHome';
import { AIAssistant } from './components/AIAssistant';
import { ChatPanel } from './components/ChatPanel';
import { AmbientProvider, useAmbient } from './contexts/AmbientContext';
import { AmbientHeaderIndicator } from './components/AmbientHeaderIndicator';
import { AMBIENT_ENABLED } from './lib/featureFlags';
import { Dashboard } from './components/Dashboard';
import { ReportsDashboard } from './components/Reports/ReportsDashboard';
import { HarvestDashboard } from './components/Harvest/HarvestDashboard';
import { TasksPanel } from './components/TasksPanel';
import { Sidebar } from './components/Sidebar';
import { RightPanel } from './components/RightPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { Auth0Wrapper, useAuth, AUTH_RETURN_EVENT } from './contexts/authContext';
import { BillingProvider } from './contexts/BillingContext';
import { TrialBanner } from './components/TrialBanner';
import { OnboardingWizard } from './components/OnboardingWizard';
import { savedWorkspace, MODULES, visibleModule, workspaceFor } from './lib/workspace';
import { inferWorkspace } from './lib/inferWorkspace';
import type { HomeView, ModuleView, Access, Workspace } from '../shared/workspace';
import { isSettingsSection, requestSettingsSection, type SettingsSection } from './components/settings/SettingsNav';
import { LandingPage } from './components/LandingPage';
import { PublicSite } from './components/public/PublicSite';
import { usePathname, matchPublicRoute } from './lib/publicRouter';
import { useConversationHistory } from './hooks/useConversationHistory';
import { useHumanTasks } from './hooks/useHumanTasks';
import { PlantMapDashboard } from './components/PlantMap/PlantMapDashboard';
import { PackageDashboard } from './components/Packages/PackageDashboard';
import { HarvestDayCockpit } from './components/HarvestDay/HarvestDayCockpit';
import { TagListView } from './components/TagList/TagListView';
import { ExtractionDashboard } from './components/Extraction/ExtractionDashboard';
import { SOPsDashboard } from './components/SOPs/SOPsDashboard';
import { OrderingDashboard } from './components/Ordering/OrderingDashboard';
import { SupplyDashboard } from './components/Supplies/SupplyDashboard';
import { usePlantMapSummary } from './hooks/usePlantMapSummary';
import { LogPlantIssueFlow } from './components/PlantMap/LogPlantIssueFlow';
import { PrerollRunSheet } from './components/Production/PrerollRunSheet';
import { ReportBugModal } from './components/ReportBugModal';
import { canQuickLogPlantIssue, canRunPrerolls, normalizeRole, type Department } from './lib/navForRole';
import { installClientErrorCapture } from './lib/clientErrorLog';
import { setAppStateForReports, setCurrentViewForReports } from './lib/bugReport';
import { captureScreenshot } from './lib/screenshot';
import { useSidebarMode, useWideContent } from './lib/shell';
import type { PreparedAvatar } from './lib/imagePrep';
import logo from './assets/logo.png';

// Start the recent-error ring buffer before anything renders, so a bug report
// filed later carries whatever went wrong on the way in.
if (typeof window !== 'undefined') installClientErrorCapture();

type ViewType = HomeView | 'settings' | 'team' | 'tag-list';

const VIEW_SCREEN_CONTEXT: Record<ViewType, string> = {
  'ai': 'neurocann home — general conversation, no specific module focused',
  'dashboard': 'Trim Session Dashboard — managing active trim sessions, batches, and trimmer assignments',
  'reports': 'Reports & Analytics — viewing trimmer productivity and session reports',
  'harvests': 'Harvest Tracker — managing harvest records, wet weights, drying locations, and allocations',
  'settings': 'Settings — managing licenses, strains, and app configuration',
  'tasks': 'Tasks Panel — viewing and managing human tasks and operational to-dos',
  'plant-map': 'Plant Map — viewing rooms, plants by growth phase (veg, flower, dry, cure), and plant locations, including the room grid map with bud-rot hot spots and the move planner. Operations here involve moving plants between rooms or cells, logging per-plant issues (plants action=log_issue), updating plant health, and managing room assignments',
  'harvest-day': 'Harvest Day Cockpit — active harvest session with plant weighing, allocation, fresh frozen packaging, and batch submission',
  'packages': 'Package Inventory — managing packaged product (flower, trim, shake) with weights, lab testing status, and compliance tracking',
  'extractions': 'Extraction Log — viewing processing history: ice water washes, rosin presses, cart fills with yield tracking',
  'sops': 'SOPs — creating and managing Standard Operating Procedures for cultivation, extraction, processing, and compliance workflows',
  'ordering': 'Ordering — managing vendors, product catalogs, stores, and purchase orders with per-store quantity matrix',
  'supplies': 'Supply Inventory — managing consumable supply levels, par tracking, and receiving for extraction, cultivation, and facility supplies',
  'team': 'Team Management — managing employees, roles, and invitations',
  'tag-list': 'Tag Browser — browsing and searching all plant and batch tags',
};

function resumeView(key: string, access: Access): ViewType | null {
  try {
    // A new sign-in can reuse the tab (and its storage) after an Auth0 round trip.
    const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type !== 'reload') return null;
    const view = sessionStorage.getItem(key);
    if (view === 'settings' || view === 'ai' || view === 'tag-list') return view;
    if (view === 'harvest-day' && visibleModule('harvests', access)) return view;
    if (view && Object.hasOwn(MODULES, view) && visibleModule(view as ModuleView, access)) return view as ModuleView;
  } catch { /* Storage disabled: use the account default. */ }
  return null;
}

function AppContent() {
  const { user, loading } = useAuth();
  const publicRoute = matchPublicRoute(usePathname());
  if (publicRoute) return <PublicSite route={publicRoute} />;
  if (loading) return <LoadingScreen />;
  if (!user) return <LandingPage />;
  // Mount facility hooks only with a token, and reset in-memory navigation
  // and facility data if a different member signs in on this device.
  return <WorkspaceApp key={user.id} />;
}

function LoadingScreen() {
  return (
    <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center gap-5">
      <img src={logo} alt="" className="w-8 h-8 object-contain opacity-40 animate-pulse" />
      <p className="text-xs text-gray-300 tracking-wide">Loading</p>
    </div>
  );
}

function WorkspaceApp() {
  const { user, profile, profileLoading, applyProfile } = useAuth();
  const [session, setSession] = useState<TrimSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const [personalizing, setPersonalizing] = useState(false);
  const editorActive = useRef(false);
  useEffect(() => {
    editorActive.current = personalizing;
    return () => { editorActive.current = false; };
  }, [personalizing]);
  const [suggestion, setSuggestion] = useState<Workspace>();
  const savedSuggestion = useRef(false);
  const [selectedView, setSelectedView] = useState<ViewType | null>(() =>
    window.location.pathname === '/settings' ? 'settings' : null);
  const needsSuggestion = profile && (profile.workPreferences === null || profile.workPreferences === 'skipped');
  const inferred = needsSuggestion && suggestion ? workspaceFor(profile, suggestion.focus, suggestion.home) : null;
  // Migration 077 marks existing members as skipped. Give them a useful Home
  // shortcut without changing their sidebar or writing a preference.
  const workspace = savedWorkspace(profile) ?? (profile?.workPreferences === null ? inferred : null);
  const launchpad = workspace ?? inferred ?? workspaceFor(profile ?? user ?? {}, 'crew', 'tasks');
  const viewKey = `currentView:${profile?.company.id}:${profile?.userId ?? user?.id}`;
  // A saved home is a shortcut, not a redirect. Explicit links and tab reloads still win.
  const resumed = selectedView ?? (profile && resumeView(viewKey, profile));
  const currentView = resumed ?? 'ai';
  useEffect(() => {
    if (!profile) return;
    try { sessionStorage.setItem(viewKey, currentView); } catch { /* Memory-only navigation. */ }
  }, [profile, viewKey, currentView]);
  useEffect(() => {
    setCurrentViewForReports(currentView);
    return () => setCurrentViewForReports(null);
  }, [currentView]);
  // "Report a bug": snapshot the page first (src/lib/screenshot.ts), then open the form over it.
  const [reportBugOpen, setReportBugOpen] = useState(false);
  const [reportBugShot, setReportBugShot] = useState<PreparedAvatar | null>(null);
  const capturingRef = useRef(false);
  const openReportBug = useCallback(() => {
    if (capturingRef.current) return;
    capturingRef.current = true;
    void captureScreenshot().then(shot => {
      setReportBugShot(prev => { if (prev) URL.revokeObjectURL(prev.previewUrl); return shot; });
      setReportBugOpen(true);
    }).finally(() => { capturingRef.current = false; });
  }, []);
  const closeReportBug = useCallback(() => setReportBugOpen(false), []);
  const handleViewChange = useCallback((view: string) => setSelectedView(view as ViewType), []);
  // Remounts SettingsPanel so a requested section applies even when Settings is already open.
  const [settingsNonce, setSettingsNonce] = useState(0);
  const openSettingsSection = useCallback((section: SettingsSection) => {
    requestSettingsSection(section);
    setSettingsNonce(n => n + 1);
    handleViewChange('settings');
  }, [handleViewChange]);
  const openBilling = useCallback(() => openSettingsSection('billing'), [openSettingsSection]);
  // Auth0 callback restored a `/settings?section=…` deep link (authContext) after this view state was initialised.
  useEffect(() => {
    const onAuthReturn = (e: Event) => {
      const path = (e as CustomEvent<{ path?: string }>).detail?.path;
      if (!path) return;
      const url = new URL(path, window.location.origin);
      if (url.pathname !== '/settings') return;
      const section = url.searchParams.get('section');
      openSettingsSection(isSettingsSection(section) ? section : 'profile');
    };
    window.addEventListener(AUTH_RETURN_EVENT, onAuthReturn);
    return () => window.removeEventListener(AUTH_RETURN_EVENT, onAuthReturn);
  }, [openSettingsSection]);
  const [trimmerProfiles, setTrimmerProfiles] = useState<TrimmerProfile[]>([]);
  const [harvests, setHarvests] = useState<Harvest[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [completedSessions, setCompletedSessions] = useState<TrimSession[]>([]);
  const [isRightPanelOpen, setIsRightPanelOpen] = useState(false);

  const [selectedSessionId] = useState<string | null>(null);
  const [myLicenses, setMyLicenses] = useState<License[]>([]);
  const [voiceInjectedText, setVoiceInjectedText] = useState<string | null>(null);
  const [activeLicenseId, setActiveLicenseId] = useState<string | null>(null);

  const {
    conversations,
    saveConversation,
    loadConversation,
    deleteConversation,
  } = useConversationHistory();

  const {
    tasks: humanTasks,
    filters: taskFilters,
    setFilters: setTaskFilters,
    addHumanTask,
    addHumanTasks,
    updateTaskStatus,
    updateTask: updateHumanTask,
    deleteTask: deleteHumanTask,
    pendingCount: taskPendingCount,
    isLoaded: tasksLoaded,
    loadError: taskLoadError,
    retry: retryLoadTasks,
  } = useHumanTasks();

  const { summary: plantMapSummary, refetch: refetchPlantMap } = usePlantMapSummary();

  // Quick "Log plant issue" flow (sidebar / AI home) — offered to anyone who can see the plant map.
  const [logIssueOpen, setLogIssueOpen] = useState(false);
  const canLogIssue = canQuickLogPlantIssue(normalizeRole(user?.role), (user?.departments ?? []) as Department[]);
  const openLogIssue = useCallback(() => setLogIssueOpen(true), []);
  const handleIssueLogged = useCallback(() => {
    void refetchPlantMap();
    setRefreshKey(k => k + 1);
  }, [refetchPlantMap]);

  // "Pre-roll run" sheet (Packages header / AI home) — no extraction workspace flag needed.
  const [prerollOpen, setPrerollOpen] = useState(false);
  const canPreroll = canRunPrerolls(normalizeRole(user?.role), (user?.departments ?? []) as Department[]);
  const openPreroll = useCallback(() => setPrerollOpen(true), []);
  const handlePrerollChanged = useCallback(() => setRefreshKey(k => k + 1), []);

  // What the app has selected right now, for bug reports (there is no store to dump). Ids only, no names.
  useEffect(() => {
    setAppStateForReports({
      activeLicenseId,
      activeConversationId,
      selectedSessionId,
      sessionId: session?.id ?? null,
      sessionEntries: session?.entries.length ?? 0,
      activeEntryIds: session?.entries.filter(e => e.status === 'active').map(e => e.id) ?? [],
      harvestCount: harvests.length,
      openTaskCount: taskPendingCount,
      workspace: workspace ? { focus: workspace.focus, home: workspace.home } : null,
      personalizing,
      logIssueOpen,
      settingsOpen: currentView === 'settings',
    });
    return () => setAppStateForReports(null);
  }, [activeLicenseId, activeConversationId, selectedSessionId, session, harvests.length, taskPendingCount, workspace, personalizing, logIssueOpen, currentView]);

  const handleCreateHumanTasks = useCallback(async (tasks: Array<{ title: string; description?: string; priority: string; category: string; dueDate?: string; assignee?: string; location?: string; onCompleteAction?: { type: string; data: Record<string, any> } }>) => {
    await addHumanTasks(tasks.map(t => ({
      title: t.title,
      description: t.description,
      priority: (t.priority || 'medium') as any,
      category: (t.category || 'other') as any,
      dueDate: t.dueDate,
      assignee: t.assignee,
      location: t.location,
      onCompleteAction: t.onCompleteAction as any,
    })));
  }, [addHumanTasks]);

  const loadSession = useCallback(async () => {
    const data = await apiService.getSession();
    setSession(data);
  }, []);

  const loadTrimmerProfiles = useCallback(async () => {
    const profiles = await apiService.getTrimmerProfiles();
    setTrimmerProfiles(profiles);
  }, []);

  const loadHarvests = useCallback(async () => {
    const data = await apiService.getHarvests();
    setHarvests(data);
  }, []);

  const loadCompletedSessions = useCallback(async () => {
    const data = await apiService.getCompletedSessions();
    setCompletedSessions(data);
  }, []);

  const loadLicenses = useCallback(async () => {
    const data = await apiService.getMyLicenses();
    setMyLicenses(data);
    // Auto-select first license if none selected
    setActiveLicenseId(prev => (prev ? prev : data.length > 0 ? data[0].id : null));
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadSession(), loadTrimmerProfiles(), loadHarvests(), loadCompletedSessions(), loadLicenses(), refetchPlantMap()]);
    setRefreshKey(k => k + 1);
  }, [loadSession, loadTrimmerProfiles, loadHarvests, loadCompletedSessions, loadLicenses, refetchPlantMap]);

  useEffect(() => {
    Promise.allSettled([loadSession(), loadTrimmerProfiles(), loadHarvests(), loadCompletedSessions(), loadLicenses()])
      .finally(() => setLoading(false));
  }, [loadSession, loadTrimmerProfiles, loadHarvests, loadCompletedSessions, loadLicenses]);

  const rememberSuggestion = useCallback((workPreferences: Workspace) => {
    if (profile?.workPreferences !== null || savedSuggestion.current) return;
    savedSuggestion.current = true;
    // Keep the recommendation usable offline. A late response must never replace
    // an explicit edit or apply an old member's profile after an account switch.
    applyProfile({ ...profile, workPreferences });
    void apiService.updateProfile({ workPreferences }).catch(() => { /* Session-only preference. */ });
  }, [applyProfile, profile]);

  useEffect(() => {
    // Take one snapshot of the existing reads, before task filters or new activity
    // can change the recommendation underneath the person using the app.
    if (!needsSuggestion || suggestion || profileLoading || loading || !tasksLoaded) return;
    const { focus, home, confident } = inferWorkspace(profile, {
      assignedTaskCount: humanTasks.filter(t => t.assignedToUserId === profile.userId
        && (t.status === 'pending' || t.status === 'in_progress')).length,
      activeTrim: !!session && !session.completedAt && !session.endTime && session.entries.some(e => e.status === 'active'),
      hasPlants: plantMapSummary.length > 0,
      hasHarvests: harvests.some(h => h.status !== 'completed'),
    });
    setSuggestion(!confident && profile.workPreferences === 'skipped' ? { focus: 'crew', home: 'tasks' } : { focus, home });
    if (confident && !resumed && !personalizing) rememberSuggestion({ focus, home });
  }, [needsSuggestion, suggestion, profileLoading, loading, tasksLoaded, profile, humanTasks, session, plantMapSummary,
    harvests, resumed, personalizing, rememberSuggestion]);

  const openWorkspace = () => {
    if (suggestion) rememberSuggestion(suggestion);
    handleViewChange(launchpad.home === 'ai' ? launchpad.pins[0] : launchpad.home);
  };

  // Snapshot builder used by the AmbientProvider on every utterance flush.
  // This is what the AI sees when it parses an ambient chunk. We rebuild it
  // fresh each call so it reflects the latest session / harvest / task state.
  // Declared before any early returns so hook order is stable.
  const buildAmbientContext = useCallback(() => ({
    hasActiveSession: !!session,
    sessionId: session?.id,
    trimmerProfiles: trimmerProfiles.map(p => ({ id: p.id, name: p.name })),
    existingEntries: (session?.entries || []).map(e => ({
      id: e.id, harvestName: e.harvestName, strain: e.strain, status: e.status,
    })),
    harvests: (harvests || []).map(h => ({
      id: h.id, batchId: h.batchId, strain: h.strain, status: h.status,
    })),
    activeLicenseNumber: myLicenses.find(l => l.id === activeLicenseId)?.licenseNumber || undefined,
    humanTasks: (humanTasks || []).map(t => ({
      id: t.id, title: t.title, status: t.status, priority: t.priority,
      category: t.category, assignee: t.assignee, location: t.location,
    })),
    plantMapSummary: plantMapSummary || undefined,
    screenContext: VIEW_SCREEN_CONTEXT[currentView],
  }), [session, trimmerProfiles, harvests, myLicenses, activeLicenseId, humanTasks, plantMapSummary, currentView]);

  const handleStartSession = async (data: CreateTrimSessionDTO) => {
    const newSession = await apiService.createSession(data);
    setSession(newSession);
  };

  const handleUpdateWeight = async (entryId: string, type: 'flower' | 'shake' | 'trim' | 'waste', val: number) => {
    const updatedSession = await apiService.updateEntryWeight(entryId, type, val);
    setSession(updatedSession);
  };

  const handleSubmitSession = async (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();

    if (confirm('Are you sure you want to submit this session? Any in-progress or upcoming batches will roll over to a new session.')) {
      try {
        const result = await apiService.submitSession();
        if (result.rolledOver > 0) {
          await loadSession();
          await loadTrimmerProfiles();
        } else {
          setSession(null);
        }
      } catch (error) {
        console.error('Error submitting session:', error);
        alert('Failed to submit session: ' + error);
      }
    }
  };

  const handleAddBatch = async (data: CreateTrimSessionDTO) => {
    const updatedSession = await apiService.addBatch(data);
    setSession(updatedSession);
  };

  const handleDeleteBatch = async (entryId: string) => {
    const updatedSession = await apiService.deleteBatch(entryId);
    setSession(updatedSession);
  };

  const handleUpdateStrain = async (entryId: string, strain: string) => {
    const updatedSession = await apiService.updateEntryStrain(entryId, strain);
    setSession({ ...updatedSession });
  };

  const handleAddTrimmer = async (entryId: string) => {
    const newTrimmer = {
      name: '',
      startTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }),
      flowerWeight: 0,
      shakeWeight: 0,
      trimWeight: 0,
      wasteWeight: 0
    };
    const updatedSession = await apiService.addTrimmer(entryId, newTrimmer);
    setSession({ ...updatedSession });
  };

  const handleUpdateTrimmer = async (entryId: string, trimmerId: string, updates: any) => {
    const updatedSession = await apiService.updateTrimmer(entryId, trimmerId, updates);
    setSession({ ...updatedSession });
  };

  const handleRemoveTrimmer = async (entryId: string, trimmerId: string) => {
    const updatedSession = await apiService.removeTrimmer(entryId, trimmerId);
    setSession({ ...updatedSession });
  };

  const handleSubmitBatch = async (entryId: string) => {
    const updatedSession = await apiService.submitBatch(entryId);
    setSession({ ...updatedSession });
  };

  const handleAddProfile = async (name: string) => {
    await apiService.addTrimmerProfile(name);
    const updatedProfiles = await apiService.getTrimmerProfiles();
    setTrimmerProfiles(updatedProfiles);
  };

  const handleDeleteProfile = async (id: string) => {
    const updatedProfiles = await apiService.deleteTrimmerProfile(id);
    setTrimmerProfiles(updatedProfiles);
  };

  const handleNewConversation = () => {
    setActiveConversationId(null);
    handleViewChange('ai');
  };

  const handleSelectConversation = (id: string) => {
    setActiveConversationId(id);
    handleViewChange('ai');
  };

  const handleConversationStarted = (id: string) => {
    setActiveConversationId(id);
  };

  // The Harvest Day cockpit needs the width: fold the sidebar to a rail while it is open.
  useWideContent(currentView === 'harvest-day');
  const { mode: sidebarMode } = useSidebarMode();
  const activeLicense = myLicenses.find(l => l.id === activeLicenseId) ?? myLicenses[0];
  const sidebarLicenseLabel = activeLicense
    ? [activeLicense.licenseNumber, activeLicense.label].filter(Boolean).join(' · ')
    : undefined;

  if (profile && personalizing) {
    return <OnboardingWizard
      profile={profile}
      editing
      onExit={() => setPersonalizing(false)}
      onSaved={next => {
        // The editor can finish saving after this member signs out.
        if (!editorActive.current || next.userId !== profile.userId || next.company.id !== profile.company.id) return;
        applyProfile(next);
        setPersonalizing(false);
        handleNewConversation();
      }}
    />;
  }

  if (loading || profileLoading || (currentView === 'ai' && needsSuggestion && !suggestion)) return <LoadingScreen />;

  return (
    <AmbientProvider
      getContext={buildAmbientContext}
      onCreateHumanTasks={handleCreateHumanTasks}
      onSaveSession={saveConversation}
      onUpdateCapture={async (capture, updates) => {
        // Task captures: look up the human task by current title and patch it.
        // The capture's summary IS the task title (set by describeAction).
        if (capture.kind !== 'task') return false;
        if (!updates.title?.trim()) return false;
        const currentTitle = capture.summary;
        const match = humanTasks.find(t => t.title === currentTitle);
        if (!match) return false;
        try {
          await updateHumanTask(match.id, { title: updates.title.trim() });
          return true;
        } catch {
          return false;
        }
      }}
    >
    <div className={`app-container ${sidebarMode === 'rail' ? 'shell-rail' : ''}`}>
      <Sidebar
        workspace={workspace}
        currentView={currentView}
        onViewChange={handleViewChange}
        onNewConversation={handleNewConversation}
        onLogPlantIssue={canLogIssue ? openLogIssue : undefined}
        onReportBug={openReportBug}
        taskCount={taskPendingCount}
        licenseLabel={sidebarLicenseLabel}
      />
      {canLogIssue && (
        <LogPlantIssueFlow isOpen={logIssueOpen} onClose={() => setLogIssueOpen(false)} onLogged={handleIssueLogged} />
      )}
      {canPreroll && (
        <PrerollRunSheet isOpen={prerollOpen} onClose={() => setPrerollOpen(false)} onChanged={handlePrerollChanged} />
      )}
      <ReportBugModal isOpen={reportBugOpen} onClose={closeReportBug} autoScreenshot={reportBugShot} />
      {AMBIENT_ENABLED && <AmbientHeaderIndicator onNavigateToAI={() => handleViewChange('ai')} />}
      <div className="main-content">
        <header className="app-header">
        </header>
        <TrialBanner onOpenBilling={openBilling} />
        {currentView === 'ai' ? (
          <AIHome
            workspace={launchpad}
            onOpenWorkspace={openWorkspace}
            onPersonalize={profile?.workPreferences !== undefined ? () => setPersonalizing(true) : undefined}
            canSetUpFacility={profile?.canEditCompany}
            conversationId={activeConversationId}
            session={session}
            trimmerProfiles={trimmerProfiles}
            harvests={harvests}
            refreshKey={refreshKey}
            onSessionUpdate={refreshAll}
            onSaveConversation={saveConversation}
            onLoadConversation={loadConversation}
            onConversationStarted={handleConversationStarted}
            licenses={myLicenses}
            activeLicenseId={activeLicenseId}
            onLicenseChange={setActiveLicenseId}
            onViewChange={handleViewChange}
            onLogPlantIssue={canLogIssue ? openLogIssue : undefined}
            onRunPrerolls={canPreroll ? openPreroll : undefined}
            onCreateHumanTasks={handleCreateHumanTasks}
            onUpdateHumanTask={updateHumanTask}
            onDeleteHumanTask={deleteHumanTask}
            humanTasks={humanTasks}
            plantMapSummary={plantMapSummary}
            injectedVoiceText={voiceInjectedText}
            onClearInjectedText={() => setVoiceInjectedText(null)}
            screenContext={VIEW_SCREEN_CONTEXT[currentView]}
            conversations={conversations}
            onSelectConversation={handleSelectConversation}
            onDeleteConversation={deleteConversation}
          />
        ) : currentView === 'tasks' ? (
          <TasksPanel
            tasks={humanTasks}
            filters={taskFilters}
            onSetFilters={setTaskFilters}
            onUpdateStatus={updateTaskStatus}
            onUpdateTask={updateHumanTask}
            onDeleteTask={deleteHumanTask}
            onCreateTask={addHumanTask}
            onNavigateToAI={() => handleViewChange('ai')}
            pendingCount={taskPendingCount}
            loadError={taskLoadError}
            onRetry={retryLoadTasks}
            teamMembers={trimmerProfiles.filter(p => p.status === 'active').map(p => ({ id: p.id, name: p.name, userId: p.userId }))}
          />
        ) : currentView === 'tag-list' ? (
          <TagListView onBack={() => handleViewChange('settings')} />
        ) : currentView === 'settings' ? (
          <SettingsPanel key={settingsNonce} onViewChange={handleViewChange}
            onLicensesChanged={loadLicenses}
            onPersonalize={p => { applyProfile(p); setPersonalizing(true); }} />
        ) : currentView === 'harvest-day' ? (
          <HarvestDayCockpit onExit={() => handleViewChange('harvests')} />
        ) : currentView === 'harvests' ? (
          <HarvestDashboard onStartHarvestDay={() => handleViewChange('harvest-day')} />
        ) : currentView === 'plant-map' ? (
          <PlantMapDashboard refreshKey={refreshKey} onOpenSettings={openSettingsSection} />
        ) : currentView === 'packages' ? (
          <PackageDashboard refreshKey={refreshKey} onRunPrerolls={canPreroll ? openPreroll : undefined} />
        ) : currentView === 'extractions' ? (
          <ExtractionDashboard />
        ) : currentView === 'sops' ? (
          <SOPsDashboard />
        ) : currentView === 'ordering' ? (
          <OrderingDashboard />
        ) : currentView === 'supplies' ? (
          <SupplyDashboard initialPool={!workspace || workspace.focus === 'lab' ? 'extraction' : workspace.focus === 'cultivation' ? 'cultivation' : 'facility'} />
        ) : currentView === 'reports' ? (
          <ReportsDashboard initialSection={workspace?.focus === 'trim' ? 'trim' : workspace?.focus === 'operations' ? 'overview' : undefined} />
        ) : !session && !selectedSessionId ? (
          <AIAssistant
            onStart={handleStartSession}
            onNavigateToAI={handleNewConversation}
          />
        ) : (
          <Dashboard
            session={
              selectedSessionId
                ? completedSessions.find(s => s.id === selectedSessionId) || session!
                : session!
            }
            onUpdateWeight={handleUpdateWeight}
            onSubmit={handleSubmitSession}
            onAddBatch={handleAddBatch}
            onUpdateStrain={handleUpdateStrain}
            onAddTrimmer={handleAddTrimmer}
            onUpdateTrimmer={handleUpdateTrimmer}
            onRemoveTrimmer={handleRemoveTrimmer}
            onDeleteBatch={handleDeleteBatch}
            onSubmitBatch={handleSubmitBatch}
            onStartBatch={async (entryId) => {
              setSession(prev => prev ? {
                ...prev,
                entries: prev.entries.map(e => e.id === entryId ? { ...e, status: 'active' } : e),
              } : prev);
              let updatedSession = await apiService.startBatch(entryId);
              const newTrimmer = {
                name: '',
                startTime: '',
                endTime: '',
                flowerWeight: 0,
                shakeWeight: 0,
                trimWeight: 0,
                wasteWeight: 0
              };
              updatedSession = await apiService.addTrimmer(entryId, newTrimmer);
              setSession({ ...updatedSession });
            }}
            onRevertBatch={async (entryId) => {
              setSession(prev => prev ? {
                ...prev,
                entries: prev.entries.map(e => e.id === entryId ? { ...e, status: 'upcoming' } : e),
              } : prev);
              const updatedSession = await apiService.revertBatch(entryId);
              setSession({ ...updatedSession });
            }}
            onCreatePackage={async (data) => { await apiService.createPackage(data); }}
            trimmerProfiles={trimmerProfiles}
          />
        )}

        {/* Floating AI Chat — available on non-AI views except reports,
            and hidden while an ambient session is active (the header
            indicator + Action Center on AI home are the only ambient
            surfaces during a session). */}
        {currentView !== 'ai' && currentView !== 'reports' && (
          <ChatPanelGate
            session={session}
            trimmerProfiles={trimmerProfiles}
            harvests={harvests}
            onSessionUpdate={refreshAll}
            screenContext={VIEW_SCREEN_CONTEXT[currentView]}
            plantMapSummary={plantMapSummary}
            onCreateHumanTasks={handleCreateHumanTasks}
            onOpenBilling={openBilling}
          />
        )}

        {/* Right panel — trimmer roster on dashboard */}
        {currentView === 'dashboard' && session && (
          <RightPanel
            trimmerProfiles={trimmerProfiles}
            onAddProfile={handleAddProfile}
            onDeleteProfile={handleDeleteProfile}
            isOpen={isRightPanelOpen}
            onToggle={() => setIsRightPanelOpen(prev => !prev)}
            session={session}
          />
        )}

        {/* Task panel edge controls — excluded from AI home (has its own) and reports */}
      </div>
    </div>
    </AmbientProvider>
  );
}

// Small wrapper that short-circuits ChatPanel while an ambient session is
// active. This lives inside the AmbientProvider so it can read useAmbient().
function ChatPanelGate(props: React.ComponentProps<typeof ChatPanel>) {
  const ambient = useAmbient();
  if (ambient.sessionActive) return null;
  return <ChatPanel {...props} />;
}

export default function App() {
  return (
    <Auth0Wrapper>
      <BillingProvider>
        <AppContent />
      </BillingProvider>
    </Auth0Wrapper>
  );
}

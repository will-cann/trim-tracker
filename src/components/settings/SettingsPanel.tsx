import React, { useState, useEffect, useCallback } from 'react';
import type { License, Strain, TrimmerProfile, TagSettings, UserProfile } from '../../types/definitions';
import type { Room } from '../../types/plantMap';
import { apiService } from '../../services/apiService';
import { CenteredSpinner } from '../Spinner';
import { DeleteConfirmationModal } from '../DeleteConfirmationModal';
import { SettingsNav, consumeRequestedSettingsSection, type SettingsSection } from './SettingsNav';
import { BillingSection } from './BillingSection';
import { useBilling } from '../../contexts/BillingContext';
import { ProfileSection } from './ProfileSection';
import { LicenseSection } from './LicenseSection';
import { StrainSection } from './StrainSection';
import { RoomSection } from './RoomSection';
import { TagSection } from './TagSection';
import { TeamSettingsSection } from './TeamSettingsSection';
import { EquipmentSection } from './EquipmentSection';
import { ProductTypeSection } from './ProductTypeSection';
import { LlmPluginSection } from './LlmPluginSection';
import { MetrcSyncSection } from './MetrcSyncSection';
import { MetrcConnectionSection } from './MetrcConnectionSection';
import { BugReportsSection } from './BugReportsSection';
import { useAuth } from '../../contexts/authContext';
import type { MetrcSyncStatus } from '../../../shared/manifest/metrcSync';
import type { MetrcConnectionStatus } from '../../../shared/manifest/metrcConnection';

interface SettingsPanelProps {
    onViewChange?: (view: any) => void;
    onPersonalize?: (profile: UserProfile) => void;
    onLicensesChanged?: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ onViewChange, onPersonalize, onLicensesChanged }) => {
    // `/settings?section=billing` deep links and in-app requests pick the opening section.
    const [activeSection, setActiveSection] = useState<SettingsSection>(() => consumeRequestedSettingsSection() ?? 'profile');
    const [loading, setLoading] = useState(true);
    const billing = useBilling();
    const { user } = useAuth();
    // Settings → Bug reports mirrors `canManageBugReports` in report-bug.ts (admin only).
    const canSeeBugReports = user?.role === 'admin';

    // Data state
    const [licenses, setLicenses] = useState<License[]>([]);
    const [strains, setStrains] = useState<Strain[]>([]);
    const [profiles, setProfiles] = useState<TrimmerProfile[]>([]);
    const [tagSettings, setTagSettings] = useState<TagSettings>({
        useTags: false, tagSource: 'auto', tagOnPhase: 'nursery_to_veg',
        requireBatchTag: false, autoTagPrefix: 'PLT', autoTagCounter: 0,
    });
    const [rooms, setRooms] = useState<Room[]>([]);
    // Metrc: the connection card always shows; the sync panel only once the company can sync.
    const [metrcConnection, setMetrcConnection] = useState<MetrcConnectionStatus | null>(null);
    const [metrcSync, setMetrcSync] = useState<MetrcSyncStatus | null>(null);

    // Delete confirmation
    const [deleteTarget, setDeleteTarget] = useState<{
        type: 'strain' | 'license' | 'room' | 'equipment';
        id: string;
        name: string;
    } | null>(null);

    // Data loaders
    const loadLicenses = useCallback(async () => {
        const data = await apiService.getAllLicenses();
        setLicenses(data);
    }, []);

    const loadStrains = useCallback(async () => {
        const data = await apiService.getStrains();
        setStrains(data);
    }, []);

    const loadProfiles = useCallback(async () => {
        const data = await apiService.getTrimmerProfiles();
        setProfiles(data);
    }, []);

    const loadTagSettings = useCallback(async () => {
        const data = await apiService.getTagSettings();
        setTagSettings(data);
    }, []);

    const loadRooms = useCallback(async () => {
        const data = await apiService.getRooms(undefined, true);
        setRooms(data.map((r: any) => ({
            id: r.id,
            name: r.name,
            roomType: r.room_type,
            capacity: r.capacity,
            squareFootage: r.square_footage ? Number(r.square_footage) : undefined,
            notes: r.notes || undefined,
            equipment: (r.equipment || []).map((e: any) => ({
                id: e.id,
                equipmentType: e.equipmentType || e.equipment_type,
                name: e.name,
                quantity: e.quantity,
                specs: e.specs || {},
            })),
        })));
    }, []);

    const loadMetrcSync = useCallback(async () => {
        const status = await apiService.getMetrcSyncStatus();
        setMetrcSync(status && status.enabled ? status : null);
        return status;
    }, []);

    const loadMetrcConnection = useCallback(async () => {
        setMetrcConnection(await apiService.getMetrcConnection());
    }, []);

    // After connecting, replacing or removing a key the sync panel has to follow.
    const handleMetrcConnectionChange = useCallback((next: MetrcConnectionStatus) => {
        setMetrcConnection(next);
        void loadMetrcSync();
    }, [loadMetrcSync]);

    useEffect(() => {
        Promise.allSettled([loadLicenses(), loadStrains(), loadProfiles(), loadTagSettings(), loadRooms(), loadMetrcSync(), loadMetrcConnection()])
            .finally(() => setLoading(false));
    }, [loadLicenses, loadStrains, loadProfiles, loadTagSettings, loadRooms, loadMetrcSync, loadMetrcConnection]);

    const handleSaveTagSettings = async (updates: Partial<TagSettings>) => {
        const newSettings = await apiService.updateTagSettings({ ...tagSettings, ...updates });
        setTagSettings(newSettings);
    };

    const confirmDelete = async () => {
        if (!deleteTarget) return;
        if (deleteTarget.type === 'strain') {
            await apiService.deleteStrain(deleteTarget.id);
            await loadStrains();
        } else if (deleteTarget.type === 'license') {
            await apiService.deleteLicense(deleteTarget.id);
            await loadLicenses();
        } else if (deleteTarget.type === 'room') {
            await apiService.deleteRoom(deleteTarget.id);
            await loadRooms();
        } else if (deleteTarget.type === 'equipment') {
            await apiService.deleteRoomEquipment(deleteTarget.id);
            await loadRooms();
        }
        setDeleteTarget(null);
    };

    if (loading) {
        return <CenteredSpinner label="Loading settings…" height="py-20" />;
    }

    const renderSection = () => {
        switch (activeSection) {
            case 'profile':
                return <ProfileSection onPersonalize={onPersonalize} />;
            case 'licenses':
                return (
                    <LicenseSection
                        licenses={licenses}
                        loading={false}
                        onReload={() => { void loadLicenses(); onLicensesChanged?.(); }}
                        onDelete={(id, name) => setDeleteTarget({ type: 'license', id, name })}
                    />
                );
            case 'strains':
                return (
                    <StrainSection
                        strains={strains}
                        loading={false}
                        onReload={loadStrains}
                        onDelete={(id, name) => setDeleteTarget({ type: 'strain', id, name })}
                    />
                );
            case 'rooms':
                return (
                    <RoomSection
                        rooms={rooms}
                        loading={false}
                        onReload={loadRooms}
                        onDeleteRoom={(id, name) => setDeleteTarget({ type: 'room', id, name })}
                        onDeleteEquipment={(id, name) => setDeleteTarget({ type: 'equipment', id, name })}
                    />
                );
            case 'tags':
                return (
                    <TagSection
                        tagSettings={tagSettings}
                        onSaveSettings={handleSaveTagSettings}
                        loading={false}
                        onBrowseTags={onViewChange ? () => onViewChange('tag-list') : undefined}
                    />
                );
            case 'equipment':
                return <EquipmentSection loading={false} />;
            case 'products':
                return <ProductTypeSection />;
            case 'team':
                return (
                    <TeamSettingsSection
                        profiles={profiles}
                        onReload={loadProfiles}
                    />
                );
            case 'llm-plugin':
                return <LlmPluginSection />;
            case 'metrc-sync':
                return (
                    <>
                        {!metrcConnection && !metrcSync && <p role="status">Metrc is unavailable right now. You can continue without connecting.</p>}
                        {metrcConnection && <MetrcConnectionSection status={metrcConnection} onChange={handleMetrcConnectionChange} />}
                        {metrcSync && <MetrcSyncSection key={metrcSync.source ?? 'sync'} initialStatus={metrcSync} />}
                    </>
                );
            case 'billing':
                return <BillingSection onViewChange={onViewChange} onOpenSection={setActiveSection} />;
            case 'bug-reports':
                return canSeeBugReports ? <BugReportsSection /> : <ProfileSection onPersonalize={onPersonalize} />;
        }
    };

    return (
        <>
            {deleteTarget && (
                <DeleteConfirmationModal
                    title={`Delete ${deleteTarget.type === 'strain' ? 'Strain' : deleteTarget.type === 'license' ? 'License' : deleteTarget.type === 'room' ? 'Room' : 'Equipment'}`}
                    message={`Are you sure you want to delete "${deleteTarget.name}"?${deleteTarget.type === 'room' ? ' Plants in this room will become unassigned.' : ' This cannot be undone.'}`}
                    onConfirm={confirmDelete}
                    onCancel={() => setDeleteTarget(null)}
                />
            )}
            <div className="settings-layout">
                {/* Fixed left panel: header + nav */}
                <aside className="settings-sidebar">
                    <div className="settings-header">
                        <h2 className="settings-title">Settings</h2>
                        <p className="settings-subtitle">Manage your facility configuration</p>
                    </div>
                    <SettingsNav
                        active={activeSection}
                        onChange={setActiveSection}
                        counts={{
                            licenses: licenses.length,
                            strains: strains.length,
                            rooms: rooms.length,
                            team: profiles.filter(p => p.status === 'active').length,
                        }}
                        hidden={[
                            ...(metrcConnection || metrcSync ? [] : ['metrc-sync' as const]),
                            // No billing account (grandfathered deploys before the functions ship) → no Billing tab.
                            ...(billing.status || billing.loading ? [] : ['billing' as const]),
                            ...(canSeeBugReports ? [] : ['bug-reports' as const]),
                        ]}
                    />
                </aside>

                {/* Content area */}
                <main className="settings-content">
                    {renderSection()}
                </main>
            </div>
        </>
    );
};

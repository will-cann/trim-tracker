import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Building2, Camera, Loader2, Trash2 } from 'lucide-react';
import { apiService } from '../../services/apiService';
import { useAuth } from '../../contexts/authContext';
import { prepareAvatar, AVATAR_MAX_EDGE, AVATAR_MAX_BYTES, type PreparedAvatar } from '../../lib/imagePrep';
import { UserAvatar } from '../ui/UserAvatar';
import { CenteredSpinner } from '../Spinner';
import type { UpdateProfilePayload, UserProfile } from '../../types/definitions';
import { FOCUSES } from '../../../shared/workspace';
import { MODULES, savedWorkspace } from '../../lib/workspace';

/**
 * Settings → Profile: picture, display name, job title and (director/admin)
 * the company name. Auth0 remains the sign-in identity; what is saved here
 * overrides its name and picture everywhere the app shows the user.
 */

const ROLE_LABEL: Record<string, string> = {
    admin: 'Admin',
    director: 'Director',
    department_manager: 'Department manager',
    technician: 'Technician',
};

type Tone = 'ok' | 'error' | 'warn';
const Message: React.FC<{ tone: Tone; children: React.ReactNode }> = ({ tone, children }) => (
    <div className={`sync-message ${tone === 'error' ? 'sync-message--error' : tone === 'warn' ? 'sync-message--warn' : 'sync-message--ok'}`} role={tone === 'error' ? 'alert' : 'status'}>
        {children}
    </div>
);

export const ProfileSection: React.FC<{ onPersonalize?: (profile: UserProfile) => void }> = ({ onPersonalize }) => {
    const { user, profile: ctxProfile, applyProfile } = useAuth();
    const [profile, setProfile] = useState<UserProfile | null>(ctxProfile);
    const [loading, setLoading] = useState(!ctxProfile);
    const [loadError, setLoadError] = useState<string | null>(null);

    const [displayName, setDisplayName] = useState('');
    const [title, setTitle] = useState('');
    const [companyName, setCompanyName] = useState('');
    // Picture staged for the next save: a prepared upload, `'remove'`, or nothing pending.
    const [pendingAvatar, setPendingAvatar] = useState<PreparedAvatar | 'remove' | null>(null);
    const [preparing, setPreparing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<{ tone: Tone; text: string } | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);

    const seed = (p: UserProfile) => {
        setProfile(p);
        setDisplayName(p.displayName ?? '');
        setTitle(p.title ?? '');
        setCompanyName(p.company.name);
        setPendingAvatar(null);
    };

    useEffect(() => {
        let cancelled = false;
        if (ctxProfile) seed(ctxProfile);
        apiService.getProfile()
            .then(p => { if (!cancelled) seed(p); })
            .catch(err => { if (!cancelled && !ctxProfile) setLoadError(err instanceof Error ? err.message : 'Failed to load profile'); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
        // Load once on mount; later context updates come from our own saves.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => () => {
        if (pendingAvatar && pendingAvatar !== 'remove') URL.revokeObjectURL(pendingAvatar.previewUrl);
    }, [pendingAvatar]);

    if (loading) return <CenteredSpinner label="Loading profile…" height="py-12" />;
    if (!profile) {
        return (
            <div>
                <Header />
                <Message tone="error">{loadError ?? 'Profile is unavailable right now.'}</Message>
            </div>
        );
    }

    const editable = profile.editable;
    const workspace = savedWorkspace(profile);
    const fallbackName = profile.name ?? user?.name ?? '';
    const shownName = displayName.trim() || fallbackName || profile.email;
    const currentPicture = pendingAvatar === 'remove'
        ? null
        : pendingAvatar
            ? pendingAvatar.previewUrl
            : profile.avatarUrl || user?.picture || null;
    const hasStoredPicture = Boolean(profile.avatarUrl);

    const dirty = editable && (
        (displayName.trim() !== (profile.displayName ?? ''))
        || (title.trim() !== (profile.title ?? ''))
        || (profile.canEditCompany && companyName.trim() !== profile.company.name)
        || pendingAvatar !== null
    );

    const pickFile = async (file: File | undefined) => {
        if (!file) return;
        setMessage(null);
        setPreparing(true);
        try {
            // The previous preview's object URL is revoked by the effect above when this replaces it.
            setPendingAvatar(await prepareAvatar(file));
        } catch (err) {
            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Could not read that picture.' });
        } finally {
            setPreparing(false);
            if (fileInput.current) fileInput.current.value = '';
        }
    };

    const reset = () => {
        seed(profile);
        setMessage(null);
    };

    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!dirty || saving) return;
        const payload: UpdateProfilePayload = {};
        if (displayName.trim() !== (profile.displayName ?? '')) payload.displayName = displayName.trim() || null;
        if (title.trim() !== (profile.title ?? '')) payload.title = title.trim() || null;
        if (profile.canEditCompany && companyName.trim() !== profile.company.name) {
            if (!companyName.trim()) {
                setMessage({ tone: 'error', text: 'Company name cannot be empty.' });
                return;
            }
            payload.companyName = companyName.trim();
        }
        if (pendingAvatar === 'remove') payload.avatar = null;
        else if (pendingAvatar) payload.avatar = { mediaType: pendingAvatar.mediaType, data: pendingAvatar.data, width: pendingAvatar.width, height: pendingAvatar.height };

        setSaving(true);
        setMessage(null);
        try {
            const next = await apiService.updateProfile(payload);
            seed(next);
            applyProfile(next);
            setMessage({ tone: 'ok', text: 'Profile saved.' });
        } catch (err) {
            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Failed to save profile.' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="profile-section">
            <Header />

            {message && <Message tone={message.tone}>{message.text}</Message>}
            {!editable && (
                <Message tone="warn">
                    <AlertTriangle size={14} className="inline-block mr-1 -mt-0.5" />
                    Profile editing is not available on this server yet (database migration 076 pending). Your sign-in details are shown below.
                </Message>
            )}

            {onPersonalize && profile.workPreferences !== undefined && (
                <div className="profile-card flex items-center justify-between flex-wrap gap-3">
                    <div>
                        <h4 className="font-bold">Your workspace</h4>
                        <p className="text-sm text-gray-600">
                            {dirty ? 'Save or cancel your profile edits before changing your workspace.'
                                : workspace ? `${FOCUSES[workspace.focus].label} · Shortcut on Home: ${MODULES[workspace.pins[0]].label}`
                                : 'Choose your work focus and the shortcut shown on Home.'}
                        </p>
                    </div>
                    <button type="button" className="btn-cancel text-sm px-3 py-2" disabled={dirty || saving || preparing}
                        onClick={() => onPersonalize(profile)}>
                        {workspace ? 'Change workspace' : 'Personalize workspace'}
                    </button>
                </div>
            )}
            <form className="profile-card" onSubmit={save} aria-label="Profile">
                <div className="profile-avatar-row">
                    <UserAvatar name={shownName} email={profile.email} picture={currentPicture} size={72} />
                    <div className="min-w-0 flex-1">
                        <div className="text-base font-bold text-[#1A1A1A] truncate">{shownName}</div>
                        <div className="text-xs text-[#959595] truncate">
                            {profile.email} · {ROLE_LABEL[profile.role] ?? profile.role}
                            {title.trim() ? <> · {title.trim()}</> : null}
                        </div>
                        <div className="profile-avatar-actions">
                            <input
                                ref={fileInput}
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                className="hidden"
                                aria-label="Choose a profile picture"
                                onChange={e => void pickFile(e.target.files?.[0])}
                                disabled={!editable || saving}
                            />
                            <button
                                type="button"
                                className="btn-cancel text-sm px-3 py-1.5"
                                onClick={() => fileInput.current?.click()}
                                disabled={!editable || saving || preparing}
                            >
                                {preparing ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                                {hasStoredPicture || pendingAvatar ? ' Change picture' : ' Upload picture'}
                            </button>
                            {(hasStoredPicture && pendingAvatar !== 'remove') || (pendingAvatar && pendingAvatar !== 'remove') ? (
                                <button
                                    type="button"
                                    className="btn-cancel text-sm px-3 py-1.5"
                                    style={{ color: '#DF5B59' }}
                                    onClick={() => setPendingAvatar(hasStoredPicture ? 'remove' : null)}
                                    disabled={!editable || saving}
                                >
                                    <Trash2 size={14} /> Remove
                                </button>
                            ) : null}
                        </div>
                        <p className="text-xs text-[#959595] mt-1.5">
                            JPEG, PNG or WebP. Resized to {AVATAR_MAX_EDGE} px and kept under {Math.round(AVATAR_MAX_BYTES / 1000)} KB in your browser before upload.
                            {!hasStoredPicture && user?.picture && pendingAvatar !== 'remove' ? ' Showing the picture from your sign-in provider until you upload one.' : ''}
                        </p>
                    </div>
                </div>

                <div className="profile-field">
                    <label htmlFor="profile-display-name">Display name</label>
                    <input
                        id="profile-display-name"
                        type="text"
                        className="field-input"
                        value={displayName}
                        onChange={e => setDisplayName(e.target.value)}
                        placeholder={fallbackName || 'Your name'}
                        maxLength={120}
                        autoComplete="name"
                        disabled={!editable || saving}
                    />
                    <p className="field-hint">
                        Shown in the header, team lists and chat. Leave blank to use the name from your sign-in{fallbackName ? ` (${fallbackName})` : ''}.
                    </p>
                </div>

                <div className="profile-field">
                    <label htmlFor="profile-title">Job title</label>
                    <input
                        id="profile-title"
                        type="text"
                        className="field-input"
                        value={title}
                        onChange={e => setTitle(e.target.value)}
                        placeholder="e.g. Head grower, Compliance lead"
                        maxLength={120}
                        autoComplete="organization-title"
                        disabled={!editable || saving}
                    />
                </div>

                <div className="profile-field">
                    <label htmlFor="profile-company">Company name</label>
                    {profile.canEditCompany ? (
                        <>
                            <input
                                id="profile-company"
                                type="text"
                                className="field-input"
                                value={companyName}
                                onChange={e => setCompanyName(e.target.value)}
                                maxLength={255}
                                autoComplete="organization"
                                disabled={!editable || saving}
                            />
                            <p className="field-hint">Changes it for everyone in your workspace.</p>
                        </>
                    ) : (
                        <>
                            <div id="profile-company" className="profile-readonly flex items-center gap-2">
                                <Building2 size={14} className="text-[#959595]" /> {profile.company.name}
                            </div>
                            <p className="field-hint">Only a director or admin can rename the company.</p>
                        </>
                    )}
                </div>

                <div className="profile-actions">
                    <button type="submit" className="btn-primary text-sm px-3 py-1.5" disabled={!dirty || saving}>
                        {saving ? <><Loader2 size={14} className="animate-spin" /> Saving…</> : 'Save changes'}
                    </button>
                    {dirty && !saving && (
                        <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={reset}>Cancel</button>
                    )}
                </div>
            </form>

            <p className="text-xs text-[#959595]">
                You sign in as <span className="font-mono">{profile.email}</span>. Email and password are managed by your sign-in provider.
            </p>
        </div>
    );
};

const Header: React.FC = () => (
    <div className="settings-section-header">
        <div>
            <h3 className="settings-section-title">Profile</h3>
            <p className="settings-section-desc">How you appear across NeuroCann: your picture, name and title.</p>
        </div>
    </div>
);

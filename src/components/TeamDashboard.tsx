import { useState, useRef, useEffect, useCallback } from 'react';
import {
    Users, Mail, Plus, Check, Trash2,
    ArrowUp, ArrowDown, ChevronsUpDown, Send, Copy, CheckCircle,
    UserCheck, UserX, ShieldCheck, DollarSign, Loader2,
} from 'lucide-react';
import type { TrimmerProfile, TeamRole, Department, License } from '../types/definitions';
import type { MetrcSeatSummary, ProrationPreview } from '../../shared/billing/types';
import { METRC_SEAT } from '../../shared/billing/plans';
import { apiService } from '../services/apiService';
import { formatSeatPrice, getMetrcSeats, isMetrcSeatsError, previewMetrcSeats, setMetrcSeat, updateTeamPermissions } from '../services/metrcSeatsApi';
import { useAuth } from '../contexts/authContext';
import { Modal, FilterToolbar } from './ui';
import type { FilterDef, SortOption } from './ui';

// ── Config ──────────────────────────────────────────────────────────────────

const ROLE_LABELS: Record<TeamRole, string> = {
    admin: 'Admin',
    director: 'Director',
    department_manager: 'Dept Manager',
    technician: 'Technician',
};

const ROLE_BADGE: Record<TeamRole, { bg: string; color: string; border: string }> = {
    admin: { bg: 'bg-[#3BB570]/8', color: 'text-[#2a8a54]', border: 'border-[#3BB570]/15' },
    director: { bg: 'bg-[#1C9EFF]/8', color: 'text-[#1680d0]', border: 'border-[#1C9EFF]/15' },
    department_manager: { bg: 'bg-[#FA9E52]/8', color: 'text-[#c07428]', border: 'border-[#FA9E52]/15' },
    technician: { bg: 'bg-[#959595]/8', color: 'text-[#6b6b6b]', border: 'border-[#959595]/12' },
};

const ROLE_DOTS: Record<TeamRole, string> = {
    admin: 'bg-[#3BB570]',
    director: 'bg-[#1C9EFF]',
    department_manager: 'bg-[#FA9E52]',
    technician: 'bg-[#959595]',
};

const DEPARTMENT_LABELS: Record<Department, string> = {
    cultivation: 'Cultivation',
    extraction: 'Extraction',
    post_harvest: 'Post-Harvest',
    trim: 'Trim',
    procurement: 'Procurement',
    lab: 'Lab',
    compliance: 'Compliance',
};

const ALL_DEPARTMENTS = Object.keys(DEPARTMENT_LABELS) as Department[];

const showDepartments = (role: TeamRole) => role === 'department_manager' || role === 'technician';

/** Admins and directors always see financials; the toggle only applies below that. */
const alwaysSeesFinancials = (role: TeamRole) => role === 'admin' || role === 'director';
const canManageSeats = (role: string | undefined) => role === 'admin' || role === 'director';

function formatRelativeTime(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ── Inline Editing Cells ─────────────────────────────────────────────────────

const InlineTextCell = ({
    value,
    placeholder,
    onSave,
}: {
    value: string;
    placeholder: string;
    onSave: (val: string) => void;
}) => {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(value);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => { if (editing) inputRef.current?.focus(); }, [editing]);
    useEffect(() => { setDraft(value); }, [value]);

    const commit = () => {
        setEditing(false);
        const trimmed = draft.trim();
        if (trimmed && trimmed !== value) onSave(trimmed);
        else setDraft(value);
    };

    if (editing) {
        return (
            <input
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') commit();
                    if (e.key === 'Escape') { setDraft(value); setEditing(false); }
                }}
                className="text-sm text-gray-700 bg-white border border-emerald-300 rounded px-1.5 py-0.5 w-full focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                placeholder={placeholder}
            />
        );
    }

    return (
        <button
            onClick={() => setEditing(true)}
            className="flex items-center text-left w-full group/cell min-h-[28px]"
        >
            {value ? (
                <span className="text-sm text-gray-700 group-hover/cell:text-gray-900 transition-colors">{value}</span>
            ) : (
                <span className="text-sm text-[#C0C0C0] italic group-hover/cell:text-[#959595] transition-colors">{placeholder}</span>
            )}
        </button>
    );
};

const InlineRoleCell = ({
    value,
    onSave,
}: {
    value: TeamRole;
    onSave: (role: TeamRole) => void;
}) => {
    const [open, setOpen] = useState(false);
    const badge = ROLE_BADGE[value];

    return (
        <div className="relative">
            <button
                onClick={() => setOpen(!open)}
                className="group/cell"
            >
                <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase px-2 py-0.5 rounded-md border ${badge.bg} ${badge.color} ${badge.border} cursor-pointer hover:ring-2 hover:ring-offset-1 hover:ring-gray-200/60 transition-all`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${ROLE_DOTS[value]}`} />
                    {ROLE_LABELS[value]}
                </span>
            </button>
            {open && (
                <>
                    <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
                    <div className="absolute left-0 top-8 z-30 bg-white rounded-lg shadow-lg border border-gray-200 py-1 w-40">
                        {(Object.keys(ROLE_LABELS) as TeamRole[]).map((role) => (
                            <button
                                key={role}
                                onClick={() => { onSave(role); setOpen(false); }}
                                className={`w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50 ${role === value ? 'text-emerald-600 font-medium' : 'text-gray-700'}`}
                            >
                                <span className={`w-2 h-2 rounded-full ${ROLE_DOTS[role]}`} />
                                {ROLE_LABELS[role]}
                                {role === value && <Check size={14} className="ml-auto text-emerald-500" />}
                            </button>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
};

const InlineDeptCell = ({
    role,
    departments,
    onSave,
}: {
    role: TeamRole;
    departments: Department[];
    onSave: (departments: Department[]) => void;
}) => {
    const [open, setOpen] = useState(false);

    if (!showDepartments(role)) {
        return <span className="text-xs text-[#C0C0C0] italic">All</span>;
    }

    const toggle = (dept: Department) => {
        const next = departments.includes(dept)
            ? departments.filter(d => d !== dept)
            : [...departments, dept];
        onSave(next);
    };

    return (
        <div className="relative">
            <button onClick={() => setOpen(!open)} className="flex flex-wrap gap-1 items-center min-h-[28px]">
                {departments.length === 0 ? (
                    <span className="text-xs text-[#C0C0C0] italic">Assign depts</span>
                ) : (
                    departments.map(d => (
                        <span key={d} className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#F1F1F1] text-[#6b6b6b]">
                            {DEPARTMENT_LABELS[d]}
                        </span>
                    ))
                )}
            </button>
            {open && (
                <>
                    <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
                    <div className="absolute left-0 top-8 z-30 bg-white rounded-lg shadow-lg border border-gray-200 py-1.5 w-48">
                        {ALL_DEPARTMENTS.map((dept) => {
                            const selected = departments.includes(dept);
                            return (
                                <button
                                    key={dept}
                                    onClick={() => toggle(dept)}
                                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50 ${selected ? 'text-[#2a8a54] font-medium' : 'text-gray-700'}`}
                                >
                                    <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center ${selected ? 'bg-[#3BB570] border-[#3BB570]' : 'border-gray-300'}`}>
                                        {selected && <Check size={10} className="text-white" />}
                                    </span>
                                    {DEPARTMENT_LABELS[dept]}
                                </button>
                            );
                        })}
                    </div>
                </>
            )}
        </div>
    );
};

// ── Permission cells (self-serve billing: seats, licence scope, financials) ──

/** Small on/off switch used for the Metrc Writer and Financials toggles. */
const Switch = ({ on, disabled, busy, label, onChange }: { on: boolean; disabled?: boolean; busy?: boolean; label: string; onChange: () => void }) => (
    <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        title={label}
        disabled={disabled || busy}
        onClick={onChange}
        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            on ? 'bg-[#3BB570] border-[#3BB570]' : 'bg-gray-200 border-gray-200'
        }`}
    >
        <span className={`inline-flex h-4 w-4 items-center justify-center rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`}>
            {busy && <Loader2 size={10} className="animate-spin text-gray-400" />}
        </span>
    </button>
);

const InlineLicenseScopeCell = ({
    scope,
    licenses,
    canEdit,
    onSave,
}: {
    scope: string[] | null;
    licenses: License[];
    canEdit: boolean;
    onSave: (scope: string[] | null) => void;
}) => {
    const [open, setOpen] = useState(false);
    const all = scope === null;
    const labelFor = (num: string) => licenses.find(l => l.licenseNumber === num)?.label || num;

    const toggle = (num: string) => {
        const current = scope ?? licenses.map(l => l.licenseNumber);
        const next = current.includes(num) ? current.filter(n => n !== num) : [...current, num];
        // Selecting every licence is the same as no restriction.
        onSave(next.length >= licenses.length && licenses.every(l => next.includes(l.licenseNumber)) ? null : next);
    };

    const summary = all
        ? <span className="text-xs text-[#959595]">All licences</span>
        : scope.length === 0
            ? <span className="text-xs text-[#DF5B59]">No licences</span>
            : scope.map(n => (
                <span key={n} className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#1C9EFF]/8 text-[#1680d0] max-w-[120px] truncate" title={n}>
                    {labelFor(n)}
                </span>
            ));

    if (!canEdit || licenses.length === 0) {
        return <div className="flex flex-wrap gap-1 items-center min-h-[28px]">{summary}</div>;
    }

    return (
        <div className="relative">
            <button type="button" onClick={() => setOpen(!open)} className="flex flex-wrap gap-1 items-center min-h-[28px] text-left" title="Which licences this person can see">
                {summary}
            </button>
            {open && (
                <>
                    <div className="fixed inset-0 z-20" onClick={() => setOpen(false)} />
                    <div className="absolute left-0 top-8 z-30 bg-white rounded-lg shadow-lg border border-gray-200 py-1.5 w-60">
                        <button
                            type="button"
                            onClick={() => { onSave(null); setOpen(false); }}
                            className={`w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50 ${all ? 'text-[#2a8a54] font-medium' : 'text-gray-700'}`}
                        >
                            <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center ${all ? 'bg-[#3BB570] border-[#3BB570]' : 'border-gray-300'}`}>
                                {all && <Check size={10} className="text-white" />}
                            </span>
                            All licences
                        </button>
                        <div className="my-1 border-t border-gray-100" />
                        {licenses.map(l => {
                            const selected = all || scope.includes(l.licenseNumber);
                            return (
                                <button
                                    key={l.id}
                                    type="button"
                                    onClick={() => toggle(l.licenseNumber)}
                                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-gray-50 ${selected ? 'text-[#2a8a54] font-medium' : 'text-gray-700'}`}
                                >
                                    <span className={`w-3.5 h-3.5 rounded border flex items-center justify-center ${selected ? 'bg-[#3BB570] border-[#3BB570]' : 'border-gray-300'}`}>
                                        {selected && <Check size={10} className="text-white" />}
                                    </span>
                                    <span className="truncate">{l.label || l.licenseNumber}</span>
                                    {l.label && <span className="ml-auto text-[10px] text-gray-400 font-mono">{l.licenseNumber.slice(-6)}</span>}
                                </button>
                            );
                        })}
                    </div>
                </>
            )}
        </div>
    );
};

interface SeatChange {
    profile: TrimmerProfile;
    enable: boolean;
    /** Present when enabling needs a new paid seat; absent when a paid-but-unassigned seat is reused or when disabling. */
    preview: ProrationPreview | null;
}

const formatDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : null);

/** Confirms a Metrc Writer seat change, showing the proration before money moves. */
const SeatChangeModal = ({ change, seatPriceCents, busy, error, onConfirm, onClose }: {
    change: SeatChange;
    seatPriceCents: number;
    busy: boolean;
    error: string | null;
    onConfirm: () => void;
    onClose: () => void;
}) => {
    const { profile, enable, preview } = change;
    const price = formatSeatPrice(seatPriceCents);
    return (
        <Modal
            title={enable ? 'Add Metrc Writer seat' : 'Remove Metrc Writer seat'}
            titleIcon={<ShieldCheck size={20} className={enable ? 'text-emerald-500' : 'text-amber-500'} />}
            contentClassName="creation-modal"
            onClose={onClose}
            footer={
                <div className="flex items-center gap-2 justify-end">
                    <button className="btn-cancel" onClick={onClose} disabled={busy}>Cancel</button>
                    <button className={enable ? 'btn-primary' : 'btn-delete-confirm'} onClick={onConfirm} disabled={busy}>
                        {busy ? 'Saving…' : enable ? (preview && preview.immediateChargeCents > 0 ? `Confirm · ${formatSeatPrice(preview.immediateChargeCents)} now` : 'Confirm') : 'Remove seat'}
                    </button>
                </div>
            }
        >
            <div className="space-y-3">
                {enable ? (
                    <>
                        <p className="text-sm text-gray-600">
                            <strong>{profile.name}</strong> will be able to write to Metrc through NeuroCann — submit transfers, create packages and the like — under their own Metrc login. Reading the synced mirror and floor work stay free for everyone.
                        </p>
                        {preview ? (
                            <dl className="text-sm bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5 grid grid-cols-2 gap-y-1.5">
                                <dt className="text-gray-500">Paid seats</dt>
                                <dd className="text-right text-gray-800">{preview.seatsBefore} → {preview.seatsAfter}</dd>
                                <dt className="text-gray-500">Charged now (prorated)</dt>
                                <dd className="text-right text-gray-800 font-medium">{formatSeatPrice(preview.immediateChargeCents)}</dd>
                                <dt className="text-gray-500">Next invoice{preview.nextInvoiceAt ? ` · ${formatDate(preview.nextInvoiceAt)}` : ''}</dt>
                                <dd className="text-right text-gray-800">{formatSeatPrice(preview.nextInvoiceCents)}</dd>
                            </dl>
                        ) : (
                            <p className="text-sm text-[#2a8a54] bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2.5">
                                You already pay for an unassigned seat, so this costs nothing extra.
                            </p>
                        )}
                        <p className="text-xs text-gray-500">{price}/mo per named writer. They will be asked to connect their Metrc login in Settings → Metrc before their first write.</p>
                    </>
                ) : (
                    <>
                        <p className="text-sm text-gray-600">
                            <strong>{profile.name}</strong> will no longer be able to write to Metrc through NeuroCann. Their personal Metrc connection is kept but unused; they can still read everything they could before.
                        </p>
                        <p className="text-xs text-gray-500">The paid seat stays on the subscription until the end of the billing period and can be given to someone else.</p>
                    </>
                )}
                {error && <p className="text-sm text-[#DF5B59] bg-red-50 border border-red-100 rounded-lg px-3 py-2.5">{error}</p>}
            </div>
        </Modal>
    );
};

// ── Member Row ──────────────────────────────────────────────────────────────

interface PermissionProps {
    /** Signed-in user may change seats, financials and licence scope (admin/director). */
    canManage: boolean;
    licenses: License[];
    seatPriceCents: number;
    /** Busy flag for this row's seat switch. */
    seatBusy: boolean;
    onSeatToggle: (profile: TrimmerProfile, enable: boolean) => void;
    onPermissions: (profile: TrimmerProfile, patch: { licenseScope?: string[] | null; canViewFinancials?: boolean; metrcWriteSeatRequested?: boolean }) => Promise<void>;
}

const MemberRow = ({
    profile,
    onUpdate,
    onSendInvite,
    onDelete,
    permissions,
}: {
    profile: TrimmerProfile;
    onUpdate: (id: string, updates: Partial<TrimmerProfile>) => Promise<void>;
    onSendInvite: (id: string) => Promise<InviteOutcome>;
    onDelete: (id: string) => Promise<void>;
    permissions: PermissionProps;
}) => {
    const [showActions, setShowActions] = useState(false);
    const [inviting, setInviting] = useState(false);
    const [inviteError, setInviteError] = useState<string | null>(null);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const [inviteUrl, setInviteUrl] = useState<string | null>(null);
    const [inviteOutcome, setInviteOutcome] = useState<InviteOutcome>({});
    const [copied, setCopied] = useState(false);
    const isInactive = profile.status === 'inactive';

    const handleInvite = async () => {
        setInviting(true);
        setInviteError(null);
        try {
            const outcome = await onSendInvite(profile.id);
            setInviteOutcome(outcome);
            if (outcome.inviteUrl) setInviteUrl(outcome.inviteUrl);
        } catch (err) {
            setInviteError(err instanceof Error ? err.message : 'Failed to send invite');
            setTimeout(() => setInviteError(null), 10000);
        } finally {
            setInviting(false);
        }
    };

    const handleCopyLink = async () => {
        if (!inviteUrl) return;
        await navigator.clipboard.writeText(inviteUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    const handleDelete = async () => {
        await onDelete(profile.id);
        setConfirmDelete(false);
    };

    const toggleStatus = () => {
        onUpdate(profile.id, { status: isInactive ? 'active' : 'inactive' });
    };

    const inviteStatusBadge = () => {
        if (inviteError) {
            return <span className="text-xs text-[#DF5B59]">{inviteError}</span>;
        }
        switch (profile.inviteStatus) {
            case 'pending':
                return (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#c07428]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#FA9E52]" />
                        Pending{profile.invitedAt && <span className="text-gray-400">&middot; {formatRelativeTime(profile.invitedAt)}</span>}
                    </span>
                );
            case 'accepted':
                return (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#2a8a54]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#3BB570]" />
                        Accepted
                    </span>
                );
            default:
                return profile.email
                    ? <span className="text-xs text-[#C0C0C0]">Not invited</span>
                    : <span className="text-xs text-[#C0C0C0]">&mdash;</span>;
        }
    };

    return (
        <>
            <tr
                className={`group border-b border-gray-100 hover:bg-gray-50/60 transition-colors ${isInactive ? 'opacity-50' : ''}`}
                onMouseEnter={() => setShowActions(true)}
                onMouseLeave={() => setShowActions(false)}
            >
                {/* Avatar + Name */}
                <td className="pl-5 pr-2 py-3">
                    <div className="flex items-center gap-3">
                        <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0 ${ROLE_BADGE[profile.role || 'technician'].bg} ${ROLE_BADGE[profile.role || 'technician'].color}`}>
                            {profile.name.charAt(0).toUpperCase()}
                        </div>
                        <InlineTextCell
                            value={profile.name}
                            placeholder="Name"
                            onSave={(val) => onUpdate(profile.id, { name: val })}
                        />
                    </div>
                </td>

                {/* Role */}
                <td className="px-3 py-3">
                    <InlineRoleCell
                        value={profile.role || 'technician'}
                        onSave={(role) => {
                            const updates: Partial<TrimmerProfile> = { role };
                            if (!showDepartments(role)) updates.departments = [];
                            onUpdate(profile.id, updates);
                        }}
                    />
                </td>

                {/* Departments */}
                <td className="px-3 py-3 hidden lg:table-cell">
                    <InlineDeptCell
                        role={profile.role || 'technician'}
                        departments={(profile.departments || []) as Department[]}
                        onSave={(depts) => onUpdate(profile.id, { departments: depts })}
                    />
                </td>

                {/* Email */}
                <td className="px-3 py-3 hidden md:table-cell">
                    <InlineTextCell
                        value={profile.email || ''}
                        placeholder="Add email"
                        onSave={(val) => onUpdate(profile.id, { email: val })}
                    />
                </td>

                {/* Metrc Writer seat · licence scope · financials */}
                <td className="px-3 py-3 hidden lg:table-cell">
                    <MetrcAccessCell profile={profile} permissions={permissions} />
                </td>

                {/* Invite Status */}
                <td className="px-3 py-3 hidden lg:table-cell">
                    {inviteStatusBadge()}
                </td>

                {/* Status */}
                <td className="px-3 py-3 hidden sm:table-cell">
                    <button
                        onClick={toggleStatus}
                        className={`text-xs px-2 py-0.5 rounded-full transition-colors ${
                            isInactive
                                ? 'bg-gray-100 text-gray-500 hover:bg-gray-200'
                                : 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100'
                        }`}
                    >
                        {isInactive ? 'Inactive' : 'Active'}
                    </button>
                </td>

                {/* Actions */}
                <td className="px-3 py-3 text-right">
                    <div className={`flex items-center justify-end gap-1 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 ${showActions ? 'sm:opacity-100' : ''}`}>
                        {/* Send / Resend invite */}
                        <button
                            onClick={handleInvite}
                            disabled={!profile.email || inviting}
                            title={inviteError || (!profile.email ? 'Add an email to send invite' : profile.inviteStatus === 'pending' ? 'Resend invite' : 'Send invite')}
                            className={`p-1.5 rounded-md transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${
                                inviteError ? 'text-[#DF5B59] bg-red-50' : inviting ? 'text-blue-400 animate-pulse' : 'text-gray-400 hover:text-blue-600 hover:bg-blue-50'
                            }`}
                        >
                            <Send size={14} />
                        </button>

                        {/* Toggle active/inactive */}
                        <button
                            onClick={toggleStatus}
                            title={isInactive ? 'Activate' : 'Deactivate'}
                            className="p-1.5 rounded-md text-gray-400 hover:text-amber-600 hover:bg-amber-50 transition-colors"
                        >
                            {isInactive ? <UserCheck size={14} /> : <UserX size={14} />}
                        </button>

                        {/* Delete */}
                        <button
                            onClick={() => setConfirmDelete(true)}
                            title="Remove member"
                            className="p-1.5 rounded-md text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        >
                            <Trash2 size={14} />
                        </button>
                    </div>
                </td>
            </tr>

            {confirmDelete && (
                <tr>
                    <td colSpan={8}>
                        <Modal
                            title="Remove Team Member"
                            contentClassName="delete-modal"
                            onClose={() => setConfirmDelete(false)}
                            footer={
                                <div className="flex items-center gap-2 justify-end">
                                    <button className="btn-cancel" onClick={() => setConfirmDelete(false)}>Cancel</button>
                                    <button className="btn-delete-confirm" onClick={handleDelete}>Remove</button>
                                </div>
                            }
                        >
                            <p className="text-sm text-gray-600">
                                Are you sure you want to remove <strong>{profile.name}</strong> from the team? This action cannot be undone.
                            </p>
                        </Modal>
                    </td>
                </tr>
            )}

            {inviteUrl && (
                <tr>
                    <td colSpan={8}>
                        <Modal
                            title="Invite Link"
                            titleIcon={<Mail size={20} className="text-emerald-500" />}
                            contentClassName="creation-modal"
                            onClose={() => setInviteUrl(null)}
                            footer={
                                <div className="flex items-center gap-2 justify-end">
                                    <button className="btn-cancel" onClick={() => setInviteUrl(null)}>Done</button>
                                    <button className="btn-primary" onClick={handleCopyLink}>
                                        {copied ? <><CheckCircle size={14} /> Copied</> : <><Copy size={14} /> Copy Link</>}
                                    </button>
                                </div>
                            }
                        >
                            <div className="space-y-3">
                                <InviteDeliveryNote email={profile.email} emailed={inviteOutcome.emailed} emailError={inviteOutcome.emailError} />
                                <p className="text-sm text-gray-600">
                                    The link lets <strong>{profile.name}</strong> set their password. It expires in 7 days.
                                </p>
                                <div
                                    onClick={handleCopyLink}
                                    className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5 break-all cursor-pointer hover:bg-gray-100 transition-colors select-all"
                                >
                                    {inviteUrl}
                                </div>
                            </div>
                        </Modal>
                    </td>
                </tr>
            )}
        </>
    );
};

/**
 * One member's Metrc access: the Writer seat switch, which licences they see
 * and whether they see money. Read-only below director; technicians without
 * a seat are labelled free so nobody goes hunting for a charge.
 */
const MetrcAccessCell = ({ profile, permissions }: { profile: TrimmerProfile; permissions: PermissionProps }) => {
    const { canManage, licenses, seatPriceCents, seatBusy, onSeatToggle, onPermissions } = permissions;
    const role = profile.role || 'technician';
    const seated = profile.metrcWriteSeat === true;
    const requested = !seated && profile.metrcWriteSeatRequested === true;
    const hasSignIn = Boolean(profile.userId);
    const financials = alwaysSeesFinancials(role) || profile.canViewFinancials === true;
    const [financialsBusy, setFinancialsBusy] = useState(false);

    const seatLabel = seated
        ? `Metrc Writer (${formatSeatPrice(seatPriceCents)}/mo)`
        : requested
            ? 'Metrc Writer seat reserved — granted when they sign in'
            : hasSignIn
                ? `Give ${profile.name} a Metrc Writer seat (${formatSeatPrice(seatPriceCents)}/mo)`
                : `Reserve a Metrc Writer seat for ${profile.name} (charged once they sign in)`;

    const toggleFinancials = async () => {
        setFinancialsBusy(true);
        try { await onPermissions(profile, { canViewFinancials: !financials }); } finally { setFinancialsBusy(false); }
    };

    return (
        <div className="flex flex-col gap-1.5 min-w-[150px]">
            <div className="flex items-center gap-2">
                <Switch
                    on={seated || requested}
                    disabled={!canManage}
                    busy={seatBusy}
                    label={seatLabel}
                    onChange={() => onSeatToggle(profile, !(seated || requested))}
                />
                {seated ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#2a8a54]" title={profile.metrcSeatGrantedAt ? `Seat since ${formatDate(profile.metrcSeatGrantedAt)}` : undefined}>
                        <ShieldCheck size={12} /> Metrc Writer <span className="font-normal text-gray-400">{formatSeatPrice(seatPriceCents)}/mo</span>
                    </span>
                ) : requested ? (
                    <span className="text-[11px] font-medium text-[#c07428]" title="The seat is assigned, and billed, once they accept their invite">Writer on sign-in</span>
                ) : (
                    <span className="text-[11px] text-[#959595]" title="Reading the Metrc mirror, tasks and floor work cost nothing">
                        {role === 'technician' ? 'Floor / task user · Free' : 'Read-only · Free'}
                    </span>
                )}
            </div>
            <div className="flex items-center gap-2">
                <Switch
                    on={financials}
                    disabled={!canManage || alwaysSeesFinancials(role)}
                    busy={financialsBusy}
                    label={alwaysSeesFinancials(role) ? `${ROLE_LABELS[role]}s always see financials` : financials ? 'Can see prices and invoices' : 'Prices and invoices hidden'}
                    onChange={toggleFinancials}
                />
                <span className={`inline-flex items-center gap-1 text-[11px] ${financials ? 'text-gray-600' : 'text-[#959595]'}`}>
                    <DollarSign size={11} /> Financials
                </span>
            </div>
            <InlineLicenseScopeCell
                scope={profile.licenseScope ?? null}
                licenses={licenses}
                canEdit={canManage}
                onSave={(scope) => { void onPermissions(profile, { licenseScope: scope }); }}
            />
        </div>
    );
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface InviteOutcome {
    inviteUrl?: string;
    emailed?: boolean;
    emailError?: string;
}

/** What happened to the invite email, for the link dialogs. */
const InviteDeliveryNote = ({ email, emailed, emailError }: { email?: string | null; emailed?: boolean; emailError?: string }) =>
    emailed ? (
        <p className="text-sm text-[#2a8a54]">Invite emailed to <strong>{email}</strong>. You can also share the link below.</p>
    ) : (
        <p className="text-sm text-[#c07428]">
            The invite email was not sent{emailError ? ` (${emailError})` : ''}. Share the link below with them yourself.
        </p>
    );

// ── Add Member Modal ────────────────────────────────────────────────────────

const AddMemberModal = ({
    onClose,
    onSubmit,
}: {
    onClose: () => void;
    onSubmit: (name: string, role: TeamRole, email?: string, departments?: Department[]) => Promise<InviteOutcome & { inviteError?: string }>;
}) => {
    const [name, setName] = useState('');
    const [role, setRole] = useState<TeamRole>('technician');
    const [email, setEmail] = useState('');
    const [departments, setDepartments] = useState<Department[]>([]);
    const [saving, setSaving] = useState(false);
    const [inviteUrl, setInviteUrl] = useState<string | null>(null);
    const [inviteOutcome, setInviteOutcome] = useState<InviteOutcome>({});
    const [inviteError, setInviteError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);
    const emailInvalid = email.trim() !== '' && !EMAIL_RE.test(email.trim());
    const nameLooksLikeEmail = EMAIL_RE.test(name.trim());

    useEffect(() => { nameRef.current?.focus(); }, []);

    const handleSubmit = async () => {
        if (!name.trim() || emailInvalid) return;
        setSaving(true);
        try {
            const depts = showDepartments(role) ? departments : [];
            const result = await onSubmit(name.trim(), role, email.trim() || undefined, depts);
            if (result.inviteUrl) {
                setInviteOutcome(result);
                setInviteUrl(result.inviteUrl);
            } else if (result.inviteError) {
                setInviteError(result.inviteError);
            } else {
                onClose();
            }
        } finally {
            setSaving(false);
        }
    };

    const handleCopyLink = async () => {
        if (!inviteUrl) return;
        await navigator.clipboard.writeText(inviteUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    // Member saved but the invite didn't go out: say so instead of closing.
    if (inviteError) {
        return (
            <Modal
                title="Member Added — Invite Not Sent"
                contentClassName="creation-modal"
                titleIcon={<Mail size={20} className="text-amber-500" />}
                onClose={onClose}
                footer={
                    <div className="flex items-center gap-2 justify-end">
                        <button className="btn-cancel" onClick={onClose}>Done</button>
                    </div>
                }
            >
                <div className="space-y-3">
                    <p className="text-sm text-gray-600">
                        <strong>{name}</strong> was added as <strong>{ROLE_LABELS[role]}</strong>, but the invite to <strong>{email}</strong> could not be sent:
                    </p>
                    <p className="text-sm text-[#DF5B59] bg-red-50 border border-red-100 rounded-lg px-3 py-2.5">{inviteError}</p>
                    <p className="text-xs text-gray-500">They can still sign in with this email and will join the team. Use the send-invite button on their row to retry.</p>
                </div>
            </Modal>
        );
    }

    // After invite is generated, show the link view
    if (inviteUrl) {
        return (
            <Modal
                title={inviteOutcome.emailed ? 'Invite Sent' : 'Invite Link'}
                contentClassName="creation-modal"
                titleIcon={<Mail size={20} className="text-emerald-500" />}
                onClose={onClose}
                footer={
                    <div className="flex items-center gap-2 justify-end">
                        <button className="btn-cancel" onClick={onClose}>Done</button>
                        <button className="btn-primary" onClick={handleCopyLink}>
                            {copied ? <><CheckCircle size={14} /> Copied</> : <><Copy size={14} /> Copy Link</>}
                        </button>
                    </div>
                }
            >
                <div className="space-y-3">
                    <p className="text-sm text-gray-600">
                        <strong>{name}</strong> has been added as <strong>{ROLE_LABELS[role]}</strong>. The link lets them set their password and expires in 7 days.
                    </p>
                    <InviteDeliveryNote email={email.trim()} emailed={inviteOutcome.emailed} emailError={inviteOutcome.emailError} />
                    <div
                        onClick={handleCopyLink}
                        className="text-xs text-gray-500 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2.5 break-all cursor-pointer hover:bg-gray-100 transition-colors select-all"
                    >
                        {inviteUrl}
                    </div>
                </div>
            </Modal>
        );
    }

    return (
        <Modal
            title="Add Team Member"
            contentClassName="creation-modal"
            titleIcon={<Users size={20} className="text-emerald-500" />}
            onClose={onClose}
            footer={
                <div className="flex items-center gap-2 justify-end">
                    <button className="btn-cancel" onClick={onClose}>Cancel</button>
                    <button
                        className="btn-primary"
                        disabled={!name.trim() || emailInvalid || saving}
                        onClick={handleSubmit}
                    >
                        {saving ? (email ? 'Adding & inviting...' : 'Adding...') : 'Add Member'}
                    </button>
                </div>
            }
        >
            <div className="space-y-4">
                <div className="field">
                    <label className="field-label">Name <span className="text-red-400">*</span></label>
                    <input
                        ref={nameRef}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleSubmit(); }}
                        placeholder="Full name"
                        className="field-input"
                    />
                    {nameLooksLikeEmail && <p className="field-hint text-[#c07428]">That looks like an email address. Put the person's name here and the email below.</p>}
                </div>
                <div className="field">
                    <label className="field-label">Role</label>
                    <select
                        value={role}
                        onChange={(e) => { setRole(e.target.value as TeamRole); if (!showDepartments(e.target.value as TeamRole)) setDepartments([]); }}
                        className="field-input"
                    >
                        {(Object.keys(ROLE_LABELS) as TeamRole[]).map((r) => (
                            <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                        ))}
                    </select>
                </div>
                {showDepartments(role) && (
                    <div className="field">
                        <label className="field-label">Departments</label>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                            {ALL_DEPARTMENTS.map((dept) => {
                                const selected = departments.includes(dept);
                                return (
                                    <button
                                        key={dept}
                                        type="button"
                                        onClick={() => setDepartments(selected ? departments.filter(d => d !== dept) : [...departments, dept])}
                                        className={`text-xs font-medium px-2.5 py-1 rounded-md border transition-colors ${
                                            selected
                                                ? 'bg-[#3BB570]/8 text-[#2a8a54] border-[#3BB570]/20'
                                                : 'bg-white text-[#959595] border-[#EBEBEB] hover:border-[#C0C0C0]'
                                        }`}
                                    >
                                        {DEPARTMENT_LABELS[dept]}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}
                <div className="field">
                    <label className="field-label">Email</label>
                    <input
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleSubmit(); }}
                        placeholder="email@company.com"
                        type="email"
                        className="field-input"
                    />
                    <p className={`field-hint ${emailInvalid ? 'text-[#DF5B59]' : ''}`}>
                        {emailInvalid ? 'Not a valid email address' : email.trim() ? 'An invite link will be generated for this user' : 'Add email to generate an invite link'}
                    </p>
                </div>
            </div>
        </Modal>
    );
};

// ── Sortable Header ─────────────────────────────────────────────────────────

type SortField = 'name' | 'role' | 'email' | 'inviteStatus' | 'status' | 'createdAt';

const SortableHeader = ({
    label,
    field,
    activeSort,
    sortDir,
    onSort,
    className = '',
}: {
    label: string;
    field: SortField;
    activeSort: SortField | null;
    sortDir: 'asc' | 'desc';
    onSort: (field: SortField) => void;
    className?: string;
}) => {
    const isActive = activeSort === field;
    return (
        <th
            className={`px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider cursor-pointer select-none hover:text-gray-700 transition-colors ${className}`}
            onClick={() => onSort(field)}
        >
            <div className="flex items-center gap-1">
                {label}
                {isActive ? (
                    sortDir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />
                ) : (
                    <ChevronsUpDown size={12} className="opacity-0 group-hover/th:opacity-50" />
                )}
            </div>
        </th>
    );
};

// ── Main Dashboard ──────────────────────────────────────────────────────────

interface TeamDashboardProps {
    profiles: TrimmerProfile[];
    onReload: () => void;
}

export const TeamDashboard: React.FC<TeamDashboardProps> = ({ profiles, onReload }) => {
    const { user } = useAuth();
    const canManage = canManageSeats(user?.role);
    const [showAddModal, setShowAddModal] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [activeFilters, setActiveFilters] = useState<Record<string, string[]>>({ role: [], status: [], invite: [] });
    const [sortField, setSortField] = useState<SortField | null>(null);
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

    // ── Metrc seats, licences ───────────────────────────────────────────────
    const [seats, setSeats] = useState<MetrcSeatSummary | null>(null);
    const [licenses, setLicenses] = useState<License[]>([]);
    const [seatChange, setSeatChange] = useState<SeatChange | null>(null);
    const [seatBusyId, setSeatBusyId] = useState<string | null>(null);
    const [seatError, setSeatError] = useState<string | null>(null);
    const [rowError, setRowError] = useState<string | null>(null);
    const seatPriceCents = seats?.seatPriceCents ?? METRC_SEAT.priceCents;

    const reloadSeats = useCallback(async () => { setSeats(await getMetrcSeats()); }, []);
    useEffect(() => {
        void reloadSeats();
        apiService.getAllLicenses().then(setLicenses).catch(() => setLicenses([]));
    }, [reloadSeats]);

    const describeError = (err: unknown) => {
        if (isMetrcSeatsError(err)) {
            if (err.code === 'PAYMENT_METHOD_REQUIRED' || err.code === 'TRIAL_EXPIRED' || err.code === 'SUBSCRIPTION_INACTIVE') {
                return `${err.message} Open Settings → Billing to fix this.`;
            }
            return err.message;
        }
        return err instanceof Error ? err.message : 'Something went wrong.';
    };

    /** Opens the confirmation (with a proration preview when a seat must be bought) or flips the request flag for members without a sign-in. */
    const handleSeatToggle = async (profile: TrimmerProfile, enable: boolean) => {
        setRowError(null);
        if (!profile.userId) {
            setSeatBusyId(profile.id);
            try {
                await updateTeamPermissions(profile.id, { metrcWriteSeatRequested: enable });
                onReload();
            } catch (err) {
                setRowError(describeError(err));
            } finally {
                setSeatBusyId(null);
            }
            return;
        }
        if (!enable) {
            setSeatChange({ profile, enable, preview: null });
            return;
        }
        setSeatBusyId(profile.id);
        try {
            const paid = seats?.paidSeats ?? 0;
            const assigned = seats?.assignedSeats ?? 0;
            const preview = assigned < paid ? null : await previewMetrcSeats(paid + 1);
            setSeatChange({ profile, enable, preview });
        } catch (err) {
            setRowError(describeError(err));
        } finally {
            setSeatBusyId(null);
        }
    };

    const confirmSeatChange = async () => {
        if (!seatChange?.profile.userId) return;
        setSeatBusyId(seatChange.profile.id);
        setSeatError(null);
        try {
            const result = await setMetrcSeat(seatChange.profile.userId, seatChange.enable);
            setSeats(result.seats);
            setSeatChange(null);
            onReload();
        } catch (err) {
            setSeatError(describeError(err));
        } finally {
            setSeatBusyId(null);
        }
    };

    const handlePermissions = async (profile: TrimmerProfile, patch: { licenseScope?: string[] | null; canViewFinancials?: boolean; metrcWriteSeatRequested?: boolean }) => {
        setRowError(null);
        try {
            await updateTeamPermissions(profile.id, patch);
            onReload();
        } catch (err) {
            setRowError(describeError(err));
        }
    };

    // ── Filter defs ─────────────────────────────────────────────────────────
    const roleFilter: FilterDef = {
        key: 'role',
        label: 'Role',
        multi: true,
        options: (Object.keys(ROLE_LABELS) as TeamRole[]).map(r => ({
            value: r,
            label: ROLE_LABELS[r],
            dot: ROLE_DOTS[r],
        })),
    };

    const statusFilter: FilterDef = {
        key: 'status',
        label: 'Status',
        multi: true,
        options: [
            { value: 'active', label: 'Active', dot: 'bg-[#3BB570]' },
            { value: 'inactive', label: 'Inactive', dot: 'bg-gray-400' },
        ],
    };

    const inviteFilter: FilterDef = {
        key: 'invite',
        label: 'Invite',
        multi: true,
        options: [
            { value: 'none', label: 'Not Invited', dot: 'bg-gray-300' },
            { value: 'pending', label: 'Pending', dot: 'bg-[#FA9E52]' },
            { value: 'accepted', label: 'Accepted', dot: 'bg-[#3BB570]' },
        ],
    };

    const teamSortOptions: SortOption[] = [
        { value: 'name', label: 'Name' },
        { value: 'role', label: 'Role' },
        { value: 'createdAt', label: 'Date Added' },
    ];

    // ── Filtering ───────────────────────────────────────────────────────────
    const filtered = profiles.filter(p => {
        if (searchQuery) {
            const q = searchQuery.toLowerCase();
            const name = p.name.toLowerCase();
            const email = (p.email || '').toLowerCase();
            if (!name.includes(q) && !email.includes(q)) return false;
        }

        const roleF = activeFilters.role || [];
        if (roleF.length > 0 && !roleF.includes(p.role || 'technician')) return false;

        const statusF = activeFilters.status || [];
        if (statusF.length > 0 && !statusF.includes(p.status)) return false;

        const inviteF = activeFilters.invite || [];
        if (inviteF.length > 0 && !inviteF.includes(p.inviteStatus || 'none')) return false;

        return true;
    });

    // ── Sorting ─────────────────────────────────────────────────────────────
    const sorted = sortField
        ? [...filtered].sort((a, b) => {
            let cmp = 0;
            switch (sortField) {
                case 'name': cmp = a.name.localeCompare(b.name); break;
                case 'role': cmp = (a.role || 'technician').localeCompare(b.role || 'technician'); break;
                case 'email': cmp = (a.email || '').localeCompare(b.email || ''); break;
                case 'status': cmp = a.status.localeCompare(b.status); break;
                case 'inviteStatus': cmp = (a.inviteStatus || 'none').localeCompare(b.inviteStatus || 'none'); break;
                case 'createdAt': cmp = (a.createdAt || '').localeCompare(b.createdAt || ''); break;
            }
            return sortDir === 'desc' ? -cmp : cmp;
        })
        : filtered;

    const handleSort = (field: SortField) => {
        if (sortField === field) {
            setSortDir(d => d === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortDir('asc');
        }
    };

    const handleFilterChange = (key: string, values: string[]) => {
        setActiveFilters(prev => ({ ...prev, [key]: values }));
    };

    const handleClearFilters = () => {
        setActiveFilters({ role: [], status: [], invite: [] });
    };

    const handleToolbarSort = (value: string | null, dir: 'asc' | 'desc') => {
        setSortField(value as SortField | null);
        setSortDir(dir);
    };

    // ── Actions ─────────────────────────────────────────────────────────────
    const handleAdd = async (name: string, role: TeamRole, email?: string, depts?: Department[]): Promise<InviteOutcome & { inviteError?: string }> => {
        const result = await apiService.addTrimmerProfile(name, role, email, depts);
        onReload();
        return { inviteUrl: result.inviteUrl, inviteError: result.inviteError, emailed: result.emailed, emailError: result.emailError };
    };

    const handleUpdate = async (id: string, updates: Partial<TrimmerProfile>) => {
        await apiService.updateTrimmerProfile(id, updates);
        onReload();
    };

    const handleSendInvite = async (id: string): Promise<InviteOutcome> => {
        const result = await apiService.sendTeamInvite(id);
        onReload();
        return { inviteUrl: result.inviteUrl, emailed: result.emailed, emailError: result.emailError };
    };

    const handleDelete = async (id: string) => {
        await apiService.deleteTrimmerProfile(id);
        onReload();
    };

    const hasActiveFilters = Object.values(activeFilters).some(v => v.length > 0);
    const seatedCount = profiles.filter(p => p.metrcWriteSeat).length;
    const permissionProps = (profile: TrimmerProfile): PermissionProps => ({
        canManage,
        licenses,
        seatPriceCents,
        seatBusy: seatBusyId === profile.id,
        onSeatToggle: handleSeatToggle,
        onPermissions: handlePermissions,
    });

    return (
        <div className="team-dashboard">
            {/* Seats strip */}
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-gray-700">
                    <ShieldCheck size={14} className="text-[#2a8a54]" />
                    Metrc Writer seats
                </span>
                <span className="text-gray-600">
                    {seats ? <>{seats.assignedSeats} assigned · {seats.paidSeats} paid</> : <>{seatedCount} assigned</>}
                    <span className="text-gray-400"> · {formatSeatPrice(seatPriceCents)}/mo each</span>
                </span>
                {seats && seats.paidSeats > seats.assignedSeats && (
                    <span className="text-[#c07428]">{seats.paidSeats - seats.assignedSeats} paid seat{seats.paidSeats - seats.assignedSeats === 1 ? '' : 's'} unassigned</span>
                )}
                {seats && !seats.syncBillable && (
                    <span className="text-[#DF5B59]" title={seats.syncBillableReason}>Metrc sync paused until a seat is added</span>
                )}
                <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-[#3BB570]/20 bg-[#3BB570]/8 px-2.5 py-0.5 font-semibold text-[#2a8a54]" title="Anyone can read the Metrc mirror, run tasks and work the floor without a seat">
                    Floor / task users: Free
                </span>
                {!canManage && <span className="basis-full text-gray-400">Only a director or admin can change seats, financials or licence scope.</span>}
                {rowError && <span className="basis-full text-[#DF5B59]">{rowError}</span>}
            </div>

            {/* Filters */}
            <FilterToolbar
                search={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Search members..."
                filters={[roleFilter, statusFilter, inviteFilter]}
                activeFilters={activeFilters}
                onFilterChange={handleFilterChange}
                onClearFilters={handleClearFilters}
                sortOptions={teamSortOptions}
                activeSort={sortField}
                sortDir={sortDir}
                onSortChange={handleToolbarSort}
                trailing={
                    <button
                        type="button"
                        className="btn-new-batch"
                        onClick={() => setShowAddModal(true)}
                    >
                        <Plus size={20} />
                        Add Member
                    </button>
                }
            />

            {/* Content */}
            {sorted.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-emerald-50 to-green-50 flex items-center justify-center mb-4 shadow-sm">
                        <Users size={28} className="text-emerald-400" />
                    </div>
                    <h3 className="text-base font-semibold text-gray-600 mb-1">
                        {searchQuery || hasActiveFilters ? 'No matching members' : 'No team members yet'}
                    </h3>
                    <p className="text-sm text-gray-400 max-w-xs mb-4">
                        {searchQuery || hasActiveFilters
                            ? 'Try adjusting your search or filters.'
                            : 'Add your first team member to get started.'}
                    </p>
                    {!searchQuery && !hasActiveFilters && (
                        <button
                            onClick={() => setShowAddModal(true)}
                            className="btn-new-batch px-4 py-2 text-sm"
                        >
                            <Plus size={16} />
                            Add First Member
                        </button>
                    )}
                </div>
            ) : (
                <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
                    <table className="w-full min-w-[640px]">
                        <thead>
                            <tr className="border-b border-gray-200 bg-gray-50/50">
                                <SortableHeader label="Name" field="name" activeSort={sortField} sortDir={sortDir} onSort={handleSort} className="pl-5" />
                                <SortableHeader label="Role" field="role" activeSort={sortField} sortDir={sortDir} onSort={handleSort} />
                                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider hidden lg:table-cell">Departments</th>
                                <SortableHeader label="Email" field="email" activeSort={sortField} sortDir={sortDir} onSort={handleSort} className="hidden md:table-cell" />
                                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider hidden lg:table-cell">Metrc &amp; access</th>
                                <SortableHeader label="Invite" field="inviteStatus" activeSort={sortField} sortDir={sortDir} onSort={handleSort} className="hidden lg:table-cell" />
                                <SortableHeader label="Status" field="status" activeSort={sortField} sortDir={sortDir} onSort={handleSort} className="hidden sm:table-cell" />
                                <th className="px-3 py-3 w-28" />
                            </tr>
                        </thead>
                        <tbody>
                            {sorted.map(profile => (
                                <MemberRow
                                    key={profile.id}
                                    profile={profile}
                                    onUpdate={handleUpdate}
                                    onSendInvite={handleSendInvite}
                                    onDelete={handleDelete}
                                    permissions={permissionProps(profile)}
                                />
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {showAddModal && (
                <AddMemberModal
                    onClose={() => setShowAddModal(false)}
                    onSubmit={handleAdd}
                />
            )}

            {seatChange && (
                <SeatChangeModal
                    change={seatChange}
                    seatPriceCents={seatPriceCents}
                    busy={seatBusyId === seatChange.profile.id}
                    error={seatError}
                    onConfirm={confirmSeatChange}
                    onClose={() => { if (seatBusyId === null) { setSeatChange(null); setSeatError(null); } }}
                />
            )}
        </div>
    );
};

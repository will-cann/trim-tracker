import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, KeyRound, Loader2, LogIn, Pause, Play, RefreshCw, ShieldCheck, Unplug, UserRound } from 'lucide-react';
import { apiService } from '../../services/apiService';
import { connectPersonalMetrc, disconnectPersonalMetrc } from '../../services/metrcSeatsApi';
import type { MetrcConnectionResponse, MetrcConnectionScope, MetrcConnectionStatus, MetrcConnectRequest } from '../../../shared/manifest/metrcConnection';
import type { T3Mode } from '../../../shared/manifest/t3';
import { hostNeedsEmail, hostNeedsOtpSeed, METRC_HOSTS, metrcLoginProblem } from '../../../shared/manifest/metrcHosts';

/**
 * Settings → Metrc: connect a facility's own Track & Trace Tools (T3) key, see
 * what it is bound to, and manage it. The key is sent once and never shown
 * again; the server keeps it encrypted and only uses it for Metrc calls.
 *
 * Two cards:
 *  - Company read sync — the shared key the 15-minute mirror and the picker's
 *    reads run on. Not connected (the form — a Metrc login when the server can
 *    have T3 mint the key, else how to get a key and paste it), connected with
 *    a stored key (licences, mode, pause / re-check / replace / remove), or
 *    connected by the deploy's own configuration (read-only summary).
 *  - Your Metrc writer login — the signed-in person's own connection, which
 *    their Metrc writes (transfer submits etc.) are made under so Metrc's
 *    audit trail names them. Shown when the server reports seat facts
 *    (plan §2.7); needs a paid Metrc Writer seat unless billing is bypassed.
 */

interface Props {
    status: MetrcConnectionStatus;
    /** Called with the refreshed status after any change, so the sync panel can follow. */
    onChange: (next: MetrcConnectionStatus) => void;
}

const T3_DASH = 'https://dash.trackandtrace.tools';
const T3_KEY_PAGE = 'https://api.trackandtrace.tools/v2/pages/secret-key';

const MODE_LABEL: Record<T3Mode, string> = { 'read-only': 'Read-only', sandbox: 'Sandbox', live: 'Transfers allowed' };
const MODE_HELP: Record<T3Mode, string> = {
    'read-only': 'NeuroCann reads Metrc and validates transfers, and never writes. Recommended to start.',
    sandbox: "Every call goes to Metrc's sandbox host; nothing touches production inventory.",
    live: 'The manifest picker may submit a transfer to Metrc after a director confirms it. Reads are unchanged.',
};

const ago = (iso: string | null | undefined): string => {
    if (!iso) return 'never';
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
};

const fmtExact = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '');

type Tone = 'ok' | 'error' | 'warn';
const Message: React.FC<{ tone: Tone; children: React.ReactNode }> = ({ tone, children }) => (
    <div className={`sync-message ${tone === 'error' ? 'sync-message--error' : tone === 'warn' ? 'sync-message--warn' : 'sync-message--ok'}`} role={tone === 'error' ? 'alert' : 'status'}>
        {children}
    </div>
);

export const MetrcConnectionSection: React.FC<Props> = ({ status, onChange }) => {
    const [busy, setBusy] = useState<string | null>(null);
    const [message, setMessage] = useState<{ tone: Tone; text: string } | null>(null);
    const [warnings, setWarnings] = useState<string[]>([]);
    const [replacing, setReplacing] = useState(false);

    const apply = (res: MetrcConnectionResponse, okText?: string) => {
        const { warnings: w, ...next } = res;
        setWarnings(w);
        onChange(next);
        if (okText) setMessage({ tone: 'ok', text: okText });
    };

    const run = async (label: string, action: () => Promise<MetrcConnectionResponse>, okText?: string) => {
        setBusy(label);
        setMessage(null);
        try {
            apply(await action(), okText);
            return true;
        } catch (err) {
            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Something went wrong.' });
            return false;
        } finally {
            setBusy(null);
        }
    };

    const conn = status.connection;

    return (
        <div className="metrc-connection">
            <div className="settings-section-header">
                <div>
                    <h3 className="settings-section-title">Metrc</h3>
                    <p className="settings-section-desc">
                        Connect your Metrc license through Track &amp; Trace Tools (T3). NeuroCann mirrors items, strains, locations, packages,
                        plant batches, harvests and plants every 15 minutes, keeps your notes and health flags as yours, and writes nothing
                        back unless you allow it.
                    </p>
                </div>
                {status.connected && (
                    <span className="sync-status" style={{ color: '#3BB570' }}>
                        <CheckCircle2 size={14} /> Connected
                    </span>
                )}
            </div>

            {message && <Message tone={message.tone}>{message.text}</Message>}
            {warnings.map(w => (
                <Message key={w} tone="warn"><AlertTriangle size={14} className="inline-block mr-1 -mt-0.5" />{w}</Message>
            ))}

            {hasSeatFacts(status) && (
                <div className="metrc-conn-label mt-2 mb-1" title="The shared key the 15-minute mirror and the picker's reads run on. Writes never use it for seated writers.">
                    Company read sync
                </div>
            )}

            {status.source === 'env' && status.env && (
                <section className="sync-panel">
                    <div className="sync-panel-head">
                        <h4 className="sync-panel-title"><ShieldCheck size={14} className="inline-block mr-1 -mt-0.5" />Connected by NeuroCann for this deploy</h4>
                        <span className="sync-panel-meta">{MODE_LABEL[status.env.mode]} · {MODE_HELP[status.env.mode]}</span>
                    </div>
                    <p className="text-sm text-gray-600">
                        This site carries your facility&apos;s T3 key in its own configuration, so there is nothing to connect here. To change the
                        mode or rotate the key, contact NeuroCann.
                    </p>
                </section>
            )}

            {conn && !replacing && (
                <ConnectedCard
                    status={status}
                    busy={busy}
                    onVerify={() => run('verify', () => apiService.updateMetrcConnection({ verify: true }), 'Checked with T3.')}
                    onMode={mode => run('mode', () => apiService.updateMetrcConnection({ mode }), mode === 'read-only' ? 'Connection is read-only again.' : `${MODE_LABEL[mode]}.`)}
                    onPause={() => run('pause', () => apiService.updateMetrcConnection({ status: conn.status === 'paused' ? 'active' : 'paused' }), conn.status === 'paused' ? 'Scheduled sync resumed.' : 'Scheduled sync paused. Sync now and dry runs still work.')}
                    onLicenses={syncLicenses => run('licenses', () => apiService.updateMetrcConnection({ syncLicenses }), syncLicenses === null ? 'Syncing every license.' : `Syncing ${syncLicenses.length} license${syncLicenses.length === 1 ? '' : 's'}.`)}
                    onReplace={() => { setReplacing(true); setMessage(null); }}
                    onDisconnect={async () => {
                        if (!window.confirm('Remove the Metrc connection? Everything already synced stays in NeuroCann; it just stops updating. You can connect again any time.')) return;
                        await run('disconnect', () => apiService.disconnectMetrc(), 'Metrc disconnected.');
                    }}
                />
            )}

            {status.source !== 'env' && (!conn || replacing) && (
                <ConnectForm
                    status={status}
                    scope="company"
                    replacing={replacing}
                    busy={busy === 'connect'}
                    onCancel={() => setReplacing(false)}
                    onSubmit={async req => {
                        const ok = await run(
                            'connect',
                            () => apiService.connectMetrc(req),
                            replacing ? 'Key replaced and checked with T3.' : 'Connected. Start with a dry run below to see what Metrc would change, then Sync now.',
                        );
                        if (ok) setReplacing(false);
                        return ok;
                    }}
                />
            )}

            {hasSeatFacts(status) && <PersonalCard status={status} busy={busy} run={run} />}
        </div>
    );
};

// ── Your Metrc writer login (scope = user) ─────────────────────────────────

/** Older servers don't report seat facts; then there is no personal card to show. */
const hasSeatFacts = (s: MetrcConnectionStatus) => s.canConnectPersonal !== undefined || s.metrcWriteSeat !== undefined || s.personal !== undefined;

const PersonalCard: React.FC<{
    status: MetrcConnectionStatus;
    busy: string | null;
    run: (label: string, action: () => Promise<MetrcConnectionResponse>, okText?: string) => Promise<boolean>;
}> = ({ status, busy, run }) => {
    const p = status.personal ?? null;
    const seat = status.metrcWriteSeat === true;
    const mayConnect = status.canConnectPersonal === true;
    const [open, setOpen] = useState(false);
    const [replacing, setReplacing] = useState(false);
    const anyBusy = busy !== null;

    return (
        <section className="sync-panel mt-4" aria-label="Your Metrc writer login">
            <div className="sync-panel-head">
                <h4 className="sync-panel-title">
                    <UserRound size={14} className="inline-block mr-1 -mt-0.5" />
                    Your Metrc writer login
                </h4>
                <span className="sync-panel-meta">
                    {seat
                        ? <span style={{ color: '#3BB570' }}><ShieldCheck size={12} className="inline-block mr-1 -mt-0.5" />Metrc Writer seat</span>
                        : mayConnect ? 'No seat · writes run under the company key' : 'No Metrc Writer seat'}
                </span>
            </div>
            <p className="text-sm text-gray-600">
                Metrc records every write under the login that made it. Writes you make through NeuroCann — submitting a transfer from the manifest picker,
                for instance — go out under <em>your</em> Metrc login, not the company&apos;s shared key. Reading the synced mirror and floor work need no seat.
            </p>

            {p && !replacing ? (
                <>
                    <div className="metrc-conn-grid mt-3">
                        <div>
                            <div className="metrc-conn-label">Login</div>
                            <div className="text-sm text-[#1A1A1A]">
                                {p.username ? <><span className="font-bold">{p.username}</span>{p.hostname ? <> on <span className="font-mono">{p.hostname}</span></> : null}</> : 'Key accepted'}
                            </div>
                            <p className="text-xs text-[#959595] mt-1">
                                key <span className="font-mono">…{p.keyHint}</span> · added {ago(p.createdAt)} · <span title={fmtExact(p.lastVerifiedAt)}>checked {ago(p.lastVerifiedAt)}</span>
                            </p>
                        </div>
                        <div>
                            <div className="metrc-conn-label">Mode</div>
                            <select
                                aria-label="Your connection mode"
                                value={p.mode}
                                onChange={e => run('personal-mode', () => apiService.updateMetrcConnection({ scope: 'user', mode: e.target.value as T3Mode }), `Your connection: ${MODE_LABEL[e.target.value as T3Mode]}.`)}
                                disabled={anyBusy}
                                className="field-input text-sm py-1"
                            >
                                <option value="read-only">{MODE_LABEL['read-only']}</option>
                                <option value="live">{MODE_LABEL.live}</option>
                                {p.mode === 'sandbox' && <option value="sandbox">{MODE_LABEL.sandbox}</option>}
                            </select>
                            {p.mode === 'read-only' && <p className="text-xs text-[#c07428] mt-1">Read-only: your writes will be refused until you allow transfers here.</p>}
                        </div>
                    </div>
                    {p.lastError && <Message tone="error"><span title={fmtExact(p.lastErrorAt)}>{p.lastError}</span></Message>}
                    {!seat && !mayConnect && <Message tone="warn">Your Metrc Writer seat has been removed, so this login is kept but not used. A director can assign a seat in Settings → Team.</Message>}
                    <div className="flex flex-wrap gap-2 mt-4">
                        <button onClick={() => run('personal-verify', () => apiService.updateMetrcConnection({ scope: 'user', verify: true }), 'Checked your login with T3.')} className="btn-cancel text-sm px-3 py-1.5" disabled={anyBusy}>
                            {busy === 'personal-verify' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Re-check
                        </button>
                        <button onClick={() => setReplacing(true)} className="btn-cancel text-sm px-3 py-1.5" disabled={anyBusy}>
                            <KeyRound size={14} /> Replace
                        </button>
                        <button
                            onClick={async () => {
                                if (!window.confirm('Remove your Metrc login from NeuroCann? You will not be able to write to Metrc through NeuroCann until you connect again.')) return;
                                await run('personal-disconnect', () => disconnectPersonalMetrc(), 'Your Metrc login was removed.');
                            }}
                            className="btn-cancel text-sm px-3 py-1.5 ml-auto"
                            disabled={anyBusy}
                            style={{ color: '#DF5B59' }}
                        >
                            {busy === 'personal-disconnect' ? <Loader2 size={14} className="animate-spin" /> : <Unplug size={14} />} Remove
                        </button>
                    </div>
                </>
            ) : !mayConnect ? (
                <div className="settings-empty mt-3">
                    <ShieldCheck size={18} className="inline-block mb-1" />
                    <div>
                        Writing to Metrc through NeuroCann needs a <strong>Metrc Writer seat</strong> ($20/mo per named user).
                        {status.canManage
                            ? <> Add one for yourself in <a href="/settings?section=billing" className="underline">Settings → Billing</a>, then assign it under Settings → Team.</>
                            : <> Ask a director to assign you one under Settings → Team.</>}
                    </div>
                </div>
            ) : !open && !replacing ? (
                <div className="mt-3">
                    <button type="button" className="btn-primary text-sm px-3 py-1.5" onClick={() => setOpen(true)} disabled={anyBusy}>
                        <LogIn size={14} /> Connect my Metrc login
                    </button>
                    {!seat && <p className="text-xs text-[#959595] mt-2">Optional for your account: without a personal login your writes go out under the company key.</p>}
                </div>
            ) : (
                <div className="mt-3">
                    <ConnectForm
                        status={status}
                        scope="user"
                        replacing={replacing}
                        busy={busy === 'personal-connect'}
                        onCancel={() => { setReplacing(false); setOpen(false); }}
                        onSubmit={async req => {
                            const ok = await run('personal-connect', () => connectPersonalMetrc(req), replacing ? 'Your Metrc login was replaced and checked with T3.' : 'Your Metrc login is connected. Your Metrc writes now go out under it.');
                            if (ok) { setReplacing(false); setOpen(false); }
                            return ok;
                        }}
                    />
                </div>
            )}
        </section>
    );
};

// ── Not connected: how to get a key, and the form ──────────────────────────

const STEPS: Array<{ title: string; body: React.ReactNode }> = [
    {
        title: 'Sign in to Track & Trace Tools with a Metrc login for your facility',
        body: (
            <>
                Create an account at <a href={T3_DASH} target="_blank" rel="noreferrer" className="underline">dash.trackandtrace.tools</a> and link the Metrc login.
                Use a view-only Metrc employee if you can: a T3 key can do everything that login can do in Metrc, so give it as little as possible.
            </>
        ),
    },
    {
        title: 'Add T3+',
        body: 'The Metrc data endpoints (packages, plants, harvests) need an active T3+ subscription with full API access. The free tier only exposes reports.',
    },
    {
        title: 'Generate a secret key and paste it here',
        body: (
            <>
                Open <a href={T3_KEY_PAGE} target="_blank" rel="noreferrer" className="underline">api.trackandtrace.tools/v2/pages/secret-key</a>, create a key and copy the whole value.
                The key is bound to that Metrc username and password; changing the password in Metrc invalidates it.
            </>
        ),
    },
];

type Method = 'login' | 'key';
const OTHER_HOST = '__other__';

const ConnectForm: React.FC<{
    status: MetrcConnectionStatus;
    /** 'company' is the shared sync key (director only); 'user' is the signed-in person's own writer login. */
    scope: MetrcConnectionScope;
    replacing: boolean;
    busy: boolean;
    onCancel: () => void;
    onSubmit: (req: MetrcConnectRequest) => Promise<boolean>;
}> = ({ status, scope, replacing, busy, onCancel, onSubmit }) => {
    const personal = scope === 'user';
    const existing = personal ? status.personal ?? null : status.connection;
    const id = (name: string) => (personal ? `personal-${name}` : name);
    const [method, setMethod] = useState<Method>(status.metrcLoginAvailable ? 'login' : 'key');
    const [apiKey, setApiKey] = useState('');
    const [show, setShow] = useState(false);
    const [hostChoice, setHostChoice] = useState(existing?.hostname ?? '');
    const [customHost, setCustomHost] = useState('');
    const [username, setUsername] = useState(existing?.username ?? '');
    const [password, setPassword] = useState('');
    const [email, setEmail] = useState('');
    const [otpSeed, setOtpSeed] = useState('');
    // A writer login exists to write, so it defaults to allowing transfers.
    const [mode, setMode] = useState<T3Mode>(existing?.mode ?? (personal ? 'live' : 'read-only'));
    const trimmed = apiKey.trim();
    const keyValid = trimmed.length >= 16 && !/\s/.test(trimmed);
    const hostname = hostChoice === OTHER_HOST ? customHost.trim().toLowerCase() : hostChoice;
    const loginValid = metrcLoginProblem({ username, password, hostname, email, otpSeed }) === null;
    const valid = method === 'login' ? loginValid : keyValid;

    if (!status.selfServeAvailable) {
        return (
            <div className="settings-empty">
                <KeyRound size={18} className="inline-block mb-1" />
                <div>This server cannot store Metrc keys yet. Ask NeuroCann to enable self-serve connections, or we can set your facility up directly.</div>
            </div>
        );
    }
    if (!personal && !status.canManage) {
        return (
            <div className="settings-empty">
                <KeyRound size={18} className="inline-block mb-1" />
                <div>A director or admin connects Metrc for the company. Once connected, everyone here sees the synced data.</div>
            </div>
        );
    }

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!valid || busy) return;
        const req: MetrcConnectRequest = method === 'login'
            ? {
                metrcLogin: {
                    username: username.trim(),
                    password,
                    hostname,
                    ...(hostNeedsEmail(hostname) ? { email: email.trim() } : {}),
                    ...(hostNeedsOtpSeed(hostname) ? { otpSeed: otpSeed.replace(/\s+/g, '') } : {}),
                },
                mode,
            }
            : { apiKey: trimmed, mode };
        const ok = await onSubmit(req);
        setPassword('');
        if (ok) setApiKey('');
    };

    const toggle = status.metrcLoginAvailable && (
        <button type="button" className="text-xs underline text-[#595959]" onClick={() => setMethod(m => (m === 'login' ? 'key' : 'login'))} disabled={busy}>
            {method === 'login' ? 'Have a T3 secret key already? Paste it instead' : 'Sign in with your Metrc login instead'}
        </button>
    );

    const formLabel = personal
        ? (replacing ? 'Replace your Metrc login' : 'Connect your Metrc login')
        : (replacing ? 'Replace Metrc key' : method === 'login' ? 'Sign in with Metrc' : 'Connect Metrc');

    return (
        <>
            {personal && method === 'login' && (
                <p className="text-sm text-[#595959] leading-relaxed mb-3">
                    <LogIn size={14} className="inline-block mr-1 -mt-0.5" />
                    Sign in with <strong>your own</strong> Metrc employee login — the one Metrc should show on the transfers you submit. It goes straight to
                    Track &amp; Trace Tools over TLS; NeuroCann never stores the password. Your T3 access is covered by your Metrc Writer seat.
                </p>
            )}
            {!personal && !replacing && method === 'key' && (
                <ol className="metrc-steps">
                    {STEPS.map((s, i) => (
                        <li key={s.title} className="metrc-step">
                            <span className="metrc-step-num">{i + 1}</span>
                            <div>
                                <div className="text-sm font-semibold text-[#1A1A1A]">{s.title}</div>
                                <p className="text-xs text-[#595959] leading-relaxed mt-0.5">{s.body}</p>
                            </div>
                        </li>
                    ))}
                </ol>
            )}
            {!personal && method === 'login' && (
                <p className="text-sm text-[#595959] leading-relaxed mb-3">
                    <LogIn size={14} className="inline-block mr-1 -mt-0.5" />
                    Sign in with the Metrc login for your facility (a view-only employee if you can). It goes straight to Track &amp; Trace Tools over TLS, the
                    same as signing in at dash.trackandtrace.tools; T3 keeps it encrypted and hands NeuroCann a key. NeuroCann never stores the password, and your
                    T3 access is covered by NeuroCann&apos;s subscription. Changing the Metrc password later means connecting again.
                </p>
            )}

            <form className="settings-add-form" onSubmit={submit} aria-label={formLabel}>
                {method === 'login' ? (
                    <div className="mb-3 grid gap-2 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                            <label htmlFor={id('metrc-host')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">Metrc state</label>
                            <select id={id('metrc-host')} value={hostChoice} onChange={e => setHostChoice(e.target.value)} className="field-input" disabled={busy}>
                                <option value="">Choose your state…</option>
                                {METRC_HOSTS.map(h => (
                                    <option key={h.hostname} value={h.hostname}>{h.state} ({h.hostname})</option>
                                ))}
                                <option value={OTHER_HOST}>Other Metrc host…</option>
                            </select>
                        </div>
                        {hostChoice === OTHER_HOST && (
                            <div className="sm:col-span-2">
                                <label htmlFor={id('metrc-host-custom')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">Metrc hostname</label>
                                <input id={id('metrc-host-custom')} value={customHost} onChange={e => setCustomHost(e.target.value)} placeholder="xx.metrc.com" className="field-input font-mono" spellCheck={false} disabled={busy} />
                            </div>
                        )}
                        <div>
                            <label htmlFor={id('metrc-username')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">Metrc username</label>
                            <input id={id('metrc-username')} value={username} onChange={e => setUsername(e.target.value)} autoComplete="username" spellCheck={false} className="field-input" disabled={busy} />
                        </div>
                        <div>
                            <label htmlFor={id('metrc-password')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">Metrc password</label>
                            <div className="flex gap-2">
                                <input id={id('metrc-password')} type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" className="field-input flex-1" disabled={busy} />
                                <button type="button" onClick={() => setShow(v => !v)} className="btn-cancel text-sm px-3 py-1.5" title={show ? 'Hide password' : 'Show password'} aria-label={show ? 'Hide password' : 'Show password'}>
                                    {show ? <EyeOff size={14} /> : <Eye size={14} />}
                                </button>
                            </div>
                        </div>
                        {hostNeedsEmail(hostname) && (
                            <div>
                                <label htmlFor={id('metrc-email')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">Metrc login email</label>
                                <input id={id('metrc-email')} type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" className="field-input" disabled={busy} />
                                <p className="text-xs text-[#959595] mt-1">Colorado asks for this as well.</p>
                            </div>
                        )}
                        {hostNeedsOtpSeed(hostname) && (
                            <div>
                                <label htmlFor={id('metrc-otp')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">Authenticator seed</label>
                                <input id={id('metrc-otp')} value={otpSeed} onChange={e => setOtpSeed(e.target.value)} autoComplete="off" spellCheck={false} className="field-input font-mono" disabled={busy} />
                                <p className="text-xs text-[#959595] mt-1">Michigan: the secret your authenticator app was set up with, not today&apos;s 6-digit code.</p>
                            </div>
                        )}
                    </div>
                ) : (
                    <>
                        <label htmlFor={id('metrc-key')} className="block text-sm font-semibold text-[#1A1A1A] mb-1">
                            {replacing ? 'New T3 secret key' : 'T3 secret key'}
                        </label>
                        <div className="flex gap-2 mb-1">
                            <input
                                id={id('metrc-key')}
                                type={show ? 'text' : 'password'}
                                value={apiKey}
                                onChange={e => setApiKey(e.target.value)}
                                placeholder="Paste the key from api.trackandtrace.tools"
                                autoComplete="off"
                                spellCheck={false}
                                className="field-input flex-1 font-mono text-xs"
                                disabled={busy}
                            />
                            <button type="button" onClick={() => setShow(v => !v)} className="btn-cancel text-sm px-3 py-1.5" title={show ? 'Hide key' : 'Show key'} aria-label={show ? 'Hide key' : 'Show key'}>
                                {show ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                        </div>
                        <p className="text-xs text-[#959595] mb-3">Sent once over TLS and stored encrypted. It is never shown again, and it never reaches the browser after this.</p>
                    </>
                )}

                <fieldset className="mb-3">
                    <legend className="text-sm font-semibold text-[#1A1A1A] mb-1">What NeuroCann may do with it</legend>
                    {(['read-only', 'live'] as T3Mode[]).map(m => (
                        <label key={m} className="flex items-start gap-2 text-sm text-[#1A1A1A] mb-1.5 cursor-pointer select-none">
                            <input type="radio" name={id('metrc-mode')} value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-0.5" disabled={busy} />
                            <span>
                                <span className="font-medium">{MODE_LABEL[m]}</span>
                                <span className="block text-xs text-[#595959]">{MODE_HELP[m]}</span>
                            </span>
                        </label>
                    ))}
                </fieldset>

                <div className="flex items-center gap-2 flex-wrap">
                    <button type="submit" disabled={!valid || busy} className="btn-primary text-sm px-3 py-1.5">
                        {busy
                            ? <><Loader2 size={14} className="animate-spin" /> {method === 'login' ? 'Signing in through T3…' : 'Checking with T3…'}</>
                            : replacing ? (method === 'login' ? 'Replace with this login' : 'Replace key') : personal ? (method === 'login' ? 'Connect my Metrc login' : 'Connect my key') : method === 'login' ? 'Sign in with Metrc' : 'Connect Metrc'}
                    </button>
                    {(replacing || personal) && <button type="button" onClick={onCancel} className="btn-cancel text-sm px-3 py-1.5" disabled={busy}>Cancel</button>}
                    {!busy && !replacing && method === 'key' && (
                        <span className="text-xs text-[#959595]">We check the key with T3 before saving. Nothing syncs until you run it.</span>
                    )}
                    {toggle && <span className="ml-auto">{toggle}</span>}
                </div>
            </form>
        </>
    );
};

// ── Connected with a stored key ────────────────────────────────────────────

const ConnectedCard: React.FC<{
    status: MetrcConnectionStatus;
    busy: string | null;
    onVerify: () => void;
    onMode: (mode: T3Mode) => void;
    onPause: () => void;
    onLicenses: (syncLicenses: string[] | null) => void;
    onReplace: () => void;
    onDisconnect: () => void;
}> = ({ status, busy, onVerify, onMode, onPause, onLicenses, onReplace, onDisconnect }) => {
    const c = status.connection!;
    const canManage = status.canManage;
    const anyBusy = busy !== null;
    const selected = new Set(c.syncLicenses ?? c.licenses.map(l => l.licenseNumber));
    const stale = !status.connected;

    const toggleLicense = (license: string) => {
        const next = new Set(selected);
        if (next.has(license)) next.delete(license); else next.add(license);
        if (next.size === 0) return;
        const all = c.licenses.every(l => next.has(l.licenseNumber));
        onLicenses(all ? null : [...next]);
    };

    return (
        <section className="sync-panel">
            <div className="sync-panel-head">
                <h4 className="sync-panel-title">
                    {stale ? <AlertTriangle size={14} className="inline-block mr-1 -mt-0.5" style={{ color: '#DF5B59' }} /> : <KeyRound size={14} className="inline-block mr-1 -mt-0.5" />}
                    {c.username ? <><span className="font-bold">{c.username}</span>{c.hostname ? <> on <span className="font-mono">{c.hostname}</span></> : null}</> : 'Metrc connection'}
                </h4>
                <span className="sync-panel-meta">
                    key <span className="font-mono">…{c.keyHint}</span>
                    {' · '}added {ago(c.createdAt)}{c.createdByName ? ` by ${c.createdByName}` : ''}
                    {' · '}<span title={fmtExact(c.lastVerifiedAt)}>checked {ago(c.lastVerifiedAt)}</span>
                    {' · '}<span title={fmtExact(c.lastSyncedAt)}>last sync {ago(c.lastSyncedAt)}</span>
                </span>
            </div>

            {stale && <Message tone="error">The stored key can no longer be read on this server. Replace it to reconnect.</Message>}
            {c.lastError && !stale && (
                <Message tone="error"><span title={fmtExact(c.lastErrorAt)}>{c.lastError}</span></Message>
            )}
            {c.hasT3plus === false && (
                <Message tone="warn">No active T3+ subscription on this account. The sync needs T3+ to read Metrc data.</Message>
            )}
            {c.status === 'paused' && (
                <Message tone="warn">Scheduled sync is paused. Sync now and dry runs still work.</Message>
            )}

            <div className="metrc-conn-grid">
                <div>
                    <div className="metrc-conn-label">Subscription</div>
                    <div className="text-sm text-[#1A1A1A]">
                        {c.hasT3plus === null ? 'Unknown' : c.hasT3plus ? `T3+ active${c.subscriptionTier ? ` (${c.subscriptionTier})` : ''}` : 'T3+ missing'}
                        {c.apiAccessLevel ? <span className="text-[#959595]"> · API access {c.apiAccessLevel}</span> : null}
                    </div>
                </div>
                <div>
                    <div className="metrc-conn-label">Mode</div>
                    {canManage ? (
                        <select
                            aria-label="Connection mode"
                            value={c.mode}
                            onChange={e => onMode(e.target.value as T3Mode)}
                            disabled={anyBusy}
                            className="field-input text-sm py-1"
                        >
                            <option value="read-only">{MODE_LABEL['read-only']}</option>
                            <option value="live">{MODE_LABEL.live}</option>
                            {c.mode === 'sandbox' && <option value="sandbox">{MODE_LABEL.sandbox}</option>}
                        </select>
                    ) : (
                        <div className="text-sm text-[#1A1A1A]">{MODE_LABEL[c.mode]}</div>
                    )}
                    <p className="text-xs text-[#959595] mt-1">{MODE_HELP[c.mode]}</p>
                </div>
            </div>

            <div className="mt-3">
                <div className="metrc-conn-label">Licenses {c.licenses.length ? `(${c.licenses.length})` : ''}</div>
                {c.licenses.length === 0 ? (
                    <p className="text-sm text-[#959595]">The Metrc login sees no licenses. Check it is an employee on the facility in Metrc, then re-check.</p>
                ) : (
                    <ul className="metrc-license-list">
                        {c.licenses.map(l => {
                            const on = selected.has(l.licenseNumber);
                            return (
                                <li key={l.licenseNumber} className="metrc-license">
                                    <label className="flex items-center gap-2 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={on}
                                            disabled={!canManage || anyBusy || (on && selected.size === 1)}
                                            onChange={() => toggleLicense(l.licenseNumber)}
                                            aria-label={`Sync ${l.licenseNumber}`}
                                        />
                                        <span className="license-number">{l.licenseNumber}</span>
                                        <span className="text-sm text-[#1A1A1A]">{l.licenseName}</span>
                                    </label>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {c.licenses.length > 1 && canManage && (
                    <p className="text-xs text-[#959595] mt-1">Untick a license to leave it out of the sync.</p>
                )}
            </div>

            {canManage && (
                <div className="flex flex-wrap gap-2 mt-4">
                    <button onClick={onVerify} className="btn-cancel text-sm px-3 py-1.5" disabled={anyBusy} title="Ask T3 who this key belongs to and refresh the license list.">
                        {busy === 'verify' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Re-check
                    </button>
                    <button onClick={onPause} className="btn-cancel text-sm px-3 py-1.5" disabled={anyBusy}>
                        {busy === 'pause' ? <Loader2 size={14} className="animate-spin" /> : c.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}
                        {c.status === 'paused' ? ' Resume schedule' : ' Pause schedule'}
                    </button>
                    <button onClick={onReplace} className="btn-cancel text-sm px-3 py-1.5" disabled={anyBusy}>
                        <KeyRound size={14} /> Replace key
                    </button>
                    <button onClick={onDisconnect} className="btn-cancel text-sm px-3 py-1.5 ml-auto" disabled={anyBusy} style={{ color: '#DF5B59' }}>
                        {busy === 'disconnect' ? <Loader2 size={14} className="animate-spin" /> : <Unplug size={14} />} Disconnect
                    </button>
                </div>
            )}
        </section>
    );
};

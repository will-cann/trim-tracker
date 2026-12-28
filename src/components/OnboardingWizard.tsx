import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { FOCUSES, type Focus, type ModuleView, type WorkPreferences } from '../../shared/workspace';
import { MODULES, savedWorkspace, workspaceFor } from '../lib/workspace';
import { apiService } from '../services/apiService';
import type { UserProfile } from '../types/definitions';
import type { SettingsSection } from './settings/SettingsNav';
import logo from '../assets/logo.png';
import './onboarding.css';

interface Props {
    profile: UserProfile;
    editing: boolean;
    onExit: () => void;
    onSaved: (profile: UserProfile, firstAction?: SettingsSection | 'log-plant-issue') => void;
}

export function OnboardingWizard({ profile, editing, onExit, onSaved }: Props) {
    const saved = editing ? savedWorkspace(profile) : null;
    const [focus, setFocus] = useState<Focus | undefined>(saved?.focus);
    const [choice, setChoice] = useState<ModuleView>();
    const [choosingShortcut, setChoosingShortcut] = useState(false);
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState<WorkPreferences>();
    const heading = useRef<HTMLHeadingElement>(null);
    const retry = useRef<HTMLButtonElement>(null);
    const options = focus && (saved?.focus === focus ? saved : workspaceFor(profile, focus));
    const shortcut = choice && options?.pins.includes(choice) ? choice : options?.pins[0];

    useEffect(() => {
        heading.current?.focus();
    }, [choosingShortcut]);

    useEffect(() => {
        if (failed) retry.current?.focus();
    }, [failed]);

    async function save(prefs: WorkPreferences) {
        if (saving) return;
        setSaving(true);
        setFailed(undefined);
        let next: UserProfile;
        try {
            next = await apiService.updateProfile({ workPreferences: prefs });
        } catch {
            setFailed(prefs);
            setSaving(false);
            return;
        }
        onSaved(next);
    }

    function chooseFocus(id: Focus) {
        setFocus(id);
        setFailed(undefined);
        setChoice(undefined);
        if (!editing) void save({ focus: id, home: workspaceFor(profile, id).home });
    }

    const dismiss = () => editing || failed ? onExit() : void save('skipped');
    return (
        <main className="onboarding" onKeyDown={event => {
            if (event.key === 'Escape' && !saving) dismiss();
        }}>
            <div className="onboarding-wrap">
                <header className="onboarding-header">
                    <span><img src={logo} alt="" />NeuroCann</span>
                    {!failed && <button disabled={saving} onClick={dismiss}>{editing ? 'Cancel' : 'Skip for now'}</button>}
                </header>
                <section className="onboarding-content">
                    <h1 ref={heading} tabIndex={-1} id="workspace-question">
                        {choosingShortcut ? 'Which shortcut do you want on Home?' : 'What do you work on most?'}
                    </h1>
                    <div className="onboarding-picker">
                        {choosingShortcut && options ? (
                            <select aria-labelledby="workspace-question" disabled={saving}
                                value={shortcut} onChange={event => {
                                    setChoice(event.target.value as ModuleView);
                                    setFailed(undefined);
                                }}>
                                {options.pins.map(view => <option key={view} value={view}>{MODULES[view].label}</option>)}
                            </select>
                        ) : (
                            <select aria-labelledby="workspace-question" disabled={saving}
                                aria-describedby="workspace-hint"
                                value={focus ?? ''} onChange={event => chooseFocus(event.target.value as Focus)}>
                                <option value="" disabled>Choose your role</option>
                                {Object.entries(FOCUSES).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
                            </select>
                        )}
                        <ChevronDown size={20} aria-hidden="true" />
                    </div>
                    {!choosingShortcut && <p id="workspace-hint" aria-live="polite">
                        {editing && shortcut ? `Shortcut on Home: ${MODULES[shortcut].label}` : 'We’ll suggest a workflow on Home based on your role.'}
                    </p>}
                    {saving && <p role="status">Saving…</p>}
                    {failed ? <>
                        <p role="alert">We couldn’t save your choice.</p>
                        <button ref={retry} className="onboarding-save" onClick={() => void save(failed)}>Try again</button>
                        <button onClick={onExit}>{editing ? 'Cancel' : 'Continue without saving'}</button>
                    </> : editing && focus && shortcut && !saving && <>
                        <button className="onboarding-save" onClick={() => void save({ focus, home: shortcut })}>Save</button>
                        <button onClick={() => setChoosingShortcut(!choosingShortcut)}>
                            {choosingShortcut ? 'Back to role' : 'Choose a different shortcut'}
                        </button>
                    </>}
                </section>
            </div>
        </main>
    );
}

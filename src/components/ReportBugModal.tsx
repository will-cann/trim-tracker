import React, { useEffect, useRef, useState } from 'react';
import { Bug, Camera, CheckCircle2, Loader2, RotateCcw } from 'lucide-react';
import { Modal } from './ui/Modal';
import { prepareScreenshot, SCREENSHOT_MAX_BYTES, type PreparedAvatar } from '../lib/imagePrep';
import { submitBugReport } from '../lib/bugReport';
import { BUG_SEVERITIES, BUG_SEVERITY_LABELS, BUG_DESCRIPTION_MAX, BUG_EXPECTED_MAX, type BugReportCreated, type BugSeverity } from '../../shared/bugReports';

interface ReportBugModalProps {
    isOpen: boolean;
    onClose: () => void;
    /**
     * The page as it looked when the person pressed "Report a bug" (captured by
     * App.tsx through src/lib/screenshot.ts before this opened). `null` when the
     * capture failed or wasn't attempted; the form then offers an upload only.
     */
    autoScreenshot?: PreparedAvatar | null;
    /** Called once a report is filed (after the thank-you is shown). */
    onReported?: (report: BugReportCreated) => void;
}

/**
 * "Report a bug": one step from anywhere in the app. What happened (required),
 * what you expected, how bad it is, and the screenshot taken when the form
 * opened (shown, included by default, replaceable with a file of their own).
 * The current view, URL, build, browser, viewport, selected ids and the
 * recent-error buffer ride along silently (src/lib/bugReport.ts); who filed it
 * comes from the token.
 */
export const ReportBugModal: React.FC<ReportBugModalProps> = ({ isOpen, onClose, autoScreenshot, onReported }) =>
    // Mounted only while open, so every open starts with a fresh form.
    isOpen ? <ReportBugForm onClose={onClose} onReported={onReported} autoScreenshot={autoScreenshot ?? null} /> : null;

const SEVERITY_TONE: Record<BugSeverity, string> = {
    blocking: 'bug-severity--blocking',
    annoying: 'bug-severity--annoying',
    idea: 'bug-severity--idea',
};

const ReportBugForm: React.FC<Omit<ReportBugModalProps, 'isOpen'> & { autoScreenshot: PreparedAvatar | null }> = ({ onClose, onReported, autoScreenshot }) => {
    const [description, setDescription] = useState('');
    const [expected, setExpected] = useState('');
    const [severity, setSeverity] = useState<BugSeverity>('annoying');
    // A picked file replaces the captured page; "Back to captured" drops it again.
    const [uploaded, setUploaded] = useState<PreparedAvatar | null>(null);
    const [includeScreenshot, setIncludeScreenshot] = useState(true);
    const [preparing, setPreparing] = useState(false);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [done, setDone] = useState<BugReportCreated | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const descriptionRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => { descriptionRef.current?.focus(); }, []);
    useEffect(() => () => { if (uploaded) URL.revokeObjectURL(uploaded.previewUrl); }, [uploaded]);

    const screenshot = uploaded ?? autoScreenshot;
    const origin: 'auto' | 'upload' = uploaded ? 'upload' : 'auto';

    const pickFile = async (file: File | undefined) => {
        if (!file) return;
        setError(null);
        setPreparing(true);
        try {
            setUploaded(await prepareScreenshot(file));
            setIncludeScreenshot(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not read that image.');
        } finally {
            setPreparing(false);
            if (fileInput.current) fileInput.current.value = '';
        }
    };

    const canSend = description.trim().length > 0 && !sending && !preparing;

    const send = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!canSend) return;
        setSending(true);
        setError(null);
        try {
            const report = await submitBugReport({
                description: description.trim(),
                expected: expected.trim() || null,
                severity,
                source: 'form',
                screenshot: screenshot && includeScreenshot
                    ? { mediaType: screenshot.mediaType, data: screenshot.data, width: screenshot.width, height: screenshot.height, origin }
                    : null,
            });
            setDone(report);
            onReported?.(report);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to send the report.');
        } finally {
            setSending(false);
        }
    };

    const reset = () => {
        setDescription('');
        setExpected('');
        setSeverity('annoying');
        setUploaded(null);
        setIncludeScreenshot(true);
        setError(null);
        setDone(null);
    };

    if (done) {
        return (
            <Modal
                title="Thanks — we got it"
                titleIcon={<CheckCircle2 size={18} className="text-emerald-600" />}
                size="sm"
                onClose={onClose}
                footer={
                    <div className="flex items-center justify-end gap-2">
                        <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={reset}>Report another</button>
                        <button type="button" className="btn-primary text-sm px-3 py-1.5" onClick={onClose}>Done</button>
                    </div>
                }
            >
                <p className="text-sm text-gray-700 mb-3">
                    Your report is on its way to the NeuroCann team. If we need more detail we’ll reply to the email you sign in with.
                </p>
                <div className="bug-reference" aria-label="Reference">
                    <span className="bug-reference-label">Reference</span>
                    <span className="bug-reference-code">{done.reference}</span>
                </div>
            </Modal>
        );
    }

    return (
        <Modal
            title="Report a bug"
            titleIcon={<Bug size={18} className="text-amber-600" />}
            contentClassName="creation-modal"
            disableEscapeClose={sending}
            onClose={onClose}
            footer={
                <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs text-gray-400">We’ll attach the page you’re on and recent errors automatically.</span>
                    <div className="flex items-center gap-2">
                        <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={onClose} disabled={sending}>Cancel</button>
                        <button type="submit" form="report-bug-form" className="btn-primary text-sm px-3 py-1.5" disabled={!canSend}>
                            {sending ? <><Loader2 size={14} className="animate-spin" /> Sending…</> : 'Send report'}
                        </button>
                    </div>
                </div>
            }
        >
            <form id="report-bug-form" onSubmit={send} aria-label="Report a bug">
                {error && <div className="sync-message sync-message--error" role="alert">{error}</div>}

                <div className="field">
                    <label className="field-label" htmlFor="bug-description">What happened? <span className="required">*</span></label>
                    <textarea
                        id="bug-description"
                        ref={descriptionRef}
                        className="field-input"
                        rows={4}
                        value={description}
                        onChange={e => setDescription(e.target.value)}
                        placeholder="e.g. I tapped Save on the harvest and the page went blank."
                        maxLength={BUG_DESCRIPTION_MAX}
                        required
                        disabled={sending}
                    />
                </div>

                <div className="field">
                    <label className="field-label" htmlFor="bug-expected">What did you expect? <span className="text-gray-400 font-normal">(optional)</span></label>
                    <textarea
                        id="bug-expected"
                        className="field-input"
                        rows={2}
                        value={expected}
                        onChange={e => setExpected(e.target.value)}
                        placeholder="e.g. The harvest to show up in the list."
                        maxLength={BUG_EXPECTED_MAX}
                        disabled={sending}
                    />
                </div>

                <fieldset className="field" disabled={sending}>
                    <legend className="field-label">How bad is it?</legend>
                    <div className="bug-severity-list" role="radiogroup" aria-label="Severity">
                        {BUG_SEVERITIES.map(s => (
                            <label key={s} className={`bug-severity ${SEVERITY_TONE[s]} ${severity === s ? 'active' : ''}`}>
                                <input type="radio" name="bug-severity" value={s} checked={severity === s} onChange={() => setSeverity(s)} />
                                <span>{BUG_SEVERITY_LABELS[s]}</span>
                            </label>
                        ))}
                    </div>
                </fieldset>

                <div className="field">
                    <input
                        ref={fileInput}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        aria-label="Choose a different image"
                        onChange={e => void pickFile(e.target.files?.[0])}
                        disabled={sending}
                    />
                    {screenshot ? (
                        <>
                            <label className="field-label flex items-center gap-2 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={includeScreenshot}
                                    onChange={e => setIncludeScreenshot(e.target.checked)}
                                    disabled={sending}
                                    style={{ accentColor: 'var(--primary-color)' }}
                                />
                                Include screenshot
                                <span className="text-gray-400 font-normal">({origin === 'auto' ? 'captured when you opened this form' : 'your image'})</span>
                            </label>
                            <div className={`bug-screenshot ${includeScreenshot ? '' : 'bug-screenshot--off'}`}>
                                <img src={screenshot.previewUrl} alt={origin === 'auto' ? 'Screenshot of the page captured when the form opened' : 'Screenshot preview'} className="bug-screenshot-img" />
                                <div className="flex flex-col gap-1.5">
                                    <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={() => fileInput.current?.click()} disabled={sending || preparing}>
                                        {preparing ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                                        {preparing ? ' Preparing…' : ' Use a different image'}
                                    </button>
                                    {uploaded && autoScreenshot && (
                                        <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={() => setUploaded(null)} disabled={sending}>
                                            <RotateCcw size={14} /> Back to captured
                                        </button>
                                    )}
                                </div>
                            </div>
                            <p className="field-hint">Check the preview: it goes to the NeuroCann team exactly as shown. Untick to send the report without it.</p>
                        </>
                    ) : (
                        <>
                            <span className="field-label">Screenshot <span className="text-gray-400 font-normal">(optional)</span></span>
                            <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={() => fileInput.current?.click()} disabled={sending || preparing}>
                                {preparing ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                                {preparing ? ' Preparing…' : ' Add a screenshot'}
                            </button>
                            <p className="field-hint">
                                {autoScreenshot === null ? 'We could not capture the page automatically here. ' : ''}
                                PNG, JPEG or WebP. Resized in your browser and kept under {Math.round(SCREENSHOT_MAX_BYTES / 1000)} KB.
                            </p>
                        </>
                    )}
                </div>
            </form>
        </Modal>
    );
};

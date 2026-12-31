import React, { useRef, useState } from 'react';
import { FileText, Image as ImageIcon, Sparkles, Upload, X } from 'lucide-react';
import { Modal } from '../ui';
import { apiService } from '../../services/apiService';
import { fileToDocumentBody, isWordFile, type DocumentBody } from '../../lib/documentBody';
import { SOP_DEPARTMENT_LABELS, type SopDepartment } from '../../../shared/sop/schema';
import type { ImportSopResponse, SopImportMode } from '../../../shared/sop/types';

interface Props {
    mode: Extract<SopImportMode, 'import' | 'describe'>;
    /** Departments the caller may file under (`null` = company-wide allowed). */
    departments: Array<SopDepartment | null>;
    defaultDepartment: SopDepartment | null;
    onClose: () => void;
    onResult: (result: ImportSopResponse, department: SopDepartment | null) => void;
}

const DESCRIBE_EXAMPLES = [
    'Daily sanitation of the trim room',
    'Receiving a Metrc transfer at the dock',
    'Weekly IPM scouting in flower rooms',
    'Cold-cure live rosin after pressing',
];

/**
 * "Import a document" (PDF / photo / pasted text) and "Describe it" (one
 * sentence) both go through `import-sop`; the result opens in the builder as
 * a draft to review. Nothing is saved from here.
 */
export const ImportSopModal: React.FC<Props> = ({ mode, departments, defaultDepartment, onClose, onResult }) => {
    const [file, setFile] = useState<File | null>(null);
    const [text, setText] = useState('');
    const [department, setDepartment] = useState<SopDepartment | null>(defaultDepartment);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);

    const pick = (f: File | null) => {
        setError(null);
        if (f && isWordFile(f)) {
            setFile(null);
            setError('Word files are not supported yet. In Word or Google Docs use File → Download → PDF, then drop that here.');
            return;
        }
        setFile(f);
    };

    const canGo = mode === 'describe' ? text.trim().length > 3 : !!file || text.trim().length > 20;

    const run = async () => {
        if (!canGo || busy) return;
        setBusy(true);
        setError(null);
        try {
            let body: DocumentBody;
            if (mode === 'describe') body = { fileName: 'request.txt', text: text.trim() };
            else if (file) body = await fileToDocumentBody(file);
            else body = { fileName: 'pasted.txt', text: text.trim() };
            const result = await apiService.importSop({ ...body, mode, department });
            onResult(result, result.department ?? department);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Something went wrong.');
        } finally {
            setBusy(false);
        }
    };

    const title = mode === 'describe' ? 'Describe the SOP' : 'Import an SOP';
    return (
        <Modal
            title={title}
            titleIcon={<Sparkles size={16} color="#8B5CF6" />}
            contentClassName="creation-modal"
            onClose={onClose}
            disableBackdropClose={busy}
            footer={
                <>
                    <button className="btn-cancel" onClick={onClose} disabled={busy}>Cancel</button>
                    <button className="btn-primary" onClick={run} disabled={!canGo || busy}>
                        <Sparkles size={14} /> {busy ? 'Rebuilding…' : mode === 'describe' ? 'Draft it' : 'Rebuild to our format'}
                    </button>
                </>
            }
        >
            {mode === 'import' ? (
                <>
                    <div
                        className={`sopb-drop ${dragOver ? 'sopb-drop--over' : ''} ${file ? 'sopb-drop--filled' : ''}`}
                        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                        onDragLeave={() => setDragOver(false)}
                        onDrop={e => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files?.[0] ?? null); }}
                        onClick={() => !file && inputRef.current?.click()}
                        role="button"
                        tabIndex={0}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click(); }}
                    >
                        <input ref={inputRef} type="file" accept="application/pdf,image/*,.pdf,.png,.jpg,.jpeg,.webp,.txt,.md" hidden onChange={e => pick(e.target.files?.[0] ?? null)} />
                        {file ? (
                            <div className="sopb-drop-file">
                                {file.type.startsWith('image/') ? <ImageIcon size={18} /> : <FileText size={18} />}
                                <span>{file.name}</span>
                                <button type="button" className="sopb-card-remove" onClick={e => { e.stopPropagation(); setFile(null); }} aria-label="Remove file"><X size={13} /></button>
                            </div>
                        ) : (
                            <>
                                <Upload size={22} />
                                <div className="sopb-drop-title">Drop a PDF or a photo of the page</div>
                                <div className="sopb-drop-sub">or click to choose · Word docs: export as PDF first</div>
                            </>
                        )}
                    </div>
                    <div className="sopb-or">or paste the text</div>
                    <textarea
                        className="field-input sopb-paste"
                        rows={5}
                        placeholder="Paste the SOP text here — from a Google Doc, an email, anything."
                        value={text}
                        onChange={e => setText(e.target.value)}
                        disabled={!!file}
                    />
                </>
            ) : (
                <>
                    <input
                        className="field-input sopb-describe-input"
                        autoFocus
                        placeholder="e.g. Daily sanitation of the trim room"
                        value={text}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') run(); }}
                    />
                    <div className="sopb-examples">
                        {DESCRIBE_EXAMPLES.map(ex => (
                            <button key={ex} type="button" className="sopb-example" onClick={() => setText(ex)}>{ex}</button>
                        ))}
                    </div>
                    <p className="sopb-hint">The AI writes a realistic starting draft. You review every step before publishing.</p>
                </>
            )}

            <div className="sopb-import-dept">
                <label className="field-label">File under</label>
                <select className="field-input" value={department ?? ''} onChange={e => setDepartment((e.target.value || null) as SopDepartment | null)}>
                    {departments.map(d => <option key={d ?? 'all'} value={d ?? ''}>{d ? SOP_DEPARTMENT_LABELS[d] : 'Company-wide'}</option>)}
                </select>
            </div>

            {error && <div className="modal-error" style={{ marginTop: 12 }}>{error}</div>}
            {busy && <div className="sopb-busy">Reading and restructuring… this takes 10–30 seconds.</div>}
        </Modal>
    );
};

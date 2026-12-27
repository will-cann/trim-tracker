import React from 'react';
import { Sparkles, Loader2, RotateCcw } from 'lucide-react';
import type { PlantHealthSuggestion } from '../../types/plantMap';
import { contaminantLabel, rotScoreLabel, SEVERITY_LABELS } from '../../types/plantMap';

interface PhotoSuggestionBannerProps {
    canSuggest: boolean;
    suggesting: boolean;
    suggestion: PlantHealthSuggestion | null;
    error: string | null;
    onSuggest: () => void;
    onReset?: () => void;
    disabled?: boolean;
}

const CONFIDENCE_LABEL: Record<PlantHealthSuggestion['confidence'], string> = {
    high: 'High confidence',
    medium: 'Medium confidence',
    low: 'Low confidence',
};

/**
 * Vision prefill controls shared by the desktop LogHealthEventModal and the
 * mobile QuickLogSheet. Calls suggest-plant-health on demand, prefills the
 * form fields for review, and never auto-logs.
 */
export const PhotoSuggestionBanner: React.FC<PhotoSuggestionBannerProps> = ({
    canSuggest,
    suggesting,
    suggestion,
    error,
    onSuggest,
    onReset,
    disabled = false,
}) => {
    if (!canSuggest && !suggestion && !error) return null;

    return (
        <div className="room-map-suggest-wrap">
            {canSuggest && (
                <button
                    type="button"
                    className="room-map-suggest-btn"
                    onClick={onSuggest}
                    disabled={disabled || suggesting}
                >
                    {suggesting ? <Loader2 size={15} className="animate-spin" /> : <Sparkles size={15} />}
                    {suggesting
                        ? 'Analyzing photo…'
                        : suggestion
                            ? 'Re-analyze photo'
                            : 'Suggest from photo'}
                </button>
            )}

            {suggestion && (
                <div className={`room-map-suggest-card ${suggestion.contaminant ? 'has-match' : 'no-match'}`} role="status">
                    <div className="room-map-suggest-head">
                        <span className="room-map-suggest-title">
                            <Sparkles size={13} />
                            {suggestion.contaminant
                                ? `Suggested: ${contaminantLabel(suggestion.contaminant)}`
                                : 'No clear issue spotted'}
                        </span>
                        <span className={`room-map-suggest-conf conf-${suggestion.confidence}`}>
                            {CONFIDENCE_LABEL[suggestion.confidence]}
                        </span>
                    </div>
                    <p className="room-map-suggest-summary">{suggestion.summary}</p>
                    {suggestion.contaminant && (
                        <div className="room-map-suggest-meta">
                            <span>
                                {suggestion.contaminant === 'botrytis' && suggestion.rotScore != null
                                    ? `Score ${suggestion.rotScore} · ${rotScoreLabel(suggestion.rotScore)}`
                                    : suggestion.severity != null
                                        ? `Severity ${suggestion.severity}/5 · ${SEVERITY_LABELS[suggestion.severity] ?? ''}`
                                        : null}
                            </span>
                            <span className="room-map-suggest-hint">Prefilled — review before saving</span>
                            {onReset && !disabled && (
                                <button type="button" className="room-map-suggest-reset" onClick={onReset}>
                                    <RotateCcw size={12} /> Reset
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
        </div>
    );
};

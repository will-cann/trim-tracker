/**
 * Chip / badge tones. The four hues are status only (good / warn / bad / info);
 * `accent` is the one suggestion tint and `neutral` is the warm gray pair.
 * Values mirror `--status-*` in `src/index.css`; change both.
 */
export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info' | 'accent';

export interface ToneStyle {
    bg: string;
    color: string;
}

export const TONES: Record<Tone, ToneStyle> = {
    neutral: { bg: '#F6F5F0', color: '#6B685F' },
    good:    { bg: '#E4F3EA', color: '#1F5A3A' },
    warn:    { bg: '#F8ECDD', color: '#8E4F12' },
    bad:     { bg: '#F8E3E2', color: '#9E3533' },
    info:    { bg: '#E3ECF7', color: '#1B5EB5' },
    accent:  { bg: '#E4F3EA', color: '#1F5A3A' },
};

/** Solid status colour for dots, bars and strokes. */
export const TONE_SOLID: Record<Tone, string> = {
    neutral: '#9A968B',
    good: '#2E9A5C',
    warn: '#C97A2B',
    bad: '#C44442',
    info: '#2C6FB5',
    accent: '#3BB570',
};

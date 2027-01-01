/** @type {import('tailwindcss').Config} */

// Field Notebook tokens. The same values live in `:root` (src/index.css); change both.
const PAPER = '#F6F5F0';
const SURFACE_2 = '#FBFAF7';
const LINE = '#E7E4DC';
const LINE_STRONG = '#CFCAC0';
const INK = '#1C1B18';
const INK_2 = '#6B685F';
const INK_3 = '#9A968B';
const BRAND = '#1F5A3A';
const ACCENT = '#3BB570';
const ACCENT_INK = '#2E9A5C';
const ACCENT_SOFT = '#E4F3EA';

// One warm neutral ramp. Tailwind's `gray` utilities map onto it so nothing
// in the app reaches for a cool slate.
const gray = {
    50: SURFACE_2,
    100: PAPER,
    200: LINE,
    300: LINE_STRONG,
    400: INK_3,
    500: INK_2,
    600: '#57544C',
    700: '#403E38',
    800: '#2B2A26',
    900: INK,
    950: '#141311',
};

// The four hues are status only. Emerald is the accent (good), blue info,
// amber/orange warn, red bad. 50–200 are tints of the 500 step.
const emerald = {
    50: ACCENT_SOFT,
    100: ACCENT_SOFT,
    200: 'rgba(59, 181, 112, 0.25)',
    300: '#7ECDA0',
    400: '#55C184',
    500: ACCENT,
    600: ACCENT_INK,
    700: BRAND,
    800: '#18472E',
    900: '#113322',
};
const blue = {
    50: '#E3ECF7',
    100: '#E3ECF7',
    200: 'rgba(44, 111, 181, 0.25)',
    300: '#7FA7D6',
    400: '#5589C4',
    500: '#2C6FB5',
    600: '#1B5EB5',
    700: '#174D94',
    800: '#133E77',
    900: '#0F2F5A',
};
const amber = {
    50: '#F8ECDD',
    100: '#F8ECDD',
    200: 'rgba(201, 122, 43, 0.25)',
    300: '#E2AE7C',
    400: '#D6944F',
    500: '#C97A2B',
    600: '#A96320',
    700: '#8E4F12',
    800: '#6F3D0E',
    900: '#522C0A',
};
const red = {
    50: '#F8E3E2',
    100: '#F8E3E2',
    200: 'rgba(196, 68, 66, 0.25)',
    300: '#E08C8B',
    400: '#D26765',
    500: '#C44442',
    600: '#AD3B39',
    700: '#9E3533',
    800: '#7C2A28',
    900: '#5C1F1E',
};

export default {
    content: [
        "./index.html",
        "./manifest.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    theme: {
        extend: {
            colors: {
                paper: PAPER,
                surface: { DEFAULT: '#FFFFFF', 2: SURFACE_2 },
                line: { DEFAULT: LINE, strong: LINE_STRONG },
                ink: { DEFAULT: INK, 2: INK_2, 3: INK_3 },
                brand: { DEFAULT: BRAND },
                accent: { DEFAULT: ACCENT, ink: ACCENT_INK, soft: ACCENT_SOFT, text: BRAND },
                emerald,
                teal: emerald,
                green: emerald,
                blue,
                sky: blue,
                amber,
                orange: amber,
                yellow: amber,
                red,
                rose: red,
                gray,
                slate: gray,
                zinc: gray,
                neutral: gray,
                stone: gray,
                // Off-palette hues fold onto the accent tint / brand.
                violet: { 50: ACCENT_SOFT, 100: ACCENT_SOFT, 500: ACCENT, 600: BRAND, 700: BRAND },
                purple: { 50: ACCENT_SOFT, 100: ACCENT_SOFT, 500: ACCENT, 600: BRAND, 700: BRAND },
                indigo: { 50: ACCENT_SOFT, 100: ACCENT_SOFT, 500: ACCENT, 600: BRAND, 700: BRAND },
            },
            // Three radii (plus pill). `rounded-*` utilities collapse onto them.
            borderRadius: {
                none: '0',
                sm: '6px',
                DEFAULT: '6px',
                md: '6px',
                lg: '10px',
                xl: '14px',
                '2xl': '14px',
                '3xl': '14px',
                full: '9999px',
            },
            // One overlay shadow (modals, menus, popovers, toasts); everything else is flat.
            boxShadow: {
                sm: 'none',
                DEFAULT: 'none',
                md: 'none',
                lg: '0 8px 24px rgba(28, 27, 24, 0.12), 0 1px 3px rgba(28, 27, 24, 0.06)',
                xl: '0 8px 24px rgba(28, 27, 24, 0.12), 0 1px 3px rgba(28, 27, 24, 0.06)',
                '2xl': '0 8px 24px rgba(28, 27, 24, 0.12), 0 1px 3px rgba(28, 27, 24, 0.06)',
                overlay: '0 8px 24px rgba(28, 27, 24, 0.12), 0 1px 3px rgba(28, 27, 24, 0.06)',
                none: 'none',
            },
            fontWeight: {
                black: '800',
            },
            fontFamily: {
                sans: ['Lato', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
                // Alias `mono` to Lato + tabular-nums. Keeps anything that accidentally
                // reaches for mono on-brand. For actual tabular alignment, prefer
                // `font-variant-numeric: tabular-nums` via Tailwind `tabular-nums`.
                mono: ['Lato', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
            },
            // ── Type scale ─────────────────────────────────────────────────
            // Nothing under 11px. Body 13–14, page titles 22/800, sections 15–16/800,
            // eyebrows 11/0.08em uppercase.
            fontSize: {
                'micro':   ['0.6875rem', { lineHeight: '1.4',  letterSpacing: '0',        fontWeight: '700' }], // 11px — chips
                'label':   ['0.75rem',   { lineHeight: '1.4',  letterSpacing: '0.02em',   fontWeight: '700' }], // 12px — table headers, axis, form labels
                'eyebrow': ['0.6875rem', { lineHeight: '1.2',  letterSpacing: '0.08em',   fontWeight: '700' }], // 11px uppercase — section eyebrows
                'body':    ['0.8125rem', { lineHeight: '1.5',  letterSpacing: '0',        fontWeight: '400' }], // 13px — table body, cards, controls
                'prose':   ['0.875rem',  { lineHeight: '1.6',  letterSpacing: '0',        fontWeight: '400' }], // 14px — descriptions, empty state copy
                'subhead': ['0.9375rem', { lineHeight: '1.3',  letterSpacing: '-0.005em', fontWeight: '800' }], // 15px — card titles
                'h2':      ['1rem',      { lineHeight: '1.25', letterSpacing: '-0.01em',  fontWeight: '800' }], // 16px — section headings
                'h1':      ['1.375rem',  { lineHeight: '1.2',  letterSpacing: '-0.01em',  fontWeight: '800' }], // 22px — view headings
                'display': ['1.375rem',  { lineHeight: '1.2',  letterSpacing: '-0.01em',  fontWeight: '800' }], // 22px — page titles (PageHeader)
            },
        },
    },
    plugins: [],
}

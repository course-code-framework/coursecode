/**
 * Theme inputs, resolved tokens, cascade, and checkbox markup contracts.
 *
 * Courses set brand colors as --brand-* inputs (or the legacy :root
 * --palette-* form, which the build maps to inputs via transformThemeCss);
 * design-tokens.css resolves them into --palette-* per mode, deriving dark
 * counterparts of blue, charcoal and orange.
 *
 * These tests read the real stylesheets, run the course CSS through the same
 * transform the build uses, resolve which declaration wins on <html> (selector
 * matching, specificity, !important, source order), and then substitute var()
 * with fallbacks, the way the browser computes custom properties. The
 * @supports block that derives dark colors is included or skipped to model
 * browsers with and without CSS relative colors. The browser-level check of
 * the same cases is tests/e2e/theme-dark-cascade.e2e.test.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
    DARK_DERIVED_PALETTE,
    PALETTE_NAMES,
    readFrameworkPaletteDefaults,
    transformThemeCss
} from '../../lib/theme-css.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const designTokens = read('framework/css/design-tokens.css');
const templateTheme = read('template/course/theme.css');
const authoringGuide = read('framework/docs/COURSE_AUTHORING_GUIDE.md');

/** Stylesheets that set tokens on <html>, in framework.css import order. */
const FRAMEWORK_SHEETS = [
    'framework/css/design-tokens.css',
    'framework/css/layouts/article.css',
    'framework/css/layouts/traditional.css',
    'framework/css/accessibility.css'
].map(read);

/** The palette as it was before inputs existed: no-customization output must not change. */
const DEFAULT_LIGHT = {
    white: '#ffffff', black: '#000000', gray: '#808080', charcoal: '#23272e', blue: '#14213d',
    'blue-light': '#4a6fa5', green: '#1d7648', yellow: '#f7b801', amber: '#f18701', orange: '#f35b04', red: '#c7322b'
};
const DEFAULT_DARK = {
    white: '#0f172a', black: '#f9fafb', gray: '#6b7280', charcoal: '#d1d5db', blue: '#6b8ec4',
    'blue-light': '#7da2d4', green: '#4ca67a', yellow: '#f7b801', amber: '#f18701', orange: '#f35b04', red: '#e05550'
};

const NAVY = '#001f3f';
const MAROON = '#7a1f1f';
const BROWN_INK = '#3b2f2f';
const COURSE_DARK_BLUE = '#8fb3ff';

// ---- Mini cascade ------------------------------------------------------------

function walkCss(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return walkCss(full);
        return entry.name.endsWith('.css') ? [full] : [];
    });
}

/** Specificity [ids, classes/attributes/pseudo-classes, types] of one compound selector. */
function specificity(selector) {
    const noAttrs = selector.replace(/\[[^\]]*\]/g, '');
    const attrs = (selector.match(/\[[^\]]*\]/g) || []).length;
    const ids = (noAttrs.match(/#[\w-]+/g) || []).length;
    const classes = (noAttrs.match(/\.[\w-]+/g) || []).length;
    const pseudos = (noAttrs.match(/:(?!:)[\w-]+/g) || []).length;
    const types = (noAttrs.match(/^[a-z][\w-]*/i) || []).length;
    return [ids, attrs + classes + pseudos, types];
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * Custom property declarations of top-level rules (and @supports rules when
 * relative colors are supported). @media blocks and nested rules are skipped.
 */
function customPropertyDecls(css, { relativeColor }) {
    const out = [];
    postcss.parse(css).walkRules((rule) => {
        for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
            if (parent.type === 'rule') return;
            if (parent.type === 'atrule' && !(parent.name === 'supports' && relativeColor)) return;
        }
        rule.each((node) => {
            if (node.type === 'decl' && node.prop.startsWith('--')) {
                out.push({ selectors: rule.selectors, prop: node.prop, value: node.value, important: node.important });
            }
        });
    });
    return out;
}

const INVALID = Symbol('invalid');

function resolveToken(winners, prop, stack) {
    const winner = winners.get(prop);
    if (!winner || stack.includes(prop)) return INVALID;
    return substitute(winner.value, winners, [...stack, prop]);
}

/** Substitute var() references, using fallbacks for unset/invalid ones. */
function substitute(value, winners, stack) {
    let out = '';
    let i = 0;
    while (i < value.length) {
        const start = value.indexOf('var(', i);
        if (start === -1) {
            out += value.slice(i);
            break;
        }
        out += value.slice(i, start);
        let depth = 0;
        let comma = -1;
        let end = start + 3;
        for (; end < value.length; end++) {
            const char = value[end];
            if (char === '(') depth++;
            else if (char === ')') {
                depth--;
                if (depth === 0) break;
            } else if (char === ',' && depth === 1 && comma === -1) comma = end;
        }
        const name = value.slice(start + 4, comma === -1 ? end : comma).trim();
        let replacement = resolveToken(winners, name, stack);
        if (replacement === INVALID) {
            if (comma === -1) return INVALID;
            replacement = substitute(value.slice(comma + 1, end), winners, stack);
            if (replacement === INVALID) return INVALID;
        }
        out += replacement;
        i = end + 1;
    }
    return out.trim();
}

/**
 * Computed custom properties on <html> for the framework sheets plus a course
 * theme.css (run through the build transform).
 * @returns {(prop: string) => string|undefined}
 */
function computeTokens(courseCss, attrs = {}, { relativeColor = true, transform = true } = {}) {
    const course = transform ? transformThemeCss(courseCss) : courseCss;
    const decls = [...FRAMEWORK_SHEETS, course].flatMap(css => customPropertyDecls(css, { relativeColor }));

    const { document } = new JSDOM('<!doctype html><html><body></body></html>').window;
    const html = document.documentElement;
    for (const [name, value] of Object.entries({ 'data-layout': 'article', 'data-theme': 'light', ...attrs })) {
        html.setAttribute(name, value);
    }

    const winners = new Map();
    for (const decl of decls) {
        const matching = decl.selectors.filter((selector) => {
            try { return html.matches(selector); } catch { return false; }
        });
        if (!matching.length) continue;
        const candidate = { ...decl, spec: matching.map(specificity).sort(compare).at(-1) };
        const current = winners.get(decl.prop);
        const wins = !current
            || (candidate.important !== current.important
                ? candidate.important
                : compare(candidate.spec, current.spec) >= 0);
        if (wins) winners.set(decl.prop, candidate);
    }

    return (prop) => {
        const value = resolveToken(winners, prop, []);
        return value === INVALID ? undefined : value;
    };
}

const light = (css, attrs = {}, options) => computeTokens(css, { ...attrs, 'data-theme': 'light' }, options);
const dark = (css, attrs = {}, options) => computeTokens(css, { ...attrs, 'data-theme': 'dark' }, options);

// ---- Structure ---------------------------------------------------------------

describe('palette inputs and resolved tokens (design-tokens.css)', () => {
    const tokensRoot = postcss.parse(designTokens);
    const firstRoot = tokensRoot.nodes.find(n => n.type === 'rule' && n.selector === ':root');
    const darkBlock = tokensRoot.nodes.find(n => n.type === 'rule' && n.selector === ':root[data-theme="dark"]');
    const declOf = (rule, prop) => rule.nodes.filter(n => n.type === 'decl' && n.prop === prop);

    it.each(PALETTE_NAMES)('resolves --palette-%s from its inputs in each mode', (name) => {
        const [lightDecl, ...extraLight] = declOf(firstRoot, `--palette-${name}`);
        const [darkDecl, ...extraDark] = declOf(darkBlock, `--palette-${name}`);
        expect(extraLight).toEqual([]);
        expect(extraDark).toEqual([]);

        expect(lightDecl.value).toBe(`var(--brand-${name}-light-mode, var(--brand-${name}, ${DEFAULT_LIGHT[name]}))`);
        expect(darkDecl.value).toBe(DARK_DERIVED_PALETTE.includes(name)
            ? `var(--brand-${name}-dark-mode, var(--auto-dark-${name}, ${DEFAULT_DARK[name]}))`
            : `var(--brand-${name}-dark-mode, ${DEFAULT_DARK[name]})`);
    });

    it('derives dark brand colors only inside an @supports block that tests the same math', () => {
        const derived = [];
        tokensRoot.walkDecls(/^--auto-dark-/, (decl) => derived.push(decl));
        expect(derived.map(d => d.prop).sort()).toEqual(DARK_DERIVED_PALETTE.map(n => `--auto-dark-${n}`).sort());

        for (const decl of derived) {
            const atRule = decl.parent.parent;
            expect(atRule.type).toBe('atrule');
            expect(atRule.name).toBe('supports');
            const name = decl.prop.slice('--auto-dark-'.length);
            expect(decl.value.startsWith(`oklch(from var(--brand-${name}) `)).toBe(true);
            // the condition contains this declaration's channel math with `red` as the origin
            const math = decl.value.slice(`oklch(from var(--brand-${name}) `.length);
            expect(atRule.params).toContain(`oklch(from red ${math}`);
        }
    });

    it('never sets --brand-* in framework CSS, and sets --palette-* only in the two palette blocks', () => {
        const offenders = [];
        for (const file of walkCss(path.join(repoRoot, 'framework/css'))) {
            postcss.parse(fs.readFileSync(file, 'utf8')).walkDecls((decl) => {
                const where = `${path.relative(repoRoot, file)} ${decl.parent.selector} ${decl.prop}`;
                if (decl.prop.startsWith('--brand-')) offenders.push(where);
                if (decl.prop.startsWith('--palette-')
                    && !(file.endsWith('design-tokens.css') && (decl.parent.selector === firstRoot.selector && decl.parent.source.start.offset === firstRoot.source.start.offset || decl.parent.selector === darkBlock.selector))) {
                    offenders.push(where);
                }
            });
        }
        expect(offenders).toEqual([]);
    });

    it('has no bare [data-theme="dark"] token block in any framework stylesheet', () => {
        const offenders = [];
        for (const file of walkCss(path.join(repoRoot, 'framework/css'))) {
            postcss.parse(fs.readFileSync(file, 'utf8')).walkRules((rule) => {
                if (rule.selectors.includes('[data-theme="dark"]') && rule.some(n => n.type === 'decl' && n.prop.startsWith('--'))) {
                    offenders.push(path.relative(repoRoot, file));
                }
            });
        }
        expect(offenders).toEqual([]);
    });

    it('keeps literal framework defaults readable for the preview config panel', () => {
        expect(readFrameworkPaletteDefaults(designTokens)).toEqual(DEFAULT_LIGHT);
    });
});

// ---- Resolution ----------------------------------------------------------------

describe('theme token resolution', () => {
    it.each([true, false])('keeps the framework palette in both modes when the course sets nothing (relative colors: %s)', (relativeColor) => {
        const lightTokens = light('', {}, { relativeColor });
        const darkTokens = dark('', {}, { relativeColor });
        for (const name of PALETTE_NAMES) {
            expect(lightTokens(`--palette-${name}`), name).toBe(DEFAULT_LIGHT[name]);
            expect(darkTokens(`--palette-${name}`), name).toBe(DEFAULT_DARK[name]);
        }
    });

    it('treats a legacy :root --palette-* as the brand input and derives a dark counterpart', () => {
        const css = `:root { --palette-blue: ${NAVY}; --palette-orange: ${MAROON}; --palette-charcoal: ${BROWN_INK}; --palette-green: #0a5c36; }`;

        const lightTokens = light(css);
        expect(lightTokens('--palette-blue')).toBe(NAVY);
        expect(lightTokens('--color-primary')).toBe(NAVY);
        expect(lightTokens('--palette-orange')).toBe(MAROON);
        expect(lightTokens('--palette-charcoal')).toBe(BROWN_INK);
        expect(lightTokens('--palette-green')).toBe('#0a5c36');

        const darkTokens = dark(css);
        expect(darkTokens('--palette-blue')).toBe(`oklch(from ${NAVY} max(l, 0.68) min(c * 1.6, max(c, 0.16)) h)`);
        expect(darkTokens('--color-primary')).toBe(darkTokens('--palette-blue'));
        expect(darkTokens('--palette-orange')).toMatch(new RegExp(`^oklch\\(from ${MAROON} `));
        expect(darkTokens('--color-secondary')).toBe(darkTokens('--palette-orange'));
        expect(darkTokens('--palette-charcoal')).toMatch(new RegExp(`^oklch\\(from ${BROWN_INK} `));
        expect(darkTokens('--text-ink')).toBe(darkTokens('--palette-charcoal'));
        // not derived: framework dark value
        expect(darkTokens('--palette-green')).toBe(DEFAULT_DARK.green);
    });

    it('uses the framework dark palette for brand colors where relative colors are unsupported', () => {
        const darkTokens = dark(`:root { --palette-blue: ${NAVY}; }`, {}, { relativeColor: false });
        expect(darkTokens('--palette-blue')).toBe(DEFAULT_DARK.blue);
    });

    it('resolves --brand-* exactly like the legacy form', () => {
        const legacy = `:root { --palette-blue: ${NAVY}; }`;
        const brand = `:root { --brand-blue: ${NAVY}; }`;
        expect(light(brand)('--palette-blue')).toBe(light(legacy)('--palette-blue'));
        expect(dark(brand)('--palette-blue')).toBe(dark(legacy)('--palette-blue'));
    });

    it('applies -dark-mode and -light-mode inputs in their mode only', () => {
        const css = `:root { --brand-blue: ${NAVY}; --brand-blue-dark-mode: ${COURSE_DARK_BLUE}; --brand-orange: ${MAROON}; --brand-orange-light-mode: #b03a00; }`;

        expect(light(css)('--palette-blue')).toBe(NAVY);
        expect(dark(css)('--palette-blue')).toBe(COURSE_DARK_BLUE);
        expect(light(css)('--palette-orange')).toBe('#b03a00');
        // dark still derives from the both-modes input
        expect(dark(css)('--palette-orange')).toMatch(new RegExp(`^oklch\\(from ${MAROON} `));
    });

    it.each([
        [':root[data-theme="dark"]'],
        ['[data-theme="dark"]'],
        ['html[data-theme=dark]']
    ])('applies a %s palette override in dark mode only, before or after :root', (selector) => {
        for (const css of [
            `:root { --palette-blue: ${NAVY}; } ${selector} { --palette-blue: ${COURSE_DARK_BLUE}; }`,
            `${selector} { --palette-blue: ${COURSE_DARK_BLUE}; } :root { --palette-blue: ${NAVY}; }`
        ]) {
            expect(light(css)('--palette-blue')).toBe(NAVY);
            expect(dark(css)('--palette-blue')).toBe(COURSE_DARK_BLUE);
        }
    });

    it('does not let a course :root surface color leak into dark mode', () => {
        const css = ':root { --bg-page: #fffaf0; }';
        expect(light(css)('--bg-page')).toBe('#fffaf0');
        expect(dark(css)('--bg-page')).toBe('#0f172a');
    });

    it.each([
        [':root[data-theme="dark"]'],
        ['[data-theme="dark"]']
    ])('applies non-palette tokens from a %s block over the framework dark tokens, in any order', (selector) => {
        for (const css of [
            `:root { --bg-page: #fffaf0; } ${selector} { --bg-page: #101820; }`,
            `${selector} { --bg-page: #101820; } :root { --bg-page: #fffaf0; }`
        ]) {
            expect(light(css)('--bg-page')).toBe('#fffaf0');
            expect(dark(css)('--bg-page')).toBe('#101820');
        }
    });

    it('would ignore an untransformed bare dark block (why the build transform exists)', () => {
        const css = '[data-theme="dark"] { --bg-page: #101820; }';
        expect(dark(css, {}, { transform: false })('--bg-page')).toBe('#0f172a');
        expect(dark(css)('--bg-page')).toBe('#101820');
    });

    it('keeps tokens the dark theme does not set in both modes', () => {
        const css = ':root { --font-family-sans: "Test Sans", sans-serif; }';
        expect(light(css)('--font-family-sans')).toBe('"Test Sans", sans-serif');
        expect(dark(css)('--font-family-sans')).toBe('"Test Sans", sans-serif');
    });
});

describe('header foreground/background pairing', () => {
    const PAIR = ':root { --header-bg: #fff8e1; --header-text: #3e2723; }';

    it('keeps the article default (surface + primary) in light and the dark pair in dark', () => {
        expect(light('')('--header-bg')).toBe(light('')('--bg-surface'));
        expect(light('')('--header-text')).toBe(light('')('--color-primary'));
        expect(dark('')('--header-bg')).toBe(dark('')('--bg-surface'));
        expect(dark('')('--header-text')).toBe(dark('')('--text-primary'));
    });

    it.each(['article', 'traditional', 'presentation'])('never mixes a course light header with dark-mode text (%s)', (layout) => {
        const attrs = { 'data-layout': layout };
        expect(light(PAIR, attrs)('--header-bg')).toBe('#fff8e1');
        expect(light(PAIR, attrs)('--header-text')).toBe('#3e2723');

        const darkTokens = dark(PAIR, attrs);
        const darkDefault = dark('', attrs);
        expect(darkTokens('--header-bg')).toBe(darkDefault('--header-bg'));
        expect(darkTokens('--header-text')).toBe(darkDefault('--header-text'));
    });

    it('keeps each layout\'s dark header background', () => {
        expect(dark('', { 'data-layout': 'article' })('--header-bg')).toBe('#1e293b');
        expect(dark('', { 'data-layout': 'traditional' })('--header-bg')).toBe(dark('')('--color-primary'));
        expect(dark('', { 'data-layout': 'presentation' })('--header-bg')).toMatch(/^linear-gradient\(/);
    });

    it('applies a course dark header pair from a dark block', () => {
        const css = `${PAIR} [data-theme="dark"] { --header-bg: #0b1f33; --header-text: #f5f7fa; }`;
        for (const layout of ['article', 'traditional']) {
            const darkTokens = dark(css, { 'data-layout': layout });
            expect(darkTokens('--header-bg')).toBe('#0b1f33');
            expect(darkTokens('--header-text')).toBe('#f5f7fa');
            expect(darkTokens('--header-control-text')).toBe('#f5f7fa');
        }
    });
});

describe('high contrast with a branded theme', () => {
    const BRAND = `:root { --brand-blue: ${NAVY}; --palette-orange: ${MAROON}; }`;

    it('keeps the high-contrast text and focus tokens in light mode', () => {
        const tokens = light(BRAND, { 'data-high-contrast': 'true' });
        expect(tokens('--text-primary')).toBe('#000');
        expect(tokens('--focus-ring-color')).toBe('#000');
        expect(tokens('--border-default')).toBe('#000');
        expect(tokens('--palette-blue')).toBe(NAVY);
    });

    it('keeps dark-mode text light with high contrast on (documented precedence)', () => {
        const tokens = dark(BRAND, { 'data-high-contrast': 'true' });
        expect(tokens('--text-primary')).toBe(dark(BRAND)('--text-primary'));
        expect(tokens('--text-primary')).not.toBe('#000');
    });
});

// ---- Derived color math --------------------------------------------------------

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const hexToSrgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

function linearToOklab([r, g, b]) {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
}

function oklabToLinear([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
}

function hexToOklch(hex) {
    const [L, a, b] = linearToOklab(hexToSrgb(hex).map(toLinear));
    return [L, Math.hypot(a, b), Math.atan2(b, a)];
}

const oklchToLinear = ([L, C, h]) => oklabToLinear([L, C * Math.cos(h), C * Math.sin(h)]);
const inGamut = (rgb) => rgb.every(v => v >= -1e-4 && v <= 1 + 1e-4);

/** CSS-style gamut mapping: reduce chroma until the color fits sRGB. */
function mapToSrgbLinear([L, C, h]) {
    if (inGamut(oklchToLinear([L, C, h]))) return oklchToLinear([L, C, h]).map(v => Math.min(1, Math.max(0, v)));
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (inGamut(oklchToLinear([L, mid, h]))) lo = mid; else hi = mid;
    }
    return oklchToLinear([L, lo, h]).map(v => Math.min(1, Math.max(0, v)));
}

const luminanceLinear = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const contrastY = (y1, y2) => (Math.max(y1, y2) + 0.05) / (Math.min(y1, y2) + 0.05);
const SURFACE_Y = luminanceLinear(hexToSrgb('#1e293b').map(toLinear));

describe('derived dark brand colors (formula in design-tokens.css)', () => {
    const accent = designTokens.match(
        /--auto-dark-blue: oklch\(from var\(--brand-blue\) max\(l, ([\d.]+)\) min\(c \* ([\d.]+), max\(c, ([\d.]+)\)\) h\);/
    );
    const ink = designTokens.match(
        /--auto-dark-charcoal: oklch\(from var\(--brand-charcoal\) clamp\(([\d.]+), ([\d.]+) - l, ([\d.]+)\) min\(c, ([\d.]+)\) h\);/
    );

    it('uses the same accent formula for blue and orange', () => {
        expect(accent).not.toBeNull();
        expect(ink).not.toBeNull();
        expect(designTokens).toContain(
            `--auto-dark-orange: oklch(from var(--brand-orange) max(l, ${accent[1]}) min(c * ${accent[2]}, max(c, ${accent[3]})) h);`
        );
    });

    const [minL, chromaBoost, chromaCap] = (accent || []).slice(1).map(Number);
    const [inkMin, inkMirror, inkMax, inkChroma] = (ink || []).slice(1).map(Number);
    const deriveAccent = ([L, C, h]) => [Math.max(L, minL), Math.min(C * chromaBoost, Math.max(C, chromaCap)), h];
    const deriveInk = ([L, C, h]) => [Math.min(Math.max(inkMirror - L, inkMin), inkMax), Math.min(C, inkChroma), h];

    it.each([
        '#14213d', '#001f3f', '#003b71', '#0b1f33', '#1e3a8a', '#3b82f6', '#0057b7',
        '#f35b04', '#e87722', '#7a1f1f', '#8b4513', '#5b2a86', '#0f4c5c', '#1d7648',
        '#000000', '#333333', '#808080'
    ])('reads at 4.5:1 or better on the dark surface: %s', (brand) => {
        const derived = mapToSrgbLinear(deriveAccent(hexToOklch(brand)));
        expect(contrastY(luminanceLinear(derived), SURFACE_Y)).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps the hue of a chromatic brand color', () => {
        for (const brand of ['#001f3f', '#7a1f1f', '#5b2a86', '#0f4c5c']) {
            const [, , hBefore] = hexToOklch(brand);
            const [, , hAfter] = deriveAccent(hexToOklch(brand));
            expect(hAfter).toBe(hBefore);
        }
    });

    it('lands close to the hand-tuned framework dark colors when given the framework light colors', () => {
        const distance = (lchA, lchB) => {
            const lab = ([L, C, h]) => [L, C * Math.cos(h), C * Math.sin(h)];
            const [a, b] = [lab(lchA), lab(lchB)];
            return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        };
        expect(distance(deriveAccent(hexToOklch(DEFAULT_LIGHT.blue)), hexToOklch(DEFAULT_DARK.blue))).toBeLessThan(0.06);
        expect(distance(deriveAccent(hexToOklch(DEFAULT_LIGHT.orange)), hexToOklch(DEFAULT_DARK.orange))).toBeLessThan(0.05);
        expect(distance(deriveInk(hexToOklch(DEFAULT_LIGHT.charcoal)), hexToOklch(DEFAULT_DARK.charcoal))).toBeLessThan(0.05);
    });

    it.each(['#23272e', '#3b2f2f', '#000000', '#1f2a44', '#d1d5db'])('turns charcoal %s into a light ink (7:1 or better)', (brand) => {
        const derived = mapToSrgbLinear(deriveInk(hexToOklch(brand)));
        expect(contrastY(luminanceLinear(derived), SURFACE_Y)).toBeGreaterThanOrEqual(7);
    });
});

// ---- Documentation -------------------------------------------------------------

describe('theme override documentation', () => {
    it('ships a template theme.css with no active rules besides an empty :root, documenting the inputs', () => {
        const active = stripComments(templateTheme);

        expect(active).not.toContain('data-theme');
        expect(active).not.toMatch(/--[\w-]+\s*:/);
        expect(templateTheme).toContain('/* --brand-blue: #14213d; */');
        expect(templateTheme).toContain('--brand-blue-dark-mode');
        expect(templateTheme).toContain('[data-theme="dark"] {');
        expect(templateTheme).not.toMatch(/Do not use a bare/);
    });

    it('documents set-once brand colors, -dark-mode inputs, and both dark selectors in the authoring guide', () => {
        const section = authoringGuide.slice(authoringGuide.indexOf('### Theme Customization'));

        expect(section).toContain('--brand-blue: #0057b7;');
        expect(section).toContain('--brand-blue-dark-mode: #8fb3ff;');
        expect(section).toContain('[data-theme="dark"] {');
        expect(section).toContain('`[data-theme="dark"] { ... }` or `:root[data-theme="dark"] { ... }`');
        expect(section).not.toMatch(/\*\*Ignored\*\*/);
        expect(authoringGuide).not.toMatch(/and dark mode automatically cascade/);
    });
});

/** Shared structural checks for documented checkbox markup. */
function expectCheckboxContract(markup) {
    const { document } = new JSDOM(`<!doctype html><body>${markup}</body>`).window;
    const group = document.querySelector('.checkbox-group');
    expect(group).not.toBeNull();
    expect(group.getAttribute('role')).toBe('group');
    const labelledBy = group.getAttribute('aria-labelledby');
    const groupName = labelledBy
        ? document.getElementById(labelledBy)?.textContent.trim()
        : group.getAttribute('aria-label');
    expect(groupName).toBeTruthy();

    const options = [...group.querySelectorAll('.checkbox-option')];
    expect(options.length).toBeGreaterThan(0);

    for (const option of options) {
        expect(option.tagName).toBe('LABEL');

        const input = option.firstElementChild;
        expect(input.matches('input[type="checkbox"]')).toBe(true);

        const custom = input.nextElementSibling;
        expect(custom.matches('span.checkbox-custom')).toBe(true);
        expect(custom.childNodes.length).toBe(0);
        expect(custom.getAttribute('aria-hidden')).toBe('true');

        const label = option.querySelector('.checkbox-label');
        expect(label.tagName).toBe('SPAN');
        expect(label.textContent.trim()).not.toBe('');
        expect(input.labels.length).toBe(1);
        expect(input.labels[0]).toBe(option);
        expect(option.querySelector('div')).toBeNull();
    }
}

describe('checkbox group markup contract', () => {
    it('keeps the sibling selectors the documented markup depends on', () => {
        const css = read('framework/css/components/checkbox-group.css');

        expect(css).toMatch(/\.checkbox-option input\[type="checkbox"\] \{[^}]*opacity: 0;/);
        expect(css).toContain('.checkbox-option input[type="checkbox"]:checked ~ .checkbox-custom {');
        expect(css).toContain('.checkbox-option input[type="checkbox"]:focus-visible ~ .checkbox-custom {');
    });

    it('documents label > input + empty span.checkbox-custom + span.checkbox-label in the authoring guide', () => {
        const start = authoringGuide.indexOf('### Checkbox Group');
        expect(start).toBeGreaterThan(-1);
        const block = authoringGuide.slice(start).match(/```html\n([\s\S]*?)```/);
        expect(block).not.toBeNull();

        expectCheckboxContract(block[1]);
    });

    it('uses the same markup in the component catalog example', () => {
        const source = read('framework/js/components/ui-components/checkbox-group.js');
        const example = source.match(/example:\s*`([\s\S]*?)`,/);
        expect(example).not.toBeNull();

        expectCheckboxContract(example[1]);
    });
});

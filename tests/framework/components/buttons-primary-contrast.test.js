/**
 * Primary button foreground (static CSS checks + contrast math).
 *
 * The stock dark theme painted --color-white (#f9fafb) text on the lightened
 * primary fill (#6b8ec4): 3.19:1. Primary-filled buttons now take black or
 * white from the fill they actually paint (--btn-fill), in every state:
 * .btn-primary / .btn-submit at rest, hover, active and focus, and the filled
 * hover of .btn-outline-primary, in light and dark mode.
 *
 * - State rules change only --btn-fill; text is always --btn-on-fill.
 * - --btn-on-fill uses the same relative color switch as --color-on-secondary
 *   (black/white crossover in xyz-d65 Y), with literal fallbacks for browsers
 *   without relative color syntax and an override a theme can set.
 * - Only existing tokens are used (no new design tokens).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const readCss = (rel) => fs.readFileSync(path.join(repoRoot, 'framework/css', rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Innermost CSS rules as { selector, body } (at-rule wrappers ignored). */
function rules(css) {
    const clean = stripComments(css);
    const out = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(clean))) {
        out.push({ selector: m[1].trim().replace(/\s+/g, ' '), body: m[2] });
    }
    return out;
}

function declarations(body) {
    const map = {};
    for (const part of body.split(';')) {
        const idx = part.indexOf(':');
        if (idx === -1) continue;
        map[part.slice(0, idx).trim()] = part.slice(idx + 1).trim().replace(/\s+/g, ' ');
    }
    return map;
}

/** Declarations of the rules whose selector list contains `selector` exactly, merged in source order. */
function ruleFor(css, selector) {
    const found = rules(css).filter(r => r.selector.split(',').map(s => s.trim()).includes(selector));
    expect(found.length, `rule for ${selector}`).toBeGreaterThan(0);
    return Object.assign({}, ...found.map(r => declarations(r.body)));
}

/** First at-rule block whose prelude starts with `prelude`: { prelude, body, full }. */
function atBlock(css, prelude) {
    const start = css.indexOf(prelude);
    expect(start, prelude).toBeGreaterThan(-1);
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}' && --depth === 0) {
            return {
                prelude: css.slice(start, open).trim().replace(/\s+/g, ' '),
                body: css.slice(open + 1, i),
                full: css.slice(start, i + 1)
            };
        }
    }
    throw new Error(`Unclosed block: ${prelude}`);
}

// ---- WCAG / color helpers -------------------------------------------------

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};
const hex = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
const mixSrgb = (a, b, wA) => a.map((v, i) => v * wA + b[i] * (1 - wA));

const BLACK = [0, 0, 0];
const WHITE = [1, 1, 1];

// ---- Sources ----------------------------------------------------------------

const buttons = stripComments(readCss('components/buttons.css'));
const supports = atBlock(buttons, '@supports (');
const supportsNot = atBlock(buttons, '@supports not (');
const topLevel = buttons.replace(supports.full, '').replace(supportsNot.full, '');

const PRIMARY_CLASSES = ['.btn-primary', '.btn-submit', '.btn-outline-primary'];
const PRIMARY_RE = /\.(btn-primary|btn-submit|btn-outline-primary)(?![\w-])/;
const isDisabledState = (item) => item.replace(/:not\(:disabled\)/g, '').includes(':disabled');

const autoExpr = ruleFor(supports.body, '.btn-primary')['--btn-on-fill'];
const thresholds = [...(autoExpr || '').matchAll(/\(([\d.]+) - y\) \* 1e6/g)].map(m => Number(m[1]));
const pickAuto = (bg) => (luminance(bg) < thresholds[0] ? WHITE : BLACK);

// Stock primary fills, from the framework palette (light and dark).
const tokens = stripComments(readCss('design-tokens.css'));
const darkStart = tokens.indexOf(':root[data-theme="dark"] {');
const tokenHex = (block, name) => {
    const m = block.match(new RegExp(`${name}:[^;#]*(#[0-9a-f]{6})`, 'i'));
    expect(m, name).not.toBeNull();
    return hex(m[1]);
};
const hoverMix = tokens.match(/--color-primary-dark:\s*color-mix\(in srgb, var\(--palette-blue\) (\d+)%, var\(--palette-black\)\)/);

function stockFills() {
    expect(darkStart).toBeGreaterThan(-1);
    expect(hoverMix, '--color-primary-dark mix').not.toBeNull();
    expect(tokens).toMatch(/--color-primary-hover:\s*var\(--color-primary-dark\)/);
    const w = Number(hoverMix[1]) / 100;
    const light = tokens.slice(0, darkStart);
    const dark = tokens.slice(darkStart);
    const fill = (block) => tokenHex(block, '--palette-blue');
    const hover = (block) => mixSrgb(tokenHex(block, '--palette-blue'), tokenHex(block, '--palette-black'), w);
    return {
        light: { rest: fill(light), hover: hover(light), fallback: WHITE },
        dark: { rest: fill(dark), hover: hover(dark), fallback: BLACK, oldText: tokenHex(dark, '--palette-black') }
    };
}

// ---- Tests ------------------------------------------------------------------

describe('primary buttons paint text from the fill they render', () => {
    it.each(['.btn-primary', '.btn-submit'])('%s at rest and on hover uses --btn-fill and --btn-on-fill', (sel) => {
        const rest = ruleFor(topLevel, sel);
        expect(rest['--btn-fill']).toBe('var(--color-primary)');
        expect(rest.background).toBe('var(--btn-fill)');
        expect(rest['border-color']).toBe('var(--btn-fill)');
        expect(rest.color).toBe('var(--btn-on-fill)');

        const hover = ruleFor(topLevel, `${sel}:hover:not(:disabled)`);
        expect(hover['--btn-fill']).toBe('var(--color-primary-hover)');
        expect(hover.background).toBe('var(--btn-fill)');
        expect(hover['border-color']).toBe('var(--btn-fill)');
        expect(hover.color).toBe('var(--btn-on-fill)');
    });

    it('.btn-outline-primary keeps primary text at rest and fills with --btn-on-fill text on hover', () => {
        const rest = ruleFor(topLevel, '.btn-outline-primary');
        expect(rest['--btn-fill']).toBe('var(--color-primary)');
        expect(rest.background).toBe('transparent');
        expect(rest.color).toBe('var(--color-primary)');

        const hover = ruleFor(topLevel, '.btn-outline-primary:hover:not(:disabled)');
        expect(hover.background).toBe('var(--btn-fill)');
        expect(hover.color).toBe('var(--btn-on-fill)');
    });

    it.each(['components/buttons.css', 'components/assessments.css'])(
        'no other primary state rule in %s repaints fill or text directly (active, focus, ...)',
        (file) => {
            for (const { selector, body } of rules(readCss(file))) {
                const decl = declarations(body);
                for (const item of selector.split(',').map(s => s.trim())) {
                    if (!PRIMARY_RE.test(item) || isDisabledState(item)) continue;
                    const where = `${file}: ${item}`;
                    for (const prop of ['background', 'background-color']) {
                        if (prop in decl) expect(['var(--btn-fill)', 'transparent'], where).toContain(decl[prop]);
                    }
                    if ('color' in decl && item !== '.btn-outline-primary') {
                        expect(decl.color, where).toBe('var(--btn-on-fill)');
                    }
                    // A filter or opacity would change the rendered fill without changing --btn-fill.
                    expect(decl.filter, where).toBeUndefined();
                    expect(decl.opacity, where).toBeUndefined();
                    // Only plain class rules set --btn-on-fill, so a theme override wins in every state.
                    if ('--btn-on-fill' in decl) expect(item, where).toMatch(/^(:where\([^)]*\) )?\.[\w-]+$/);
                }
            }
        }
    );

    it('builds fill and text only from existing primary tokens (no new design tokens)', () => {
        const paint = new Set();
        const used = new Set();
        for (const { selector, body } of rules(buttons)) {
            if (!selector.split(',').some(item => PRIMARY_RE.test(item) && !isDisabledState(item))) continue;
            for (const [prop, value] of Object.entries(declarations(body))) {
                const names = [...value.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]);
                names.forEach(n => used.add(n));
                if (['background', 'color', '--btn-fill', '--btn-on-fill'].includes(prop)) {
                    names.forEach(n => paint.add(n));
                }
            }
        }
        expect([...paint].sort()).toEqual(['--btn-fill', '--btn-on-fill', '--color-primary', '--color-primary-hover']);
        expect(used.has('--color-white')).toBe(false);

        const defined = (css) => new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(m => m[1]));
        const known = new Set([...defined(tokens), ...defined(buttons)]);
        for (const name of used) expect(known.has(name), `${name} is defined`).toBe(true);
    });
});

describe('--btn-on-fill black/white switch', () => {
    it('uses the relative color switch of --color-on-secondary at the black/white crossover', () => {
        expect(autoExpr.startsWith('color(from var(--btn-fill) xyz-d65 ')).toBe(true);
        expect(autoExpr).toMatch(/\* 0\.9505\) clamp\(0, \([\d.]+ - y\) \* 1e6, 1\) calc\(clamp\(0, \([\d.]+ - y\) \* 1e6, 1\) \* 1\.0891\) \/ 1\)$/);
        expect(thresholds).toHaveLength(3);
        expect(new Set(thresholds).size).toBe(1);
        // crossover where black and white give equal contrast: sqrt(1.05 * 0.05) - 0.05
        expect(thresholds[0]).toBeCloseTo(Math.sqrt(1.05 * 0.05) - 0.05, 3);
        for (const cls of PRIMARY_CLASSES) {
            expect(ruleFor(supports.body, cls)['--btn-on-fill']).toBe(autoExpr);
        }
    });

    it('gates the switch and the fallback on the same feature query', () => {
        expect(supports.prelude).toMatch(/^@supports \(color: color\(from red xyz-d65 /);
        expect(supportsNot.prelude.replace('@supports not (', '@supports (')).toBe(supports.prelude);
    });

    it('reaches 4.5:1 on every solid fill (12-bit sweep)', () => {
        let worst = Infinity;
        for (let r = 0; r < 16; r++) for (let g = 0; g < 16; g++) for (let b = 0; b < 16; b++) {
            const bg = [r / 15, g / 15, b / 15];
            worst = Math.min(worst, contrast(bg, pickAuto(bg)));
        }
        expect(worst).toBeGreaterThanOrEqual(4.5);
    });

    it('falls back to white in light mode and black in dark mode at overridable specificity', () => {
        for (const cls of PRIMARY_CLASSES) {
            expect(ruleFor(topLevel, cls)['--btn-on-fill']).toBe('#ffffff');
            expect(ruleFor(supportsNot.body, `:where(:root[data-theme="dark"]) ${cls}`)['--btn-on-fill']).toBe('#000000');
        }
    });

    it('reaches 4.5:1 on the stock fills, light and dark, at rest and on hover, with and without relative color', () => {
        const fills = stockFills();
        for (const [mode, f] of Object.entries(fills)) {
            for (const state of ['rest', 'hover']) {
                const where = `${mode} ${state}`;
                expect(contrast(f[state], pickAuto(f[state])), `${where} (relative color)`).toBeGreaterThanOrEqual(4.5);
                expect(contrast(f[state], f.fallback), `${where} (fallback)`).toBeGreaterThanOrEqual(4.5);
            }
        }
        // The dark-mode failure this fixes: --color-white text on the stock dark primary.
        expect(contrast(fills.dark.rest, fills.dark.oldText)).toBeLessThan(4.5);
        expect(pickAuto(fills.dark.rest)).toEqual(BLACK);
        expect(pickAuto(fills.light.rest)).toEqual(WHITE);
    });
});

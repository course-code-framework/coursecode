/**
 * Branding regressions (static CSS checks + contrast math).
 *
 * - Article header tokens must live at the root level so a theme's
 *   `:root { --header-bg; --header-text }` wins, while each layout keeps its
 *   default header colors.
 * - --color-on-secondary must reach WCAG AA (4.5:1) on any solid secondary
 *   fill and across --gradient-secondary, and every secondary-filled
 *   component must use it.
 * - The hero must use a modest, token-driven min-height (no fixed height).
 *
 * Computed-style checks in a real browser live in
 * tests/e2e/theme-variants.e2e.test.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const readCss = (rel) => fs.readFileSync(path.join(repoRoot, 'framework/css', rel), 'utf8');

/** Innermost CSS rules as { selector, body } (comments stripped; at-rule wrappers ignored). */
function rules(css) {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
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

/**
 * Declarations of the rules whose selector list contains `selector` exactly,
 * merged in source order. `{ first: true }` returns only the first such rule
 * (e.g. the static :root block, before the @supports override).
 */
function ruleFor(css, selector, { first = false } = {}) {
    const found = rules(css).filter(r => r.selector.split(',').map(s => s.trim()).includes(selector));
    expect(found.length, `rule for ${selector}`).toBeGreaterThan(0);
    const picked = first ? found.slice(0, 1) : found;
    return Object.assign({}, ...picked.map(r => declarations(r.body)));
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

function toOklab([r, g, b]) {
    const [lr, lg, lb] = [r, g, b].map(toLinear);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
    return [
        0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    ];
}
function fromOklab([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const lin = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
    ];
    return lin.map(v => {
        const c = Math.min(1, Math.max(0, v));
        return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
    });
}

const BLACK = [0, 0, 0];
const WHITE = [1, 1, 1];

// ---- Article header ---------------------------------------------------------

describe('article header honors root theme overrides', () => {
    const article = readCss('layouts/article.css');

    it('declares the article header tokens on the root element, not on .course-header', () => {
        const rootTokens = ruleFor(article, '[data-layout="article"]');
        expect(rootTokens['--header-bg']).toBe('var(--bg-surface)');
        expect(rootTokens['--header-text']).toBe('var(--color-primary)');

        const headerRule = ruleFor(article, '[data-layout="article"] .course-header');
        expect(headerRule['--header-bg']).toBeUndefined();
        expect(headerRule['--header-text']).toBeUndefined();
        // background comes from 02-layout.css so header-style variants still apply
        expect(headerRule.background).toBeUndefined();
    });

    it('keeps article control tints equal to the old primary tints by default', () => {
        const rootTokens = ruleFor(article, '[data-layout="article"]');
        expect(rootTokens['--header-control-bg-hover']).toBe('color-mix(in srgb, var(--header-text) 10%, transparent)');
        expect(rootTokens['--header-control-bg-active']).toBe('color-mix(in srgb, var(--header-text) 20%, transparent)');
        // and the alpha tokens they replace are the same mixes of --color-primary
        const tokens = readCss('design-tokens.css');
        expect(tokens).toContain('--color-primary-alpha-10: color-mix(in srgb, var(--color-primary) 10%, transparent);');
        expect(tokens).toContain('--color-primary-alpha-20: color-mix(in srgb, var(--color-primary) 20%, transparent);');
    });

    it('does not change the global or traditional header defaults', () => {
        const rootDefaults = ruleFor(readCss('design-tokens.css'), ':root', { first: true });
        expect(rootDefaults['--header-bg']).toBe('var(--gradient-header)');
        expect(rootDefaults['--header-text']).toBe('var(--color-white)');
        expect(ruleFor(readCss('layouts/traditional.css'), '[data-layout="traditional"]')['--header-bg'])
            .toBe('var(--color-primary)');
    });
});

// ---- On-secondary -----------------------------------------------------------

describe('--color-on-secondary', () => {
    const tokens = readCss('design-tokens.css');
    const supportsBlock = tokens.slice(tokens.indexOf('@supports (color: color(from'));
    const threshold = Number(supportsBlock.match(/\(([\d.]+) - y\) \* 1e6/)[1]);
    const mixWeight = Number(supportsBlock.match(/var\(--color-secondary\) (\d+)%/)[1]) / 100;

    const pickOnSecondary = (bg) => (luminance(bg) < threshold ? WHITE : BLACK);
    const gradientEnd = (bg) => {
        const fg = pickOnSecondary(bg);
        const opposite = luminance(fg) < 0.5 ? WHITE : BLACK;
        return mixSrgb(bg, opposite, mixWeight);
    };

    it('defines a static fallback and a luminance-based switch at the black/white crossover', () => {
        const root = ruleFor(tokens, ':root', { first: true });
        expect(root['--color-on-secondary']).toBe('#000000');
        expect(root['--color-secondary-text']).toBe('var(--color-on-secondary)');
        expect(root['--gradient-secondary']).toContain('var(--color-secondary-gradient-end)');
        // crossover where black and white give equal contrast: sqrt(1.05 * 0.05) - 0.05
        expect(threshold).toBeCloseTo(Math.sqrt(1.05 * 0.05) - 0.05, 3);
        expect(supportsBlock).toContain('--color-on-secondary: color(from var(--color-secondary) xyz-d65');
    });

    it('does not set on-secondary tokens inside the dark palette block', () => {
        const darkStart = tokens.indexOf('[data-theme="dark"] {');
        const dark = tokens.slice(darkStart, tokens.indexOf('\n}', darkStart));
        expect(dark).not.toMatch(/--color-on-secondary|--color-secondary-gradient-end/);
    });

    it('reaches 4.5:1 on every solid secondary color (12-bit sweep)', () => {
        let worst = Infinity;
        for (let r = 0; r < 16; r++) for (let g = 0; g < 16; g++) for (let b = 0; b < 16; b++) {
            const bg = [r / 15, g / 15, b / 15];
            worst = Math.min(worst, contrast(bg, pickOnSecondary(bg)));
        }
        expect(worst).toBeGreaterThanOrEqual(4.5);
    });

    it('keeps 4.5:1 across the whole secondary gradient (sRGB and Oklab interpolation)', () => {
        let worst = Infinity;
        for (let r = 0; r < 16; r++) for (let g = 0; g < 16; g++) for (let b = 0; b < 16; b++) {
            const start = [r / 15, g / 15, b / 15];
            const end = gradientEnd(start);
            const fg = pickOnSecondary(start);
            const [labStart, labEnd] = [toOklab(start), toOklab(end)];
            for (let t = 0; t <= 1.0001; t += 0.1) {
                worst = Math.min(
                    worst,
                    contrast(mixSrgb(end, start, t), fg),
                    contrast(fromOklab(mixSrgb(labEnd, labStart, t)), fg)
                );
            }
        }
        expect(worst).toBeGreaterThanOrEqual(4.5);
    });

    it('passes with the static fallback on the default orange secondary', () => {
        const orange = hex('#f35b04');
        const fallbackEnd = mixSrgb(orange, WHITE, 0.8);
        expect(ruleFor(tokens, ':root', { first: true })['--color-secondary-gradient-end'])
            .toBe('color-mix(in srgb, var(--color-secondary) 80%, #ffffff)');
        expect(contrast(orange, BLACK)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(fallbackEnd, BLACK)).toBeGreaterThanOrEqual(4.5);
    });

    it.each([
        ['components/steps.css', '[data-component="steps"] .step-number'],
        ['interactions/drag-drop.css', '.drag-item'],
        ['interactions/drag-drop.css', '.drag-item .remove-item'],
        ['interactions/sequencing.css', '.sequence-item'],
        ['components/checkbox-group.css', '.checkbox-custom::after'],
        ['interactions/true-false.css', '.true-false-options label:has(input[type="radio"]:checked)::after'],
        ['components/callouts.css', '.callout--filled.callout-tip'],
        ['components/hero.css', '.hero-badge.hero-badge-secondary'],
        ['utilities/icons.css', '.icon-bg-secondary-solid'],
        ['components/flip-cards.css', '.flip-card-back.bg-secondary']
    ])('%s %s uses --color-on-secondary', (file, selector) => {
        expect(ruleFor(readCss(file), selector).color).toBe('var(--color-on-secondary)');
    });

    it('draws step numbers on the secondary-only gradient', () => {
        const step = ruleFor(readCss('components/steps.css'), '[data-component="steps"] .step-number');
        expect(step.background).toBe('var(--gradient-secondary)');
    });

    it('returns sequencing feedback states to surface text', () => {
        const seq = readCss('interactions/sequencing.css');
        expect(ruleFor(seq, '.sequence-item.correct').color).toBe('var(--text-primary)');
        expect(ruleFor(seq, '.sequence-item.incorrect').color).toBe('var(--text-primary)');
    });
});

// ---- Hero -------------------------------------------------------------------

describe('hero height', () => {
    const hero = readCss('components/hero.css');

    it('uses configurable min-height tokens instead of fixed viewport heights', () => {
        expect(hero).not.toMatch(/min-height:\s*\d+vh/);
        expect(ruleFor(hero, '[data-component="hero"]')['min-height'])
            .toBe('var(--hero-min-height, clamp(16rem, 45vh, 30rem))');
        expect(ruleFor(hero, '[data-component="hero"].hero-split')['min-height'])
            .toBe('var(--hero-split-min-height, clamp(20rem, 55vh, 36rem))');
    });

    it('never sets a fixed height on the hero container (content must not clip)', () => {
        for (const { selector, body } of rules(hero)) {
            if (!/^\[data-component="hero"\](\.[\w-]+)*$/.test(selector)) continue;
            const decl = declarations(body);
            expect(decl.height, selector).toBeUndefined();
            expect(decl['max-height'], selector).toBeUndefined();
        }
    });

    it('defines modest defaults in design tokens (below the old 60vh)', () => {
        const root = ruleFor(readCss('design-tokens.css'), ':root', { first: true });
        expect(root['--hero-min-height']).toBe('clamp(16rem, 45vh, 30rem)');
        expect(root['--hero-split-min-height']).toBe('clamp(20rem, 55vh, 36rem)');
    });
});

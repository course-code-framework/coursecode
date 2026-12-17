/**
 * theme-css.js - Course theme.css inputs, build transform, and preview editing
 *
 * The color system separates what a course author sets from what components
 * read:
 *
 *   Author inputs (course/theme.css, set on :root, never set by the framework)
 *     --brand-<name>              brand color for both modes
 *     --brand-<name>-light-mode   optional exact light-mode value
 *     --brand-<name>-dark-mode    optional exact dark-mode value
 *
 *   Resolved tokens (framework/css/design-tokens.css)
 *     --palette-<name>            what every other token and component reads
 *
 * In dark mode the framework derives a readable counterpart of --brand-blue,
 * --brand-charcoal and --brand-orange (see design-tokens.css); the other
 * palette colors keep the framework's dark values unless a -dark-mode input
 * is set.
 *
 * transformThemeCss() runs at build time on course/theme.css (wired into the
 * Vite build through vite-plugin-content-discovery.js). It maps the forms
 * authors already write onto those inputs, using PostCSS and exact selector
 * classification (no selector rewriting, no evaluation of author values):
 *
 *   :root / html { --palette-<name>: X }            -> --brand-<name>: X
 *   [data-theme="light"] (any root form) palette    -> --brand-<name>-light-mode
 *   [data-theme="dark"]  (any root form) palette    -> --brand-<name>-dark-mode
 *   [data-theme="dark"]  (any root form) other --*  -> marked !important
 *
 * The last line is what lets a bare [data-theme="dark"] block (0,1,0) beat the
 * framework's :root[data-theme="dark"] block (0,2,0) without the author
 * knowing about specificity. Only custom properties in rules whose every
 * selector targets the root element in dark mode are touched.
 */

import postcss from 'postcss';

/** Palette names, in design-tokens.css order. */
export const PALETTE_NAMES = Object.freeze([
    'white', 'black', 'gray', 'charcoal', 'blue', 'blue-light',
    'green', 'yellow', 'amber', 'orange', 'red'
]);

/** Palette colors whose dark-mode value is derived from the author's brand input. */
export const DARK_DERIVED_PALETTE = Object.freeze(['blue', 'charcoal', 'orange']);

const PALETTE_SET = new Set(PALETTE_NAMES);
const MODES = new Set(['light', 'dark']);

/**
 * Author input name for a palette color.
 * @param {string} name - Palette name (e.g. 'blue')
 * @param {'light'|'dark'|null} [mode] - Mode-specific input, or null for both modes
 * @returns {string} e.g. '--brand-blue', '--brand-blue-dark-mode'
 */
export function paletteInputName(name, mode = null) {
    if (!PALETTE_SET.has(name)) throw new Error(`Unknown palette color: ${name}`);
    if (mode !== null && !MODES.has(mode)) throw new Error(`Unknown theme mode: ${mode}`);
    return mode ? `--brand-${name}-${mode}-mode` : `--brand-${name}`;
}

/** Palette name of a legacy `--palette-<name>` property, or null. */
function legacyPaletteName(prop) {
    if (!prop.startsWith('--palette-')) return null;
    const name = prop.slice('--palette-'.length);
    return PALETTE_SET.has(name) ? name : null;
}

/** Palette name of a both-modes input (`--brand-<name>` or legacy `--palette-<name>`), or null. */
function basePaletteName(prop) {
    if (prop.startsWith('--brand-')) {
        const name = prop.slice('--brand-'.length);
        return PALETTE_SET.has(name) ? name : null;
    }
    return legacyPaletteName(prop);
}

// =============================================================================
// SELECTOR CLASSIFICATION
// =============================================================================

/**
 * Parse the value side of a `[data-theme=...]` attribute selector.
 * Returns the attribute value, or null when the attribute is not an exact
 * `data-theme` match (other names, `~=`/`|=`/`^=` operators, case flags).
 */
function parseThemeAttribute(inner) {
    const eq = inner.indexOf('=');
    if (eq === -1) return null;
    const name = inner.slice(0, eq).trim();
    if (name !== 'data-theme') return null;
    let value = inner.slice(eq + 1).trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
        if (value.length < 2 || value[value.length - 1] !== quote) return null;
        value = value.slice(1, -1);
    }
    for (const char of value) {
        const ok = (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z')
            || (char >= '0' && char <= '9') || char === '-' || char === '_';
        if (!ok) return null;
    }
    return value || null;
}

const isNameChar = (char) => char !== undefined && (
    (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z')
    || (char >= '0' && char <= '9') || char === '-' || char === '_'
);

/**
 * Classify one selector (no commas) that can only match the root element.
 *
 *   ':root', 'html'                                         -> 'root'
 *   ':root[data-theme="dark"]', 'html[data-theme=dark]',
 *   '[data-theme="dark"]'                                   -> 'dark'
 *   the same with "light"                                   -> 'light'
 *
 * Anything else (descendants, classes, pseudo-classes other than :root,
 * other attributes, other theme names) returns null.
 *
 * @param {string} selector
 * @returns {'root'|'light'|'dark'|null}
 */
export function classifyThemeSelector(selector) {
    const s = String(selector).trim();
    if (!s) return null;

    let i = 0;
    let rootElement = false;
    let theme;

    if (s.slice(0, 4).toLowerCase() === 'html' && !isNameChar(s[4])) {
        rootElement = true;
        i = 4;
    }

    while (i < s.length) {
        if (s.startsWith(':root', i) && !isNameChar(s[i + 5])) {
            rootElement = true;
            i += 5;
            continue;
        }
        if (s[i] === '[') {
            if (theme !== undefined) return null;
            const end = s.indexOf(']', i);
            if (end === -1) return null;
            const value = parseThemeAttribute(s.slice(i + 1, end));
            if (value === null) return null;
            theme = value;
            i = end + 1;
            continue;
        }
        return null;
    }

    if (theme === undefined) return rootElement ? 'root' : null;
    return MODES.has(theme) ? theme : null;
}

/**
 * Classify a PostCSS rule: the shared class of all its selectors, or null when
 * any selector is something else or the rule is nested inside another rule.
 * @param {import('postcss').Rule} rule
 * @returns {'root'|'light'|'dark'|null}
 */
export function classifyThemeRule(rule) {
    if (!rule || rule.type !== 'rule') return null;
    if (rule.parent && rule.parent.type === 'rule') return null;
    let kind = null;
    for (const selector of rule.selectors) {
        const current = classifyThemeSelector(selector);
        if (!current || (kind && current !== kind)) return null;
        kind = current;
    }
    return kind;
}

// =============================================================================
// BUILD TRANSFORM
// =============================================================================

/**
 * Map the theme.css forms authors write onto the framework's theme inputs.
 * Values are copied verbatim; nothing is evaluated. Idempotent.
 *
 * @param {string} css - course/theme.css source
 * @param {{ from?: string }} [options]
 * @returns {string} Transformed CSS (the input string when nothing changed)
 */
export function transformThemeCss(css, { from } = {}) {
    const root = postcss.parse(css, from ? { from } : undefined);
    let changed = false;

    root.walkRules((rule) => {
        const kind = classifyThemeRule(rule);
        if (!kind) return;

        rule.each((node) => {
            if (node.type !== 'decl' || !node.prop.startsWith('--')) return;

            const palette = legacyPaletteName(node.prop);
            if (palette) {
                const target = paletteInputName(palette, kind === 'root' ? null : kind);
                // Legacy themes may already feed a private brand token into the
                // palette. Never turn that mapping into a self-reference.
                if (new RegExp(`var\\(\\s*${target}\\s*[,)]`).test(node.value)) {
                    if (new RegExp(`^var\\(\\s*${target}\\s*\\)$`).test(node.value.trim())) {
                        node.remove();
                        changed = true;
                    }
                    return;
                }
                node.prop = target;
                changed = true;
                return;
            }

            if (kind === 'dark' && !node.important) {
                node.important = true;
                changed = true;
            }
        });
    });

    return changed ? root.toString() : css;
}

// =============================================================================
// READING AND EDITING (preview config panel)
// =============================================================================

/** Top-level (not inside @media etc.) rules that target the root element in both modes. */
function topLevelRootRules(root) {
    return root.nodes.filter(node => node.type === 'rule' && classifyThemeRule(node) === 'root');
}

/**
 * Both-modes palette inputs a theme sets, keyed by palette name. Reads
 * `--brand-<name>` and the legacy `--palette-<name>` from top-level :root/html
 * rules (the same declarations transformThemeCss maps to inputs); the last
 * declaration wins, as in the cascade.
 *
 * @param {string} css - course/theme.css source
 * @returns {Record<string, string>} e.g. { blue: '#003b71' }; {} when unparsable
 */
export function readThemePaletteInputs(css) {
    let root;
    try {
        root = postcss.parse(css || '');
    } catch {
        return {};
    }
    const inputs = {};
    for (const rule of topLevelRootRules(root)) {
        rule.each((node) => {
            if (node.type !== 'decl') return;
            const name = basePaletteName(node.prop);
            if (name) inputs[name] = node.value.trim();
        });
    }
    return inputs;
}

/** Innermost var() fallback: `var(--a, var(--b, #fff))` -> `#fff`. */
function innermostFallback(value) {
    let current = String(value).trim();
    while (current.startsWith('var(') && current.endsWith(')')) {
        const inner = current.slice(4, -1);
        let depth = 0;
        let comma = -1;
        for (let i = 0; i < inner.length; i++) {
            const char = inner[i];
            if (char === '(') depth++;
            else if (char === ')') depth--;
            else if (char === ',' && depth === 0) { comma = i; break; }
        }
        if (comma === -1) return null;
        current = inner.slice(comma + 1).trim();
    }
    return current || null;
}

/**
 * Framework light-mode palette defaults from design-tokens.css, keyed by
 * palette name (the literal fallback of each `--palette-<name>` in the first
 * :root block).
 *
 * @param {string} css - framework/css/design-tokens.css source
 * @returns {Record<string, string>}
 */
export function readFrameworkPaletteDefaults(css) {
    const root = postcss.parse(css || '');
    const block = root.nodes.find(node => node.type === 'rule' && node.selector.trim() === ':root');
    const defaults = {};
    if (!block) return defaults;
    block.each((node) => {
        if (node.type !== 'decl') return;
        const name = legacyPaletteName(node.prop);
        if (name && !(name in defaults)) {
            const value = innermostFallback(node.value);
            if (value) defaults[name] = value;
        }
    });
    return defaults;
}

const TOKEN_NAME = /^--[A-Za-z0-9_-]+$/;

/** Reject values that could end the declaration or rule, or hide text in a comment. */
function assertSafeTokenValue(value) {
    if (typeof value !== 'string' || value.length > 200) {
        throw new Error('Invalid theme value');
    }
    for (const forbidden of [';', '{', '}', '\n', '\r', '/*', '*/', '<', '\\']) {
        if (value.includes(forbidden)) throw new Error('Invalid theme value');
    }
}

/**
 * Property names that set the same theme input. Palette colors accept the
 * input name and the legacy `--palette-<name>`; the input name is canonical.
 */
function tokenAliases(token) {
    const name = basePaletteName(token);
    return name ? [paletteInputName(name), `--palette-${name}`] : [token];
}

/**
 * Set or remove a both-modes theme token on the root element of theme.css.
 *
 * Edits the last top-level :root/html declaration of the token (or its legacy
 * palette alias); otherwise adds the canonical name at the start of the first
 * top-level `:root` block, creating one after any leading @import/@charset if
 * needed. A null/empty value removes every top-level root declaration of the
 * token and its alias.
 *
 * @param {string} css - Current theme.css source ('' when missing)
 * @param {string} token - Custom property name, e.g. '--brand-blue'
 * @param {string|null} value - New value, or null/'' to reset
 * @returns {{ css: string, action: 'updated'|'reset' }}
 */
export function setThemeToken(css, token, value) {
    if (typeof token !== 'string' || !TOKEN_NAME.test(token)) {
        throw new Error('Invalid theme token');
    }

    let root;
    try {
        root = postcss.parse(css || '');
    } catch (error) {
        throw new Error(`theme.css could not be parsed: ${error.reason || error.message}`);
    }

    const aliases = tokenAliases(token);
    const existing = [];
    for (const rule of topLevelRootRules(root)) {
        rule.each((node) => {
            if (node.type === 'decl' && aliases.includes(node.prop)) existing.push(node);
        });
    }

    if (value === null || value === undefined || String(value).trim() === '') {
        existing.forEach(node => node.remove());
        return { css: root.toString(), action: 'reset' };
    }

    const nextValue = String(value).trim();
    assertSafeTokenValue(nextValue);

    if (existing.length > 0) {
        existing[existing.length - 1].value = nextValue;
        return { css: root.toString(), action: 'updated' };
    }

    let target = root.nodes.find(node => node.type === 'rule' && node.selector.trim() === ':root');
    if (!target) {
        target = postcss.rule({ selector: ':root' });
        const firstContent = root.nodes.find(node =>
            node.type !== 'comment'
            && !(node.type === 'atrule' && ['import', 'charset'].includes(node.name.toLowerCase())));
        if (firstContent) root.insertBefore(firstContent, target);
        else root.append(target);
    }
    target.prepend(postcss.decl({ prop: aliases[0], value: nextValue }));
    return { css: root.toString(), action: 'updated' };
}
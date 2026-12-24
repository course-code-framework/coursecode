/**
 * Header logo (`branding.logo`) path rules and rendering.
 *
 * Accepted values:
 * - `assets/images/logo.svg`: relative to `course/`, the same form slide
 *   assets and components use
 * - `course/assets/images/logo.svg` and `./course/assets/images/logo.svg`:
 *   the packaged path (the template default), kept as-is
 * - `https://...`: a remote image, shown as `<img>` and never inlined
 * - `data:image/...`: what portable HTML exports substitute, shown as `<img>`
 *
 * Anything else is rejected: other URL schemes, absolute or protocol-relative
 * URLs, `.`/`..` segments (also percent-encoded), backslashes, control
 * characters, and files outside `course/assets/`.
 *
 * `classifyLogoPath()` has no DOM or browser dependencies so the build linter
 * can apply exactly the same rules in Node.
 */

import { resolvePortableAssetUrl } from './portable-assets.js';

const DATA_IMAGE_PATTERN = /^data:image\/[a-z0-9.+-]+[;,]/i;
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f\\]/;
const MAX_REPORTED_LENGTH = 120;

function shorten(value) {
    const text = typeof value === 'string' ? value : String(value);
    return text.length > MAX_REPORTED_LENGTH ? `${text.slice(0, MAX_REPORTED_LENGTH)}…` : text;
}

function unsafe(value, reason) {
    return { kind: 'unsafe', reason: `branding.logo "${shorten(value)}" ${reason}` };
}

/**
 * Classify a `branding.logo` value.
 *
 * @param {unknown} value
 * @returns {{kind: 'none'}
 *   | {kind: 'unsafe', reason: string}
 *   | {kind: 'local', url: string, assetPath: string, inline: boolean}
 *   | {kind: 'remote'|'data', url: string, inline: false}}
 *   For `local`, `url` is relative to the course index.html
 *   (`./course/assets/...`) and `assetPath` is the decoded path inside
 *   `course/assets/`.
 */
export function classifyLogoPath(value) {
    if (value === undefined || value === null) return { kind: 'none' };
    if (typeof value !== 'string') return unsafe(value, 'must be a string path such as "assets/images/logo.svg".');

    const trimmed = value.trim();
    if (!trimmed) return { kind: 'none' };
    if (UNSAFE_CHARACTERS.test(trimmed)) return unsafe(value, 'contains a backslash or control character.');

    if (DATA_IMAGE_PATTERN.test(trimmed)) return { kind: 'data', url: trimmed, inline: false };
    if (/^https:\/\//i.test(trimmed)) return { kind: 'remote', url: trimmed, inline: false };
    if (trimmed.startsWith('//')) return unsafe(value, 'is a protocol-relative URL. Put the file in course/assets/ and use "assets/...".');
    if (SCHEME_PATTERN.test(trimmed)) return unsafe(value, 'uses a URL scheme that is not allowed. Use "assets/...", an https:// URL, or a data:image/ URL.');
    if (trimmed.startsWith('/')) return unsafe(value, 'is an absolute path, which breaks inside an LMS. Use "assets/..." (relative to course/).');

    const [, pathPart, suffix] = trimmed.match(/^([^?#]*)(.*)$/);
    const withoutDot = pathPart.replace(/^(?:\.\/)+/, '');

    let rest;
    if (withoutDot.startsWith('course/assets/')) {
        rest = withoutDot.slice('course/assets/'.length);
    } else if (withoutDot.startsWith('assets/')) {
        rest = withoutDot.slice('assets/'.length);
    } else {
        return unsafe(value, 'must point to a file in course/assets/, for example "assets/images/logo.svg".');
    }

    let assetPath;
    try {
        assetPath = decodeURIComponent(rest);
    } catch {
        return unsafe(value, 'is not a valid URL path.');
    }
    if (UNSAFE_CHARACTERS.test(assetPath)) return unsafe(value, 'contains a backslash or control character.');

    const segments = assetPath.split('/');
    if (segments.some(segment => segment === '..' || segment === '.')) {
        return unsafe(value, 'must not contain "." or ".." path segments.');
    }
    if (segments.some(segment => segment === '')) {
        return unsafe(value, 'must name a file inside course/assets/.');
    }

    return {
        kind: 'local',
        url: `./course/assets/${rest}${suffix}`,
        assetPath,
        inline: /\.svg$/i.test(assetPath)
    };
}

/**
 * Parse SVG markup for inlining, removing anything that can run script or
 * load other documents. Returns an element imported into `doc`, or null when
 * the markup is not a well-formed `<svg>` document.
 *
 * @param {string} svgText
 * @param {Document} doc
 * @returns {SVGElement|null}
 */
export function parseSafeSvg(svgText, doc) {
    if (typeof svgText !== 'string' || !svgText.trim() || !doc) return null;
    const Parser = doc.defaultView?.DOMParser || globalThis.DOMParser;
    if (typeof Parser !== 'function') return null;

    const parsed = new Parser().parseFromString(svgText, 'image/svg+xml');
    const root = parsed?.documentElement;
    if (!root || root.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length > 0) {
        return null;
    }

    const elements = [root, ...root.getElementsByTagName('*')];
    for (const element of elements) {
        const name = element.localName.toLowerCase();
        if (name === 'script' || name === 'foreignobject' || name === 'iframe' || name === 'embed' || name === 'object') {
            element.remove();
            continue;
        }
        const animatedAttribute = element.getAttribute('attributeName');
        if (animatedAttribute && /^(?:xlink:)?href$|^on/i.test(animatedAttribute.trim())) {
            element.remove();
            continue;
        }
        for (const attribute of [...element.attributes]) {
            const attributeName = attribute.name.toLowerCase();
            const isHandler = attributeName.startsWith('on');
            const isExternalReference = attribute.localName === 'href' && !attribute.value.trim().startsWith('#');
            if (isHandler || isExternalReference) {
                element.removeAttributeNode(attribute);
            }
        }
    }

    return doc.importNode(root, true);
}

function createLogoImage(doc, url, label, warn) {
    const img = doc.createElement('img');
    img.className = 'logo';
    img.setAttribute('alt', label);
    img.addEventListener('error', () => {
        img.remove();
        warn(`Header logo could not be loaded: ${shorten(url)}. Check branding.logo in course-config.js; the file belongs in course/assets/.`, {
            domain: 'branding',
            operation: 'loadLogo',
            logo: shorten(url)
        });
    }, { once: true });
    img.setAttribute('src', url);
    return img;
}

async function createLogoElement(doc, logo, label, fetchImpl, warn) {
    const url = logo.kind === 'local' ? resolvePortableAssetUrl(logo.url) : logo.url;
    const canInline = logo.inline && url === logo.url && typeof fetchImpl === 'function';

    // SVG logos are inlined so they can inherit color via currentColor.
    if (canInline) {
        try {
            const response = await fetchImpl(url);
            if (response?.ok) {
                const svg = parseSafeSvg(await response.text(), doc);
                if (svg) {
                    svg.setAttribute('aria-hidden', 'true');
                    svg.setAttribute('focusable', 'false');
                    const wrapper = doc.createElement('span');
                    wrapper.className = 'logo';
                    wrapper.setAttribute('role', 'img');
                    wrapper.setAttribute('aria-label', label);
                    wrapper.appendChild(svg);
                    return wrapper;
                }
            }
        } catch {
            // Fall through to <img>; its error handler reports a missing file.
        }
    }

    return createLogoImage(doc, url, label, warn);
}

/**
 * Render the header brand (logo and course title) into `container`.
 * Unsafe or broken logos are reported through `warn` and left out; the
 * course title is always rendered as text.
 *
 * @param {HTMLElement} container
 * @param {object} options
 * @param {object} [options.branding] - courseConfig.branding
 * @param {string} [options.courseTitle]
 * @param {Function} [options.fetchImpl]
 * @param {Function} [options.warn] - (message, context) => void
 */
export async function renderBrand(container, { branding = {}, courseTitle, fetchImpl, warn = () => {} } = {}) {
    const doc = container.ownerDocument;
    const label = branding.logoAlt || branding.companyName || 'Logo';
    const nodes = [];

    const logo = classifyLogoPath(branding.logo);
    if (logo.kind === 'unsafe') {
        warn(`${logo.reason} The header logo is not shown.`, { domain: 'branding', operation: 'resolveLogo' });
    } else if (logo.kind !== 'none') {
        const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
        nodes.push(await createLogoElement(doc, logo, label, fetcher, warn));
    }

    if (courseTitle) {
        const title = doc.createElement('span');
        title.className = 'brand-title';
        title.textContent = courseTitle;
        nodes.push(title);
    }

    container.replaceChildren(...nodes);
}

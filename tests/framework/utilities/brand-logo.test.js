// @vitest-environment jsdom
/**
 * Header logo (branding.logo): path rules, SVG sanitizing, and graceful
 * rendering when the logo is unsafe or fails to load.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyLogoPath, parseSafeSvg, renderBrand } from '../../../framework/js/utilities/brand-logo.js';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10H0z"/></svg>';

function response(body, { ok = true, status = 200 } = {}) {
    return { ok, status, text: async () => body };
}

function container() {
    const element = document.createElement('div');
    element.id = 'brand';
    document.body.appendChild(element);
    return element;
}

afterEach(() => {
    document.body.innerHTML = '';
    delete window.__COURSECODE_PORTABLE_ASSETS__;
});

describe('classifyLogoPath', () => {
    it('resolves course-relative assets/... paths like slide assets', () => {
        expect(classifyLogoPath('assets/images/logo.svg')).toEqual({
            kind: 'local',
            url: './course/assets/images/logo.svg',
            assetPath: 'images/logo.svg',
            inline: true
        });
    });

    it('preserves the packaged course/assets/... and ./course/assets/... forms', () => {
        expect(classifyLogoPath('./course/assets/images/logo.svg').url).toBe('./course/assets/images/logo.svg');
        expect(classifyLogoPath('course/assets/images/logo.png')).toEqual({
            kind: 'local',
            url: './course/assets/images/logo.png',
            assetPath: 'images/logo.png',
            inline: false
        });
    });

    it('keeps query strings and decodes the asset path for file checks', () => {
        const logo = classifyLogoPath('assets/images/my%20logo.SVG?v=2');
        expect(logo.url).toBe('./course/assets/images/my%20logo.SVG?v=2');
        expect(logo.assetPath).toBe('images/my logo.SVG');
        expect(logo.inline).toBe(true);
    });

    it('allows https and data:image URLs as non-inlined images', () => {
        expect(classifyLogoPath('https://cdn.example.com/logo.svg')).toEqual({ kind: 'remote', url: 'https://cdn.example.com/logo.svg', inline: false });
        expect(classifyLogoPath('data:image/svg+xml;base64,AAAA').kind).toBe('data');
    });

    it('treats missing or blank logos as none', () => {
        expect(classifyLogoPath(undefined).kind).toBe('none');
        expect(classifyLogoPath('   ').kind).toBe('none');
    });

    it.each([
        ['javascript:alert(1)'],
        ['JaVaScRiPt:alert(1)'],
        ['http://example.com/logo.png'],
        ['file:///etc/passwd'],
        ['data:text/html,<script>alert(1)</script>'],
        ['//evil.example/logo.svg'],
        ['/logo.svg'],
        ['assets/../course-config.js'],
        ['course/assets/images/../../slides/a.js'],
        ['assets/%2e%2e/secret.svg'],
        ['assets/images/./logo.svg'],
        ['assets\\images\\logo.svg'],
        ['assets/images/logo.svg\u0000'],
        ['images/logo.svg'],
        ['logo.svg'],
        ['assets/'],
        ['assets//logo.svg'],
        ['assets/%E0%A4%A.svg'],
        [42]
    ])('rejects unsafe value %j', (value) => {
        const result = classifyLogoPath(value);
        expect(result.kind).toBe('unsafe');
        expect(result.reason).toContain('branding.logo');
    });
});

describe('parseSafeSvg', () => {
    it('strips scripts, foreignObject, event handlers, external links, and href animations', () => {
        const svg = parseSafeSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)">
            <script>alert(1)</script>
            <foreignObject><div>x</div></foreignObject>
            <a href="javascript:alert(1)"><set attributeName="href" to="javascript:alert(1)"/><path d="M0 0" onclick="alert(1)"/></a>
            <use xlink:href="#shape"/>
            <use href="https://evil.example/sprite.svg#x"/>
        </svg>`, document);

        expect(svg).not.toBeNull();
        const markup = svg.outerHTML;
        expect(markup).not.toMatch(/script|foreignObject|onload|onclick|javascript:|evil\.example|<set/i);
        expect(svg.querySelectorAll('use')[0].getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('#shape');
        expect(svg.querySelector('path')).not.toBeNull();
    });

    it('returns null for markup that is not an svg document', () => {
        expect(parseSafeSvg('<html xmlns="http://www.w3.org/1999/xhtml"></html>', document)).toBeNull();
        expect(parseSafeSvg('', document)).toBeNull();
    });
});

describe('renderBrand', () => {
    it('inlines a course-relative SVG logo fetched from course/assets', async () => {
        const brand = container();
        const fetchImpl = vi.fn(async () => response(SVG));

        await renderBrand(brand, {
            branding: { logo: 'assets/images/logo.svg', logoAlt: 'Acme' },
            courseTitle: 'Safety',
            fetchImpl
        });

        expect(fetchImpl).toHaveBeenCalledWith('./course/assets/images/logo.svg');
        const wrapper = brand.querySelector('span.logo');
        expect(wrapper.getAttribute('role')).toBe('img');
        expect(wrapper.getAttribute('aria-label')).toBe('Acme');
        expect(wrapper.querySelector('svg')).not.toBeNull();
        expect(brand.querySelector('.brand-title').textContent).toBe('Safety');
    });

    it('keeps the template ./course/assets/... logo working', async () => {
        const brand = container();
        const fetchImpl = vi.fn(async () => response(SVG));

        await renderBrand(brand, { branding: { logo: './course/assets/images/logo.svg' }, courseTitle: 'T', fetchImpl });

        expect(fetchImpl).toHaveBeenCalledWith('./course/assets/images/logo.svg');
        expect(brand.querySelector('span.logo svg')).not.toBeNull();
    });

    it('renders raster logos as <img> with the resolved path', async () => {
        const brand = container();
        const fetchImpl = vi.fn();

        await renderBrand(brand, { branding: { logo: 'assets/images/logo.png', companyName: 'Acme' }, courseTitle: 'T', fetchImpl });

        const img = brand.querySelector('img.logo');
        expect(img.getAttribute('src')).toBe('./course/assets/images/logo.png');
        expect(img.getAttribute('alt')).toBe('Acme');
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('falls back to <img> when the SVG request fails, and removes it with a warning if it cannot load', async () => {
        const brand = container();
        const warn = vi.fn();

        await renderBrand(brand, {
            branding: { logo: 'assets/images/missing.svg' },
            courseTitle: 'Course',
            fetchImpl: async () => response('Not found', { ok: false, status: 404 }),
            warn
        });

        const img = brand.querySelector('img.logo');
        expect(img.getAttribute('src')).toBe('./course/assets/images/missing.svg');
        expect(warn).not.toHaveBeenCalled();

        img.dispatchEvent(new Event('error'));

        expect(brand.querySelector('img.logo')).toBeNull();
        expect(brand.querySelector('.brand-title').textContent).toBe('Course');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('./course/assets/images/missing.svg');
        expect(warn.mock.calls[0][1]).toMatchObject({ domain: 'branding', operation: 'loadLogo' });
    });

    it('falls back to <img> when the network request throws', async () => {
        const brand = container();

        await renderBrand(brand, {
            branding: { logo: 'assets/images/logo.svg' },
            courseTitle: 'Course',
            fetchImpl: async () => { throw new TypeError('Failed to fetch'); }
        });

        expect(brand.querySelector('img.logo').getAttribute('src')).toBe('./course/assets/images/logo.svg');
    });

    it('leaves unsafe logos out, warns, and still renders the title', async () => {
        const brand = container();
        const warn = vi.fn();
        const fetchImpl = vi.fn();

        await renderBrand(brand, {
            branding: { logo: 'javascript:alert(1)' },
            courseTitle: 'Course',
            fetchImpl,
            warn
        });

        expect(brand.querySelector('.logo')).toBeNull();
        expect(brand.querySelector('.brand-title').textContent).toBe('Course');
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain('not shown');
    });

    it('does not inline remote SVG logos', async () => {
        const brand = container();
        const fetchImpl = vi.fn();

        await renderBrand(brand, { branding: { logo: 'https://cdn.example.com/logo.svg' }, courseTitle: 'T', fetchImpl });

        expect(fetchImpl).not.toHaveBeenCalled();
        expect(brand.querySelector('img.logo').getAttribute('src')).toBe('https://cdn.example.com/logo.svg');
    });

    it('uses the embedded data URL in portable HTML exports', async () => {
        window.__COURSECODE_PORTABLE_ASSETS__ = { 'course/assets/images/logo.svg': 'data:image/svg+xml;base64,PHN2Zy8+' };
        const brand = container();
        const fetchImpl = vi.fn();

        await renderBrand(brand, { branding: { logo: 'assets/images/logo.svg' }, courseTitle: 'T', fetchImpl });

        expect(fetchImpl).not.toHaveBeenCalled();
        expect(brand.querySelector('img.logo').getAttribute('src')).toBe('data:image/svg+xml;base64,PHN2Zy8+');
    });

    it('sets alt text and the title as text, not HTML', async () => {
        const brand = container();

        await renderBrand(brand, {
            branding: { logo: 'assets/images/logo.png', logoAlt: '"><img src=x onerror=alert(1)>' },
            courseTitle: '<img src=x onerror=alert(1)>',
            fetchImpl: vi.fn()
        });

        expect(brand.querySelectorAll('img')).toHaveLength(1);
        expect(brand.querySelector('img.logo').getAttribute('alt')).toBe('"><img src=x onerror=alert(1)>');
        expect(brand.querySelector('.brand-title').textContent).toBe('<img src=x onerror=alert(1)>');
    });

    it('renders only the title when no logo is configured', async () => {
        const brand = container();

        await renderBrand(brand, { branding: {}, courseTitle: 'Only Title' });

        expect(brand.children).toHaveLength(1);
        expect(brand.textContent).toBe('Only Title');
    });
});

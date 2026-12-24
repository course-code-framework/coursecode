// @vitest-environment jsdom
/**
 * Reset Progress keeps an explicit ?learnerPreview=true preview a learner
 * preview, redirects only to a fixed allowlist, and leaves the author's saved
 * Skip Gating preference alone.
 */
import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { buildResetHtml, resolveResetRedirect } from '../../lib/preview-routes-api.js';
import { createHeaderBarHandlers, generateHeaderBar, getResetUrl } from '../../lib/stub-player/header-bar.js';

describe('getResetUrl', () => {
    it('passes learnerPreview=true only when learner preview is on', () => {
        expect(getResetUrl(true)).toBe('/__reset?learnerPreview=true');
        expect(getResetUrl(false)).toBe('/__reset');
        expect(getResetUrl(undefined)).toBe('/__reset');
        expect(getResetUrl('true')).toBe('/__reset');
    });
});

describe('resolveResetRedirect (allowlist)', () => {
    it('returns the learner preview URL only for an exact learnerPreview=true', () => {
        expect(resolveResetRedirect('/__reset?learnerPreview=true')).toBe('/?learnerPreview=true');
        expect(resolveResetRedirect('/__reset?x=1&learnerPreview=true')).toBe('/?learnerPreview=true');
    });

    it('returns / for everything else', () => {
        for (const u of ['/__reset', '/__reset?', '/__reset?learnerPreview=false', '/__reset?learnerPreview=1',
            '/__reset?learnerPreview=TRUE', '/__reset?learnerPreview=', undefined, null]) {
            expect(resolveResetRedirect(u)).toBe('/');
        }
    });

    it('never echoes request content into the redirect', () => {
        const hostile = [
            '/__reset?learnerPreview=true&next=https://evil.example/',
            '/__reset?redirect=//evil.example&learnerPreview=false',
            '/__reset?learnerPreview=%27;alert(1);//'
        ];
        for (const u of hostile) {
            expect(['/', '/?learnerPreview=true']).toContain(resolveResetRedirect(u));
        }
    });
});

describe('buildResetHtml', () => {
    it('redirects to the plain preview by default', () => {
        const html = buildResetHtml('/');
        expect(html).toContain("window.location.href = '/';");
        expect(html).not.toContain('learnerPreview');
    });

    it('redirects to the learner preview URL when allowlisted', () => {
        expect(buildResetHtml('/?learnerPreview=true')).toContain("window.location.href = '/?learnerPreview=true';");
    });

    it('falls back to / for any value outside the allowlist', () => {
        expect(buildResetHtml("https://evil.example/'")).toContain("window.location.href = '/';");
        expect(buildResetHtml(undefined)).toContain("window.location.href = '/';");
    });

    it('keeps the saved Skip Gating preference across the storage clear', () => {
        const html = buildResetHtml('/?learnerPreview=true');
        const clearAt = html.indexOf('localStorage.clear()');
        expect(html.indexOf("getItem('coursecode-skipGating')")).toBeGreaterThan(-1);
        expect(html.indexOf("getItem('coursecode-skipGating')")).toBeLessThan(clearAt);
        expect(html.indexOf("setItem('coursecode-skipGating'")).toBeGreaterThan(clearAt);
    });

    it('runs: clears progress, keeps Skip Gating, navigates to the allowlisted URL', () => {
        const store = new Map([['coursecode-skipGating', 'true'], ['progress', 'x']]);
        const localStorage = {
            getItem: k => store.get(k) ?? null,
            setItem: (k, v) => store.set(k, String(v)),
            clear: () => store.clear()
        };
        const location = { href: '' };
        const script = buildResetHtml('/?learnerPreview=true').match(/<script>([\s\S]*)<\/script>/)[1];
        new Function('localStorage', 'window', script)(localStorage, { location });
        expect(location.href).toBe('/?learnerPreview=true');
        expect(store.get('coursecode-skipGating')).toBe('true');
        expect(store.has('progress')).toBe(false);
    });
});

describe('author Skip Gating preference stays intact under learner preview', () => {
    it('does not rewrite the saved value and restores it for the plain preview', () => {
        const store = new Map([['coursecode-skipGating', 'false']]);
        globalThis.localStorage = {
            getItem: k => store.get(k) ?? null,
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: k => store.delete(k)
        };
        document.body.innerHTML = generateHeaderBar({ isLive: true, hasContent: false, learnerPreview: false });
        createHeaderBarHandlers({ learnerPreview: true, initialSkipGating: true });
        expect(document.getElementById('stub-player-skip-gating').checked).toBe(false);
        expect(store.get('coursecode-skipGating')).toBe('false');

        document.body.innerHTML = generateHeaderBar({ isLive: true, hasContent: false, learnerPreview: false });
        createHeaderBarHandlers({});
        expect(document.getElementById('stub-player-skip-gating').checked).toBe(false);
        expect(document.getElementById('stub-player-skip-gating').disabled).toBe(false);
        delete globalThis.localStorage;
    });
});

describe('live stub player wiring', () => {
    it('app.js sends the resolved learner preview through doReset', () => {
        const source = readFileSync(`${import.meta.dirname}/../../lib/stub-player/app.js`, 'utf8');
        expect(source).toContain('getResetUrl(LEARNER_PREVIEW)');
        expect(source).not.toContain("window.location.href = '/__reset';");
    });

    it('the server /__reset route uses the allowlisted redirect', () => {
        const source = readFileSync(`${import.meta.dirname}/../../lib/preview-routes-api.js`, 'utf8');
        expect(source).toContain('buildResetHtml(resolveResetRedirect(req.url))');
    });

    it('export viewer reload keeps the page URL, so the query survives', () => {
        const source = readFileSync(`${import.meta.dirname}/../../lib/stub-player/app-viewer.js`, 'utf8');
        expect(source).toContain('window.location.reload()');
    });
});

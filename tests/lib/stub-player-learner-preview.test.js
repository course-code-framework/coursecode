// @vitest-environment jsdom
/**
 * Stub player learner preview: config/query resolution, header state, and the
 * flags the player hands to the course iframe. Default preview is unchanged.
 */
import { readFileSync } from 'fs';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { generateStubPlayer } from '../../lib/stub-player.js';
import { createHeaderBarHandlers, generateHeaderBar, resolveLearnerPreview } from '../../lib/stub-player/header-bar.js';

const BASE_CONFIG = { title: 'Test Course', launchUrl: '/', storageKey: 'test-key' };

describe('generateStubPlayer learnerPreview', () => {
    it('defaults to off with the badge hidden', () => {
        for (const isLive of [true, false]) {
            const html = generateStubPlayer({ ...BASE_CONFIG, isLive });
            expect(html).toContain('learnerPreview: false');
            expect(html).toMatch(/id="stub-player-learner-preview-badge"[^>]*\bhidden>/);
        }
    });

    it('writes learnerPreview: true and shows the badge in live (authoring) and viewer modes', () => {
        for (const isLive of [true, false]) {
            const html = generateStubPlayer({ ...BASE_CONFIG, isLive, learnerPreview: true });
            expect(html).toContain('learnerPreview: true');
            expect(html).toMatch(/id="stub-player-learner-preview-badge"[^>]*>Learner preview</);
            expect(html).not.toMatch(/id="stub-player-learner-preview-badge"[^>]*\bhidden>/);
        }
    });

    it('keeps the authoring tools in a live learner preview', () => {
        const html = generateStubPlayer({ ...BASE_CONFIG, isLive: true, learnerPreview: true });
        expect(html).toContain('id="stub-player-edit-mode-btn"');
        expect(html).toContain('id="stub-player-debug-btn"');
        expect(html).toContain('id="stub-player-interactions-btn"');
        expect(html).toContain('/app.js"');
    });

    it('only accepts a real boolean true', () => {
        const html = generateStubPlayer({ ...BASE_CONFIG, isLive: false, learnerPreview: 'true' });
        expect(html).toContain('learnerPreview: false');
    });
});

describe('resolveLearnerPreview', () => {
    it('uses the config value when the page has no query', () => {
        expect(resolveLearnerPreview({ learnerPreview: true }, '')).toBe(true);
        expect(resolveLearnerPreview({}, '')).toBe(false);
        expect(resolveLearnerPreview(undefined, undefined)).toBe(false);
    });

    it('lets the page query override the config either way', () => {
        expect(resolveLearnerPreview({}, '?learnerPreview=true')).toBe(true);
        expect(resolveLearnerPreview({}, '?learnerPreview=1')).toBe(true);
        expect(resolveLearnerPreview({ learnerPreview: true }, '?learnerPreview=false')).toBe(false);
        expect(resolveLearnerPreview({ learnerPreview: true }, '?learnerPreview=maybe')).toBe(true);
    });
});

describe('createHeaderBarHandlers learner preview state', () => {
    beforeEach(() => {
        const store = new Map();
        vi.stubGlobal('localStorage', {
            getItem: key => store.get(key) ?? null,
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: key => store.delete(key)
        });
    });
    afterEach(() => {
        document.body.innerHTML = '';
        vi.unstubAllGlobals();
    });

    // Rendered without the server-side flag, as when ?learnerPreview=true turns it on client-side
    function mountHeader() {
        document.body.innerHTML = generateHeaderBar({ isLive: true, hasContent: false, learnerPreview: false });
    }

    it('locks Skip Gating off and shows the badge without touching the saved preference', () => {
        window.localStorage.setItem('coursecode-skipGating', 'true');
        mountHeader();

        createHeaderBarHandlers({ learnerPreview: true, initialSkipGating: true });

        const checkbox = document.getElementById('stub-player-skip-gating');
        const toggle = document.getElementById('stub-player-skip-gating-toggle');
        expect(checkbox.checked).toBe(false);
        expect(checkbox.disabled).toBe(true);
        expect(toggle.disabled).toBe(true);
        expect(toggle.classList.contains('on')).toBe(false);
        expect(toggle.getAttribute('aria-checked')).toBe('false');
        expect(document.getElementById('stub-player-skip-gating-label').textContent).toBe('Skip Gating: Off (learner preview)');
        expect(document.getElementById('stub-player-learner-preview-badge').hasAttribute('hidden')).toBe(false);
        expect(window.localStorage.getItem('coursecode-skipGating')).toBe('true');
    });

    it('leaves the default preview alone: Skip Gating on and the badge hidden', () => {
        mountHeader();

        createHeaderBarHandlers({});

        const checkbox = document.getElementById('stub-player-skip-gating');
        expect(checkbox.checked).toBe(true);
        expect(checkbox.disabled).toBe(false);
        expect(document.getElementById('stub-player-skip-gating-label').textContent).toBe('Skip Gating: On');
        expect(document.getElementById('stub-player-learner-preview-badge').hasAttribute('hidden')).toBe(true);
    });
});

describe('stub player entry points hand learner preview to the course', () => {
    for (const file of ['app.js', 'app-viewer.js']) {
        it(`${file} resolves the setting, writes it back, and never sends skip flags in learner preview`, () => {
            const source = readFileSync(`${import.meta.dirname}/../../lib/stub-player/${file}`, 'utf8');

            expect(source).toContain('resolveLearnerPreview(config, window.location.search)');
            expect(source).toContain('config.learnerPreview = LEARNER_PREVIEW');
            expect(source).toContain("if (LEARNER_PREVIEW) url += (url.includes('?') ? '&' : '?') + 'learnerPreview=true';");
            expect(source).toContain("else if (skipGating) url += (url.includes('?') ? '&' : '?') + 'skipGating=true';");
            expect(source).toMatch(/if \(LEARNER_PREVIEW\) \{\s*win\.__COURSECODE_LEARNER_PREVIEW = true;\s*\} else if/);
            expect(source).toContain('learnerPreview: LEARNER_PREVIEW');
        });
    }
});

/**
 * Learner preview: slide locks are enforced in preview even when authoring
 * switches (disableGating, ?skipGating, the stub player's skip flag) are on.
 * The default preview keeps bypassing, and production LMS builds never bypass.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// disableGating is on, as an author would set it while building the course
vi.mock('../../../course/course-config.js', () => ({
    courseConfig: { environment: { development: { disableGating: true } } }
}));

import { isLearnerPreview, shouldBypassEngagement, shouldBypassGating } from '../../../framework/js/navigation/navigation-helpers.js';

describe('learner preview', () => {
    const originalWindow = globalThis.window;

    // Minimal window stand-in (node environment): top-level unless a parent is given
    function setWindow({ search = '', parent } = {}) {
        const win = { location: { search } };
        Object.defineProperty(win, 'parent', {
            configurable: true,
            get: () => (parent === undefined ? win : (typeof parent === 'function' ? parent() : parent))
        });
        globalThis.window = win;
        return win;
    }

    beforeEach(() => {
        vi.stubEnv('MODE', 'development');
        setWindow();
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        globalThis.window = originalWindow;
    });

    it('is off by default, so the default preview keeps its bypasses', () => {
        const win = setWindow({ search: '?skipGating=true', parent: { STUB_CONFIG: { learnerPreview: false } } });
        win.__SCORM_PREVIEW_SKIP_GATING = true;
        expect(isLearnerPreview()).toBe(false);
        expect(shouldBypassGating()).toBe(true);
    });

    it('keeps disableGating working in a normal development preview', () => {
        expect(isLearnerPreview()).toBe(false);
        expect(shouldBypassGating()).toBe(true);
    });

    it('enforces gating over disableGating when the stub player config enables it', () => {
        setWindow({ parent: { STUB_CONFIG: { learnerPreview: true } } });
        expect(isLearnerPreview()).toBe(true);
        expect(shouldBypassGating()).toBe(false);
        expect(shouldBypassEngagement()).toBe(false);
    });

    it('enforces gating over ?skipGating=true and the stub player skip flag', () => {
        const win = setWindow({ search: '?skipGating=true&learnerPreview=true', parent: { STUB_CONFIG: {} } });
        win.__SCORM_PREVIEW_SKIP_GATING = true;
        expect(isLearnerPreview()).toBe(true);
        expect(shouldBypassGating()).toBe(false);
    });

    it('accepts the global flag set by the stub player on frame load', () => {
        const win = setWindow({ search: '?skipGating=true', parent: { STUB_CONFIG: {} } });
        win.__COURSECODE_LEARNER_PREVIEW = true;
        win.__SCORM_PREVIEW_SKIP_GATING = true;
        expect(shouldBypassGating()).toBe(false);
    });

    it('accepts ?learnerPreview=1 and ignores other values', () => {
        setWindow({ search: '?learnerPreview=1' });
        expect(isLearnerPreview()).toBe(true);
        setWindow({ search: '?learnerPreview=no' });
        expect(isLearnerPreview()).toBe(false);
    });

    it('treats a cross-origin (LMS) parent as not a learner preview, without throwing', () => {
        setWindow({ parent: { get STUB_CONFIG() { throw new Error('SecurityError: Blocked a frame with origin'); } } });
        expect(isLearnerPreview()).toBe(false);
    });

    it('only tightens gating: production LMS builds stay gated with or without it', () => {
        vi.stubEnv('MODE', 'production');
        setWindow({ search: '?learnerPreview=true' });
        expect(shouldBypassGating()).toBe(false);
        setWindow({ search: '?skipGating=true' });
        expect(shouldBypassGating()).toBe(false);
    });
});

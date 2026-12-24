// @vitest-environment jsdom
/**
 * Regression tests: the live preview loads the course once, with the author's
 * saved Skip Gating choice and the documented URL parameters.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateStubPlayer } from '../../lib/stub-player.js';

/** Node's own localStorage global hides jsdom's */
function memoryStorage() {
    const store = new Map();
    return {
        getItem: key => store.get(key) ?? null,
        setItem: (key, value) => { store.set(key, String(value)); },
        removeItem: key => { store.delete(key); }
    };
}

const STAGE = { stageNumber: 4, checklist: { hasSlides: true } };
let loads;

async function open(search = '', { stage = STAGE, isLive = true, config = {} } = {}) {
    vi.resetModules();
    window.history.replaceState(null, '', '/' + search);
    const html = generateStubPlayer({
        title: 'T', launchUrl: '/course/index.html', storageKey: 'k', isLive, courseContent: '<p>Content</p>', ...config
    });
    document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
    window.STUB_CONFIG = {
        launchUrl: '/course/index.html', storageKey: 'k', isLive, courseContent: '<p>Content</p>', showHeader: true, skipGating: null, ...config
    };
    vi.stubGlobal('fetch', vi.fn(async url => ({ ok: true, json: async () => String(url).startsWith('/__stage') ? stage : {} })));
    loads = [];
    const frame = document.getElementById('stub-player-course-frame');
    Object.defineProperty(frame, 'src', {
        configurable: true, get: () => loads.at(-1) || '', set: value => { loads.push(value); frame.setAttribute('src', value); }
    });
    if (isLive) await import('../../lib/stub-player/app.js');
    else await import('../../lib/stub-player/app-viewer.js');
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled(), { timeout: 200 }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 10));
}

beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('localStorage', memoryStorage());
});

describe('live preview startup', () => {
    it('loads the course once', async () => {
        await open();
        expect(loads).toEqual(['/course/index.html?skipGating=true']);
    });

    it('keeps Skip Gating off when the author turned it off', async () => {
        localStorage.setItem('coursecode-skipGating', 'false');
        await open();
        expect(loads).toEqual(['/course/index.html']);
    });

    it('honours ?skipGating and ?debug', async () => {
        await open('?skipGating=false&debug=true');
        expect(loads).toEqual(['/course/index.html']);
        expect(document.getElementById('stub-player-debug-panel').classList.contains('visible')).toBe(true);
    });

    it('loads the course when the workflow guide is closed, and only once', async () => {
        await open('', { stage: { stageNumber: 1, checklist: {} } });
        expect(loads).toEqual([]);
        document.getElementById('outline-close-btn').click();
        expect(loads).toHaveLength(1);
        document.getElementById('stub-player-status-btn').click();
        document.getElementById('stub-player-status-btn').click();
        expect(loads).toHaveLength(1);
    });
});

describe('exported preview', () => {
    it('loads the course once', async () => {
        await open('', { isLive: false });
        expect(loads).toHaveLength(1);
    });

    it('lets the Skip Gating toggle override the URL', async () => {
        await open('?skipGating=false', { isLive: false });
        expect(loads.at(-1)).not.toContain('skipGating=true');
        document.getElementById('stub-player-skip-gating-toggle').click();
        expect(loads.at(-1)).toContain('skipGating=true');
    });

    it('opens the Review content in a new window without the preview server', async () => {
        await open('', { isLive: false });
        document.getElementById('stub-player-content-btn').click();
        const write = vi.fn();
        vi.spyOn(window, 'open').mockReturnValue({ document: { write, close: vi.fn() } });
        document.getElementById('stub-player-content-new-window').click();
        expect(window.open).toHaveBeenCalledWith('', '_blank');
        expect(write.mock.calls[0][0]).toContain('<p>Content</p>');
    });
});

// @vitest-environment jsdom
/**
 * The open preview page must follow the server through rebuilds and restarts
 * without losing what the author typed. The full round trip in a real browser
 * is in tests/e2e/edit-mode.e2e.test.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STATE = { serverId: 's1', courseId: 'c1', build: 'b1', lmsSettings: {} };

let streams;
let busy;
let reloads;
let answer;
let requests;
let applied;

class FakeEventSource extends EventTarget {
    constructor(url) {
        super();
        this.url = url;
        streams.push(this);
    }
    close() { this.closed = true; }
    send(state) { this.dispatchEvent(new MessageEvent('preview', { data: JSON.stringify({ ...STATE, ...state }) })); }
}

const stream = () => streams.at(-1);
const notice = () => document.getElementById('stub-player-connection-notice')?.textContent;
const saveEdit = () => window.fetch('/__edit', { method: 'POST', body: '{}' });

beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    streams = [];
    busy = false;
    requests = [];
    applied = [];
    reloads = { page: 0, course: 0 };
    answer = () => Response.json({ success: true });
    vi.doMock('../../lib/stub-player/lms-api.js', () => ({ applyLmsSettings: settings => applied.push(settings) }));
    vi.doMock('../../lib/stub-player/edit-mode.js', () => ({ hasUnsavedText: () => busy }));
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const location = { reload: () => { reloads.page++; } };
    window.fetch = async (url, init) => { requests.push(url); return answer(url, init); };
    vi.stubGlobal('window', new Proxy(window, {
        get: (target, key) => {
            if (key === 'location') return location;
            const value = target[key];
            return typeof value === 'function' && !value.prototype ? value.bind(target) : value;
        },
        set: (target, key, value) => { target[key] = value; return true; }
    }));
    window.STUB_CONFIG = { serverId: 's1', courseId: 'c1', previewToken: 't1' };
    document.body.innerHTML = '<iframe id="stub-player-course-frame"></iframe>';
    Object.defineProperty(document.getElementById('stub-player-course-frame'), 'contentWindow', {
        value: { location: { reload: () => { reloads.course++; } } }
    });
    const { startLiveConnection } = await import('../../lib/stub-player/live-connection.js');
    startLiveConnection();
    if (!streams.length) window.dispatchEvent(new Event('load'));
    stream().send();
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock('../../lib/stub-player/lms-api.js');
    vi.doUnmock('../../lib/stub-player/edit-mode.js');
});

/** Lose the connection for a while, then hear from the server that answers */
async function reconnect(state, downtime = 120000) {
    stream().onerror();
    for (let passed = 0; passed < downtime; passed += 5000) {
        await vi.advanceTimersByTimeAsync(5000);
        stream().onerror();
    }
    await vi.advanceTimersByTimeAsync(5000);
    stream().send(state);
    await vi.advanceTimersByTimeAsync(0);
}

describe('live connection', () => {
    it('reloads the course after a rebuild, but not while a text is being edited', async () => {
        busy = true;
        stream().send({ build: 'b2' });
        await vi.advanceTimersByTimeAsync(10000);
        expect(reloads.course).toBe(0);
        busy = false;
        await vi.advanceTimersByTimeAsync(300);
        expect(reloads).toEqual({ page: 0, course: 1 });
    });

    it('keeps reconnecting however long the server is away, and reloads the page', async () => {
        stream().onerror();
        expect(notice()).toMatch(/not running/);
        await reconnect({ serverId: 's2' });
        expect(streams.length).toBeGreaterThan(12);
        expect(reloads.page).toBe(1);
    });

    it('only catches up on a missed build when the same server is back', async () => {
        await reconnect({ build: 'b2' });
        expect(notice()).toBeUndefined();
        expect(reloads).toEqual({ page: 0, course: 1 });
    });

    it('waits for unsaved edits before it replaces the page', async () => {
        busy = true;
        await reconnect({ serverId: 's2' });
        await vi.advanceTimersByTimeAsync(60000);
        expect(reloads.page).toBe(0);
        expect(notice()).toMatch(/restarted/);
        busy = false;
        await vi.advanceTimersByTimeAsync(300);
        expect(reloads.page).toBe(1);
    });

    it('waits for a changed form and for a panel field that saves itself', async () => {
        document.body.insertAdjacentHTML('beforeend', '<div class="edit-form"><input data-path="prompt"></div><input id="field">');
        const input = document.querySelector('.edit-form input');
        input.value = 'typed';
        document.getElementById('field').dispatchEvent(new Event('input', { bubbles: true }));
        await reconnect({ serverId: 's2' }, 0);
        input.value = '';
        expect(reloads.page).toBe(0);
        await vi.advanceTimersByTimeAsync(2000);
        expect(reloads.page).toBe(1);
    });

    it('repeats a save until the server is back, with the new server\'s token', async () => {
        let isDown = true;
        answer = (url) => {
            if (isDown) throw new TypeError('Failed to fetch');
            if (url === '/__session') return Response.json({ serverId: 's2', courseId: 'c1', previewToken: 't2' });
            return window.STUB_CONFIG.previewToken === 't2'
                ? Response.json({ success: true })
                : Response.json({ error: 'token' }, { status: 403 });
        };
        const saved = saveEdit();
        await vi.advanceTimersByTimeAsync(5000);
        isDown = false;
        stream().send({ serverId: 's2' });
        expect(reloads.page).toBe(0); // The save is not in yet
        await vi.advanceTimersByTimeAsync(1500);
        expect((await saved).ok).toBe(true);
        expect(reloads.page).toBe(1);
    });

    it('never saves an edit to another course', async () => {
        answer = url => (url === '/__session'
            ? Response.json({ serverId: 's9', courseId: 'other', previewToken: 't9' })
            : Response.json({ error: 'token' }, { status: 403 }));
        const response = await saveEdit();
        expect(response.status).toBe(409);
        expect((await response.json()).error).toMatch(/another course/);
        expect(requests).toEqual(['/__edit', '/__session']);
        expect(window.STUB_CONFIG.previewToken).toBe('t1');
    });

    it('reports a refusal that a new token cannot fix', async () => {
        answer = url => (url === '/__session'
            ? Response.json({ serverId: 's1', courseId: 'c1', previewToken: null })
            : Response.json({ error: 'token' }, { status: 403 }));
        expect((await saveEdit()).status).toBe(403);
    });

    it('passes LMS settings on to the page', () => {
        stream().send({ lmsSettings: { learnerName: 'Ada' } });
        expect(applied.at(-1)).toEqual({ learnerName: 'Ada' });
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

import { ProxyDriver } from '../../../framework/js/drivers/proxy-driver.js';
import pipwerks from '../../../framework/js/vendor/pipwerks.js';

const BRIDGE_SOURCE = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../../lib/proxy-templates/scorm-bridge.js'),
    'utf8'
);

/** In-memory LMS that enforces the parts of the RTE the bridge depends on. */
function createLms(version, initial) {
    const data = { ...initial };
    const calls = [];
    let error = 0;
    let finishSucceeds = true;
    const get = key => {
        error = 0;
        if (key in data) return data[key];
        if (version === '2004') error = 403;
        return '';
    };
    const set = (key, value) => {
        error = 0;
        data[key] = value;
        return 'true';
    };
    const finish = () => {
        calls.push('finish');
        if (!finishSucceeds) return 'false';
        // SCORM 1.2 LMS behavior for a SCO that never set lesson_status
        if (data['cmi.core.lesson_status'] === 'not attempted') data['cmi.core.lesson_status'] = 'completed';
        return 'true';
    };
    const api = version === '2004'
        ? { Initialize: () => 'true', GetValue: get, SetValue: set, Commit: () => 'true', Terminate: finish, GetLastError: () => String(error), GetErrorString: String, GetDiagnostic: String }
        : { LMSInitialize: () => 'true', LMSGetValue: get, LMSSetValue: set, LMSCommit: () => 'true', LMSFinish: finish, LMSGetLastError: () => String(error), LMSGetErrorString: String, LMSGetDiagnostic: String };
    return { api, data, calls, set finishSucceeds(value) { finishSucceeds = value; } };
}

describe('ProxyDriver through the real SCORM bridge', () => {
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    let usePorts;
    let lmsWindow;
    let courseWindow;

    function createTarget(getSource, origin) {
        const listeners = {};
        const target = {
            addEventListener: (type, cb) => { (listeners[type] ||= []).push(cb); },
            removeEventListener: (type, cb) => { listeners[type] = (listeners[type] || []).filter(l => l !== cb); },
            dispatch: (type, event) => (listeners[type] || []).forEach(cb => cb(event)),
            // Without ports: a course or package built with 0.6.0 or earlier
            postMessage: (data, _origin, ports) => queueMicrotask(() => target.dispatch('message', { data, origin, source: getSource(), ports: usePorts ? ports : undefined }))
        };
        return target;
    }

    function startBridge(baseFormat, lms) {
        pipwerks.SCORM.API.handle = lms.api;
        pipwerks.SCORM.API.isFound = true;
        pipwerks.SCORM.connection.isActive = false;
        lmsWindow.COURSECODE_PROXY_CONFIG = { courseUrl: 'https://cdn.example/course', baseFormat };
        const document = { getElementById: () => ({ contentWindow: courseWindow }) };
        const silentConsole = { log: () => {}, warn: () => {}, error: () => {} };
        new Function('pipwerks', 'window', 'document', 'console', BRIDGE_SOURCE)(pipwerks, lmsWindow, document, silentConsole);
    }

    beforeEach(() => {
        lmsWindow = createTarget(() => courseWindow, 'https://cdn.example');
        courseWindow = createTarget(() => lmsWindow, 'https://lms.example');
        courseWindow.parent = lmsWindow;
        lmsWindow.location = { reload: vi.fn() };
        usePorts = false;
        courseWindow.location = { ancestorOrigins: [] };
        globalThis.window = courseWindow;
        globalThis.document = { referrer: '' };
    });

    afterEach(() => {
        globalThis.window = originalWindow;
        globalThis.document = originalDocument;
    });

    it('starts a first SCORM 2004 launch when the LMS reports unset values as error 403', async () => {
        const lms = createLms('2004', {
            'cmi.entry': 'ab-initio',
            'cmi.completion_status': 'unknown',
            'cmi.success_status': 'unknown',
            'cmi.learner_id': 'learner-1',
            'cmi.learner_name': 'One, Learner'
        });
        startBridge('scorm2004', lms);
        const driver = new ProxyDriver('scorm2004');

        await expect(driver.initialize()).resolves.toBe(true);
        expect(driver.getBookmark()).toBe('');
        expect(driver.getSuspendData()).toBeNull();
        expect(lms.data['cmi.completion_status']).toBe('incomplete');
    });

    it('resumes saved progress when the course iframe reloads during the first LMS session', async () => {
        const lms = createLms('1.2', { 'cmi.core.entry': 'ab-initio', 'cmi.core.lesson_status': 'not attempted' });
        startBridge('scorm1.2', lms);
        const first = new ProxyDriver('scorm1.2');
        await first.initialize();
        expect(first.getEntryMode()).toBe('ab-initio');
        first.setBookmark('slide-3');
        first.setSuspendData({ navigation: { visitedSlides: ['slide-1', 'slide-3'] } });
        await first.commit();

        const reloaded = new ProxyDriver('scorm1.2');
        await reloaded.initialize();

        expect(reloaded.getEntryMode()).toBe('resume');
        expect(reloaded.getBookmark()).toBe('slide-3');
        expect(reloaded.getSuspendData().navigation.visitedSlides).toEqual(['slide-1', 'slide-3']);
    });

    it('does not let a SCORM 1.2 LMS complete a course the learner only opened', async () => {
        const lms = createLms('1.2', { 'cmi.core.entry': 'ab-initio', 'cmi.core.lesson_status': 'not attempted' });
        startBridge('scorm1.2', lms);
        const driver = new ProxyDriver('scorm1.2');
        await driver.initialize();
        await driver.terminate();

        expect(lms.data['cmi.core.lesson_status']).toBe('incomplete');
        expect(driver.getCompletion()).toBe('incomplete');
    });

    it('finishes the LMS session on pagehide after a failed Terminate', async () => {
        const lms = createLms('2004', { 'cmi.entry': 'ab-initio' });
        startBridge('scorm2004', lms);
        const driver = new ProxyDriver('scorm2004');
        await driver.initialize();
        lms.finishSucceeds = false;
        await expect(driver.terminate()).rejects.toThrow();

        lms.finishSucceeds = true;
        lmsWindow.dispatch('pagehide', {});
        expect(lms.calls).toEqual(['finish', 'finish']);
    });

    describe('the page going away', () => {
        const launch = async (version, initial = {}) => {
            const lms = createLms(version, initial);
            startBridge(`scorm${version}`, lms);
            const driver = new ProxyDriver(`scorm${version}`);
            await driver.initialize();
            return { lms, driver };
        };

        it('delivers the state staged on beforeunload in one go, and leaves the session open', async () => {
            usePorts = true;
            const { lms, driver } = await launch('1.2', { 'cmi.core.lesson_status': 'incomplete' });
            const started = performance.now();
            driver.saveBeforeUnload(() => {
                driver.setSuspendData({ note: 'last' });
                driver.setExitMode('suspend');
            });
            expect(performance.now() - started).toBeGreaterThanOrEqual(250);
            await vi.waitFor(() => expect(lms.data['cmi.core.exit']).toBe('suspend'));
            expect(lms.data['cmi.suspend_data']).toBeTruthy();
            expect(lms.calls).toEqual([]);
            lmsWindow.dispatch('pagehide', {});
            expect(lms.calls).toEqual(['finish']);
            driver._stopListening('test over');
        });

        it('sends window messages to an older package, without waiting', async () => {
            const { lms, driver } = await launch('1.2', { 'cmi.core.lesson_status': 'incomplete' });
            const started = performance.now();
            driver.saveBeforeUnload(() => driver.setBookmark('last'));
            expect(performance.now() - started).toBeLessThan(200);
            await vi.waitFor(() => expect(lms.data['cmi.core.lesson_location']).toBe('last'));
        });

        it('suspends an unfinished course and gives it a status', async () => {
            const { lms } = await launch('2004', { 'cmi.completion_status': 'unknown' });
            lmsWindow.dispatch('pagehide', {});
            expect(lms.data).toMatchObject({ 'cmi.completion_status': 'incomplete', 'cmi.exit': 'suspend' });
        });

        it('counts a status the LMS refuses with 403 as unset', async () => {
            const { lms, driver } = await launch('2004', { 'cmi.entry': 'ab-initio' });
            await driver.terminate();
            expect(lms.data['cmi.completion_status']).toBe('incomplete');
        });

        it('suspends a completed course too, so the next launch keeps the pass', async () => {
            const { lms, driver } = await launch('2004', { 'cmi.completion_status': 'incomplete' });
            driver.reportCompletion('completed');
            driver.setExitMode('normal');
            await driver.commit();
            expect(lms.data['cmi.exit']).toBe('suspend');
            lmsWindow.dispatch('pagehide', {});
            expect(lms.data).toMatchObject({ 'cmi.completion_status': 'completed', 'cmi.exit': 'suspend' });
        });

        it('starts over when the browser restores the page after the session ended', async () => {
            const { driver } = await launch('2004', { 'cmi.completion_status': 'incomplete' });
            lmsWindow.dispatch('pageshow', { persisted: true });
            expect(lmsWindow.location.reload).not.toHaveBeenCalled();
            driver.emergencySave();
            expect(driver.isTerminated()).toBe(true); // so the course reloads too, with older packages
            lmsWindow.dispatch('pagehide', {});
            lmsWindow.dispatch('pageshow', { persisted: true });
            expect(lmsWindow.location.reload).toHaveBeenCalledOnce();
        });
    });
});

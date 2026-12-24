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
    let lmsWindow;
    let courseWindow;

    function createTarget(getSource, origin) {
        const listeners = {};
        const target = {
            addEventListener: (type, cb) => { (listeners[type] ||= []).push(cb); },
            removeEventListener: (type, cb) => { listeners[type] = (listeners[type] || []).filter(l => l !== cb); },
            dispatch: (type, event) => (listeners[type] || []).forEach(cb => cb(event)),
            postMessage: data => queueMicrotask(() => target.dispatch('message', { data, origin, source: getSource() }))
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
});

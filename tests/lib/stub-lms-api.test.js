// @vitest-environment jsdom
/**
 * Regression tests: the stub LMS must answer like a real one, or bugs in a
 * course stay hidden until it is uploaded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Node's own localStorage global hides jsdom's */
function memoryStorage() {
    const store = new Map();
    return {
        getItem: key => store.get(key) ?? null,
        setItem: (key, value) => { store.set(key, String(value)); },
        removeItem: key => { store.delete(key); }
    };
}

let lms;

beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal('localStorage', memoryStorage());
    window.STUB_CONFIG = { storageKey: 'test' };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    lms = await import('../../lib/stub-player/lms-api.js');
    lms.initializeLMS();
});

describe('SCORM 2004', () => {
    it('reports how many objectives and interactions are stored', () => {
        const api = window.API_1484_11;
        api.Initialize('');
        api.SetValue('cmi.objectives.0.id', 'obj-1');
        api.SetValue('cmi.interactions.0.id', 'q-1');
        expect(api.GetValue('cmi.objectives._count')).toBe('1');
        expect(api.GetValue('cmi.interactions._count')).toBe('1');
    });

    it('starts a clean session when the course page is replaced', () => {
        lms.setStrictMode(true);
        const api = window.API_1484_11;
        api.Initialize('');
        api.SetValue('cmi.location', 'slide-3');
        api.SetValue('cmi.session_time', 'PT0H1M0S');
        api.SetValue('cmi.exit', 'suspend');
        api.Terminate('');
        lms.beginNewSession();
        expect(api.Initialize('')).toBe('true');
        expect(api.GetValue('cmi.entry')).toBe('resume');
        expect(api.GetValue('cmi.location')).toBe('slide-3');
        expect(api.GetValue('cmi.total_time')).toBe('PT0H1M0S');
        expect(lms.cmiData['cmi.session_time']).toBe('PT0H0M0S');
    });
});

describe('SCORM 1.2', () => {
    it('reads back the last lesson_status', () => {
        window.API.LMSInitialize('');
        for (const status of ['passed', 'completed', 'failed', 'incomplete']) {
            window.API.LMSSetValue('cmi.core.lesson_status', status);
            expect(window.API.LMSGetValue('cmi.core.lesson_status')).toBe(status);
        }
    });

    it('returns lesson_mode and accumulates total_time in the 1.2 format', () => {
        const { API } = window;
        API.LMSInitialize('');
        expect(API.LMSGetValue('cmi.core.lesson_mode')).toBe('normal');
        API.LMSSetValue('cmi.core.session_time', '0000:01:30');
        API.LMSFinish('');
        lms.beginNewSession();
        API.LMSInitialize('');
        expect(API.LMSGetValue('cmi.core.total_time')).toBe('0000:01:30');
    });
});

describe('cmi5 and LTI', () => {
    it.each(['cmi5', 'lti'])('%s keeps only state the course saved', name => {
        const api = window[name];
        api.initialize();
        const state = { answers: ['a'] };
        api.setState('suspend_data', state);
        state.answers.push('unsaved');
        api.getState('suspend_data').answers.push('unsaved');
        expect(api.getState('suspend_data')).toEqual({ answers: ['a'] });
    });

    it.each(['cmi5', 'lti'])('%s does not warn about cmi.exit, which it does not have', name => {
        window[name].initialize();
        window[name].terminate();
        expect(lms.errorLog.map(entry => entry.type)).not.toContain('Missing cmi.exit');
    });
});

describe('console log text', () => {
    it('describes errors and circular objects', () => {
        const circular = {};
        circular.self = circular;
        expect(lms.describeLogArgument(new TypeError('Bad'))).toBe('TypeError: Bad');
        expect(lms.describeLogArgument(circular)).toBe('[object Object]');
        expect(lms.describeLogArgument({ a: 1 })).toBe('{"a":1}');
    });
});

describe('settings made through /__lms/configure', () => {
    it('change what the open page answers, and go back when the server is reset', () => {
        const api = window.API_1484_11;
        api.Initialize('');
        lms.applyLmsSettings({ learnerId: 'ada', learnerName: 'Ada', mode: 'review', credit: 'no-credit', strictMode: true });
        expect(['learner_id', 'learner_name', 'mode', 'credit'].map(key => api.GetValue(`cmi.${key}`)))
            .toEqual(['ada', 'Ada', 'review', 'no-credit']);
        expect(window.API.LMSGetValue('cmi.core.student_name')).toBe('Ada');
        expect(window.lti.getLaunchData()).toMatchObject({ userId: 'ada', name: 'Ada' });
        expect(api.SetValue('cmi.learner_name', 'x')).toBe('false');

        lms.applyLmsSettings({});
        expect(api.GetValue('cmi.learner_name')).toBe('Preview User');
        expect(lms.strictMode).toBe(false);
    });

    it('apply when the page loads, over a learner saved by an earlier preview', async () => {
        localStorage.setItem('test', JSON.stringify({ ...lms.getDefaultCMI(), 'cmi.learner_name': 'Old', 'cmi.mode': 'browse' }));
        window.STUB_CONFIG = { storageKey: 'test', lmsSettings: { learnerName: 'Ada' } };
        vi.resetModules();
        lms = await import('../../lib/stub-player/lms-api.js');
        lms.initializeLMS();
        expect(lms.cmiData).toMatchObject({ 'cmi.learner_name': 'Ada', 'cmi.mode': 'normal' });
    });
});

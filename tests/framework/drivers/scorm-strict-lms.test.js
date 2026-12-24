import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

import { Scorm12Driver } from '../../../framework/js/drivers/scorm-12-driver.js';
import { Scorm2004Driver } from '../../../framework/js/drivers/scorm-2004-driver.js';
import { ProxyDriver } from '../../../framework/js/drivers/proxy-driver.js';

/** Fake pipwerks wrapper around a simple key/value LMS. */
function createScorm({ data = {}, uninitializedCode = 0, reject = () => false } = {}) {
    let code = 0;
    return {
        data,
        init: vi.fn(() => true),
        quit: vi.fn(() => {
            if (data['cmi.core.lesson_status'] === 'not attempted') data['cmi.core.lesson_status'] = 'completed';
            return true;
        }),
        get: vi.fn(key => {
            code = key in data ? 0 : uninitializedCode;
            return data[key] ?? '';
        }),
        set: vi.fn((key, value) => {
            code = 0;
            if (reject(key, value)) {
                code = 406;
                return false;
            }
            data[key] = value;
            return true;
        }),
        save: vi.fn(() => true),
        API: { getHandle: () => null },
        connection: {},
        debug: { getCode: () => code, getInfo: value => `SCORM Error ${value}` }
    };
}

function withScorm(driver, scorm) {
    driver._initPipwerks = async () => { driver._scorm = scorm; };
    return driver;
}

describe('SCORM 1.2 initial lesson_status', () => {
    it('sets incomplete at launch so the LMS does not complete an unfinished course', async () => {
        const scorm = createScorm({ data: { 'cmi.core.lesson_status': 'not attempted', 'cmi.core.entry': 'ab-initio' } });
        const driver = withScorm(new Scorm12Driver(), scorm);
        await driver.initialize();
        await driver.terminate();
        expect(scorm.data['cmi.core.lesson_status']).toBe('incomplete');
    });

    it.each(['passed', 'completed', 'failed', 'incomplete', 'browsed'])('leaves an existing "%s" status alone', async (status) => {
        const scorm = createScorm({ data: { 'cmi.core.lesson_status': status } });
        await withScorm(new Scorm12Driver(), scorm).initialize();
        expect(scorm.set).not.toHaveBeenCalled();
    });

    it('still launches when the LMS rejects the initial status', async () => {
        const scorm = createScorm({ data: { 'cmi.core.lesson_status': 'not attempted' }, reject: () => true });
        await expect(withScorm(new Scorm12Driver(), scorm).initialize()).resolves.toBe(true);
    });
});

describe('SCORM 2004 initial completion_status', () => {
    it.each(['unknown', 'not attempted'])('reports incomplete at launch instead of "%s"', async (status) => {
        const scorm = createScorm({ data: { 'cmi.completion_status': status, 'cmi.entry': 'ab-initio' } });
        const driver = withScorm(new Scorm2004Driver(), scorm);
        await driver.initialize();
        expect(scorm.data['cmi.completion_status']).toBe('incomplete');
        expect(driver.getCompletion()).toBe('incomplete');
    });

    it.each(['completed', 'incomplete'])('leaves an existing "%s" status alone', async (status) => {
        const scorm = createScorm({ data: { 'cmi.completion_status': status } });
        await withScorm(new Scorm2004Driver(), scorm).initialize();
        expect(scorm.set).not.toHaveBeenCalled();
    });

    it('still launches when the LMS rejects the initial status', async () => {
        const scorm = createScorm({ reject: () => true });
        await expect(withScorm(new Scorm2004Driver(), scorm).initialize()).resolves.toBe(true);
    });
});

describe('SCORM 2004 unset values', () => {
    it('treats uninitialized suspend_data (403) as no saved state', async () => {
        const scorm = createScorm({ data: { 'cmi.entry': 'resume' }, uninitializedCode: 403 });
        const driver = withScorm(new Scorm2004Driver(), scorm);
        await driver.initialize();
        expect(driver.getSuspendData()).toBeNull();
    });

    it('still fails closed on any other suspend_data read error', async () => {
        const scorm = createScorm({ data: { 'cmi.entry': 'resume', 'cmi.objectives._count': '0', 'cmi.interactions._count': '0' }, uninitializedCode: 403 });
        const driver = withScorm(new Scorm2004Driver(), scorm);
        await driver.initialize();
        scorm.debug.getCode = () => 301;
        expect(() => driver.getSuspendData()).toThrow(/cmi\.suspend_data/);
    });

    it('resumes in a recovered session whose cmi.entry still says ab-initio', async () => {
        const data = { 'cmi.entry': 'ab-initio', 'cmi.location': 'slide-3' };
        const api = {
            GetValue: key => data[key] ?? '',
            GetLastError: () => '0'
        };
        const scorm = createScorm();
        scorm.init = () => { throw new Error('Already initialized'); };
        scorm.API.getHandle = () => api;
        const driver = withScorm(new Scorm2004Driver(), scorm);
        await driver.initialize();
        expect(driver.getEntryMode()).toBe('resume');
    });
});

describe('interaction records on strict LMSs', () => {
    const connected = (Driver, scorm, ...args) => {
        const driver = new Driver(...args);
        driver._scorm = scorm;
        driver._isConnected = true;
        driver._supportsInteractions = true;
        return driver;
    };
    const strict2004 = (key, value) =>
        (key.endsWith('.pattern') && value === '') ||
        (key.endsWith('.description') && !/^.{0,250}$/.test(value));
    const strict12 = (key, value) =>
        /student_response|pattern/.test(key) && value.length > 255;

    it('omits an empty correct pattern (likert) in SCORM 2004', () => {
        const scorm = createScorm({ reject: strict2004 });
        const driver = connected(Scorm2004Driver, scorm);
        driver.reportInteraction({ id: 'survey', type: 'likert', learner_response: 'agree', correct_responses: [''] });
        expect(scorm.data['cmi.interactions.0.learner_response']).toBe('agree');
        expect(scorm.data).not.toHaveProperty(['cmi.interactions.0.correct_responses.0.pattern']);
    });

    it('fits a long multi-line prompt into the SCORM 2004 description', () => {
        const scorm = createScorm({ reject: strict2004 });
        const driver = connected(Scorm2004Driver, scorm);
        const description = `Scenario:\n  ${'word '.repeat(80)}`;
        driver.reportInteraction({ id: 'q1', type: 'choice', learner_response: 'a', description });
        driver.reportObjective({ id: 'obj', description });
        expect(scorm.data['cmi.interactions.0.description']).toHaveLength(250);
        expect(scorm.data['cmi.interactions.0.description']).toMatch(/^Scenario: word word/);
        expect(scorm.data['cmi.objectives.0.description']).toHaveLength(250);
    });

    it('fits long responses into the SCORM 1.2 255-character limit', () => {
        const scorm = createScorm({ reject: strict12 });
        const driver = connected(Scorm12Driver, scorm);
        const long = JSON.stringify(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`item-${i}`, `zone-${i}`])));
        driver.reportInteraction({ id: 'dd', type: 'other', learner_response: long, result: 'correct', correct_responses: [long] });
        expect(scorm.data['cmi.interactions.0.student_response']).toBe(long.slice(0, 255));
        expect(scorm.data['cmi.interactions.0.result']).toBe('correct');
    });

    it.each([
        ['SCORM 2004', Scorm2004Driver, 'cmi.interactions.0.learner_response'],
        ['SCORM 1.2', Scorm12Driver, 'cmi.interactions.0.student_response']
    ])('keeps the record when a %s LMS refuses the correct pattern', (_name, Driver, responseKey) => {
        const scorm = createScorm({ reject: key => key.endsWith('.pattern') });
        connected(Driver, scorm).reportInteraction({
            id: 'n', type: 'numeric', learner_response: '7', result: 'correct', correct_responses: ['5[:]']
        });
        expect(scorm.data[responseKey]).toBe('7');
    });

    it('does not fail a proxy commit when the LMS refuses the correct pattern', async () => {
        const driver = connected(ProxyDriver, null, 'scorm2004');
        driver._sendMessage = vi.fn(async (_method, key) => !String(key).endsWith('.pattern'));
        driver.reportInteraction({ id: 'n', type: 'numeric', learner_response: '7', result: 'correct', correct_responses: ['5[:]'] });
        await expect(driver.commit()).resolves.toBe(true);
    });

    it('applies the same rules through the proxy driver', async () => {
        const writes = {};
        const driver = new ProxyDriver('scorm2004');
        driver._isConnected = true;
        driver._sendMessage = vi.fn(async (method, key, value) => {
            if (method === 'SetValue') writes[key] = value;
            return true;
        });
        driver.reportInteraction({ id: 'q', type: 'likert', learner_response: 'agree', description: 'x\n'.repeat(300), correct_responses: [''] });
        await driver.commit();
        expect(Object.entries(writes).filter(([key, value]) => strict2004(key, value))).toEqual([]);
    });
});

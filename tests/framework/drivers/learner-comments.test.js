/** Learner comments: from the comment manager to each LMS format's own field. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));
const state = vi.hoisted(() => ({ domains: {}, reportComment: vi.fn() }));
vi.mock('../../../framework/js/state/index.js', () => ({
    default: {
        getDomainState: key => state.domains[key],
        setDomainState: (key, value) => { state.domains[key] = value; },
        reportComment: state.reportComment
    }
}));
vi.mock('../../../framework/js/managers/interaction-manager.js', () => ({ default: {} }));

import commentManager from '../../../framework/js/managers/comment-manager.js';
import xapiStatementService from '../../../framework/js/state/xapi-statement-service.js';
import { eventBus } from '../../../framework/js/core/event-bus.js';
import { logger } from '../../../framework/js/utilities/logger.js';
import { Scorm12Driver } from '../../../framework/js/drivers/scorm-12-driver.js';
import { Scorm2004Driver } from '../../../framework/js/drivers/scorm-2004-driver.js';
import { ProxyDriver } from '../../../framework/js/drivers/proxy-driver.js';
import { Cmi5Driver } from '../../../framework/js/drivers/cmi5-driver.js';
import { LtiDriver } from '../../../framework/js/drivers/lti-driver.js';

const comment = (text, location = 'course-feedback') => ({ text, location, timestamp: '2026-01-02T03:04:05Z' });

/** An LMS data model; `append` mimics LMSs that add each cmi.comments write to the last. */
function createLms({ append = false, reject = false } = {}) {
    const data = {};
    return {
        data,
        get(key) {
            if (key === 'cmi.comments_from_learner._count') {
                return String(new Set(Object.keys(data).map(name => /_learner\.(\d+)\./.exec(name)?.[1]).filter(Boolean)).size);
            }
            return data[key] ?? '';
        },
        set(key, value) {
            if (reject) return false;
            data[key] = append && key === 'cmi.comments' && data[key] ? `${data[key]}\n${value}` : value;
            return true;
        }
    };
}

const direct = (Driver) => (lms) => {
    const driver = new Driver();
    Object.assign(driver, {
        _isConnected: true,
        _supportsComments: true,
        _scorm: { ...lms, save: () => true, connection: {}, debug: { getCode: () => 0 } }
    });
    return driver;
};
const proxy = (format) => (lms) => {
    const driver = new ProxyDriver(format);
    Object.assign(driver, { _isConnected: true, _supportsComments: true });
    driver._sendMessage = vi.fn(async (method, key, value) => {
        if (method === 'GetValue') return lms.get(key);
        return method === 'SetValue' ? lms.set(key, value) : true;
    });
    return driver;
};

beforeEach(() => vi.clearAllMocks());

describe.each([['direct', direct(Scorm2004Driver)], ['proxy', proxy('scorm2004')]])('SCORM 2004 (%s)', (_name, create) => {
    it('appends to cmi.comments_from_learner', async () => {
        const lms = createLms();
        const driver = create(lms);
        driver.reportComment(comment('First'));
        driver.reportComment(comment('x'.repeat(5000), ''));
        await driver.commit();
        expect(lms.data).toEqual({
            'cmi.comments_from_learner.0.comment': 'First',
            'cmi.comments_from_learner.0.location': 'course-feedback',
            'cmi.comments_from_learner.0.timestamp': '2026-01-02T03:04:05Z',
            'cmi.comments_from_learner.1.comment': 'x'.repeat(4000),
            'cmi.comments_from_learner.1.timestamp': '2026-01-02T03:04:05Z'
        });
    });

    it('does not fail the commit when the LMS refuses a comment', async () => {
        const driver = create(createLms({ reject: true }));
        driver.reportComment(comment('First'));
        await expect(driver.commit()).resolves.toBe(true);
        expect(logger.warn).toHaveBeenCalled();
    });
});

describe.each([['direct', direct(Scorm12Driver)], ['proxy', proxy('scorm1.2')]])('SCORM 1.2 (%s)', (_name, create) => {
    it.each([['appends', true], ['replaces', false]])('keeps every comment in cmi.comments when the LMS %s writes', async (_mode, append) => {
        const lms = createLms({ append });
        const driver = create(lms);
        driver.reportComment(comment('First'));
        driver.reportComment(comment('Second'));
        await driver.commit();
        expect(lms.data).toEqual({ 'cmi.comments': 'First\nSecond' });
    });

    it('writes nothing when the LMS does not support the element', async () => {
        const lms = createLms();
        const driver = create(lms);
        driver._supportsComments = false;
        driver.reportComment(comment('First'));
        await driver.commit();
        expect(lms.data).toEqual({});
        expect(driver.getCapabilities().supportsComments).toBe(false);
    });
});

describe('cmi5', () => {
    it('sends an xAPI "commented" statement when a comment is added', async () => {
        const driver = new Cmi5Driver();
        const sendXapiStatement = vi.fn().mockResolvedValue();
        driver._cmi5 = {
            getLaunchParameters: () => ({ actor: { mbox: 'mailto:a@example.com' }, activityId: 'https://example.com/au', registration: 'reg' }),
            getLaunchData: () => ({}),
            sendXapiStatement
        };
        xapiStatementService.initialize(driver);
        try {
            commentManager.addComment('Great course', 'course-completion');
            await eventBus.emitAsync('session:beforeTerminate');
        } finally {
            xapiStatementService.destroy();
        }
        expect(sendXapiStatement).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            verb: expect.objectContaining({ id: 'http://adlnet.gov/expapi/verbs/commented' }),
            object: expect.objectContaining({ id: 'https://example.com/au/comments/course-completion' }),
            result: { response: 'Great course' },
            timestamp: expect.stringMatching(/Z$/), // An LMS refuses times without a zone (cmi5 9.7)
            context: expect.objectContaining({ registration: 'reg' })
        }));
        expect(state.reportComment).toHaveBeenCalledWith(expect.objectContaining({ text: 'Great course' }));
    });
});

describe('LTI', () => {
    it('says it has no field for comments', () => {
        expect(new LtiDriver().getCapabilities().supportsComments).toBe(false);
    });
});

import { describe, it, expect, vi } from 'vitest';

const cmi5ModuleMock = vi.hoisted(() => ({ construct: vi.fn() }));

// Statement tests inject a cmi5 instance directly. Initialization tests use this
// functional constructor mock; the actual package lifecycle has separate coverage.
vi.mock('@xapi/cmi5', () => ({
    default: class MockCmi5 {
        constructor(parameters) {
            return cmi5ModuleMock.construct(parameters);
        }
    }
}));

import {
    Cmi5Driver,
    classifyCmi5InitializationError,
    getSafeCmi5ReturnUrl
} from '../../../framework/js/drivers/cmi5-driver.js';

// ─── cmi5 Specification Compliance Tests ─────────────────────────────
//
// Tests verify conformance to the cmi5 specification (v1.0) and the
// xAPI (Experience API) specification that cmi5 is built on.
//
// The expected values below are defined by these standards:
//   - cmi5 Spec: https://github.com/AICC/CMI-5_Spec_Current/blob/quartz/cmi5_spec.md
//   - xAPI Spec: https://github.com/adlnet/xAPI-Spec
//   - ADL xAPI Vocabulary: http://adlnet.gov/expapi/verbs/
//   - xAPI Activity Types: http://adlnet.gov/expapi/activities/

// ═════════════════════════════════════════════════════════════════════
// cmi5 / xAPI Specification Reference
// ═════════════════════════════════════════════════════════════════════

const CMI5_SPEC = {
    // ── xAPI Verb IRIs (ADL Vocabulary) ──
    // These are the canonical verb identifiers. Using wrong IRIs means
    // statements will be unrecognized by LRS conformance validators.
    verbs: {
        initialized:  'http://adlnet.gov/expapi/verbs/initialized',
        completed:    'http://adlnet.gov/expapi/verbs/completed',
        passed:       'http://adlnet.gov/expapi/verbs/passed',
        failed:       'http://adlnet.gov/expapi/verbs/failed',
        terminated:   'http://adlnet.gov/expapi/verbs/terminated',
        abandoned:    'http://adlnet.gov/expapi/verbs/abandoned',
        answered:     'http://adlnet.gov/expapi/verbs/answered',
        experienced:  'http://adlnet.gov/expapi/verbs/experienced',
        progressed:   'http://adlnet.gov/expapi/verbs/progressed'
    },

    // ── xAPI Activity Types ──
    activityTypes: {
        cmiInteraction: 'http://adlnet.gov/expapi/activities/cmi.interaction',
        objective:      'http://adlnet.gov/expapi/activities/objective',
        assessment:     'http://adlnet.gov/expapi/activities/assessment',
        media:          'http://adlnet.gov/expapi/activities/media',
        course:         'http://adlnet.gov/expapi/activities/course'
    },

    // ── cmi5 moveOn Values (Section 10.0) ──
    moveOnVocabulary: [
        'Passed', 'Completed', 'CompletedAndPassed',
        'CompletedOrPassed', 'NotApplicable'
    ],

    // ── cmi5 launchMode Values (Section 10.0) ──
    launchModeVocabulary: ['Normal', 'Browse', 'Review'],

    // ── xAPI Score (Section 4.1.5) ──
    // result.score.scaled: decimal between -1.0 and 1.0
    scoreRange: { min: -1.0, max: 1.0 },

    // ── cmi5 Context Extensions ──
    contextExtensions: {
        attemptNumber: 'https://w3id.org/xapi/cmi5/context/extensions/attemptNumber',
        sessionId:     'https://w3id.org/xapi/cmi5/context/extensions/sessionid'
    },

    // ── cmi5 State IDs (Section 10.0) ──
    stateIds: {
        bookmark: 'https://w3id.org/xapi/cmi5/state/bookmark'
    },

    // ── xAPI Interaction Types (Section 4.1.4.1) ──
    interactionTypes: [
        'true-false', 'choice', 'fill-in', 'long-fill-in',
        'likert', 'matching', 'performance', 'sequencing',
        'numeric', 'other'
    ],

    // ── xAPI Statement Structure Requirements ──
    // Every statement MUST have: verb.id, verb.display, object.id
    // cmi5 statements MUST have: context.registration, context.contextActivities.parent
    requiredStatementFields: {
        verb: ['id', 'display'],
        object: ['id', 'definition'],
        context: ['registration', 'contextActivities']
    }
};

// ═════════════════════════════════════════════════════════════════════
// Test Harness — Mock cmi5 instance to capture statement payloads
// ═════════════════════════════════════════════════════════════════════

function createTestableDriver() {
    const driver = new Cmi5Driver();
    const sentStatements = [];

    // Simulate initialized state with a mock cmi5 instance
    driver._isConnected = true;
    driver._isTerminated = false;
    driver._mock = false; // We want to exercise real statement building

    driver._cmi5 = {
        getLaunchParameters: () => ({
            endpoint: 'https://lrs.example.com/xapi',
            activityId: 'https://example.com/course/test-course',
            registration: 'reg-uuid-1234',
            actor: { mbox: 'mailto:test@example.com' }
        }),
        getLaunchData: () => ({
            launchMode: 'Normal',
            moveOn: 'CompletedOrPassed',
            masteryScore: 0.8,
            contextTemplate: {
                extensions: { 'https://example.com/template': 'preserved' }
            }
        }),
        sendXapiStatement: async (stmt) => {
            sentStatements.push(JSON.parse(JSON.stringify(stmt)));
        },
        xapi: {
            setState: async () => {}
        },
        complete: async () => { sentStatements.push({ _lifecycle: 'completed' }); },
        pass: async (score) => { sentStatements.push({ _lifecycle: 'passed', score }); },
        fail: async (score) => { sentStatements.push({ _lifecycle: 'failed', score }); },
        terminate: async () => { sentStatements.push({ _lifecycle: 'terminated' }); }
    };

    return { driver, sentStatements };
}

describe('cmi5 production initialization contract', () => {
    it('passes all launch parameters through the production library lifecycle', async () => {
        const actor = { mbox: 'mailto:learner@example.com' };
        const search = new URLSearchParams({
            fetch: 'https://lms.example.com/cmi5/fetch',
            endpoint: 'https://lms.example.com/xapi',
            actor: JSON.stringify(actor),
            registration: '00000000-0000-4000-8000-000000000001',
            activityId: 'https://example.com/course/au/1'
        }).toString();
        const windowMock = { location: { search: `?${search}` } };
        windowMock.parent = windowMock;
        vi.stubGlobal('window', windowMock);

        const initialize = vi.fn().mockResolvedValue(undefined);
        const getState = vi.fn().mockRejectedValue({
            message: 'Not found',
            response: { status: 404 }
        });
        cmi5ModuleMock.construct.mockReturnValue({
            initialize,
            getLaunchParameters: () => ({
                endpoint: 'https://lms.example.com/xapi',
                actor,
                registration: '00000000-0000-4000-8000-000000000001',
                activityId: 'https://example.com/course/au/1'
            }),
            xapi: { getState }
        });

        try {
            const driver = new Cmi5Driver();
            await expect(driver.initialize()).resolves.toBe(true);

            expect(cmi5ModuleMock.construct).toHaveBeenCalledWith({
                fetch: 'https://lms.example.com/cmi5/fetch',
                endpoint: 'https://lms.example.com/xapi',
                actor,
                registration: '00000000-0000-4000-8000-000000000001',
                activityId: 'https://example.com/course/au/1'
            });
            expect(initialize).toHaveBeenCalledOnce();
            expect(getState).toHaveBeenCalledTimes(2);
            expect(driver.isConnected()).toBe(true);
        } finally {
            vi.unstubAllGlobals();
            cmi5ModuleMock.construct.mockReset();
        }
    });

    it('does not misclassify generic HTTP 400 or fetch failures as expired sessions', () => {
        const httpFailure = classifyCmi5InitializationError({
            message: 'Request failed with status code 400',
            response: { status: 400 }
        });
        const networkFailure = classifyCmi5InitializationError({
            message: 'Failed to fetch https://lms.example.com/token?secret=value',
            code: 'ERR_NETWORK'
        });

        expect(httpFailure).toMatchObject({ category: 'http', userFacing: false });
        expect(networkFailure).toMatchObject({ category: 'network', userFacing: false });
        expect(networkFailure.message).not.toContain('secret=value');
    });

    it('tells the learner to launch again when the fetch URL gives no token, as after a page reload', () => {
        const refused = { message: 'Request failed with status code 400', response: { status: 400 } };
        expect(classifyCmi5InitializationError(refused, { isTokenRefused: true })).toMatchObject({ category: 'session_expired', userFacing: true });
    });

    it('only classifies explicit token-expiry responses as expired sessions', () => {
        expect(classifyCmi5InitializationError({
            message: 'The cmi5 fetch token has expired',
            response: { status: 400 }
        })).toMatchObject({ category: 'session_expired', userFacing: true });
    });
});

describe('cmi5 return URL handling', () => {
    it('accepts HTTP(S) return URLs and rejects executable or malformed URLs', () => {
        expect(getSafeCmi5ReturnUrl('https://lms.example.com/return?course=1'))
            .toBe('https://lms.example.com/return?course=1');
        expect(getSafeCmi5ReturnUrl('javascript:alert(1)')).toBeNull();
        expect(getSafeCmi5ReturnUrl('not a URL')).toBeNull();
    });

    it('navigates only after persistence and the Terminated statement succeed', async () => {
        const { driver, sentStatements } = createTestableDriver();
        const assign = vi.fn();
        vi.stubGlobal('window', { location: { assign } });
        driver._cmi5.getLaunchData = () => ({
            launchMode: 'Normal',
            moveOn: 'Completed',
            returnURL: 'https://lms.example.com/return'
        });

        try {
            await driver.terminate();
            expect(sentStatements.at(-1)).toEqual({ _lifecycle: 'terminated' });
            expect(assign).toHaveBeenCalledWith('https://lms.example.com/return');
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: xAPI Verb IRIs
// The verb IRI is how an LRS categorizes what happened. A wrong IRI
// means the statement is meaningless to conformant consumers.
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: xAPI Verb IRIs', () => {
    it('interaction statements use the "answered" verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'a', correct: true });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.answered);
    });

    it('slide statements use the "experienced" verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendSlideStatement({ id: 'slide-1', title: 'Intro' });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.experienced);
    });

    it('assessment statements use the "completed" verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendAssessmentStatement({
            id: 'quiz-1', score: 0.9, passed: true, correctCount: 9,
            questionCount: 10, attemptNumber: 1
        });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.completed);
    });

    it('objective "completed" statements use the completed verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'completed' });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.completed);
    });

    it('objective "passed" statements use the passed verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'passed', score: 0.9 });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.passed);
    });

    it('objective "failed" statements use the failed verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'failed', score: 0.3 });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.failed);
    });

    it('objective "progressed" statements use the progressed verb IRI', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'progressed' });

        expect(sentStatements[0].verb.id).toBe(CMI5_SPEC.verbs.progressed);
    });

    it('all verb IRIs include display language map', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'a', correct: true });

        expect(sentStatements[0].verb.display).toBeDefined();
        expect(sentStatements[0].verb.display['en-US']).toBeDefined();
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: xAPI Activity Types
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: xAPI Activity Types', () => {
    it('interaction objects use cmi.interaction activity type', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'a', correct: true });

        expect(sentStatements[0].object.definition.type).toBe(CMI5_SPEC.activityTypes.cmiInteraction);
    });

    it('objective objects use objective activity type', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'completed' });

        expect(sentStatements[0].object.definition.type).toBe(CMI5_SPEC.activityTypes.objective);
    });

    it('assessment objects use assessment activity type', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendAssessmentStatement({
            id: 'quiz-1', score: 0.9, passed: true, correctCount: 9,
            questionCount: 10, attemptNumber: 1
        });

        expect(sentStatements[0].object.definition.type).toBe(CMI5_SPEC.activityTypes.assessment);
    });

    it('slide objects use media activity type', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendSlideStatement({ id: 'slide-1', title: 'Intro' });

        expect(sentStatements[0].object.definition.type).toBe(CMI5_SPEC.activityTypes.media);
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: xAPI Statement Structure
// cmi5 spec Section 9.0 — all statements must include registration
// and parent contextActivity referencing the AU's activityId
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: Statement Structure Requirements', () => {
    it('all statements include context.registration (cmi5 Section 9.6)', async () => {
        const { driver, sentStatements } = createTestableDriver();

        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'a', correct: true });
        await driver.sendSlideStatement({ id: 's1', title: 'Slide' });
        await driver.sendObjectiveStatement({ id: 'o1', verb: 'completed' });
        await driver.sendAssessmentStatement({
            id: 'a1', score: 0.9, passed: true, correctCount: 9,
            questionCount: 10, attemptNumber: 1
        });

        for (const stmt of sentStatements) {
            expect(stmt.context.registration).toBe('reg-uuid-1234');
        }
    });

    it('all statements include parent contextActivity (cmi5 Section 9.6.2)', async () => {
        const { driver, sentStatements } = createTestableDriver();
        const activityId = 'https://example.com/course/test-course';

        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'a', correct: true });
        await driver.sendSlideStatement({ id: 's1', title: 'Slide' });
        await driver.sendObjectiveStatement({ id: 'o1', verb: 'completed' });

        for (const stmt of sentStatements) {
            expect(stmt.context.contextActivities.parent).toBeDefined();
            expect(stmt.context.contextActivities.parent[0].id).toBe(activityId);
        }
    });

    it('object.id follows activityId/type/id pattern', async () => {
        const { driver, sentStatements } = createTestableDriver();
        const activityId = 'https://example.com/course/test-course';

        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'a', correct: true });
        await driver.sendObjectiveStatement({ id: 'obj1', verb: 'completed' });
        await driver.sendSlideStatement({ id: 'slide1' });
        await driver.sendAssessmentStatement({
            id: 'quiz1', score: 0.9, passed: true, correctCount: 9,
            questionCount: 10, attemptNumber: 1
        });

        expect(sentStatements[0].object.id).toBe(`${activityId}/interactions/q1`);
        expect(sentStatements[1].object.id).toBe(`${activityId}/objectives/obj1`);
        expect(sentStatements[2].object.id).toBe(`${activityId}/slides/slide1`);
        expect(sentStatements[3].object.id).toBe(`${activityId}/assessments/quiz1`);
    });

    it('encodes learner-content identifiers into valid activity IRIs', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendInteractionStatement({
            id: 'question 1/#a', type: 'choice', response: 'a', correct: true,
            objectiveId: 'objective #1'
        });

        expect(sentStatements[0].object.id).toContain('/interactions/question%201%2F%23a');
        expect(sentStatements[0].context.contextActivities.other[0].id)
            .toContain('/objectives/objective%20%231');
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: xAPI Interaction Type Vocabulary
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: Interaction Type Vocabulary', () => {
    for (const type of CMI5_SPEC.interactionTypes) {
        it(`accepts spec-valid interaction type: "${type}"`, async () => {
            const { driver, sentStatements } = createTestableDriver();
            await driver.sendInteractionStatement({ id: 'q1', type, response: 'a', correct: true });

            expect(sentStatements[0].object.definition.interactionType).toBe(type);
        });
    }

    it('falls back to "other" for unknown interaction types', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendInteractionStatement({ id: 'q1', type: 'custom-widget', response: 'x', correct: false });

        expect(sentStatements[0].object.definition.interactionType).toBe('other');
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: xAPI Result Fields
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: Result Fields', () => {
    it('interaction result includes response and success (xAPI 4.1.5)', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendInteractionStatement({ id: 'q1', type: 'choice', response: 'b', correct: false });

        expect(sentStatements[0].result.response).toBe('b');
        expect(sentStatements[0].result.success).toBe(false);
    });

    it('assessment result includes score (scaled, raw, min, max) per xAPI spec', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendAssessmentStatement({
            id: 'quiz-1', score: 0.85, passed: true,
            correctCount: 17, questionCount: 20, attemptNumber: 2
        });

        const result = sentStatements[0].result;
        expect(result.score.scaled).toBe(0.85);
        expect(result.score.raw).toBe(17);
        expect(result.score.max).toBe(20);
        expect(result.score.min).toBe(0);
        expect(result.success).toBe(true);
        expect(result.completion).toBe(true);
    });

    it('assessment context includes attemptNumber extension (cmi5 spec)', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendAssessmentStatement({
            id: 'quiz-1', score: 0.9, passed: true,
            correctCount: 9, questionCount: 10, attemptNumber: 3
        });

        expect(sentStatements[0].context.extensions[CMI5_SPEC.contextExtensions.attemptNumber]).toBe(3);
    });

    it('objective "passed" sets result.success = true and result.completion = true', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'passed', score: 0.9, duration: 'PT30M' });

        expect(sentStatements[0].result.success).toBe(true);
        expect(sentStatements[0].result.completion).toBe(true);
    });

    it('objective "failed" sets result.success = false', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'failed', score: 0.3 });

        expect(sentStatements[0].result.success).toBe(false);
    });

    it('includes completion and success results when an objective has no score or duration', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendObjectiveStatement({ id: 'obj-1', verb: 'passed' });

        expect(sentStatements[0].result).toEqual({ completion: true, success: true });
    });

    it('slide duration is included in result when provided', async () => {
        const { driver, sentStatements } = createTestableDriver();
        await driver.sendSlideStatement({ id: 'slide-1', title: 'Test', duration: 'PT5M' });

        expect(sentStatements[0].result.duration).toBe('PT5M');
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: cmi5 moveOn Vocabulary
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: moveOn Values', () => {
    it('mock launch data uses spec-valid moveOn value', () => {
        const driver = new Cmi5Driver();
        driver._isConnected = true;
        driver._mock = true;

        const launchData = driver.getLaunchData();
        expect(CMI5_SPEC.moveOnVocabulary).toContain(launchData.moveOn);
    });

    it('mock launch data uses spec-valid launchMode value', () => {
        const driver = new Cmi5Driver();
        driver._isConnected = true;
        driver._mock = true;

        const launchData = driver.getLaunchData();
        expect(CMI5_SPEC.launchModeVocabulary).toContain(launchData.launchMode);
    });
});

// ═════════════════════════════════════════════════════════════════════
// Tests: cmi5 Lifecycle Statement Order
// cmi5 Section 9.3 — specific order: Initialized → ... → Terminated
// ═════════════════════════════════════════════════════════════════════

describe('cmi5 Spec: Lifecycle Statement Order', () => {
    it('terminate sends Completed before Passed when both apply', async () => {
        const { driver, sentStatements } = createTestableDriver();
        driver._completionStatus = 'completed';
        driver._successStatus = 'passed';
        driver._score = 0.9;
        driver._sentComplete = false;
        driver._sentResult = false;

        await driver.terminate();

        // Completed first, then Passed, then Terminated
        expect(sentStatements[0]._lifecycle).toBe('completed');
        expect(sentStatements[1]._lifecycle).toBe('passed');
        expect(sentStatements[2]._lifecycle).toBe('terminated');
    });

    it('terminate sends Failed (not Passed) when learner failed', async () => {
        const { driver, sentStatements } = createTestableDriver();
        driver._completionStatus = 'completed';
        driver._successStatus = 'failed';
        driver._score = 0.3;
        driver._sentComplete = false;
        driver._sentResult = false;

        await driver.terminate();

        expect(sentStatements[1]._lifecycle).toBe('failed');
    });

    it('does not re-send Completed if already sent', async () => {
        const { driver, sentStatements } = createTestableDriver();
        driver._completionStatus = 'completed';
        driver._successStatus = 'passed';
        driver._score = 0.9;
        driver._sentComplete = true; // already sent
        driver._sentResult = false;

        await driver.terminate();

        // Should only send Passed and Terminated (no duplicate Completed)
        expect(sentStatements[0]._lifecycle).toBe('passed');
        expect(sentStatements[1]._lifecycle).toBe('terminated');
    });

    it('does not re-send result if already sent', async () => {
        const { driver, sentStatements } = createTestableDriver();
        driver._completionStatus = 'completed';
        driver._successStatus = 'passed';
        driver._sentComplete = true;
        driver._sentResult = true; // already sent

        await driver.terminate();

        // Only Terminated
        expect(sentStatements[0]._lifecycle).toBe('terminated');
    });

    // cmi5 9.3: one of Passed/Failed per session, one Passed per registration,
    // and no Failed after a Passed in the registration
    const outcomes = (statements) => statements.map(statement => statement._lifecycle).filter(Boolean);

    /** Continues the registration in a new session from the persisted bookmark. */
    async function relaunch(driver) {
        const saved = JSON.parse(JSON.stringify(driver._bookmarkState()));
        const next = createTestableDriver();
        next.driver._cmi5.xapi.getState = vi.fn(async ({ stateId }) => ({ data: stateId.endsWith('/bookmark') ? saved : null }));
        await next.driver._prefetchState();
        return next;
    }

    function finish(driver, status, scaled) {
        driver._sentComplete = true;
        driver.reportSuccess(status);
        driver.reportScore({ scaled });
    }

    it('sends only Passed when a failed attempt is retaken successfully in the same session', async () => {
        const { driver, sentStatements } = createTestableDriver();
        finish(driver, 'failed', 0.4);
        await driver.commit();
        finish(driver, 'passed', 0.9);
        await driver.commit();
        await driver.terminate();

        expect(outcomes(sentStatements)).toEqual(['passed', 'terminated']);
    });

    it('sends Failed at the end of the session, and Passed for a retake in a later one', async () => {
        const first = createTestableDriver();
        finish(first.driver, 'failed', 0.4);
        await first.driver.commit();
        expect(outcomes(first.sentStatements)).toEqual([]);
        await first.driver.terminate();
        expect(outcomes(first.sentStatements)).toEqual(['failed', 'terminated']);

        const second = await relaunch(first.driver);
        finish(second.driver, 'passed', 0.9);
        await second.driver.commit();
        expect(outcomes(second.sentStatements)).toEqual(['passed']);
    });

    it('never sends Failed, or another Passed, once Passed was sent', async () => {
        const first = createTestableDriver();
        finish(first.driver, 'passed', 0.9);
        await first.driver.commit();
        finish(first.driver, 'failed', 0.2);
        await first.driver.commit();
        await first.driver.terminate();
        expect(outcomes(first.sentStatements)).toEqual(['passed', 'terminated']);

        const second = await relaunch(first.driver);
        finish(second.driver, 'failed', 0.1);
        expect(second.driver._buildUnloadStatements(second.driver._cmi5.getLaunchParameters()).outcomes.result).toBeNull();
        finish(second.driver, 'passed', 1);
        await second.driver.terminate();
        expect(outcomes(second.sentStatements)).toEqual(['terminated']);
    });

    it('does not send Failed after a Passed whose unload-time delivery is unconfirmed', async () => {
        const { driver, sentStatements } = createTestableDriver();
        driver._unconfirmedOutcomes = { complete: false, result: 'passed' };
        finish(driver, 'failed', 0.2);
        await driver.terminate();
        expect(outcomes(sentStatements)).toEqual(['terminated']);
    });

    it('follows the same rules in preview', async () => {
        const driver = new Cmi5Driver();
        driver._isConnected = driver._mock = true;
        driver._devApi = { getState: vi.fn(), setState: vi.fn(), recordStatement: vi.fn(), terminate: vi.fn() };
        Object.assign(driver, { _sentResult: true, _sentSuccessStatus: 'passed' });
        finish(driver, 'failed', 0.2);
        await driver.terminate();
        expect(driver._devApi.recordStatement.mock.calls.map(([statement]) => statement.type)).toEqual(['terminated']);
    });

    it('terminate sends score with Passed statement', async () => {
        const { driver, sentStatements } = createTestableDriver();
        driver._completionStatus = 'completed';
        driver._successStatus = 'passed';
        driver._score = 0.85;
        driver._sentComplete = true;
        driver._sentResult = false;

        await driver.terminate();

        expect(sentStatements[0]._lifecycle).toBe('passed');
        expect(sentStatements[0].score).toEqual({ scaled: 0.85 });
    });
});

describe('cmi5 Spec: Allowed statement envelope', () => {
    it('includes the launch actor and preserves context template extensions', async () => {
        const { driver, sentStatements } = createTestableDriver();

        await driver.sendSlideStatement({ id: 'slide-1', title: 'Intro' });

        expect(sentStatements[0].actor).toEqual({ mbox: 'mailto:test@example.com' });
        expect(sentStatements[0].context.extensions['https://example.com/template']).toBe('preserved');
        expect(sentStatements[0].context.registration).toBe('reg-uuid-1234');
    });

    it('refuses to start fresh when the LRS state read fails', async () => {
        const { driver } = createTestableDriver();
        driver._cmi5.xapi.getState = vi.fn().mockRejectedValue({
            message: 'Unauthorized',
            response: { status: 401 }
        });

        await expect(driver._prefetchState()).rejects.toThrow(/Unable to load suspend_data/);
    });

    it('uses authenticated keepalive requests for emergency state saves', async () => {
        const { driver } = createTestableDriver();
        driver._cmi5.getAuthToken = () => 'launch-token';
        driver._suspendDataCache = { navigation: { currentSlide: 'slide-2' } };
        driver._suspendDataDirty = true;
        const originalFetch = globalThis.fetch;
        globalThis.fetch = vi.fn().mockResolvedValue({ ok: true });

        try {
            driver.emergencySave();
            await Promise.resolve();
            const [, options] = globalThis.fetch.mock.calls.find(([url]) => url.includes('suspend_data'));
            expect(options.keepalive).toBe(true);
            expect(options.method).toBe('PUT');
            expect(options.headers.Authorization).toBe('Basic launch-token');
            expect(options.headers['X-Experience-API-Version']).toBe('1.0.3');
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});

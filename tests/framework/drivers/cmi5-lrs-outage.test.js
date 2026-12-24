/**
 * Leaving a cmi5 course while the LRS refuses Completed/Passed/Failed, and
 * reporting each session's own result. Uses the real StateManager and the real
 * @xapi/cmi5 library; only the HTTP layer (statements and State API) is fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Cmi5 from '@xapi/cmi5';
import { eventBus } from '../../../framework/js/core/event-bus.js';
import { Cmi5Driver } from '../../../framework/js/drivers/cmi5-driver.js';
import stateManager from '../../../framework/js/state/state-manager.js';
import lmsConnection from '../../../framework/js/state/lms-connection.js';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

/** An LMS that keeps State documents and statements between launches. */
function createLms() {
    return {
        documents: {},
        sessions: [],          // verbs recorded per session
        refuse: () => null,    // (verb) => error to reject with, 'hang', or null
        isStateDown: false
    };
}

const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

async function launch(lms, launchData = {}) {
    const cmi5 = new Cmi5({
        fetch: 'https://lms.example.com/fetch',
        endpoint: 'https://lms.example.com/xapi',
        actor: { mbox: 'mailto:learner@example.com' },
        registration: '00000000-0000-4000-8000-000000000001',
        activityId: 'https://example.com/au/1'
    });
    cmi5.getAuthTokenFromLMS = vi.fn().mockResolvedValue('token');
    cmi5.getLaunchDataFromLMS = vi.fn().mockResolvedValue({ launchMode: 'Normal', moveOn: 'CompletedAndPassed', contextTemplate: {}, ...launchData });
    cmi5.getLearnerPreferencesFromLMS = vi.fn().mockResolvedValue({});
    const session = [];
    lms.sessions.push(session);
    cmi5.sendXapiStatement = vi.fn(async statement => {
        const verb = statement.verb.id.split('/').pop();
        const refusal = lms.refuse(verb);
        if (refusal === 'hang') await new Promise(resolve => { lms.release = resolve; });
        else if (refusal) throw refusal;
        session.push(statement.result?.score ? `${verb}:${statement.result.score.scaled}` : verb);
    });
    await cmi5.initialize();
    session.length = 0;
    cmi5.xapi.setState = vi.fn(async ({ stateId, state }) => {
        if (lms.isStateDown) throw httpError(503);
        lms.documents[stateId] = JSON.parse(JSON.stringify(state));
    });
    cmi5.xapi.getState = vi.fn(async ({ stateId }) => {
        if (!lms.documents[stateId]) throw httpError(404);
        return { data: structuredClone(lms.documents[stateId]) };
    });

    const driver = new Cmi5Driver();
    driver._cmi5 = cmi5;
    driver._connectLearnerEvents?.();
    await driver._prefetchState();
    driver._isConnected = true;

    lmsConnection.driver = driver;
    lmsConnection._activeOperation = null;
    Object.assign(stateManager._commits, { _inFlightCommit: null, _autoBatchDirty: false, _autoBatchSuspendDirty: false });
    stateManager.isInitialized = true;
    stateManager.isTerminated = false;
    stateManager._domains.clearState();
    return { driver, session };
}

/** Runs an operation to its end, letting retry delays and timeouts pass. */
async function settle(promise) {
    const outcome = promise.then(value => ({ value }), error => ({ error }));
    await vi.advanceTimersByTimeAsync(40000);
    return outcome;
}

function attempt(scaled, status) {
    stateManager.reportScore({ raw: scaled * 100, scaled, min: 0, max: 100 });
    stateManager.reportSuccess(status);
}

let notices;
let unsubscribe;
beforeEach(() => {
    vi.useFakeTimers();
    notices = [];
    unsubscribe = eventBus.on('lms:gradePending', ({ final }) => notices.push(final));
});
afterEach(() => {
    unsubscribe?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const OUTCOMES = /^(completed|passed|failed)/;

describe('LRS refuses outcome statements', () => {
    it.each([
        ['a rejection', () => httpError(503)],
        ['a network failure', () => new Error('Failed to fetch')],
        ['no answer', () => 'hang']
    ])('lets the learner leave after %s, and sends the outcomes on the next launch', async (_name, refusal) => {
        const lms = createLms();
        lms.refuse = verb => (OUTCOMES.test(verb) ? refusal() : null);
        const first = await launch(lms);
        stateManager.setDomainState('flags', { seen: true });
        stateManager.reportCompletion('completed');
        attempt(0.9, 'passed');

        expect(await settle(stateManager.exitCourseWithSuspend())).toEqual({ value: true });
        expect(first.session).toEqual(['terminated']);
        expect(notices.at(-1)).toBe(true);
        expect(Object.values(lms.documents)).toContainEqual(expect.objectContaining({ flags: { seen: true } }));

        lms.refuse = () => null;
        const second = await launch(lms);
        expect(await settle(stateManager.exitCourseWithSuspend())).toEqual({ value: true });
        expect(second.session).toEqual(['completed', 'passed:0.9', 'terminated']);
    });

    it('still blocks exit when the learner state cannot be saved', async () => {
        const lms = createLms();
        const { session } = await launch(lms);
        lms.isStateDown = true;
        stateManager.setDomainState('flags', { seen: true });

        expect((await settle(stateManager.exitCourseWithSuspend())).error).toBeInstanceOf(Error);
        expect(session).toEqual([]);

        lms.isStateDown = false;
        expect(await settle(stateManager.exitCourseWithSuspend())).toEqual({ value: true });
    });

    it('lets the learner leave when Terminated is refused too', async () => {
        const lms = createLms();
        await launch(lms);
        lms.refuse = () => httpError(503);
        stateManager.reportCompletion('completed');
        expect(await settle(stateManager.exitCourseWithSuspend())).toEqual({ value: true });
    });

    it('retries in the background with growing delays, and one refusal does not hold up the other outcome', async () => {
        const lms = createLms();
        lms.refuse = verb => (verb === 'completed' ? httpError(503) : null);
        const { driver, session } = await launch(lms);
        const complete = vi.spyOn(driver._cmi5, 'complete');
        stateManager.reportCompletion('completed');
        attempt(0.9, 'passed');
        await stateManager.flush();
        expect(session).toEqual(['passed:0.9']);
        expect(notices).toEqual([false]);

        await vi.advanceTimersByTimeAsync(2000 + 4000);
        expect(complete).toHaveBeenCalledTimes(3);
        lms.refuse = () => null;
        await vi.advanceTimersByTimeAsync(8000);
        expect(session).toEqual(['passed:0.9', 'completed']);
    });

    it('does not send an unanswered statement twice when it arrives late', async () => {
        const lms = createLms();
        const { session } = await launch(lms);
        lms.refuse = () => 'hang';
        stateManager.reportCompletion('completed');
        await settle(stateManager.flush());
        lms.refuse = () => null;
        lms.release();
        await vi.advanceTimersByTimeAsync(60000);
        expect(session).toEqual(['completed']);
    });

    it('sends an earned Passed even if a later attempt fails before it was delivered', async () => {
        const lms = createLms();
        lms.refuse = verb => (OUTCOMES.test(verb) ? new Error('Failed to fetch') : null);
        await launch(lms, { masteryScore: 0.8 });
        attempt(0.9, 'passed');
        await stateManager.flush();
        attempt(0.2, 'failed');
        await settle(stateManager.exitCourseWithSuspend());

        lms.refuse = () => null;
        const { session } = await launch(lms, { masteryScore: 0.8 });
        await settle(stateManager.exitCourseWithSuspend());
        expect(session).toEqual(['passed:0.9', 'terminated']);
    });

    it('gives the learner time to read the warning before returning to the LMS', async () => {
        const assign = vi.fn();
        vi.stubGlobal('window', { location: { assign } });
        const lms = createLms();
        lms.refuse = verb => (verb === 'completed' ? httpError(503) : null);
        const { driver } = await launch(lms, { returnURL: 'https://lms.example.com/return' });
        stateManager.reportCompletion('completed');
        await stateManager.flush();
        const done = driver.terminate();
        await vi.advanceTimersByTimeAsync(1000);
        await done;
        expect(assign).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(10000);
        expect(assign).toHaveBeenCalledWith('https://lms.example.com/return');
    });
});

describe('Failed is reported by every session with a failed attempt', () => {
    async function session(lms, act = () => {}) {
        const current = await launch(lms);
        await act();
        expect(await settle(stateManager.exitCourseWithSuspend())).toEqual({ value: true });
        return current.session;
    }

    it('sends the second failed attempt, with its own score', async () => {
        const lms = createLms();
        expect(await session(lms, () => attempt(0.4, 'failed'))).toEqual(['failed:0.4', 'terminated']);
        expect(await session(lms, () => attempt(0.5, 'failed'))).toEqual(['failed:0.5', 'terminated']);
        // An identical score is still a new attempt
        expect(await session(lms, () => attempt(0.5, 'failed'))).toEqual(['failed:0.5', 'terminated']);
    });

    it('reports it before a course restart erases it, and the next session can pass', async () => {
        const lms = createLms();
        const failing = await session(lms, async () => {
            attempt(0.4, 'failed');
            await stateManager.clearAllData();
        });
        expect(failing).toEqual(['failed:0.4', 'terminated']);
        expect(await session(lms, () => attempt(0.9, 'passed'))).toEqual(['passed:0.9', 'terminated']);
    });

    it('counts a submitted assessment in a course without scoring', async () => {
        const lms = createLms();
        const submit = () => { eventBus.emit('assessment:submitted', { assessmentId: 'exam' }); stateManager.reportSuccess('failed'); };
        await session(lms, submit);
        expect(await session(lms, submit)).toEqual(['failed', 'terminated']);
    });

    it('sends nothing for a visit that only re-reports the status', async () => {
        const lms = createLms();
        await session(lms, () => attempt(0.4, 'failed'));
        // Opening the last slide evaluates the course status again
        expect(await session(lms, () => stateManager.reportSuccess('failed'))).toEqual(['terminated']);
    });

    it('sends nothing after a Passed, however many sessions later', async () => {
        const lms = createLms();
        await session(lms, () => attempt(0.4, 'failed'));
        expect(await session(lms, () => attempt(0.9, 'passed'))).toEqual(['passed:0.9', 'terminated']);
        expect(await session(lms, () => attempt(0.1, 'failed'))).toEqual(['terminated']);
        expect(await session(lms, () => attempt(1, 'passed'))).toEqual(['terminated']);
    });

    it('sends a second Failed that was refused on the next launch', async () => {
        const lms = createLms();
        await session(lms, () => attempt(0.4, 'failed'));
        lms.refuse = verb => (verb === 'failed' ? httpError(503) : null);
        expect(await session(lms, () => attempt(0.5, 'failed'))).toEqual(['terminated']);
        lms.refuse = () => null;
        expect(await session(lms)).toEqual(['failed:0.5', 'terminated']);
    });
});

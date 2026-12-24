/** The LRS refuses or loses outcome statements for a while. */
import { describe, expect, it } from 'vitest';
import { useLearners } from '../lib/learner.mjs';
import { endOutage, startOutage } from '../lib/records.mjs';

const enroll = useLearners();
const isOutage = ({ status, verbs }) => [500, 502, 503, 504].includes(status) && Boolean(verbs);
const PASSED = ['launched', 'initialized', 'completed', 'satisfied', 'passed', 'terminated'];
const NOTICE = 'your result has not reached your learning platform yet';

describe('LRS outage', () => {
    it('refused, then recovering in the same session: the outcomes arrive without the learner doing anything', async () => {
        const learner = await enroll();
        learner.expectRefused = isOutage;
        const course = await learner.launch();
        await startOutage(learner.registration, { mode: 'refuse', status: 503 });
        await course.goAndTakeExam(5);
        await course.waitForText(NOTICE);
        await endOutage(learner.registration);
        await learner.waitForStatement('passed', { timeout: 40000 });
        await course.exit();

        const { sessions: [session], au } = await learner.record();
        expect(session.verbs).toEqual(PASSED);
        expect(session.find('passed').result.score).toEqual({ scaled: 1 });
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });

    it.each([
        ['Passed', 5, 'passed', 1],
        ['Failed', 1, 'failed', 0.2]
    ])('refused until after Exit: the learner can leave, and the next session delivers %s', async (_name, rightAnswers, verb, scaled) => {
        const learner = await enroll();
        learner.expectRefused = isOutage;
        let course = await learner.launch();
        await startOutage(learner.registration, { mode: 'refuse', status: 503 });
        await course.goAndTakeExam(rightAnswers);
        await course.confirmExit();
        await course.waitForText(NOTICE);
        await course.waitForReturn();
        expect((await learner.record()).sessions[0].verbs).toEqual(['launched', 'initialized', 'terminated']);

        await endOutage(learner.registration);
        course = await learner.launch();
        expect(await course.slide()).toBe('exam');
        await course.waitForText('Assessment Results');
        await course.exit();
        const { sessions: [, second] } = await learner.record();
        expect(second.verbs).toEqual(['launched', 'initialized', 'completed', 'satisfied', verb, 'terminated']);
        expect(second.find(verb).result.score).toEqual({ scaled });
    });

    it('refused while the tab closes: the next session delivers the outcomes', async () => {
        const learner = await enroll();
        learner.expectRefused = isOutage;
        let course = await learner.launch();
        await startOutage(learner.registration, { mode: 'refuse', status: 503 });
        await course.goAndTakeExam(5);
        await course.closeTab();
        await learner.settle();

        await endOutage(learner.registration);
        course = await learner.launch();
        expect(await course.slide()).toBe('exam');
        await course.exit();
        const { sessions, au } = await learner.record();
        // Outcomes and Terminated go out together when a page closes, so the LMS closes this session
        expect(sessions[0].verbs).toEqual(['launched', 'initialized', 'abandoned']);
        expect(sessions[1].verbs).toEqual(PASSED);
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });

    it('stored, but the answer is lost: no duplicate outcomes', async () => {
        const learner = await enroll();
        learner.expectRefused = isOutage;
        const course = await learner.launch();
        await startOutage(learner.registration, { mode: 'lose-answer', status: 502 });
        await course.goAndTakeExam(5);
        await course.waitForText(NOTICE);
        await endOutage(learner.registration);
        await learner.settle(5000);
        await course.exit();

        // The player learns about Completed, and so about satisfied, from the resend
        const { sessions: [session], au } = await learner.record();
        expect(session.verbs).toEqual(['launched', 'initialized', 'completed', 'passed', 'satisfied', 'terminated']);
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });

    it('no answer at all: the learner can still leave, and the next session delivers the outcomes', async () => {
        const learner = await enroll();
        learner.expectRefused = isOutage;
        let course = await learner.launch();
        await startOutage(learner.registration, { mode: 'hang' });
        await course.goAndTakeExam(5);
        await course.confirmExit();
        await course.waitForReturn(60000);
        await endOutage(learner.registration);

        course = await learner.launch();
        expect(await course.slide()).toBe('exam');
        await course.waitForText('Passed');
        await course.exit();
        const { sessions, au } = await learner.record();
        expect(sessions[1].verbs).toEqual(PASSED);
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });
});

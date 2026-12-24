/** Leaving in every way a learner can, and what is there on return. */
import { describe, expect, it } from 'vitest';
import { useLearners } from '../lib/learner.mjs';

const enroll = useLearners();
const LEFT = ['launched', 'initialized', 'terminated'];

/** Answers two exam questions and the start of the third. */
async function goMidExam(course) {
    await course.goToExam();
    await course.startExam();
    await course.answer('choice', false);
    await course.click('assessment-nav-next');
    await course.answer('truefalse', true);
    await course.click('assessment-nav-next');
    await course.type('q-fillin-blank-0', 'bl');
}

/** Checks the answers of goMidExam() are on screen, from the question where the learner was. */
async function expectMidExam(course) {
    expect(await course.slide()).toBe('exam');
    expect(await course.value('q-fillin-blank-0')).toBe('bl');
    await course.click('assessment-nav-prev');
    expect(await course.value('q-truefalse-choice-true')).toBe(true);
    await course.click('assessment-nav-prev');
    expect(await course.value('q-choice-choice-1')).toBe(true);
}

describe('leaving partway and resuming', () => {
    it('Exit button: returns to the same slide with the answers', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.waitForSlide('welcome');
        course.comment = 'A comment halfway';
        await course.click('feedback');
        await course.next('practice');
        await course.choose('practice-choice-choice-1');
        await course.click('practice-choice-check-answer');
        await course.type('practice-typed-blank-0', 'Lyon');
        await course.exit();
        const { sessions: [first], au } = await learner.record();
        expect(first.verbs).toEqual(LEFT);
        expect(first.details('answered').map(({ result }) => [result.response, result.success])).toEqual([['brick', false]]);
        expect(first.details('commented').map(({ result }) => result.response)).toEqual(['A comment halfway']);
        expect(au).toMatchObject({ isCompleted: 0, isPassed: 0, isSatisfied: 0, hasBeenAttempted: 1 });

        course = await learner.launch();
        expect(await course.slide()).toBe('practice');
        expect(await course.value('practice-choice-choice-1')).toBe(true);
        expect(await course.value('practice-typed-blank-0')).toBe('Lyon');
        await course.exit();
        const { sessions } = await learner.record();
        expect(sessions.map(({ verbs }) => verbs)).toEqual([LEFT, LEFT]);
        expect(sessions[1].details('answered')).toEqual([]);
    });

    it('closing the tab in the middle of a question keeps the last keystroke', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await goMidExam(course);
        await course.closeTab();
        await learner.waitForStatement('terminated');
        expect((await learner.record()).sessions[0].verbs).toEqual(LEFT);

        course = await learner.launch();
        await expectMidExam(course);
        await course.closeTab();
        await learner.waitForStatement('terminated', { count: 2 });
        expect((await learner.record()).sessions[1].verbs).toEqual(LEFT);
    });

    it('the LMS closing the window keeps the last keystroke', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await goMidExam(course);
        await course.closeWindow();
        await learner.waitForStatement('terminated');

        course = await learner.launch();
        await expectMidExam(course);
        expect((await learner.record()).sessions[0].verbs).toEqual(LEFT);
    });

    it('a crashed browser: the LMS abandons the session and the next one resumes', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await goMidExam(course);
        await learner.settle();
        await course.crash();

        course = await learner.launch();
        await expectMidExam(course);
        await course.closeTab();
        await learner.waitForStatement('terminated');
        const { sessions } = await learner.record();
        expect(sessions.map(({ verbs }) => verbs)).toEqual([['launched', 'initialized', 'abandoned'], LEFT]);
    });

    it('launching again while the course is still open: the first window records nothing more', async () => {
        const learner = await enroll({ course: 'simple' });
        const first = await learner.launch();
        await first.waitForSlide('one');
        await learner.settle();
        const second = await learner.launch();
        await second.waitForSlide('one');

        // The player no longer accepts anything from the abandoned session
        learner.expectRefused = ({ status, answer }) => status === 403 && answer.includes('Session abandoned');
        await first.next('two');
        await first.next('three');
        await first.waitForText('Failed to save progress');
        await second.next('two');
        await second.exit();

        const { sessions, au } = await learner.record();
        expect(sessions.map(({ verbs }) => verbs)).toEqual([['launched', 'initialized', 'abandoned'], LEFT]);
        expect(au).toMatchObject({ isCompleted: 0, isPassed: 0 });
    });

    it('reloading the page ends the session and tells the learner to launch again', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.waitForSlide('welcome');
        await course.next('practice');
        await course.page.reload();
        // The launch URL can be used once (cmi5 8.2.3)
        learner.expectRefused = ({ status, method }) => status === 401 && method === 'GET';
        await course.waitForText('return to the learning management system to resume');

        course = await learner.launch();
        expect(await course.slide()).toBe('practice');
        expect((await learner.record()).sessions[0].verbs).toEqual(LEFT);
    });
});

describe('launch modes', () => {
    it.each(['Browse', 'Review'])('%s records no outcome, even for a passed exam', async launchMode => {
        const learner = await enroll();
        const course = await learner.launch({ launchMode });
        await course.goAndTakeExam(5);
        await course.waitForText('Passed');
        await course.exit();

        const { sessions: [session], au } = await learner.record();
        expect(session.mode).toBe(launchMode);
        expect(session.verbs).toEqual(LEFT);
        expect(au).toMatchObject({ isCompleted: 0, isPassed: 0, isSatisfied: 0 });
    });

    it('reports the outcome in Normal mode after a Browse session', async () => {
        const learner = await enroll({ course: 'simple' });
        let course = await learner.launch({ launchMode: 'Browse' });
        await course.waitForSlide('one');
        await course.next('two');
        await course.next('three');
        await course.exit();
        course = await learner.launch();
        await course.waitForSlide('three');
        await course.exit();

        const { sessions } = await learner.record();
        expect(sessions[0].verbs).toEqual(LEFT);
        expect(sessions[1].verbs).toEqual(['launched', 'initialized', 'completed', 'satisfied', 'passed', 'terminated']);
    });

    it('returns to the finished course in the mode the player chooses (Review)', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.goAndTakeExam(5);
        await course.exit();
        course = await learner.launch({ launchMode: null });
        expect(await course.slide()).toBe('exam');
        await course.waitForText('Passed');
        await course.exit();

        const { sessions } = await learner.record();
        expect(sessions[1].mode).toBe('Review');
        expect(sessions[1].verbs).toEqual(LEFT);
    });
});

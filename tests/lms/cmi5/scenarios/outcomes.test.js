/** Completed, Passed and Failed across sessions. */
import { describe, expect, it } from 'vitest';
import { useLearners } from '../lib/learner.mjs';

const enroll = useLearners();
const START = ['launched', 'initialized'];

describe('scored course (moveOn Completed)', () => {
    it('passes in one session, with a rating and a comment', async () => {
        const learner = await enroll();
        const course = await learner.launch();
        await course.waitForSlide('welcome');
        await course.next('practice');
        await course.choose('practice-choice-choice-0');
        await course.click('practice-choice-check-answer');
        await course.next('lab');
        await course.next('exam');
        await course.startExam();
        await course.takeExam(5);
        await course.waitForText('Passed');
        await course.waitForText('100%');
        await course.exit({ stars: 4, comment: 'Clear and "short" – merci!' });

        const { sessions: [session], sessions, au } = await learner.record();
        expect(sessions).toHaveLength(1);
        expect(session.verbs).toEqual([...START, 'completed', 'satisfied', 'passed', 'terminated']);
        expect(session.find('passed').result.score).toEqual({ scaled: 1 });
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1, isSatisfied: 1, hasBeenAttempted: 1 });

        const answers = Object.fromEntries(session.details('answered')
            .map(({ object, result }) => [decodeURIComponent(object.id.split('/').pop()), [result.response, result.success]]));
        expect(answers).toEqual({
            'practice-choice': ['apple', true],
            'exam_q-choice_attempt-1': ['four', true],
            'exam_q-truefalse_attempt-1': ['true', true],
            'exam_q-fillin_attempt-1': ['blue', true],
            'exam_q-numeric_attempt-1': ['7', true],
            'exam_q-matching_attempt-1': ['dog[.]Barks[,]cat[.]Meows', true],
            'course-rating': ['4', undefined]
        });
        const [exam] = session.details('completed').filter(({ object }) => object.id.endsWith('/assessments/exam'));
        expect(exam.result).toMatchObject({ score: { scaled: 1, raw: 5, min: 0, max: 5 }, success: true, completion: true });
        expect(session.details('commented').map(({ result }) => result.response)).toEqual(['Clear and "short" – merci!']);
        expect(session.details('experienced').map(({ object }) => object.id.split('/').pop())).toEqual(['welcome', 'practice', 'lab', 'exam']);
    });

    it('fails, then passes in a later session', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.goAndTakeExam(2);
        await course.waitForText('Failed');
        await course.exit();
        const afterFirst = await learner.record();
        expect(afterFirst.au).toMatchObject({ isCompleted: 1, isPassed: 0 });

        course = await learner.launch();
        expect(await course.slide()).toBe('exam');
        await course.waitForText('Failed');
        await course.waitForText('40%');
        await course.retakeExam(5);
        await course.waitForText('Passed');
        await course.exit();

        const { sessions: [first, second], au } = await learner.record();
        expect(first.verbs).toEqual([...START, 'completed', 'satisfied', 'failed', 'terminated']);
        expect(first.find('failed').result.score).toEqual({ scaled: 0.4 });
        expect(second.verbs).toEqual([...START, 'passed', 'terminated']);
        expect(second.find('passed').result.score).toEqual({ scaled: 1 });
        expect(second.details('answered').every(({ object }) => object.id.endsWith('_attempt-2'))).toBe(true);
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });

    it('reports each of two failed sessions with its own score', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.goAndTakeExam(2);
        await course.exit();
        course = await learner.launch();
        await course.waitForSlide('exam');
        await course.retakeExam(1);
        await course.waitForText('20%');
        await course.exit();

        const { sessions: [first, second], au } = await learner.record();
        expect(first.verbs).toEqual([...START, 'completed', 'satisfied', 'failed', 'terminated']);
        expect(first.find('failed').result.score).toEqual({ scaled: 0.4 });
        expect(second.verbs).toEqual([...START, 'failed', 'terminated']);
        expect(second.find('failed').result.score).toEqual({ scaled: 0.2 });
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 0 });
    });

    it('reports only Passed when a failed attempt is retaken in the same session', async () => {
        const learner = await enroll();
        const course = await learner.launch();
        await course.goAndTakeExam(2);
        await course.retakeExam(4);
        await course.waitForText('Passed');
        await course.exit();

        const { sessions: [session] } = await learner.record();
        expect(session.verbs).toEqual([...START, 'completed', 'satisfied', 'passed', 'terminated']);
        expect(session.find('passed').result.score).toEqual({ scaled: 0.8 });
    });

    it('Restart Course after three failed attempts: returns to the LMS, and the next launch starts over', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.goAndTakeExam(1);
        await course.retakeExam(1);
        await course.retakeExam(1);
        await course.click('assessment-restart-course');
        await course.click('modal-restart-confirm');
        await course.waitForReturn();

        course = await learner.launch();
        expect(await course.slide()).toBe('welcome');
        await course.goAndTakeExam(5);
        await course.waitForText('Passed');
        await course.exit();
        const { sessions, au } = await learner.record();
        expect(sessions[0].verbs).toEqual([...START, 'completed', 'satisfied', 'failed', 'terminated']);
        expect(sessions[0].find('failed').result.score).toEqual({ scaled: 0.2 });
        expect(sessions[1].verbs).toEqual([...START, 'passed', 'terminated']);
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });

    it('keeps the result when the tab is closed right after Submit', async () => {
        const learner = await enroll();
        let course = await learner.launch();
        await course.goToExam();
        await course.startExam();
        await course.answerExam(5);
        await course.click('assessment-submit');
        await course.closeTab();
        await learner.waitForStatement('terminated');
        const first = await learner.record();
        expect([...first.sessions[0].verbs].sort()).toEqual([...START, 'completed', 'satisfied', 'passed', 'terminated'].sort());

        course = await learner.launch();
        expect(await course.slide()).toBe('exam');
        await course.waitForText('Assessment Results');
        await course.waitForText('Passed');
        await course.exit();
        const { sessions, au } = await learner.record();
        expect(sessions[1].verbs).toEqual([...START, 'terminated']);
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
    });
});

describe('Passed is final', () => {
    // The lab halves the course score, below the mastery score of 80%
    const enrollWithMastery = () => enroll({ moveOn: 'CompletedAndPassed', masteryScore: 0.8 });

    it('does not report a worse score in a later session', async () => {
        const learner = await enrollWithMastery();
        let course = await learner.launch();
        await course.goAndTakeExam(5);
        await course.exit();
        course = await learner.launch();
        await course.waitForSlide('exam');
        await course.previous('lab');
        await course.click('lab-zero');
        await course.next('exam');
        await course.exit();

        const { sessions: [first, second], au } = await learner.record();
        expect(first.verbs).toEqual([...START, 'completed', 'passed', 'satisfied', 'terminated']);
        expect(second.verbs).toEqual([...START, 'terminated']);
        expect(au).toMatchObject({ isPassed: 1, isSatisfied: 1 });
    });

    it('does not report a worse score in the same session', async () => {
        const learner = await enrollWithMastery();
        const course = await learner.launch();
        await course.goAndTakeExam(5);
        await learner.waitForStatement('passed');
        await course.previous('lab');
        await course.click('lab-zero');
        await course.next('exam');
        await course.exit();

        const { sessions: [session] } = await learner.record();
        expect(session.verbs).toEqual([...START, 'completed', 'passed', 'satisfied', 'terminated']);
    });
});

describe('course without an assessment', () => {
    it('completes on the last slide', async () => {
        const learner = await enroll({ course: 'simple' });
        const course = await learner.launch();
        await course.waitForSlide('one');
        await course.next('two');
        await course.next('three');
        await course.exit();

        const { sessions: [session], au } = await learner.record();
        expect(session.verbs).toEqual([...START, 'completed', 'satisfied', 'passed', 'terminated']);
        expect(session.find('passed').result.score).toBeUndefined();
        expect(au).toMatchObject({ isCompleted: 1, isPassed: 1, isSatisfied: 1 });
    });

    it('reports nothing when left before the last slide, and completes on return', async () => {
        const learner = await enroll({ course: 'simple' });
        let course = await learner.launch();
        await course.waitForSlide('one');
        await course.next('two');
        await course.exit();
        expect((await learner.record()).au).toMatchObject({ isCompleted: 0, isPassed: 0, isSatisfied: 0 });

        course = await learner.launch();
        expect(await course.slide()).toBe('two');
        await course.next('three');
        await course.exit();

        const { sessions: [first, second] } = await learner.record();
        expect(first.verbs).toEqual([...START, 'terminated']);
        expect(second.verbs).toEqual([...START, 'completed', 'satisfied', 'passed', 'terminated']);
    });
});

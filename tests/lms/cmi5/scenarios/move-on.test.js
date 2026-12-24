/** The LMS decides when the course counts as done, from moveOn and masteryScore. */
import { describe, expect, it } from 'vitest';
import { useLearners } from '../lib/learner.mjs';
import { verbOf } from '../lib/cmi5-rules.mjs';

const enroll = useLearners();

describe('moveOn', () => {
    it.each([
        // A failed attempt completes this course without passing it
        ['Completed', [true, true]],
        ['Passed', [false, true]],
        ['CompletedOrPassed', [true, true]],
        ['CompletedAndPassed', [false, true]]
    ])('%s: satisfied after a failed attempt / after a passed one: %j', async (moveOn, [afterFail, afterPass]) => {
        const learner = await enroll({ moveOn });
        const isSatisfied = async () => {
            const { au, statements } = await learner.record();
            const count = statements.filter(statement => verbOf(statement) === 'satisfied').length;
            expect(count, 'Satisfied is recorded once, when the player counts the course as done').toBe(au.isSatisfied);
            return Boolean(au.isSatisfied);
        };
        let course = await learner.launch();
        await course.goAndTakeExam(2);
        await course.exit();
        expect(await isSatisfied()).toBe(afterFail);

        course = await learner.launch();
        await course.waitForSlide('exam');
        await course.retakeExam(3);
        await course.exit();
        expect(await isSatisfied()).toBe(afterPass);
    });

    it('NotApplicable: satisfied from the start, outcomes are still reported', async () => {
        const learner = await enroll({ course: 'simple', moveOn: 'NotApplicable' });
        const course = await learner.launch();
        await course.waitForSlide('one');
        await course.next('two');
        await course.next('three');
        await course.exit();
        const { sessions: [session], statements } = await learner.record();
        expect(verbOf(statements[0])).toBe('satisfied');
        expect(session.verbs).toEqual(['launched', 'initialized', 'completed', 'passed', 'terminated']);
    });
});

describe('masteryScore', () => {
    it('overrides the passing score of the course', async () => {
        const learner = await enroll({ moveOn: 'CompletedAndPassed', masteryScore: 0.8 });
        let course = await learner.launch();
        await course.goAndTakeExam(3); // 60% passes in the course settings
        await course.waitForText('Failed');
        await course.exit();
        course = await learner.launch();
        await course.waitForSlide('exam');
        await course.retakeExam(4); // Exactly the mastery score
        await course.waitForText('Passed');
        await course.exit();

        const { sessions: [first, second], au } = await learner.record();
        expect(first.verbs).toEqual(['launched', 'initialized', 'completed', 'failed', 'terminated']);
        expect(first.find('failed').result.score).toEqual({ scaled: 0.6 });
        expect(second.verbs).toEqual(['launched', 'initialized', 'passed', 'satisfied', 'terminated']);
        expect(second.find('passed').result.score).toEqual({ scaled: 0.8 });
        expect(au).toMatchObject({ isPassed: 1, isSatisfied: 1 });
    });
});

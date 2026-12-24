/**
 * A player on plain HTTP, as some in-house LMSs still are. The browser leaves
 * out APIs there (crypto.randomUUID among them).
 */
import { expect, it } from 'vitest';
import { useLearners } from '../lib/learner.mjs';

const enroll = useLearners({ secure: false });

it('closing the tab still ends the session and keeps the result', async () => {
    const learner = await enroll();
    let course = await learner.launch();
    await course.waitForSlide('welcome');
    expect(await course.page.evaluate(() => window.isSecureContext)).toBe(false);
    await course.goAndTakeExam(5);
    await course.closeTab();
    await learner.waitForStatement('terminated');

    course = await learner.launch();
    await course.waitForSlide('exam');
    await course.exit();
    const { sessions, au } = await learner.record();
    expect(sessions.map(({ verbs }) => verbs)).toEqual([
        ['launched', 'initialized', 'completed', 'satisfied', 'passed', 'terminated'],
        ['launched', 'initialized', 'terminated']
    ]);
    expect(au).toMatchObject({ isCompleted: 1, isPassed: 1 });
});

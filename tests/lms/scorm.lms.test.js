/**
 * Runs the test course in a real LMS and checks what the LMS recorded and what
 * the learner sees on return. See README.md.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { closePage, launchBrowser, saveScreenshots, watchPage } from './lib/browser.js';
import { Course, EXAM_LENGTH } from './lib/course.js';
import { EXPECTED, examInteractions } from './lib/expected.js';
import { sleep } from './lib/wait.js';
import { WORK_DIR } from './lib/paths.js';
import { moodle } from './lib/moodle.js';
import { ilias } from './lib/ilias.js';

const lms = { moodle, ilias }[process.env.LMS || 'moodle'];
const { status: STATUS, practice: PRACTICE, notes: NOTES, patterns: PATTERNS, comments: savedComments } = EXPECTED[lms.format];
const packagePath = (variable, variant) =>
    process.env[variable] || path.join(WORK_DIR, 'packages', `${lms.format}-${variant}.zip`);

const ALL_RIGHT = Array(EXAM_LENGTH).fill('right');
const FAILING = ['right', 'right', 'wrong', 'right', 'wrong', 'wrong', 'right']; // 4 of 7; 80% needed
const FAILING_SCORE = '57.14';
const ID_FIELDS = ({ id, type, response, result }) => ({ id, type, response, result });
const exam = (attempt, outcomes) => examInteractions(lms.format, attempt, outcomes).map(row => ({
    ...row, response: lms.storedAnswers?.[row.response] ?? row.response
}));
// Known problem: these fail, because the course ends the attempt on Complete & Exit
const itKeepsFinishedAttempt = lms.keepsFinishedAttempt ? it : it.fails;

let browser;
let activities;
let pageLog = [];
let lastRecord; // For the failure artifacts
let learnerCount = 0;

beforeAll(async () => {
    browser = await launchBrowser();
    const withExam = packagePath('LMS_COURSE_ZIP', 'exam');
    const examLast = packagePath('LMS_COURSE_EXAM_LAST_ZIP', 'exam-last');
    const noAssessment = packagePath('LMS_COURSE_NO_ASSESSMENT_ZIP', 'no-assessment');
    activities = {
        exam: await lms.importPackage(withExam, { name: 'Exam' }),
        examPopup: await lms.importPackage(withExam, { name: 'Exam in a new window', popup: true }),
        examLast: await lms.importPackage(examLast, { name: 'Exam on the last slide' }),
        noAssessment: await lms.importPackage(noAssessment, { name: 'No assessment' })
    };
}, 240000);

afterEach(async ({ task }) => {
    if (task.result?.state === 'fail') {
        const name = task.name.replace(/\W+/g, '-').slice(0, 60);
        await saveScreenshots(browser, name);
        fs.writeFileSync(path.join(WORK_DIR, 'artifacts', `${name}.log`), pageLog.join('\n'));
        fs.writeFileSync(path.join(WORK_DIR, 'artifacts', `${name}.json`), JSON.stringify(lastRecord, null, 2) ?? '');
    }
    pageLog = [];
    lastRecord = undefined;
    // A failed scenario can take the browser with it
    if (!browser.connected) browser = await launchBrowser();
    for (const context of browser.browserContexts()) {
        if (context !== browser.defaultBrowserContext()) await context.close().catch(() => {});
    }
});

afterAll(() => browser?.close());

const newLearner = () => lms.addLearner(`learner${++learnerCount}`);

/** Signs in with a clean browser profile and opens the course. */
async function open(learner, activity, options) {
    const context = await browser.createBrowserContext();
    context.on('targetcreated', async target => {
        const page = target.type() === 'page' ? await target.page().catch(() => null) : null;
        if (page) watchPage(page, pageLog);
    });
    const lmsPage = await context.newPage();
    await lms.login(lmsPage, learner);
    const launched = Date.now();
    const page = await lms.launch(lmsPage, activity, options);
    const course = await Course.attach(page);
    return { context, lmsPage, page, course, launched, started: Date.now() };
}

/** Closes the page after long enough for a session time, which has whole seconds, that isn't 0. */
async function leave(page) {
    await sleep(1500);
    await closePage(page);
}

async function readRecord(learner, activity) {
    lastRecord = await lms.records(learner, activity);
    return lastRecord;
}

/** The LMS record once it meets the condition and is complete, or the last one, for a useful diff. */
async function recorded(learner, activity, condition, timeout = 20000) {
    const deadline = Date.now() + timeout;
    let record;
    do {
        const previous = JSON.stringify(record);
        record = await readRecord(learner, activity);
        // ILIAS saves in steps, so a single read can miss rows
        if (condition(record) && JSON.stringify(record) === previous) return record;
        await sleep(500);
    } while (Date.now() < deadline);
    return record;
}

/** Session time can't exceed the time since the launch, or miss time in the course. */
function expectSessionTime(seconds, { launched, started }, ended) {
    expect(seconds).toBeGreaterThanOrEqual(Math.floor((ended - started) / 1000) - 1);
    expect(seconds).toBeLessThanOrEqual(Math.ceil((ended - launched) / 1000));
}

describe(`${lms.name}, ${lms.format}`, () => {
    it('saves a partial first visit and resumes it, adding up the time', async () => {
        const learner = newLearner();
        const first = await open(learner, activities.exam);
        expect(await first.course.slide()).toBe('intro');
        await first.course.goTo('practice');
        await first.course.answerPractice();
        await first.course.goTo('notes');
        await first.course.type('notes-blank-0', 'Back soon');
        await sleep(3000);
        await first.course.exit();
        const firstEnded = Date.now();

        const partial = await recorded(learner, activities.exam, record => record.totalSeconds > 0);
        expect(partial).toMatchObject({ status: STATUS.partial, location: 'notes', exit: 'suspend', attempts: lms.attemptsAfter(1) });
        expect(partial.score ?? '').toBe('');
        expect(partial.interactions).toMatchObject([
            { id: 'practice-planets', result: 'correct', ...PRACTICE }
        ]);
        expect(partial.patterns).toEqual([PATTERNS.practice]);
        expectSessionTime(partial.totalSeconds, first, firstEnded);

        const second = await open(learner, activities.exam);
        expect(await second.course.slide()).toBe('notes');
        expect(await second.course.value('notes-blank-0')).toBe('Back soon');
        await second.course.goTo('practice', 'prev');
        await second.course.frame.waitForSelector('[data-testid="practice-planets-feedback"] .correct');
        expect(await second.course.checked('practice-planets-choice-0')).toBe(true);
        expect(await second.course.checked('practice-planets-choice-1')).toBe(false);
        expect(await second.course.checked('practice-planets-choice-2')).toBe(true);
        await second.course.exit();
        const secondEnded = Date.now();

        const resumed = await recorded(learner, activities.exam, record => record.totalSeconds > partial.totalSeconds);
        expect(resumed).toMatchObject({ status: STATUS.partial, location: 'practice', exit: 'suspend', attempts: lms.attemptsAfter(2) });
        expect(resumed.interactions).toHaveLength(1); // Restoring an answer must not report it again
        expectSessionTime(resumed.totalSeconds - partial.totalSeconds, second, secondEnded);
    });

    it('records a pass with score, answers, rating and comment', async () => {
        const learner = newLearner();
        const comment = 'Très bien & 100% clear = "good"; +1';
        const { course } = await open(learner, activities.exam);
        await course.goTo('exam');
        await course.takeExam(ALL_RIGHT);
        const submitted = await readRecord(learner, activities.exam);
        expect(submitted).toMatchObject({ score: '100', status: STATUS.submitted }); // The last slide completes the course
        await course.goTo('finish');
        await course.completeAndExit({ rating: 5, comment });

        const passed = await recorded(learner, activities.exam, record => record.totalSeconds > 0);
        expect(passed).toMatchObject({ status: STATUS.passed, score: '100', scoreMin: '0', scoreMax: '100', grade: lms.grades.passed, location: 'finish' });
        expect(passed.interactions.map(ID_FIELDS)).toEqual([
            ...exam(1, ALL_RIGHT),
            { id: 'course-rating', type: 'likert', response: '5', result: 'neutral' }
        ]);
        if (lms.name === 'moodle') { // ILIAS doesn't store which interaction an objective belongs to
            expect(passed.interactions.slice(0, EXAM_LENGTH).every(row => row.objective === 'obj-exam')).toBe(true);
        }
        expect(passed.objectives).toMatchObject([{ id: 'obj-exam', status: 'passed' }]);
        expect(passed.comments).toEqual(savedComments([comment]));
    });

    itKeepsFinishedAttempt('keeps a pass when the learner opens the course again', async () => {
        const learner = newLearner();
        const { course } = await open(learner, activities.exam);
        await course.goTo('exam');
        await course.takeExam(ALL_RIGHT);
        await course.goTo('finish');
        await course.completeAndExit();
        const passed = await recorded(learner, activities.exam, record => record.totalSeconds > 0);

        const again = await open(learner, activities.exam);
        await leave(again.page);
        await sleep(3000); // Moodle opens a passed course for review and adds no time to wait for
        const kept = await recorded(learner, activities.exam, () => true);
        expect(kept).toMatchObject({ status: STATUS.passed, score: '100', grade: lms.grades.passed });
        expect(kept.interactions).toHaveLength(passed.interactions.length);
        const third = await open(learner, activities.exam);
        await third.course.goTo('exam');
        expect(await third.course.text('#exam-container')).toMatch(/Passed[\s\S]*100%/);
    });

    it('keeps comments from two visits apart', async () => {
        const learner = newLearner();
        for (const comment of ['First comment', 'Second comment']) {
            const { course } = await open(learner, activities.noAssessment);
            await course.goTo('finish');
            await course.completeAndExit({ comment });
            await recorded(learner, activities.noAssessment, value => value.comments.join().includes(comment));
        }
        const record = await recorded(learner, activities.noAssessment, value => value.comments.join().includes('First comment'));
        expect(record.comments).toEqual(savedComments(['First comment', 'Second comment']));
    });

    it('records a fail, then a pass on a retake in a later visit', async () => {
        const learner = newLearner();
        const first = await open(learner, activities.exam);
        await first.course.goTo('exam');
        await first.course.takeExam(FAILING);
        expect(await first.course.text('#exam-container')).toContain('Failed');
        await first.course.goTo('finish');
        const failed = await recorded(learner, activities.exam, record => record.status === STATUS.failed);
        expect(failed).toMatchObject({ status: STATUS.failed, score: FAILING_SCORE, grade: lms.grades.failed });
        expect(failed.interactions.map(ID_FIELDS)).toEqual(exam(1, FAILING));
        expect(failed.objectives).toMatchObject([{ id: 'obj-exam', status: 'failed' }]);
        await leave(first.page);
        await recorded(learner, activities.exam, record => record.totalSeconds > 0);

        const second = await open(learner, activities.exam);
        expect(await second.course.slide()).toBe('finish');
        await second.course.goTo('exam', 'prev');
        expect(await second.course.text('#exam-container')).toMatch(/Failed[\s\S]*57%/);
        await second.course.click('[data-testid="assessment-retake"]');
        await second.course.takeExam(ALL_RIGHT);
        await second.course.goTo('finish');
        await second.course.completeAndExit();
        const passed = await recorded(learner, activities.exam, record => record.totalSeconds > 0 && record.status === STATUS.passed);
        expect(passed).toMatchObject({ status: STATUS.passed, score: '100', grade: lms.grades.passed, attempts: lms.attemptsAfter(2) });
        expect(passed.interactions.map(ID_FIELDS)).toEqual([
            ...exam(1, FAILING),
            ...exam(2, ALL_RIGHT)
        ]);
        expect(passed.objectives).toMatchObject([{ id: 'obj-exam', status: 'passed' }]);
    });

    it('reports no result when the learner opens the exam on the last slide and leaves', async () => {
        const learner = newLearner();
        const { page, course } = await open(learner, activities.examLast);
        await course.goTo('exam');
        await course.startExam();
        await leave(page); // The course has no exit button during an exam
        const record = await recorded(learner, activities.examLast, value => value.totalSeconds > 0);
        expect(record).toMatchObject({ status: STATUS.partial, location: 'exam', exit: 'suspend' });
        expect(record.score ?? '').toBe('');
    });

    it('completes a course without an assessment, with no score', async () => {
        const learner = newLearner();
        const { course } = await open(learner, activities.noAssessment);
        await course.goTo('practice');
        await course.answerPractice();
        await course.goTo('notes');
        await course.type('notes-blank-0', 'hello');
        await course.type('notes-blank-1', 'world');
        await course.click('[data-testid="notes-check-answer"]');
        await course.goTo('finish');
        await course.completeAndExit();
        const record = await recorded(learner, activities.noAssessment, value => value.totalSeconds > 0);
        expect(record.status).toBe(STATUS.passed); // Documented: complete with nothing to pass counts as passed
        expect(record.score ?? '').toBe('');
        expect(record.interactions).toMatchObject([
            { id: 'practice-planets', result: 'correct', ...PRACTICE },
            { id: 'notes', result: EXPECTED[lms.format].wrongResult, ...NOTES }
        ]);
        expect(record.patterns).toEqual([PATTERNS.practice, PATTERNS.notes]);
    });

    it('keeps an answer typed just before the tab closes, without scoring it', async () => {
        const learner = newLearner();
        const { page, course, ...times } = await open(learner, activities.exam);
        await course.goTo('exam');
        await course.startExam();
        for (const index of [0, 1, 2]) {
            await course.answerQuestion(index, 'right');
            await course.nextQuestion();
        }
        await course.answerQuestion(3, 'right');
        await closePage(page);
        const ended = Date.now();

        const record = await recorded(learner, activities.exam, value => value.totalSeconds > 0);
        expect(record).toMatchObject({ status: STATUS.partial, location: 'exam', exit: 'suspend' });
        expect(record.score ?? '').toBe('');
        expect(record.interactions).toEqual([]);
        expectSessionTime(record.totalSeconds, times, ended);

        const again = await open(learner, activities.exam);
        expect(await again.course.text('#exam-container')).toContain('Question 4 of 7');
        expect(await again.course.value('greeting-blank-0')).toBe('Café');
        await again.course.click('[data-testid="assessment-nav-prev"]');
        await again.course.frame.waitForSelector('[data-testid="sky-choice-true"]:checked');
    });

    it('saves when the learner closes a course window', async () => {
        const learner = newLearner();
        const { page, course, ...times } = await open(learner, activities.examPopup, { popup: true });
        await course.goTo('notes');
        await course.type('notes-blank-0', 'Closed the window');
        await leave(page);
        const ended = Date.now();
        const record = await recorded(learner, activities.examPopup, value => value.totalSeconds > 0);
        expect(record).toMatchObject({ status: STATUS.partial, location: 'notes', exit: 'suspend' });
        expectSessionTime(record.totalSeconds, times, ended);

        const again = await open(learner, activities.examPopup, { popup: true });
        expect(await again.course.slide()).toBe('notes');
        expect(await again.course.value('notes-blank-0')).toBe('Closed the window');
    });

    it('records a pass from a course window, using its exit button', async () => {
        const learner = newLearner();
        const { course } = await open(learner, activities.examPopup, { popup: true });
        await course.goTo('exam');
        await course.takeExam(ALL_RIGHT);
        await course.goTo('finish');
        await course.completeAndExit();
        const record = await recorded(learner, activities.examPopup, value => value.totalSeconds > 0);
        expect(record).toMatchObject({ status: STATUS.passed, score: '100', grade: lms.grades.passed });
    });

    it("saves when the learner leaves by the LMS's own link", async () => {
        const learner = newLearner();
        const { page, course } = await open(learner, activities.exam);
        await course.goTo('notes');
        await course.type('notes-blank-0', 'Left by link');
        await sleep(1500); // As in leave()
        await lms.leaveByLink(page);
        const record = await recorded(learner, activities.exam, value => value.totalSeconds > 0);
        expect(record).toMatchObject({ status: STATUS.partial, location: 'notes', exit: 'suspend' });

        const again = await open(learner, activities.exam);
        expect(await again.course.slide()).toBe('notes');
        expect(await again.course.value('notes-blank-0')).toBe('Left by link');
    });

    it('continues after the page is reloaded', async () => {
        const learner = newLearner();
        const { page, course } = await open(learner, activities.exam);
        await course.goTo('notes');
        await course.type('notes-blank-0', 'Reloaded');
        // The browser asks the LMS for the new page before the old page's last save arrives,
        // so what a learner did in the second before a reload can be lost in any LMS
        await sleep(2000);
        await page.reload();
        const after = await Course.attach(page);
        expect(await after.slide()).toBe('notes');
        expect(await after.value('notes-blank-0')).toBe('Reloaded');
        await after.exit();
        const record = await recorded(learner, activities.exam, value => value.exit === 'suspend');
        expect(record).toMatchObject({ status: STATUS.partial, location: 'notes' });
    });

    it('resumes at the right slide after the browser crashes', async () => {
        const learner = newLearner();
        const { course } = await open(learner, activities.exam);
        await course.goTo('notes');
        await course.type('notes-blank-0', 'Before the crash');
        await recorded(learner, activities.exam, value => value.location === 'notes');
        await sleep(2000); // Longer than the course waits before it commits
        browser.process().kill('SIGKILL');
        await sleep(500);
        browser = await launchBrowser();

        const again = await open(learner, activities.exam);
        expect(await again.course.slide()).toBe('notes');
        expect(await again.course.value('notes-blank-0')).toBe('Before the crash');
    });

    it('resumes suspend data just under the limit', async () => {
        const learner = newLearner();
        const note = randomText(Math.round(lms.suspendLimit * 0.55));
        const { page, course } = await open(learner, activities.exam);
        await course.goTo('notes');
        await course.paste('notes-blank-0', note);
        await leave(page);
        const record = await recorded(learner, activities.exam, value => value.totalSeconds > 0);
        expect(record.suspendData.length).toBeGreaterThan(lms.suspendLimit * 0.6);
        expect(record.suspendData.length).toBeLessThanOrEqual(lms.suspendLimit);

        const again = await open(learner, activities.exam);
        expect(await again.course.value('notes-blank-0')).toBe(note);
    });

    it('still records the result when suspend data is over the limit', async () => {
        const learner = newLearner();
        const { page, course } = await open(learner, activities.exam);
        await course.goTo('practice');
        await course.answerPractice();
        await course.goTo('notes');
        await sleep(1500); // Let the practice answer reach the LMS first
        await course.paste('notes-blank-0', randomText(lms.suspendLimit * 1.5));
        await course.goTo('exam');
        await course.takeExam(ALL_RIGHT);
        await course.goTo('finish');
        await leave(page);
        const record = await recorded(learner, activities.exam, value => value.totalSeconds > 0);
        expect(record).toMatchObject({ status: STATUS.passed, score: '100', grade: lms.grades.passed, location: 'finish' });
        expect(record.interactions).toHaveLength(1 + EXAM_LENGTH);
        expect(record.suspendData.length).toBeLessThanOrEqual(lms.suspendLimit);

        const again = await open(learner, activities.exam);
        await again.course.goTo('practice', 'prev');
        await again.course.frame.waitForSelector('[data-testid="practice-planets-choice-0"]:checked');
        await leave(again.page);
        const kept = await recorded(learner, activities.exam, value => value.totalSeconds > record.totalSeconds);
        expect(kept).toMatchObject({ status: STATUS.passed, score: '100', grade: lms.grades.passed });
    });
});

/** Text that doesn't compress, so its length decides the size of suspend_data. */
function randomText(length) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return Array.from({ length }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
}

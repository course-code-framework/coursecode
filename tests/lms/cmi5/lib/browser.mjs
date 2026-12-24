/** Drives a course window as a learner does: clicks, typing and closing windows. */
import fs from 'node:fs';
import puppeteer from 'puppeteer-core';
import { PLAYER_HOST, PLAYER_ORIGIN, sleep, until } from './env.mjs';

const CHROME = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    .find(candidate => candidate && fs.existsSync(candidate));

/**
 * @param {object} [options]
 * @param {boolean} [options.secure=true] - Treat the player as if it had HTTPS, as nearly every LMS does
 */
export function launchBrowser({ secure = true } = {}) {
    if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH.');
    return puppeteer.launch({
        executablePath: CHROME,
        headless: true,
        args: [
            '--no-sandbox',
            `--host-resolver-rules=MAP ${PLAYER_HOST} 127.0.0.1`,
            ...(secure ? [`--unsafely-treat-insecure-origin-as-secure=${PLAYER_ORIGIN}`] : [])
        ]
    });
}

const testId = id => `[data-testid="${id}"]`;

/** In the order of the exam. */
export const EXAM_QUESTIONS = ['choice', 'truefalse', 'fillin', 'numeric', 'matching'];

export class CourseWindow {
    /** Opens the launch URL in a new window from an LMS page, as OwnWindow asks. */
    static async open(context, url) {
        const lmsPage = await context.newPage();
        await lmsPage.goto(`${PLAYER_ORIGIN}/__lms/home`);
        const popup = new Promise(resolve => lmsPage.once('popup', resolve));
        await lmsPage.evaluate(target => { window.courseWindow = window.open(target, '_blank', 'width=1200,height=900'); }, url);
        return new CourseWindow(lmsPage, await popup);
    }

    constructor(lmsPage, page) {
        this.lmsPage = lmsPage;
        this.page = page;
        this.console = [];
        this.comment = '';
        page.on('console', message => {
            const index = this.console.push(`${message.type()}: ${message.text()}`) - 1;
            // Objects are printed as [object Object]
            void Promise.all(message.args().map(arg => arg.evaluate(value => (typeof value === 'string' ? value : JSON.stringify(value)))))
                .then(args => { if (args.length) this.console[index] = `${message.type()}: ${args.join(' ')}`; })
                .catch(() => { /* The page is gone */ });
        });
        page.on('pageerror', error => this.console.push(`pageerror: ${error.message}`));
        page.on('dialog', dialog => {
            this.console.push(`dialog: ${dialog.type()} ${dialog.message()}`);
            void dialog.accept(dialog.type() === 'prompt' ? this.comment : undefined).catch(() => { /* The page is gone */ });
        });
    }

    /** The slide on screen, once there is one. */
    async slide() {
        await this.page.waitForSelector('html:not([data-course-loading]) [data-slide]', { timeout: 20000 });
        return this.page.$eval('[data-slide]', element => element.dataset.slide);
    }

    async waitForSlide(id) {
        await this.page.waitForSelector(`html:not([data-course-loading]) [data-slide="${id}"]`, { timeout: 20000 });
    }

    async click(id) {
        await this._click(testId(id));
    }

    /** Radio buttons are drawn by their label; the input itself is invisible. */
    async choose(id) {
        await this._click(`label:has(${testId(id)})`);
    }

    async type(id, text) {
        await this._click(testId(id));
        await this.page.$eval(testId(id), input => input.select());
        await this.page.keyboard.type(text);
    }

    /** The value of a text field, or whether a choice is selected. */
    value(id) {
        return this.page.$eval(testId(id), input => (['radio', 'checkbox'].includes(input.type) ? input.checked : input.value));
    }

    async next(slide) {
        await this._click('#nextBtn:not([disabled])');
        await this.waitForSlide(slide);
    }

    async previous(slide) {
        await this._click('#prevBtn:not([disabled])');
        await this.waitForSlide(slide);
    }

    text() {
        return this.page.evaluate(() => document.body.innerText);
    }

    async waitForText(text, timeout = 15000) {
        await until(async () => (await this.text()).toLowerCase().includes(text.toLowerCase()), `"${text}" on screen`, { timeout });
    }

    // --- The scored course ---

    async startExam() {
        await this.waitForSlide('exam');
        await this.click('assessment-start');
        await this.page.waitForSelector(testId('q-choice-choice-0'));
    }

    /** Answers the question on screen. */
    async answer(question, isRight) {
        switch (question) {
            case 'choice': return this.choose(`q-choice-choice-${isRight ? 0 : 1}`);
            case 'truefalse': return this.choose(`q-truefalse-choice-${isRight}`);
            case 'fillin': return this.type('q-fillin-blank-0', isRight ? 'blue' : 'green');
            case 'numeric': return this.type('q-numeric-input', isRight ? '7' : '8');
            case 'matching':
                for (const [item, target] of isRight ? [['dog', 'dog'], ['cat', 'cat']] : [['dog', 'cat'], ['cat', 'dog']]) {
                    await this.click(`q-matching-match-item-${item}`);
                    await this.click(`q-matching-match-target-${target}`);
                }
                return undefined;
            default: throw new Error(`Unknown question: ${question}`);
        }
    }

    /** Takes the exam from its first question, with this many right answers (20% each). */
    async takeExam(rightAnswers) {
        await this.answerExam(rightAnswers);
        await this.click('assessment-submit');
        await this.waitForText('Assessment Results');
    }

    /** Answers every question and stops before Submit. */
    async answerExam(rightAnswers) {
        for (const [index, question] of EXAM_QUESTIONS.entries()) {
            await this.page.waitForSelector(`[data-testid^="q-${question}-"]`);
            await this.answer(question, index < rightAnswers);
            await this.click('assessment-nav-next');
        }
        await this.page.waitForSelector(testId('assessment-submit'));
    }

    async retakeExam(rightAnswers) {
        await this.click('assessment-retake');
        await this.page.waitForSelector(`${testId('assessment-start')}, ${testId('q-choice-choice-0')}`);
        if (await this.page.$(testId('assessment-start'))) await this.click('assessment-start');
        await this.takeExam(rightAnswers);
    }

    async goToExam() {
        await this.waitForSlide('welcome');
        await this.next('practice');
        await this.next('lab');
        await this.next('exam');
    }

    /** Opens the exam from the first slide and takes it. */
    async goAndTakeExam(rightAnswers) {
        await this.goToExam();
        await this.startExam();
        await this.takeExam(rightAnswers);
    }

    // --- Leaving ---

    /**
     * Exit button, then whichever dialog the course shows: a completed course
     * asks for feedback. Resolves when the learner is back in the LMS.
     */
    async exit({ comment, stars } = {}) {
        await this.confirmExit({ comment, stars });
        await this.waitForReturn();
    }

    async confirmExit({ comment, stars } = {}) {
        await this._click('#exitBtn:not([disabled])');
        const confirm = await this.page.waitForSelector(`${testId('modal-exit-confirm')}, ${testId('modal-complete-confirm')}`, { visible: true });
        if (stars) await this._click(`#completion-rating-container label:has(input[value="${stars}"])`);
        if (comment) await this.type('completion-comments', comment);
        await this.click(await confirm.evaluate(element => element.dataset.testid));
    }

    async waitForReturn(timeout = 30000) {
        await until(() => this.page.url() === `${PLAYER_ORIGIN}/__lms/returned`, 'the return to the LMS', { timeout });
    }

    /** The learner closes the browser tab and confirms the browser's warning. */
    async closeTab() {
        await this._closing(() => this.page.close({ runBeforeUnload: true }));
    }

    /** The LMS closes the window it opened. */
    async closeWindow() {
        await this._closing(() => this.lmsPage.evaluate(() => window.courseWindow.close()));
    }

    /** The browser process of the page dies: no code of the course runs any more. */
    async crash() {
        const session = await this.page.createCDPSession();
        void session.send('Page.crash').catch(() => { /* Never answers */ });
        await sleep(500);
    }

    async _closing(close) {
        const closed = new Promise(resolve => this.page.once('close', resolve));
        await close();
        await Promise.race([closed, sleep(10000).then(() => { throw new Error('The course window did not close'); })]);
    }

    async _click(selector) {
        await this.page.locator(selector).setTimeout(15000).click();
    }
}

/**
 * Drives the test course (tests/lms/course) as a learner does, with real clicks
 * and keys. Knows nothing about the LMS around it: attach() finds the course in
 * whichever frame it runs, so it also works for proxy packages.
 */
import { waitFor } from './wait.js';

const byTestId = id => `[data-testid="${id}"]`;
const SLIDE = '[data-testid^="slide-"], #exam-container';

/** Answers for the exam, by question. `right` and `wrong` are what a learner enters. */
const EXAM = [
    { right: ['capital-choice-1'], wrong: ['capital-choice-0'] },
    { right: ['primes-choice-0', 'primes-choice-2'], wrong: ['primes-choice-0', 'primes-choice-1'] },
    { right: ['sky-choice-true'], wrong: ['sky-choice-false'] },
    { type: 'greeting-blank-0', right: 'Café', wrong: 'Bank & Söhne' },
    { type: 'sum-input', right: '2.5', wrong: '-3' },
    {
        right: ['languages-match-item-html', 'languages-match-target-html', 'languages-match-item-css', 'languages-match-target-css'],
        wrong: ['languages-match-item-html', 'languages-match-target-css', 'languages-match-item-css', 'languages-match-target-html']
    },
    { order: true, right: ['plan', 'build', 'ship'], wrong: ['ship', 'build', 'plan'] }
];
export const EXAM_LENGTH = EXAM.length;

export class Course {
    /** Waits until the course is running somewhere in the page. */
    static async attach(page) {
        const course = new Course(page);
        await course.ready();
        return course;
    }

    constructor(page) {
        this.page = page;
    }

    async ready() {
        this.frame = await waitFor(async () => {
            for (const frame of this.page.frames()) {
                const ready = await frame.evaluate(slide => Boolean(
                    document.querySelector(slide) && document.querySelector('#loading')?.style.display === 'none'
                ), SLIDE).catch(() => false);
                if (ready) return frame;
            }
            return null;
        }, 'the course to start', 45000);
    }

    async click(selector) {
        const handle = await this.frame.waitForFunction(value => {
            const found = document.querySelector(value);
            // Some radio buttons and checkboxes are drawn by their label, and the input itself is hidden
            const hiddenInput = found?.labels?.length && ['radio', 'checkbox'].includes(found.type) &&
                !(found.checkVisibility({ opacityProperty: true }) && found.offsetWidth > 1);
            const target = hiddenInput ? found.labels[0] : found;
            if (!target?.checkVisibility()) return null;
            const { left, right, width } = target.getBoundingClientRect();
            return width && right > 0 && left < innerWidth ? target : null; // The closed menu waits off screen
        }, { timeout: 15000 }, selector).catch(error => {
            throw new Error(`Nothing to click for ${selector}`, { cause: error });
        });
        const element = handle.asElement();
        // Also scrolls the LMS page, when the course frame is longer than the window
        await element.evaluate(async node => {
            node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            // Menus and dialogs slide in; wait until the target stops moving
            for (let last = null, frame = 0; frame < 120; frame++) {
                const { x, y } = node.getBoundingClientRect();
                if (last === `${x},${y}`) return;
                last = `${x},${y}`;
                await new Promise(resolve => { setTimeout(resolve, 50); });
            }
        });
        await this.#settled(element);
        await element.click();
        await element.dispose();
    }

    /**
     * Waits until the element stays where it is on the page. When the course runs
     * on another site than the LMS, the LMS page scrolls only after it is free
     * again, for example from saving. A click before then lands beside the target.
     */
    async #settled(element) {
        for (let last = null, read = 0; read < 60; read++) {
            const { x, y } = await element.boundingBox() ?? {};
            if (last === `${x},${y}`) return;
            last = `${x},${y}`;
            await this.page.evaluate(() => new Promise(resolve => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
            }));
        }
    }

    has(selector) {
        return this.frame.evaluate(value => Boolean(document.querySelector(value)), selector);
    }

    text(selector = 'body') {
        return this.frame.$eval(selector, element => element.innerText);
    }

    value(testId) {
        return this.frame.$eval(byTestId(testId), element => element.value);
    }

    checked(testId) {
        return this.frame.$eval(byTestId(testId), element => element.checked);
    }

    /** The slide on screen: intro, practice, notes, exam or finish. */
    slide() {
        return this.frame.evaluate(selector => {
            const element = document.querySelector(selector);
            return element?.dataset.testid?.replace('slide-', '') ?? (element ? 'exam' : null);
        }, SLIDE);
    }

    /** Uses Next or Previous until the slide is on screen. */
    async goTo(target, direction = 'next') {
        for (let step = 0; step < 6; step++) {
            const current = await this.slide();
            if (current === target) return;
            await this.click(byTestId(`nav-${direction}`));
            await waitFor(async () => (await this.slide()) !== current, `a slide after ${current}`);
        }
        throw new Error(`Slide ${target} not found going ${direction}`);
    }

    async type(testId, text) {
        await this.click(byTestId(testId));
        await this.page.keyboard.down('Control');
        await this.page.keyboard.press('a');
        await this.page.keyboard.up('Control');
        await this.page.keyboard.type(text);
    }

    /** Enters long text in one step, like a paste. */
    async paste(testId, text) {
        await this.click(byTestId(testId));
        await this.page.keyboard.sendCharacter(text);
    }

    async answerPractice() {
        await this.click(byTestId('practice-planets-choice-0'));
        await this.click(byTestId('practice-planets-choice-2'));
        await this.click(byTestId('practice-planets-check-answer'));
        await this.frame.waitForSelector(`${byTestId('practice-planets-feedback')} .correct`);
    }

    startExam() {
        return this.click(byTestId('assessment-start'));
    }

    /** Enters an answer to the question on screen, without moving on. */
    async answerQuestion(index, outcome) {
        const question = EXAM[index];
        const answer = question[outcome];
        if (question.type) {
            await this.type(question.type, answer);
        } else if (question.order) {
            await this.#arrange(answer);
        } else {
            for (const testId of answer) await this.click(byTestId(testId));
        }
    }

    async nextQuestion() {
        const heading = await this.text('#exam-container');
        await this.click(byTestId('assessment-nav-next'));
        await waitFor(async () => (await this.text('#exam-container')) !== heading, 'the next question');
    }

    /** Takes the exam from its start screen. `outcomes` has one 'right' or 'wrong' per question. */
    async takeExam(outcomes) {
        await this.startExam();
        for (const [index, outcome] of outcomes.entries()) {
            await this.answerQuestion(index, outcome);
            await this.nextQuestion();
        }
        await this.click(byTestId('assessment-submit'));
        await waitFor(async () => (await this.text()).includes('Assessment Results'), 'the exam results');
    }

    /** Exit button, for a course that isn't complete. */
    async exit() {
        await this.#clickExit();
        await this.click(byTestId('modal-exit-confirm'));
        await this.#sessionClosed();
    }

    /** Exit button and Complete & Exit, for a complete course. */
    async completeAndExit({ rating, comment } = {}) {
        await this.#clickExit();
        await this.frame.waitForSelector(byTestId('modal-complete-confirm'), { visible: true });
        if (rating) await this.click(`#completion-rating-container input[value="${rating}"]`);
        if (comment) await this.type('completion-comments', comment);
        await this.click(byTestId('modal-complete-confirm'));
        await this.#sessionClosed();
    }

    async #clickExit() {
        const visible = await this.frame.$$eval('[data-action="exit-course"]', buttons =>
            buttons.map(button => button.checkVisibility() && button.getBoundingClientRect().left >= 0 && button.dataset.testid).find(Boolean));
        if (!visible) await this.click(byTestId('nav-menu-toggle'));
        await this.click(byTestId(visible || 'nav-sidebar-exit'));
    }

    #sessionClosed() {
        return waitFor(async () => (await this.text()).includes('Session Closed'), 'the course to say the session is closed');
    }

    async #arrange(order) {
        for (const [position, id] of order.entries()) {
            const item = await this.frame.waitForSelector(`.sequence-item[data-item-id="${id}"]`);
            const current = await item.evaluate(element => [...element.parentElement.children].indexOf(element));
            for (let move = current; move > position; move--) await item.press('ArrowUp');
        }
    }
}

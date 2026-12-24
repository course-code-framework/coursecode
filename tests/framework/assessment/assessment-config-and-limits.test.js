// @vitest-environment jsdom
/**
 * Regression tests for assessments with minimal configuration, attempt limits
 * after remedial review, the legacy remedialSlideId setting and slow submissions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const domains = {};
    return {
        domains,
        stateManager: {
            getDomainState: vi.fn(key => (domains[key] ? JSON.parse(JSON.stringify(domains[key])) : undefined)),
            setDomainState: vi.fn((key, value) => { domains[key] = JSON.parse(JSON.stringify(value)); }),
            getLaunchData: vi.fn(() => null),
            flush: vi.fn(() => Promise.resolve())
        },
        visitedSlides: [],
        goToSlide: vi.fn(),
        shuffleCalls: { count: 0 }
    };
});

vi.mock('../../../framework/js/state/index.js', () => ({ default: mocks.stateManager }));
vi.mock('../../../framework/js/app/AppUI.js', () => ({
    hideFooter: vi.fn(),
    showFooter: vi.fn(),
    showNotification: vi.fn()
}));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({
    getVisitedSlides: () => mocks.visitedSlides,
    getCurrentSlideId: () => 'exam-slide'
}));
vi.mock('../../../framework/js/navigation/NavigationActions.js', () => ({
    goToSlide: (...args) => mocks.goToSlide(...args)
}));
vi.mock('../../../framework/js/utilities/course-helpers.js', () => ({ getSlideById: vi.fn() }));
vi.mock('../../../framework/js/managers/objective-manager.js', () => ({
    default: { setCompletionStatus: vi.fn(), setSuccessStatus: vi.fn() }
}));
vi.mock('../../../framework/js/managers/interaction-manager.js', () => ({ default: { record: vi.fn() } }));
vi.mock('../../../framework/js/managers/accessibility-manager.js', () => ({ default: { announce: vi.fn() } }));
vi.mock('../../../framework/js/components/ui-components/modal.js', () => ({ show: vi.fn(), hide: vi.fn() }));
vi.mock('../../../framework/js/utilities/icons.js', () => ({ iconManager: { getIcon: () => '' } }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));
vi.mock('../../../framework/js/utilities/view-manager.js', () => ({
    // Minimal view manager: renders the requested view into the container
    createViewManager(container) {
        const views = {};
        let current = null;
        return {
            registerView: (name, view) => { views[name] = view; },
            async showView(name, options) {
                const el = await views[name].render(options);
                container.innerHTML = '';
                container.appendChild(el);
                current = name;
            },
            getCurrentView: () => current,
            getContainer: () => container
        };
    }
}));
vi.mock('../../../framework/js/utilities/utilities.js', async (importOriginal) => {
    const original = await importOriginal();
    return {
        ...original,
        // Deterministic "shuffle": rotate by the number of shuffles so far
        shuffleArray: (array) => {
            mocks.shuffleCalls.count++;
            const shift = mocks.shuffleCalls.count % array.length;
            return [...array.slice(shift), ...array.slice(0, shift)];
        }
    };
});

import { catalogInteraction } from '../../../framework/js/core/interaction-catalog.js';
import { createAssessmentInstance } from '../../../framework/js/assessment/AssessmentFactory.js';
import interactionManager from '../../../framework/js/managers/interaction-manager.js';
import { getSlideById } from '../../../framework/js/utilities/course-helpers.js';

// A minimal controlled question type: response is a string, correct when it equals q.answer
catalogInteraction('fake-question', {
    creator: (q) => {
        let response = null;
        return {
            render(container) { container.innerHTML = `<div class="question-prompt"><h3>${q.prompt}</h3></div>`; },
            getResponse: () => response,
            setResponse: (value) => { response = value; },
            evaluate: (value) => ({ correct: value === q.answer, score: value === q.answer ? 1 : 0 }),
            reset: () => { response = null; }
        };
    },
    metadata: {
        scormType: 'other',
        isAnswered: (value) => value !== null && value !== undefined
    }
});

const DOMAIN = 'assessment_exam';

function makeQuestions(count, prefix = 'q') {
    return Array.from({ length: count }, (_, i) => ({
        id: `${prefix}${i + 1}`,
        type: 'fake-question',
        prompt: `Question ${i + 1}`,
        answer: 'right',
        weight: 1
    }));
}

async function flush() {
    for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0));
}

async function click(container, action) {
    const button = container.querySelector(`[data-action="${action}"]`);
    expect(button, `button [data-action="${action}"]`).toBeTruthy();
    button.click();
    await flush();
}

function renderAssessment(config, context = {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    createAssessmentInstance(config).render(container, context);
    return container;
}

function seedFailedAttempts(attempts) {
    mocks.domains[DOMAIN] = {
        summary: {
            attempts,
            submitted: true,
            lastResults: { attemptNumber: attempts, totalQuestions: 1, correctCount: 0, scorePercentage: 0, passed: false }
        },
        session: { currentView: 'results', submitted: true, attemptNumber: attempts, responses: {} }
    };
}

/** Pretend the learner answered every question. */
function answerAll() {
    const domain = mocks.domains[DOMAIN];
    domain.session.currentView = 'review';
    domain.session.responses = { 0: 'right' };
}

beforeEach(() => {
    for (const key of Object.keys(mocks.domains)) delete mocks.domains[key];
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

describe('minimal assessment config', () => {
    it('goes from start through review to results with only id and questions', async () => {
        const container = renderAssessment({ id: 'exam', questions: makeQuestions(1) });
        await flush();
        await click(container, 'start');
        // showProgress and allowReview default to on
        expect(container.textContent).toContain('Question 1 of 1');
        await click(container, 'next');
        expect(container.textContent).toContain('Review Your Answers');

        answerAll();
        await click(container, 'submit');
        expect(container.textContent).toContain('Assessment Results');
    });

    it('settings the author turns off stay off', async () => {
        const container = renderAssessment({
            id: 'exam', questions: makeQuestions(2), settings: { allowReview: false, showProgress: false }
        });
        await flush();
        await click(container, 'start');
        expect(container.textContent).not.toContain('Question 1 of 2');
    });
});

describe('returning from remedial content', () => {
    const settings = { attemptsBeforeRemedial: 1, remedialSlideIds: ['remedial'] };

    it.each([
        ['attemptsBeforeRestart is used up', { ...settings, attemptsBeforeRestart: 2 }],
        ['retakes are off', { ...settings, allowRetake: false }]
    ])('does not start another attempt when %s', async (_name, limits) => {
        seedFailedAttempts(2);
        const container = renderAssessment({ id: 'exam', questions: makeQuestions(1), settings: limits }, { fromSlide: 'remedial' });
        await flush();
        expect(container.querySelector('[data-action="start"]')).toBeNull();
        expect(container.textContent).toContain('Assessment Results');
    });

    it('supports the single remedialSlideId setting in both directions', async () => {
        const config = { id: 'exam', questions: makeQuestions(1), settings: { attemptsBeforeRemedial: 1, remedialSlideId: 'remedial' } };
        getSlideById.mockResolvedValue({ id: 'remedial' });
        seedFailedAttempts(1);
        const container = renderAssessment(config);
        await flush();
        await click(container, 'go-to-remedial');
        expect(mocks.goToSlide).toHaveBeenCalledWith('remedial', expect.anything());

        const back = renderAssessment(config, { fromSlide: 'remedial' });
        await flush();
        expect(back.querySelector('[data-action="start"]')).toBeTruthy();
    });
});

describe('submission while the LMS is slow', () => {
    it('records each answer once when Submit is triggered again', async () => {
        const container = renderAssessment({ id: 'exam', questions: makeQuestions(1) });
        await flush();
        await click(container, 'start');
        await click(container, 'next');
        answerAll();

        let finishSave;
        mocks.stateManager.flush.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
        const submit = container.querySelector('[data-action="submit"]');
        await click(container, 'submit');
        submit.disabled = false; // re-enabled by the confirmation dialog path
        await click(container, 'submit');
        expect(interactionManager.record).toHaveBeenCalledTimes(1);

        finishSave();
        await flush();
        expect(container.textContent).toContain('Assessment Results');
    });
});

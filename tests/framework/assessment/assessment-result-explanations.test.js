// @vitest-environment jsdom
/**
 * Optional per-question explanations on the assessment results screen,
 * exercised through a real submit with real multiple-choice and drag-drop
 * questions (interaction catalog → AssessmentFactory → Actions → UI):
 * - off by default, even when questions carry `explanation` or `feedback`
 * - `resultsDisplay.showExplanations: true` shows `explanation`, else the
 *   outcome's `feedback` message
 * - only inside the per-question list (`showQuestions`)
 * - wrong answers only when `showIncorrectAnswers` already reveals the answer
 * - plain text (author markup is escaped)
 * - pass/fail, retake and restart actions are unchanged
 * - resumed results (summary only) show no explanations, as before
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
        visitedSlides: []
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
vi.mock('../../../framework/js/navigation/NavigationActions.js', () => ({ goToSlide: vi.fn() }));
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

import { createAssessmentInstance } from '../../../framework/js/assessment/AssessmentFactory.js';
import { resolveResultExplanation } from '../../../framework/js/assessment/assessment-results.js';

const DOMAIN = 'assessment_exam';
const EXPLANATION = '[data-testid^="assessment-result-explanation-"]';

// Real built-in interaction types, as an author would write them
const questions = [
    {
        id: 'q-closest',
        type: 'multiple-choice',
        prompt: 'Which planet is closest to the Sun?',
        weight: 1,
        choices: [
            { value: 'venus', text: 'Venus' },
            { value: 'mercury', text: 'Mercury' }
        ],
        correctAnswer: 'mercury',
        explanation: 'Mercury orbits at about 0.39 AU.',
        feedback: { correct: 'Feedback, not explanation.', incorrect: 'Feedback, not explanation.' }
    },
    {
        id: 'q-largest',
        type: 'multiple-choice',
        prompt: 'Which planet is largest?',
        weight: 1,
        choices: [
            { value: 'jupiter', text: 'Jupiter' },
            { value: 'saturn', text: 'Saturn' }
        ],
        correctAnswer: 'jupiter',
        feedback: { correct: 'Yes, Jupiter.', incorrect: 'Jupiter is more than twice as massive as Saturn.' }
    },
    {
        id: 'q-sort',
        type: 'drag-drop',
        prompt: 'Sort the foods',
        weight: 1,
        items: [
            { id: 'apple', content: 'Apple' },
            { id: 'carrot', content: 'Carrot' }
        ],
        dropZones: [
            { id: 'fruit', label: 'Fruit', accepts: ['apple'] },
            { id: 'veg', label: 'Vegetables', accepts: ['carrot'] }
        ],
        explanation: '<img src=x onerror="window.__pwned=1">Fruit develops from a flower.'
    }
];

// Learner answers: q-closest right, q-largest wrong, q-sort right → 66.67%
const responses = {
    0: ['mercury'],
    1: ['saturn'],
    2: { apple: 'fruit', carrot: 'veg' }
};

function examConfig({ resultsDisplay = {}, settings = {} } = {}) {
    return {
        id: 'exam',
        title: 'Exam',
        questions,
        settings: { passingScore: 80, allowReview: true, showProgress: false, allowRetake: true, ...settings },
        review: { requireAllAnswered: false },
        resultsDisplay: {
            showQuestions: true,
            showCorrectAnswers: true,
            showIncorrectAnswers: true,
            showUserResponses: true,
            showCorrectness: true,
            ...resultsDisplay
        }
    };
}

async function flush() {
    await new Promise(resolve => setTimeout(resolve, 0));
}

function renderAssessment(config) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    createAssessmentInstance(config).render(container);
    return container;
}

/** Seeds an attempt on the review screen with every question answered, then submits it. */
async function submitWith(config) {
    mocks.domains[DOMAIN] = {
        summary: { attempts: 0 },
        session: { currentView: 'review', submitted: false, attemptNumber: 1, responses }
    };
    const container = renderAssessment(config);
    await flush();
    container.querySelector('[data-action="submit"]').click();
    await flush();
    expect(container.textContent).toContain('Assessment Results');
    return container;
}

function explanationText(container, index) {
    const el = container.querySelector(`[data-testid="assessment-result-explanation-${index}"]`);
    return el ? el.querySelector('p.text-sm').textContent : null;
}

describe('assessment results explanations', () => {
    beforeEach(() => {
        for (const key of Object.keys(mocks.domains)) delete mocks.domains[key];
        mocks.visitedSlides.length = 0;
        mocks.stateManager.getLaunchData.mockReturnValue(null);
        document.body.innerHTML = '';
        delete window.__pwned;
    });

    it('are off by default even when questions have explanation or feedback', async () => {
        const container = await submitWith(examConfig());

        expect(container.querySelectorAll(EXPLANATION)).toHaveLength(0);
        expect(container.textContent).not.toContain('Mercury orbits');
        expect(container.textContent).not.toContain('twice as massive');
        // Existing results content is unchanged
        expect(container.textContent).toContain('Failed');
        expect(container.textContent).toContain('2 / 3');
        expect(container.textContent).toContain('Correct Answer');
    });

    it('show the explanation, falling back to the outcome feedback message', async () => {
        const container = await submitWith(examConfig({ resultsDisplay: { showExplanations: true } }));

        expect(container.querySelectorAll(EXPLANATION)).toHaveLength(3);
        // `explanation` wins over feedback
        expect(explanationText(container, 0)).toBe('Mercury orbits at about 0.39 AU.');
        expect(container.textContent).not.toContain('Feedback, not explanation.');
        // No `explanation`: the incorrect-outcome feedback message is used
        expect(explanationText(container, 1)).toBe('Jupiter is more than twice as massive as Saturn.');
        expect(container.textContent).not.toContain('Yes, Jupiter.');
    });

    it('render author markup as text', async () => {
        const container = await submitWith(examConfig({ resultsDisplay: { showExplanations: true } }));

        const el = container.querySelector('[data-testid="assessment-result-explanation-2"]');
        expect(el.querySelector('img')).toBeNull();
        expect(explanationText(container, 2)).toBe('<img src=x onerror="window.__pwned=1">Fruit develops from a flower.');
        expect(window.__pwned).toBeUndefined();
    });

    it('hide wrong-answer explanations when showIncorrectAnswers is off', async () => {
        const container = await submitWith(examConfig({
            resultsDisplay: { showExplanations: true, showIncorrectAnswers: false }
        }));

        expect(explanationText(container, 0)).toBe('Mercury orbits at about 0.39 AU.');
        expect(explanationText(container, 1)).toBeNull();
        expect(container.textContent).not.toContain('twice as massive');
        expect(explanationText(container, 2)).toContain('Fruit develops');
    });

    it('need the per-question list (showQuestions)', async () => {
        const container = await submitWith(examConfig({
            resultsDisplay: { showExplanations: true, showQuestions: false }
        }));

        expect(container.querySelectorAll(EXPLANATION)).toHaveLength(0);
        expect(container.textContent).not.toContain('Mercury orbits');
    });

    it('leave pass/fail and the retake action unchanged', async () => {
        const container = await submitWith(examConfig({ resultsDisplay: { showExplanations: true } }));

        expect(container.textContent).toContain('Failed');
        expect(container.querySelector('[data-action="retake"]')).toBeTruthy();
        const { lastResults } = mocks.domains[DOMAIN].summary;
        expect(lastResults.passed).toBe(false);
        expect(lastResults.scorePercentage).toBe(66.67);
        // Explanations are display-only: nothing extra is persisted
        expect(JSON.stringify(mocks.domains[DOMAIN])).not.toContain('Mercury orbits');
    });

    it('leave attempt limits unchanged (restart required after the last attempt)', async () => {
        const container = await submitWith(examConfig({
            resultsDisplay: { showExplanations: true },
            settings: { attemptsBeforeRestart: 1 }
        }));

        expect(container.querySelector('[data-action="restart-course"]')).toBeTruthy();
        expect(container.querySelector('[data-action="retake"]')).toBeNull();
        expect(container.querySelectorAll(EXPLANATION)).toHaveLength(3);
    });

    it('offer no retake when allowRetake is false', async () => {
        const container = await submitWith(examConfig({
            resultsDisplay: { showExplanations: true },
            settings: { allowRetake: false }
        }));

        expect(container.querySelector('[data-action="retake"]')).toBeNull();
        expect(container.querySelector('[data-action="restart-course"]')).toBeNull();
    });

    it('are not shown on resumed results, which keep summary stats only', async () => {
        const config = examConfig({ resultsDisplay: { showExplanations: true } });
        await submitWith(config);

        document.body.innerHTML = '';
        const reloaded = renderAssessment(config);
        await flush();

        expect(reloaded.textContent).toContain('Assessment Results');
        expect(reloaded.querySelectorAll(EXPLANATION)).toHaveLength(0);
        expect(reloaded.querySelector('[data-action="retake"]')).toBeTruthy();
    });
});

describe('resolveResultExplanation', () => {
    const display = { showExplanations: true, showQuestions: true, showIncorrectAnswers: true };
    const question = {
        explanation: 'Because.',
        feedback: { correct: 'Right.', incorrect: 'Wrong.' }
    };

    it('is opt-in and needs the per-question list', () => {
        expect(resolveResultExplanation(question, true, undefined)).toBeNull();
        expect(resolveResultExplanation(question, true, {})).toBeNull();
        expect(resolveResultExplanation(question, true, { ...display, showExplanations: 'yes' })).toBeNull();
        expect(resolveResultExplanation(question, true, { ...display, showQuestions: false })).toBeNull();
        expect(resolveResultExplanation(question, true, display)).toBe('Because.');
    });

    it('never reveals a wrong answer the results screen would hide', () => {
        const hidden = { ...display, showIncorrectAnswers: false };
        expect(resolveResultExplanation(question, false, hidden)).toBeNull();
        expect(resolveResultExplanation(question, true, hidden)).toBe('Because.');
        expect(resolveResultExplanation(question, false, display)).toBe('Because.');
    });

    it('falls back to the feedback message for the outcome', () => {
        const noExplanation = { feedback: question.feedback };
        expect(resolveResultExplanation(noExplanation, true, display)).toBe('Right.');
        expect(resolveResultExplanation(noExplanation, false, display)).toBe('Wrong.');
        expect(resolveResultExplanation({ explanation: '  ', feedback: question.feedback }, true, display)).toBe('Right.');
    });

    it('ignores missing or non-string text', () => {
        expect(resolveResultExplanation({}, true, display)).toBeNull();
        expect(resolveResultExplanation({ explanation: 42 }, true, display)).toBeNull();
        expect(resolveResultExplanation({ feedback: 'Right.' }, true, display)).toBeNull();
        expect(resolveResultExplanation({ feedback: { incorrect: 'Wrong.' } }, true, display)).toBeNull();
        expect(resolveResultExplanation(null, true, display)).toBeNull();
    });
});

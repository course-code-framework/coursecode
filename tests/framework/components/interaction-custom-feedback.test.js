// @vitest-environment jsdom
/**
 * Custom `feedback: { correct, incorrect }` messages in practice (uncontrolled)
 * multiple-choice and drag-drop interactions, exercised through the real
 * Check Answer button and shared event handler:
 * - custom messages replace the built-in ones for each outcome
 * - built-in messages are unchanged when no custom message is set
 * - messages are shown as plain text (author markup is escaped)
 * - the "no answer" prompt, Reset/retry and the interaction-checked event
 *   behave as before
 * - controlled (assessment) instances render no Check Answer button and
 *   score the same with or without feedback
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ announce: vi.fn(), record: vi.fn() }));

vi.mock('../../../framework/js/managers/interaction-manager.js', () => ({ default: { record: mocks.record } }));
vi.mock('../../../framework/js/managers/interaction-registry.js', () => ({ default: { register: vi.fn() } }));
vi.mock('../../../framework/js/state/index.js', () => ({
    default: { isInitialized: false, getDomainState: vi.fn(), setDomainState: vi.fn() }
}));
vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: { trackInteraction: vi.fn() } }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => null }));
vi.mock('../../../framework/js/managers/accessibility-manager.js', () => ({ default: { announce: mocks.announce } }));
vi.mock('../../../framework/js/utilities/icons.js', () => ({ iconManager: { getIcon: () => '' } }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { createMultipleChoiceQuestion } from '../../../framework/js/components/interactions/multiple-choice.js';
import { createDragDropQuestion } from '../../../framework/js/components/interactions/drag-drop.js';
import { resolveFeedbackMessage } from '../../../framework/js/components/interactions/interaction-base.js';

beforeEach(() => {
    document.body.innerHTML = '';
    mocks.announce.mockClear();
    mocks.record.mockClear();
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    if (!globalThis.CSS?.escape) {
        globalThis.CSS = { escape: (value) => String(value).replace(/[^\w-]/g, ch => `\\${ch}`) };
    }
});

function mount() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    return container;
}

function clickAction(container, action) {
    const button = container.querySelector(`[data-action="${action}"]`);
    expect(button, `button [data-action="${action}"]`).toBeTruthy();
    button.click();
}

/** The rendered message element (`<div class="feedback correct|incorrect|error">`). */
function shownFeedback(container) {
    return container.querySelector('.feedback.correct, .feedback.incorrect, .feedback.error');
}

function select(container, value) {
    const input = container.querySelector(`input[value="${value}"]`);
    input.checked = true;
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('resolveFeedbackMessage', () => {
    it('uses a non-empty custom string and falls back otherwise', () => {
        expect(resolveFeedbackMessage({ correct: 'Yes!' }, 'correct', 'Default')).toBe('Yes!');
        expect(resolveFeedbackMessage({ correct: 'Yes!' }, 'incorrect', 'Default')).toBe('Default');
        expect(resolveFeedbackMessage({ correct: '   ' }, 'correct', 'Default')).toBe('Default');
        expect(resolveFeedbackMessage({ correct: 42 }, 'correct', 'Default')).toBe('Default');
        expect(resolveFeedbackMessage('Yes!', 'correct', 'Default')).toBe('Default');
        expect(resolveFeedbackMessage(undefined, 'correct', 'Default')).toBe('Default');
        expect(resolveFeedbackMessage(null, 'incorrect', 'Default')).toBe('Default');
    });
});

describe('multiple-choice custom feedback (practice)', () => {
    const single = {
        id: 'mc1',
        prompt: 'Which planet is closest to the Sun?',
        choices: [
            { value: 'venus', text: 'Venus' },
            { value: 'mercury', text: 'Mercury' },
            { value: 'mars', text: 'Mars' }
        ],
        correctAnswer: 'mercury'
    };
    const feedback = {
        correct: 'Right: Mercury orbits closest.',
        incorrect: 'Not quite. Think about orbital distance.'
    };

    it('shows the custom correct message, announces it and fires interaction-checked', () => {
        const container = mount();
        createMultipleChoiceQuestion({ ...single, feedback }).render(container);
        const checked = vi.fn();
        container.addEventListener('interaction-checked', checked);

        select(container, 'mercury');
        clickAction(container, 'check-answer');

        const shown = shownFeedback(container);
        expect(shown.classList.contains('correct')).toBe(true);
        expect(shown.textContent.trim()).toBe(feedback.correct);
        expect(mocks.announce).toHaveBeenCalledWith(feedback.correct);
        expect(checked).toHaveBeenCalledTimes(1);
        expect(checked.mock.calls[0][0].detail.isCorrect).toBe(true);
        expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ id: 'mc1', result: 'correct' }));
    });

    it('shows the custom incorrect message instead of the built-in "Expected" text', () => {
        const container = mount();
        createMultipleChoiceQuestion({ ...single, feedback }).render(container);

        select(container, 'venus');
        clickAction(container, 'check-answer');

        const shown = shownFeedback(container);
        expect(shown.classList.contains('incorrect')).toBe(true);
        expect(shown.textContent.trim()).toBe(feedback.incorrect);
        expect(shown.textContent).not.toContain('Expected');
        expect(mocks.announce).toHaveBeenCalledWith(feedback.incorrect);
        expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ id: 'mc1', result: 'incorrect' }));
    });

    it('keeps the built-in messages when no feedback is configured', () => {
        const container = mount();
        createMultipleChoiceQuestion(single).render(container);

        select(container, 'venus');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim())
            .toBe('Incorrect. You selected: Venus. Expected: Mercury');

        clickAction(container, 'reset');
        select(container, 'mercury');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe('Correct! Well done.');
    });

    it('falls back per outcome when only one custom message is set', () => {
        const container = mount();
        createMultipleChoiceQuestion({ ...single, feedback: { correct: 'Nice.' } }).render(container);

        select(container, 'mars');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim())
            .toBe('Incorrect. You selected: Mars. Expected: Mercury');
    });

    it('still asks for an answer when nothing is selected', () => {
        const container = mount();
        createMultipleChoiceQuestion({ ...single, feedback }).render(container);

        clickAction(container, 'check-answer');
        const shown = shownFeedback(container);
        expect(shown.classList.contains('error')).toBe(true);
        expect(shown.textContent.trim()).toBe('Please select an answer before checking.');
        expect(mocks.record).not.toHaveBeenCalled();
    });

    it('Reset clears the custom message and a retry shows the new outcome', () => {
        const container = mount();
        createMultipleChoiceQuestion({ ...single, feedback }).render(container);

        select(container, 'venus');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe(feedback.incorrect);

        clickAction(container, 'reset');
        expect(shownFeedback(container)).toBeNull();

        select(container, 'mercury');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe(feedback.correct);
    });

    it('uses custom messages for multi-select too', () => {
        const container = mount();
        createMultipleChoiceQuestion({
            id: 'mc2',
            prompt: 'Select the inner planets',
            multiple: true,
            choices: [
                { value: 'mercury', text: 'Mercury', correct: true },
                { value: 'jupiter', text: 'Jupiter' },
                { value: 'venus', text: 'Venus', correct: true }
            ],
            feedback
        }).render(container);

        select(container, 'mercury');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe(feedback.incorrect);

        select(container, 'venus');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe(feedback.correct);
    });

    it('shows author markup as text, never as HTML', () => {
        const container = mount();
        createMultipleChoiceQuestion({
            ...single,
            feedback: { correct: '<img src=x onerror="window.__pwned=1"><b>Yes</b>' }
        }).render(container);

        select(container, 'mercury');
        clickAction(container, 'check-answer');

        const shown = shownFeedback(container);
        expect(shown.querySelector('img, b')).toBeNull();
        expect(shown.textContent).toContain('<b>Yes</b>');
        expect(window.__pwned).toBeUndefined();
    });

    it('controlled (assessment) instances have no Check Answer button and score the same', () => {
        const container = mount();
        const plain = createMultipleChoiceQuestion({ ...single, controlled: true });
        const withFeedback = createMultipleChoiceQuestion({ ...single, controlled: true, feedback });
        withFeedback.render(container);

        expect(container.querySelector('[data-action="check-answer"]')).toBeNull();
        expect(withFeedback.evaluate(['mercury'])).toEqual(plain.evaluate(['mercury']));
        expect(withFeedback.evaluate(['venus'])).toEqual(plain.evaluate(['venus']));
    });
});

describe('drag-drop custom feedback (practice)', () => {
    const base = {
        id: 'dd1',
        prompt: 'Sort the foods',
        items: [
            { id: 'apple', content: 'Apple' },
            { id: 'carrot', content: 'Carrot' }
        ],
        dropZones: [
            { id: 'fruit', label: 'Fruit', accepts: ['apple'] },
            { id: 'veg', label: 'Vegetables', accepts: ['carrot'] }
        ]
    };
    const feedback = {
        correct: 'Great sorting!',
        incorrect: 'Some foods are in the wrong group.'
    };

    function place(container, itemId, zoneId) {
        const item = container.querySelector(`.drag-items .drag-item[data-item-id="${itemId}"]`);
        const zone = container.querySelector(`.drop-zone[data-zone-id="${zoneId}"]`);
        item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        zone.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    }

    it('shows the custom correct message', () => {
        const container = mount();
        createDragDropQuestion({ ...base, feedback }).render(container);
        const checked = vi.fn();
        container.addEventListener('interaction-checked', checked);

        place(container, 'apple', 'fruit');
        place(container, 'carrot', 'veg');
        clickAction(container, 'check-answer');

        const shown = shownFeedback(container);
        expect(shown.classList.contains('correct')).toBe(true);
        expect(shown.textContent.trim()).toBe(feedback.correct);
        expect(checked.mock.calls[0][0].detail.isCorrect).toBe(true);
    });

    it('shows the custom incorrect message instead of the percentage', () => {
        const container = mount();
        createDragDropQuestion({ ...base, feedback }).render(container);

        place(container, 'apple', 'veg');
        place(container, 'carrot', 'fruit');
        clickAction(container, 'check-answer');

        const shown = shownFeedback(container);
        expect(shown.classList.contains('incorrect')).toBe(true);
        expect(shown.textContent.trim()).toBe(feedback.incorrect);
        expect(shown.textContent).not.toContain('%');
    });

    it('keeps the built-in messages when no feedback is configured', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'apple', 'fruit');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe('50% correct. Review your placements.');

        place(container, 'carrot', 'veg');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe('Excellent! All items are in the correct zones.');
    });

    it('Reset clears the message and a retry shows the new outcome', () => {
        const container = mount();
        createDragDropQuestion({ ...base, feedback }).render(container);

        place(container, 'apple', 'veg');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe(feedback.incorrect);

        clickAction(container, 'reset');
        expect(shownFeedback(container)).toBeNull();

        place(container, 'apple', 'fruit');
        place(container, 'carrot', 'veg');
        clickAction(container, 'check-answer');
        expect(shownFeedback(container).textContent.trim()).toBe(feedback.correct);
    });

    it('shows author markup as text, never as HTML', () => {
        const container = mount();
        createDragDropQuestion({ ...base, feedback: { incorrect: '<script>window.__pwned=1</script>Try <em>again</em>' } }).render(container);

        place(container, 'apple', 'veg');
        clickAction(container, 'check-answer');

        const shown = shownFeedback(container);
        expect(shown.querySelector('script, em')).toBeNull();
        expect(shown.textContent).toContain('<em>again</em>');
        expect(window.__pwned).toBeUndefined();
    });

    it('controlled (assessment) instances have no Check Answer button and score the same', () => {
        const container = mount();
        const plain = createDragDropQuestion({ ...base, controlled: true });
        const withFeedback = createDragDropQuestion({ ...base, controlled: true, feedback });
        withFeedback.render(container);

        expect(container.querySelector('[data-action="check-answer"]')).toBeNull();
        const wrong = { apple: 'veg', carrot: 'fruit' };
        const right = { apple: 'fruit', carrot: 'veg' };
        expect(withFeedback.evaluate(wrong)).toEqual(plain.evaluate(wrong));
        expect(withFeedback.evaluate(right)).toEqual(plain.evaluate(right));
    });
});

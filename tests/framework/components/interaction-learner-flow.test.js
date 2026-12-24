// @vitest-environment jsdom
/**
 * What the learner does, end to end, against an in-memory state store:
 * answers are recorded with the right LMS type, survive a revisit, and are
 * forgotten on reset, for every interaction type.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ domains: {} }));
const mocks = vi.hoisted(() => ({ record: vi.fn(), trackInteraction: vi.fn(), announce: vi.fn() }));

vi.mock('../../../framework/js/managers/interaction-manager.js', () => ({ default: { record: mocks.record } }));
vi.mock('../../../framework/js/managers/interaction-registry.js', () => ({ default: { register: vi.fn() } }));
vi.mock('../../../framework/js/state/index.js', () => ({
    default: {
        isInitialized: true,
        getDomainState: (domain) => structuredClone(store.domains[domain]),
        setDomainState: (domain, value) => { store.domains[domain] = structuredClone(value); }
    }
}));
vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: { trackInteraction: mocks.trackInteraction } }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 'slide-1' }));
vi.mock('../../../framework/js/managers/accessibility-manager.js', () => ({ default: { announce: mocks.announce } }));
vi.mock('../../../framework/js/utilities/icons.js', () => ({ iconManager: { getIcon: () => '' } }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { eventBus } from '../../../framework/js/core/event-bus.js';
import { createDragDropQuestion, metadata as dragDropMetadata } from '../../../framework/js/components/interactions/drag-drop.js';
import { createMatchingQuestion } from '../../../framework/js/components/interactions/matching.js';
import { createSequencingQuestion, metadata as sequencingMetadata } from '../../../framework/js/components/interactions/sequencing.js';
import { createLikertQuestion, metadata as likertMetadata } from '../../../framework/js/components/interactions/likert.js';
import { createMultipleChoiceQuestion } from '../../../framework/js/components/interactions/multiple-choice.js';
import { createTrueFalseQuestion } from '../../../framework/js/components/interactions/true-false.js';
import { createNumericQuestion, metadata as numericMetadata } from '../../../framework/js/components/interactions/numeric.js';
import { createFillInQuestion, metadata as fillInMetadata } from '../../../framework/js/components/interactions/fill-in.js';
import { formatLearnerResponseForScorm } from '../../../framework/js/validation/scorm-validators.js';
import { createHotspotQuestion } from '../../../framework/js/components/interactions/hotspot.js';

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    store.domains = {};
    document.body.innerHTML = '';
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    if (!globalThis.CSS?.escape) {
        globalThis.CSS = { escape: (value) => String(value).replace(/[^\w-]/g, ch => `\\${ch}`) };
    }
});

afterEach(() => {
    vi.useRealTimers();
});

/** Renders the question on a fresh slide, as navigating to it does. */
function visit(create, config) {
    document.body.innerHTML = '';
    const container = document.createElement('div');
    document.body.appendChild(container);
    const question = create(config);
    question.render(container);
    vi.advanceTimersByTime(1); // restore + auto-save setup
    return { container, question, $: (selector) => container.querySelector(selector) };
}

const waitForSave = () => vi.advanceTimersByTime(400);
const saved = (id) => store.domains.interactionResponses?.[id];
const check = ({ $ }) => $('[data-action="check-answer"]').click();
const press = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const lastRecord = () => mocks.record.mock.calls.at(-1)[0];

const matching = {
    id: 'm', prompt: 'Match',
    pairs: [
        { id: 'apple', text: 'Apple', match: 'Fruit' },
        { id: 'pear', text: 'Pear', match: 'Fruit' },
        { id: 'leek', text: 'Leek', match: 'Veg &amp; <em>greens</em>' }
    ]
};
const pair = ({ $ }, itemId, targetId) => {
    $(`.matching-item[data-item-id="${itemId}"]`).click();
    $(`.matching-target[data-match-id="${targetId}"]`).click();
};
const sequencing = {
    id: 's', prompt: 'Order',
    items: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }],
    correctOrder: ['a', 'b', 'c']
};
const dragDrop = {
    id: 'd', prompt: 'Sort',
    items: [{ id: 'i1', content: 'One "1"' }, { id: 'i2', content: 'Two' }],
    dropZones: [{ id: 'z1', label: 'Zone 1', accepts: ['i1'] }, { id: 'z2', label: 'Zone 2', accepts: ['i2'] }]
};
const hotspot = {
    id: 'h', prompt: 'Find it', image: { src: 'x.png' },
    hotspots: [
        { id: 'right', pos: [0, 0, 10, 10], correct: true, label: 'Right' },
        { id: 'wrong', pos: [50, 50, 10, 10], correct: false, label: 'Wrong' }
    ]
};
const likert = {
    id: 'l', prompt: 'Rate',
    scale: [{ value: 1, text: 'Low' }, { value: 2, text: 'High' }],
    questions: [{ id: 'q1', text: 'First' }, { id: 'q2', text: 'Second' }]
};

describe('unchecked answers survive leaving the slide', () => {
    it.each(['state:beforeSave', 'navigation:beforeChange'])('saves the last edit at once on %s, as not submitted', (event) => {
        const config = { id: 'n', prompt: 'How many?', correctRange: { exact: 4 } };
        const first = visit(createNumericQuestion, config);
        const input = first.$('input');
        input.value = '4';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        eventBus.emit(event);

        expect(saved('n')).toEqual({ response: '4', submitted: false });
        expect(mocks.record).not.toHaveBeenCalled();
        expect(visit(createNumericQuestion, config).$('input').value).toBe('4');
        expect(mocks.record).not.toHaveBeenCalled();
    });

    it('matching', () => {
        const first = visit(createMatchingQuestion, matching);
        pair(first, 'leek', 'leek');
        waitForSave();
        expect(visit(createMatchingQuestion, matching).question.getResponse()).toEqual({ leek: 'Veg &amp; <em>greens</em>' });
    });

    it('sequencing, including after a restore replaced its element', () => {
        const first = visit(createSequencingQuestion, sequencing);
        first.question.setResponse(['c', 'b', 'a']);
        press(first.$('[data-item-id="a"]'), 'ArrowUp');
        waitForSave();
        expect(saved('s')).toEqual({ response: ['c', 'a', 'b'], submitted: false });

        const second = visit(createSequencingQuestion, sequencing);
        expect(second.question.getResponse()).toEqual(['c', 'a', 'b']);
        press(second.$('[data-item-id="c"]'), 'ArrowDown');
        waitForSave();
        expect(saved('s').response).toEqual(['a', 'c', 'b']);
    });

    it('drag-drop', () => {
        const first = visit(createDragDropQuestion, dragDrop);
        press(first.$('.drag-items [data-item-id="i1"]'), 'Enter');
        press(first.$('[data-zone-id="z1"]'), 'Enter');
        waitForSave();
        expect(visit(createDragDropQuestion, dragDrop).question.getResponse()).toEqual({ i1: 'z1' });
    });

    it('hotspot', () => {
        const first = visit(createHotspotQuestion, hotspot);
        first.$('[data-hotspot-id="wrong"]').click();
        waitForSave();
        expect(visit(createHotspotQuestion, hotspot).question.getResponse()).toEqual(['wrong']);
    });

    it('multiple choice chosen with the keyboard', () => {
        const config = { id: 'mc', prompt: 'Pick', choices: [{ value: 'a', text: 'A' }, { value: 'b', text: 'B' }], correctAnswer: 'a' };
        press(visit(createMultipleChoiceQuestion, config).$('input[value="b"]'), 'Enter');
        waitForSave();
        expect(visit(createMultipleChoiceQuestion, config).question.getResponse()).toEqual(['b']);
    });
});

describe('checked, edited and reset answers', () => {
    const config = { id: 'n', prompt: 'How many?', correctRange: { exact: 4 } };
    const type = (view, value) => {
        const input = view.$('input');
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    it('stay checked when the text field blurs after Check Answer', () => {
        const view = visit(createNumericQuestion, config);
        type(view, '4');
        check(view);
        view.$('input').dispatchEvent(new Event('change', { bubbles: true }));
        waitForSave();
        expect(saved('n')).toEqual({ response: '4', submitted: true });
    });

    it('are not graded on revisit when changed after checking', () => {
        const view = visit(createNumericQuestion, config);
        type(view, '4');
        check(view);
        type(view, '5');
        waitForSave();

        const revisit = visit(createNumericQuestion, config);
        expect(revisit.$('input').value).toBe('5');
        expect(revisit.$('.feedback').textContent.trim()).toBe('');
    });

    it('come back blank after Reset, even with a save still pending', () => {
        const view = visit(createNumericQuestion, config);
        type(view, '4');
        check(view);
        type(view, '5');
        view.$('[data-action="reset"]').click();
        waitForSave();
        expect(saved('n')).toBeUndefined();
        expect(visit(createNumericQuestion, config).$('input').value).toBe('');
    });
});

describe('LMS records', () => {
    it('sequencing', () => {
        const view = visit(createSequencingQuestion, sequencing);
        view.question.setResponse(['a', 'b', 'c']);
        check(view);
        expect(lastRecord()).toMatchObject({
            type: 'sequencing', learner_response: 'a[,]b[,]c', correct_responses: ['a[,]b[,]c'], result: 'correct'
        });
    });

    it('multiple choice with several answers', () => {
        const view = visit(createMultipleChoiceQuestion, {
            id: 'mc', prompt: 'Pick', multiple: true,
            choices: [{ value: 'a', text: 'A', correct: true }, { value: 'b', text: 'B' }, { value: 'c', text: 'C', correct: true }]
        });
        view.question.setResponse(['a', 'b']);
        check(view);
        expect(lastRecord()).toMatchObject({
            type: 'choice', learner_response: 'a[,]b', correct_responses: ['a[,]c'], result: 'incorrect'
        });
    });

    it('fill-in reports the text of each blank, and the first accepted answer', () => {
        const view = visit(createFillInQuestion, {
            id: 'fi', prompt: 'Fill in',
            blanks: { one: { label: 'One', correct: ['café', 'cafe'] }, two: { label: 'Two', correct: 'tea' } }
        });
        view.question.setResponse({ fi_one: 'cafe', fi_two: 'milk' });
        check(view);
        expect(lastRecord()).toMatchObject({
            type: 'fill-in', learner_response: 'cafe[,]milk', correct_responses: ['café[,]tea'], result: 'incorrect'
        });
    });

    it('likert keeps every statement of a multi-statement question', () => {
        const view = visit(createLikertQuestion, { ...likert, correctAnswers: { q1: 2, q2: 1 } });
        view.$('input[data-question-id="q1"][value="2"]').checked = true;
        view.$('input[data-question-id="q2"][value="2"]').checked = true;
        check(view);
        expect(lastRecord()).toMatchObject({
            type: 'other', learner_response: '{"q1":"2","q2":"2"}', correct_responses: ['{"q1":2,"q2":1}'], result: 'incorrect'
        });
    });

    it('likert with one statement', () => {
        const view = visit(createLikertQuestion, { ...likert, questions: [likert.questions[0]], correctAnswers: { q1: 2 } });
        view.$('input[data-question-id="q1"][value="2"]').checked = true;
        check(view);
        expect(lastRecord()).toMatchObject({ type: 'likert', learner_response: '2', correct_responses: ['2'], result: 'correct' });
    });

    it('hotspot includes the prompt and correct regions', () => {
        const view = visit(createHotspotQuestion, hotspot);
        view.$('[data-hotspot-id="right"]').click();
        check(view);
        expect(lastRecord().description).toBe('Find it');
        expect(lastRecord().correct_responses[0]).toContain('right');
    });

    it('auto-checked true/false', () => {
        const view = visit(createTrueFalseQuestion, { id: 'tf', prompt: 'Sky is blue', correctAnswer: true, autoCheck: true });
        const onChecked = vi.fn();
        view.container.addEventListener('interaction-checked', onChecked);
        view.$('input[value="true"]').click();
        expect(lastRecord()).toMatchObject({ id: 'tf', type: 'true-false', result: 'correct' });
        expect(onChecked).toHaveBeenCalledTimes(1);
    });

    it('immediate-mode matching completes on the last correct pair', () => {
        const view = visit(createMatchingQuestion, { ...matching, feedbackMode: 'immediate' });
        pair(view, 'apple', 'pear'); // same text, so just as correct
        pair(view, 'leek', 'apple'); // apple's target is still free, but wrong
        pair(view, 'pear', 'apple');
        expect(mocks.record).not.toHaveBeenCalled();
        pair(view, 'leek', 'leek');
        expect(lastRecord()).toMatchObject({ type: 'matching', result: 'correct' });
        expect(mocks.trackInteraction).toHaveBeenCalledWith('slide-1', 'm', true, true);
    });
});

describe('numeric', () => {
    it('records the answer when the learner presses Enter', () => {
        const view = visit(createNumericQuestion, { id: 'n', prompt: 'P', correctRange: { exact: 4 } });
        view.$('input').value = '4';
        press(view.$('input'), 'Enter');
        expect(mocks.record).toHaveBeenCalledTimes(1);
    });

    it('never reveals the answer in an assessment', () => {
        const view = visit(createNumericQuestion, { id: 'n', prompt: 'P', correctRange: { min: 10, max: 20 }, controlled: true });
        view.$('input').value = '3';
        press(view.$('input'), 'Enter');
        expect(view.container.innerHTML).not.toMatch(/Expected|10|20/);
    });

    it('accepts a value exactly on the tolerance', () => {
        const question = createNumericQuestion({ id: 'n', prompt: 'P', correctRange: { exact: 1 }, tolerance: 0.1, controlled: true });
        expect(question.evaluate('1.1').correct).toBe(true);
        expect(question.evaluate('0.9').correct).toBe(true);
        expect(question.evaluate('1.1001').correct).toBe(false);
    });

    it('describes one-sided ranges and separates units on the results screen', () => {
        expect(numericMetadata.formatCorrectAnswer({ correctRange: { min: 5 }, units: 'km' })).toContain('at least 5 km');
        expect(numericMetadata.formatCorrectAnswer({ correctRange: { max: 5 }, units: '%' })).toContain('at most 5%');
        expect(numericMetadata.formatCorrectAnswer({ correctRange: { exact: null, min: 5, max: null } })).toContain('at least 5');
    });

    it.each([
        [{ min: 5 }, ['5', '9000'], ['4.9', '-1'], '5[:]'],
        [{ min: 5, max: null }, ['5', '9000'], ['4.9'], '5[:]'],
        [{ max: 0 }, ['0', '-3'], ['0.1'], '[:]0'],
        [{ exact: null, min: '', max: 5 }, ['5', '-3'], ['6'], '[:]5']
    ])('scores and reports the one-sided range %j', (correctRange, right, wrong, pattern) => {
        const question = createNumericQuestion({ id: 'n', prompt: 'P', correctRange, controlled: true });
        right.forEach(value => expect(question.evaluate(value).correct, value).toBe(true));
        wrong.forEach(value => expect(question.evaluate(value).correct, value).toBe(false));

        const view = visit(createNumericQuestion, { id: 'n', prompt: 'P', correctRange });
        view.$('input').value = right[0];
        check(view);
        expect(lastRecord().result).toBe('correct');
        expect(formatLearnerResponseForScorm('numeric', lastRecord().correct_responses[0])).toBe(pattern);
    });
});

describe('fill-in', () => {
    const config = { id: 'f', template: 'Say {{word}}.', blanks: { word: { correct: 'no', typoTolerance: 2 } }, controlled: true };

    it('does not accept an empty blank as a typo of a short answer', () => {
        const question = createFillInQuestion(config);
        expect(question.evaluate({ f_word: '' }).correct).toBe(false);
        expect(question.evaluate({ f_word: 'na' }).correct).toBe(true);
    });

    it('restores answers containing quotes, markup and $ patterns', () => {
        const container = document.createElement('div');
        const answer = 'a "b" <i> $& $1';
        createFillInQuestion(config).render(container, { f_word: answer });
        expect(container.querySelectorAll('input')).toHaveLength(1);
        expect(container.querySelector('input').value).toBe(answer);
    });

    it('names blanks and lists alternatives on the results screen', () => {
        expect(fillInMetadata.formatUserResponse(config, { f_word: 'x' })).toContain('<strong>word:</strong> x');
        expect(fillInMetadata.formatCorrectAnswer({ blanks: { w: { correct: ['a', 'b'] } } })).toContain('a or b');
    });
});

describe('matching', () => {
    it('can be won when items share a match text or contain markup', () => {
        const view = visit(createMatchingQuestion, matching);
        pair(view, 'apple', 'apple');
        pair(view, 'pear', 'pear');
        pair(view, 'leek', 'leek');
        expect(view.question.checkAnswer().correct).toBe(true);
    });

    it('restores items that share a match text onto separate targets', () => {
        const view = visit(createMatchingQuestion, matching);
        view.question.setResponse({ apple: 'Fruit', pear: 'Fruit' });
        expect(view.container.querySelectorAll('.matching-target.matched')).toHaveLength(2);
    });

    it('leaves Enter on Check Answer to the browser', () => {
        const view = visit(createMatchingQuestion, matching);
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        view.$('[data-action="check-answer"]').dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
    });

    it('keeps a match made while incorrect pairs are still flashing', () => {
        const view = visit(createMatchingQuestion, matching);
        pair(view, 'leek', 'apple');
        check(view);
        pair(view, 'leek', 'leek');
        vi.advanceTimersByTime(2000);
        expect(view.question.getResponse()).toEqual({ leek: 'Veg &amp; <em>greens</em>' });
        expect(view.$('.matching-item[data-item-id="leek"]').getAttribute('aria-label')).toBe('Match item: Leek, matched with Veg & greens');
    });

    it('renders an initial response', () => {
        const container = document.createElement('div');
        const question = createMatchingQuestion({ ...matching, controlled: true });
        question.render(container, { apple: 'Fruit' });
        expect(question.getResponse()).toEqual({ apple: 'Fruit' });
    });
});

describe('true/false auto-check', () => {
    it('does not wipe a new answer when the wrong one was due to reset', () => {
        const view = visit(createTrueFalseQuestion, { id: 'tf', prompt: 'P', correctAnswer: true, autoCheck: true });
        view.$('input[value="false"]').click();
        vi.advanceTimersByTime(1500);
        view.$('input[value="true"]').click();
        vi.advanceTimersByTime(3000);
        expect(view.question.getResponse()).toBe('true');
        expect(view.container.querySelectorAll('.answer-incorrect')).toHaveLength(0);
    });
});

describe('likert', () => {
    it('asks for an answer instead of thanking for an empty one', () => {
        const view = visit(createLikertQuestion, likert);
        check(view);
        expect(view.$('.feedback').textContent).toContain('Please select an answer');
        expect(mocks.trackInteraction).not.toHaveBeenCalled();
    });

    it('scores only graded statements', () => {
        const question = createLikertQuestion({ ...likert, correctAnswers: { q1: 2 }, controlled: true });
        expect(question.evaluate({ q1: '2' })).toMatchObject({ correct: true, score: 1 });
    });

    it('labels answers on the results screen when scale values are numbers', () => {
        expect(likertMetadata.formatUserResponse(likert, { q1: '2' })).toContain('<strong>High</strong>');
        expect(likertMetadata.formatCorrectAnswer(likert, likertMetadata.getCorrectAnswer(likert))).toContain('No correct answer (Survey)');
    });
});

describe('sequencing', () => {
    it('lists the correct order on the results screen', () => {
        const html = sequencingMetadata.formatCorrectAnswer(sequencing, sequencingMetadata.getCorrectAnswer(sequencing));
        expect(html.match(/<li>/g)).toHaveLength(3);
    });

    it('announces the new position after a keyboard move', () => {
        const view = visit(createSequencingQuestion, sequencing);
        view.question.setResponse(['c', 'b', 'a']);
        press(view.$('[data-item-id="c"]'), 'ArrowDown');
        expect(mocks.announce).toHaveBeenCalledWith('C, position 2 of 3', 'assertive');
    });
});

describe('drag-drop', () => {
    it('lets the keyboard activate the remove button on a placed card', () => {
        const view = visit(createDragDropQuestion, dragDrop);
        view.question.setResponse({ i1: 'z1' });
        const remove = view.$('.remove-item');
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        remove.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
        remove.click();
        expect(view.question.getResponse()).toEqual({});
    });

    it('shows real placements on the results screen', () => {
        expect(dragDropMetadata.formatCorrectAnswer(dragDrop)).toContain('<strong>Zone 2:</strong> Two');
        expect(dragDropMetadata.formatUserResponse(dragDrop, { i2: 'z1' })).toContain('<strong>Zone 1:</strong> Two');
    });
});

describe('configuration errors', () => {
    it('name the interaction and the missing property', () => {
        expect(() => createNumericQuestion({ id: 'n', prompt: 'P' }))
            .toThrow(/Invalid numeric "n" configuration:[\s\S]*correctRange/);
    });
});

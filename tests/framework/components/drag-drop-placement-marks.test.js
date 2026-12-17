// @vitest-environment jsdom
/**
 * Practice drag-drop marks each misplaced card on Check Answer:
 * - only cards in a zone that doesn't accept them (incl. distractors) are marked
 * - the score or custom `feedback.incorrect` message is still shown
 * - the mark isn't color alone: ✗ icon, screen-reader text, class/data attribute
 * - moving or removing a card clears its mark; Reset / setResponse clear all;
 *   a new check marks again from the current placements
 * - keyboard-selecting a marked card keeps its mark and selection
 * - controlled (assessment) instances never mark cards, and scoring is unchanged
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../framework/js/managers/interaction-manager.js', () => ({ default: { record: vi.fn() } }));
vi.mock('../../../framework/js/managers/interaction-registry.js', () => ({ default: { register: vi.fn() } }));
vi.mock('../../../framework/js/state/index.js', () => ({
    default: { isInitialized: false, getDomainState: vi.fn(), setDomainState: vi.fn() }
}));
vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: { trackInteraction: vi.fn() } }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => null }));
vi.mock('../../../framework/js/managers/accessibility-manager.js', () => ({ default: { announce: vi.fn() } }));
vi.mock('../../../framework/js/utilities/icons.js', () => ({ iconManager: { getIcon: () => '' } }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { createDragDropQuestion } from '../../../framework/js/components/interactions/drag-drop.js';

beforeEach(() => {
    document.body.innerHTML = '';
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    if (!globalThis.CSS?.escape) {
        globalThis.CSS = { escape: (value) => String(value).replace(/[^\w-]/g, ch => `\\${ch}`) };
    }
});

// fruit holds 3 (two targets + room for a wrong card), veg holds 2
const base = {
    id: 'dd',
    prompt: 'Sort the foods',
    items: [
        { id: 'apple', content: 'Apple' },
        { id: 'banana', content: 'Banana' },
        { id: 'carrot', content: 'Carrot' },
        { id: 'rock', content: 'Rock' } // distractor: no zone accepts it
    ],
    dropZones: [
        { id: 'fruit', label: 'Fruit', accepts: ['apple', 'banana'], maxItems: 3 },
        { id: 'veg', label: 'Vegetables', accepts: ['carrot'], maxItems: 2 }
    ]
};

function mount() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    return container;
}

function zone(container, zoneId) {
    return container.querySelector(`.drop-zone[data-zone-id="${zoneId}"]`);
}

function card(container, itemId) {
    return container.querySelector(`.drop-zone .drag-item.dropped[data-item-id="${itemId}"]`);
}

function enter(el) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

/** Keyboard-place a bank item into a zone. */
function place(container, itemId, zoneId) {
    enter(container.querySelector(`.drag-items .drag-item[data-item-id="${itemId}"]`));
    enter(zone(container, zoneId));
}

/** Keyboard-move a placed card to another zone. */
function move(container, itemId, zoneId) {
    enter(card(container, itemId));
    enter(zone(container, zoneId));
}

function check(container) {
    container.querySelector('[data-action="check-answer"]').click();
}

function isMarked(el) {
    return Boolean(el)
        && el.classList.contains('placement-incorrect')
        && el.dataset.placement === 'incorrect'
        && el.querySelector('.placement-mark') !== null;
}

function markedIds(container) {
    return [...container.querySelectorAll('.drag-item.placement-incorrect')].map(el => el.dataset.itemId).sort();
}

function message(container) {
    return container.querySelector('.feedback.correct, .feedback.incorrect, .feedback.error')?.textContent.trim();
}

describe('drag-drop placement marks (practice)', () => {
    it('marks only misplaced cards, alongside the score message', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'apple', 'fruit');   // right
        place(container, 'carrot', 'fruit');  // wrong
        place(container, 'banana', 'veg');    // wrong
        check(container);

        expect(markedIds(container)).toEqual(['banana', 'carrot']);
        expect(isMarked(card(container, 'apple'))).toBe(false);
        expect(message(container)).toBe('33% correct. Review your placements.');
    });

    it('shows the custom incorrect message alongside the marks', () => {
        const container = mount();
        createDragDropQuestion({ ...base, feedback: { incorrect: 'Some foods are in the wrong group.' } }).render(container);

        place(container, 'carrot', 'fruit');
        check(container);

        expect(message(container)).toBe('Some foods are in the wrong group.');
        expect(markedIds(container)).toEqual(['carrot']);
    });

    it('marks a distractor placed in any zone', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'apple', 'fruit');
        place(container, 'banana', 'fruit');
        place(container, 'carrot', 'veg');
        place(container, 'rock', 'veg');
        check(container);

        expect(markedIds(container)).toEqual(['rock']);
        expect(container.querySelector('.feedback.incorrect')).toBeTruthy();
    });

    it('uses an icon and screen-reader text, not color alone', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'carrot', 'fruit');
        check(container);

        const marked = card(container, 'carrot');
        const mark = marked.querySelector('[data-testid="dd-placement-incorrect-carrot"]');
        expect(mark).toBeTruthy();
        const icon = mark.querySelector('.placement-mark-icon');
        expect(icon.textContent).toBe('✗');
        expect(icon.getAttribute('aria-hidden')).toBe('true');
        expect(mark.querySelector('.sr-only').textContent).toBe('(incorrect placement)');
        // Part of the card's text (its accessible name as a role="button")
        expect(marked.textContent).toContain('Carrot');
        expect(marked.textContent).toContain('(incorrect placement)');
        // Remove button still works and keeps its label
        expect(marked.querySelector('.remove-item').getAttribute('aria-label')).toBe('Remove Carrot');
    });

    it('shows no marks when everything is right', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'apple', 'fruit');
        place(container, 'banana', 'fruit');
        place(container, 'carrot', 'veg');
        check(container);

        expect(markedIds(container)).toEqual([]);
        expect(message(container)).toBe('Excellent! All items are in the correct zones.');
    });

    it('does not mark cards left in the bank', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'apple', 'fruit');
        check(container);

        expect(markedIds(container)).toEqual([]);
        expect(message(container)).toBe('33% correct. Review your placements.');
    });

    it('moving a marked card clears its mark only', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'carrot', 'fruit');
        place(container, 'banana', 'veg');
        check(container);
        expect(markedIds(container)).toEqual(['banana', 'carrot']);

        move(container, 'carrot', 'veg');
        expect(isMarked(card(container, 'carrot'))).toBe(false);
        expect(card(container, 'carrot').querySelector('.placement-mark')).toBeNull();
        expect(isMarked(card(container, 'banana'))).toBe(true);
    });

    it('removing a marked card clears its mark, including in the bank', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'carrot', 'fruit');
        check(container);

        card(container, 'carrot').querySelector('.remove-item').click();
        expect(card(container, 'carrot')).toBeNull();
        expect(container.querySelectorAll('.placement-mark')).toHaveLength(0);

        // Placing it again (even in the same wrong zone) starts unmarked
        place(container, 'carrot', 'fruit');
        expect(isMarked(card(container, 'carrot'))).toBe(false);
    });

    it('keyboard-selecting a marked card keeps its mark and selection', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'carrot', 'fruit');
        check(container);

        const marked = card(container, 'carrot');
        enter(marked);
        // Same element: not re-created by bubbling into its own zone
        expect(card(container, 'carrot')).toBe(marked);
        expect(isMarked(marked)).toBe(true);
        expect(marked.classList.contains('keyboard-selected')).toBe(true);

        enter(zone(container, 'veg'));
        expect(card(container, 'carrot').closest('.drop-zone').dataset.zoneId).toBe('veg');
        expect(isMarked(card(container, 'carrot'))).toBe(false);
    });

    it('a new check marks again from the current placements', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'carrot', 'fruit');
        place(container, 'apple', 'veg');
        check(container);
        expect(markedIds(container)).toEqual(['apple', 'carrot']);

        move(container, 'apple', 'fruit');
        check(container);
        expect(markedIds(container)).toEqual(['carrot']);
        expect(container.querySelectorAll('.placement-mark')).toHaveLength(1);
    });

    it('Reset clears every mark and a retry is judged afresh', () => {
        const container = mount();
        createDragDropQuestion(base).render(container);

        place(container, 'carrot', 'fruit');
        place(container, 'banana', 'veg');
        check(container);
        expect(markedIds(container)).toHaveLength(2);

        container.querySelector('[data-action="reset"]').click();
        expect(container.querySelectorAll('.placement-incorrect, .placement-mark')).toHaveLength(0);
        expect(message(container)).toBeUndefined();

        place(container, 'apple', 'fruit');
        place(container, 'banana', 'fruit');
        place(container, 'carrot', 'veg');
        check(container);
        expect(markedIds(container)).toEqual([]);
        expect(message(container)).toBe('Excellent! All items are in the correct zones.');
    });

    it('setResponse clears marks', () => {
        const container = mount();
        const question = createDragDropQuestion(base);
        question.render(container);

        place(container, 'carrot', 'fruit');
        check(container);
        expect(markedIds(container)).toEqual(['carrot']);

        question.setResponse({ carrot: 'fruit' });
        expect(markedIds(container)).toEqual([]);
        expect(container.querySelectorAll('.placement-mark')).toHaveLength(0);
    });

    it('leaves the evaluation reported to listeners unchanged', () => {
        const container = mount();
        const question = createDragDropQuestion(base);
        question.render(container);
        const checked = vi.fn();
        container.addEventListener('interaction-checked', checked);

        place(container, 'carrot', 'fruit');
        check(container);

        const { evaluation } = checked.mock.calls[0][0].detail;
        expect(evaluation).toEqual(question.evaluate({ carrot: 'fruit' }));
        expect(JSON.stringify(evaluation)).not.toContain('placement');
    });
});

describe('drag-drop placement marks (assessment / controlled)', () => {
    it('never marks cards, even if checkAnswer() is called', () => {
        const container = mount();
        const question = createDragDropQuestion({ ...base, controlled: true });
        question.render(container);

        expect(container.querySelector('[data-action="check-answer"]')).toBeNull();

        place(container, 'carrot', 'fruit');
        place(container, 'banana', 'veg');
        question.checkAnswer();

        expect(container.querySelectorAll('.placement-incorrect, .placement-mark, [data-placement]')).toHaveLength(0);
        expect(container.textContent).not.toContain('incorrect placement');
    });

    it('scores the same as a practice instance', () => {
        const practice = createDragDropQuestion({ ...base, id: 'dd-practice' });
        const assessment = createDragDropQuestion({ ...base, id: 'dd-assessment', controlled: true });
        const wrong = { carrot: 'fruit', banana: 'veg', apple: 'fruit' };
        const right = { apple: 'fruit', banana: 'fruit', carrot: 'veg' };

        expect(assessment.evaluate(wrong)).toEqual(practice.evaluate(wrong));
        expect(assessment.evaluate(right)).toEqual(practice.evaluate(right));
    });
});

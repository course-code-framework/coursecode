/**
 * Engagement manager with its real strategies and persistence, against an
 * in-memory state store: what is known about a slide after leaving it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ domains: {} }));

vi.mock('../../../framework/js/state/index.js', () => ({
    default: {
        getDomainState: (domain) => structuredClone(store.domains[domain]),
        setDomainState: (domain, value) => { store.domains[domain] = structuredClone(value); }
    }
}));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 'one' }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import engagementManager from '../../../framework/js/engagement/engagement-manager.js';

const slide = (id, requirement) => ({ id, engagement: { required: true, requirements: [requirement] } });
const structure = [
    slide('one', { type: 'allInteractionsComplete' }),
    slide('two', { type: 'allInteractionsComplete' }),
    slide('strict', { type: 'interactionComplete', interactionId: 'q', requireCorrect: true })
];

/** Shows a slide the way main.js does. */
function show(slideId, interactionIds = []) {
    globalThis.window = {
        CourseCode: { interactionRegistry: { getAll: () => interactionIds.map(id => ({ id })) } }
    };
    engagementManager.setInteractionSlide(slideId);
    engagementManager.initSlide(slideId, structure.find(s => s.id === slideId).engagement);
    engagementManager.registerInteractionTotal(slideId, interactionIds.length);
}

beforeEach(() => {
    store.domains = {};
    engagementManager.courseConfig = { structure };
});

describe('allInteractionsComplete', () => {
    it('stays complete after moving to a slide with more interactions', () => {
        show('one', ['a']);
        engagementManager.trackInteraction('one', 'a', true, false);
        expect(engagementManager.isSlideComplete('one')).toBe(true);

        show('two', ['b', 'c', 'd']);
        expect(engagementManager.isSlideComplete('one')).toBe(true);
        expect(engagementManager.isSlideComplete('two')).toBe(false);
    });

    it('stays incomplete after moving to a slide with fewer interactions', () => {
        show('one', ['a', 'b', 'c']);
        engagementManager.trackInteraction('one', 'a', true, true);

        show('two', ['d']);
        const result = engagementManager.evaluateRequirements('one');
        expect(result.complete).toBe(false);
        expect(result.progress.percentage).toBe(33);
    });

    it('trusts the completion of progress saved before totals were stored', () => {
        store.domains.engagement = {
            one: { required: true, complete: true, tracked: { interactionsCompleted: { a: { completed: true, correct: true } } } }
        };
        show('two', ['b', 'c']);
        expect(engagementManager.isSlideComplete('one')).toBe(true);
    });
});

describe('tracked progress', () => {
    it('keeps a correct answer when the learner practises again and gets it wrong', () => {
        show('strict', ['q']);
        engagementManager.trackInteraction('strict', 'q', true, true);
        engagementManager.trackInteraction('strict', 'q', true, false);
        expect(engagementManager.isSlideComplete('strict')).toBe(true);
    });

    it('persists the active tab', () => {
        show('one');
        engagementManager.saveActiveTab('one', 'panel-2');
        expect(store.domains.engagement.one.tracked).toEqual({ activeTab: 'panel-2' });
        expect(engagementManager.getActiveTab('one')).toBe('panel-2');
    });
});

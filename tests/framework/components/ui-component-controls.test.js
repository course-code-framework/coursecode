// @vitest-environment jsdom
/**
 * Keyboard and nested-control behavior of clickable UI components.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const engagement = vi.hoisted(() => ({
    registerTimeline: vi.fn(), trackTimelineView: vi.fn(), registerFlipCards: vi.fn(), trackFlipCardView: vi.fn(),
    getSlideState: vi.fn(() => null)
}));

vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: engagement }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 'slide-1' }));
vi.mock('../../../framework/js/components/ui-components/index.js', () => ({ announceToScreenReader: vi.fn() }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

import { init as initTimeline } from '../../../framework/js/components/ui-components/interactive-timeline.js';
import { init as initFlipCard, initFlipCards } from '../../../framework/js/components/ui-components/flip-card.js';
import { init as initCarousel } from '../../../framework/js/components/ui-components/carousel.js';
import { init as initDropdown } from '../../../framework/js/components/ui-components/dropdown.js';
import { init as initValueDisplay } from '../../../framework/js/components/ui-components/value-display.js';
import { trapFocus } from '../../../framework/js/utilities/utilities.js';

const $ = (selector) => document.querySelector(selector);
const press = (el, key) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
};
const click = (el) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event;
};

beforeEach(() => {
    vi.clearAllMocks();
    engagement.getSlideState.mockReturnValue(null);
});

describe('interactive timeline', () => {
    beforeEach(() => {
        document.body.innerHTML = `<div id="t" data-timeline-mode="sequential">
            <div class="timeline-event" data-event-id="e1"><a href="#more">More</a></div>
            <div class="timeline-event" data-event-id="e2"></div>
            <div class="timeline-event" data-event-id="e3"></div>
        </div>`;
    });

    it('lets a link inside an expanded event work', () => {
        initTimeline('#t');
        click($('[data-event-id="e1"]'));
        expect(click($('a')).defaultPrevented).toBe(false);
        expect(press($('a'), 'Enter').defaultPrevented).toBe(false);
        expect($('[data-event-id="e1"]').classList.contains('expanded')).toBe(true);
    });

    it('keeps previously viewed events unlocked on revisit', () => {
        engagement.getSlideState.mockReturnValue({ tracked: { timelineEventsViewed: ['e1', 'other-timeline'] } });
        const timeline = initTimeline('#t');
        expect(timeline.getProgress().viewedIds).toEqual(['e1']);
        click($('[data-event-id="e2"]'));
        expect($('[data-event-id="e2"]').classList.contains('expanded')).toBe(true);
    });

    it('moves the tab stop with the arrow keys', () => {
        initTimeline('#t');
        press($('[data-event-id="e1"]'), 'ArrowDown');
        expect($('[data-event-id="e2"]').tabIndex).toBe(0);
        expect($('[data-event-id="e1"]').tabIndex).toBe(-1);
    });
});

describe('flip card', () => {
    beforeEach(() => {
        document.body.innerHTML = '<div id="cards"><div class="flip-card" data-flip-card-id="c1"><a href="#x">Read</a></div></div>';
    });

    it('does not flip when a link on it is used', () => {
        initFlipCard($('.flip-card'));
        expect(press($('a'), 'Enter').defaultPrevented).toBe(false);
        click($('a'));
        expect($('.flip-card').classList.contains('is-flipped')).toBe(false);
        press($('.flip-card'), 'Enter');
        expect($('.flip-card').classList.contains('is-flipped')).toBe(true);
    });

    it('stops responding after destroy()', () => {
        initFlipCards('#cards').destroy();
        click($('.flip-card'));
        expect($('.flip-card').classList.contains('is-flipped')).toBe(false);
    });
});

describe('carousel', () => {
    it('takes off-screen slides out of the tab order', () => {
        document.body.innerHTML = `<div id="c"><div class="carousel-track">
            <div class="carousel-slide"></div><div class="carousel-slide"></div></div>
            <button data-action="next-slide"></button><div class="carousel-dots"></div></div>`;
        initCarousel($('#c'));
        const inert = () => [...document.querySelectorAll('.carousel-slide')].map(slide => slide.hasAttribute('inert'));
        expect(inert()).toEqual([false, true]);
        click($('[data-action="next-slide"]'));
        expect(inert()).toEqual([true, false]);
        expect($('.carousel-dot[aria-current="true"]').getAttribute('aria-label')).toBe('Go to slide 2');
    });
});

describe('dropdown', () => {
    beforeEach(() => {
        document.body.innerHTML = `<div id="d"><button class="dropdown-trigger" data-action="toggle-dropdown">Pick</button>
            <div class="dropdown-menu"><button class="dropdown-item" data-action="select-item">A</button>
            <button class="dropdown-item" data-action="select-item">B</button></div></div>`;
        initDropdown('#d');
        $('.dropdown-trigger').focus();
    });

    it('opens from the trigger with an arrow key and closes with Escape', () => {
        press($('.dropdown-trigger'), 'ArrowDown');
        expect(document.activeElement.textContent).toBe('A');
        press(document.activeElement, 'Escape');
        expect(document.activeElement).toBe($('.dropdown-trigger'));
        expect($('.dropdown-menu').classList.contains('active')).toBe(false);
    });

    it('leaves Enter on the trigger to the browser and exposes the selection', () => {
        expect(press($('.dropdown-trigger'), 'Enter').defaultPrevented).toBe(false);
        click(document.querySelectorAll('.dropdown-item')[1]);
        expect([...document.querySelectorAll('.dropdown-item')].map(i => i.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    });
});

describe('value display', () => {
    it('shows values containing $ as typed', () => {
        document.body.innerHTML = '<input id="src"><span id="out" data-source="#src" data-format="Total: {value}"></span>';
        initValueDisplay($('#out'));
        $('#src').value = '$& and $1';
        $('#src').dispatchEvent(new Event('change'));
        expect($('#out').textContent).toBe('Total: $& and $1');
    });
});

describe('focus trap', () => {
    it('skips hidden controls and follows content changes', () => {
        document.body.innerHTML = '<div id="m"><button id="hidden"></button><button id="a"></button><button id="b"></button></div>';
        $('#hidden').checkVisibility = () => false;
        trapFocus($('#m'));
        expect(document.activeElement.id).toBe('a');

        $('#m').insertAdjacentHTML('beforeend', '<button id="c"></button>');
        $('#c').focus();
        press($('#c'), 'Tab');
        expect(document.activeElement.id).toBe('a');
    });
});

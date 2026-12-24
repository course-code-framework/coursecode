// @vitest-environment jsdom
/**
 * Tabs, accordions, collapses, hotspots, tooltips, notifications and
 * conditional content on a slide.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engagement = vi.hoisted(() => ({
    registerTabs: vi.fn(), trackTabView: vi.fn(), saveActiveTab: vi.fn(), getActiveTab: vi.fn(() => null),
    registerAccordion: vi.fn(), trackAccordionPanel: vi.fn(), trackInteractiveImageView: vi.fn(),
    trackModalView: vi.fn(), getSlideState: vi.fn(() => null), evaluateRequirements: vi.fn()
}));
const interactions = vi.hoisted(() => ({ getInteraction: vi.fn(() => null) }));
const flags = vi.hoisted(() => ({ getFlag: vi.fn() }));

vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: engagement }));
vi.mock('../../../framework/js/managers/interaction-manager.js', () => ({ default: interactions }));
vi.mock('../../../framework/js/managers/flag-manager.js', () => ({ default: flags }));
vi.mock('../../../framework/js/components/ui-components/modal.js', () => ({ show: vi.fn() }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 'slide-1' }));
vi.mock('../../../framework/js/components/ui-components/index.js', () => ({ announceToScreenReader: vi.fn() }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

import { eventBus } from '../../../framework/js/core/event-bus.js';
import { init as initTabs } from '../../../framework/js/components/ui-components/tabs.js';
import { init as initAccordion } from '../../../framework/js/components/ui-components/accordion.js';
import { init as initCollapse } from '../../../framework/js/components/ui-components/collapse.js';
import { init as initInteractiveImage } from '../../../framework/js/components/ui-components/interactive-image.js';
import { init as initTooltip } from '../../../framework/js/components/ui-components/tooltip.js';
import { init as initConditional } from '../../../framework/js/components/ui-components/conditional-display.js';
import { init as initEmbedFrame } from '../../../framework/js/components/ui-components/embed-frame.js';
import { showNotification } from '../../../framework/js/components/ui-components/notifications.js';

const $ = (selector) => document.querySelector(selector);
/** Adds slide content, keeping the shared tooltip element that lives in body. */
const render = (html) => {
    $('#slide')?.remove();
    document.body.insertAdjacentHTML('beforeend', `<div id="slide">${html}</div>`);
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    globalThis.CSS ??= {};
    engagement.getSlideState.mockReturnValue(null);
    interactions.getInteraction.mockReturnValue(null);
});
afterEach(() => vi.useRealTimers());

describe('several tab groups or accordions on one slide', () => {
    it('registers the tabs of every group each time', () => {
        const group = (id) => `<div id="${id}" data-component="tabs">
            <button class="tab-button" data-action="select-tab" aria-controls="${id}-1">1</button>
            <button class="tab-button" data-action="select-tab" aria-controls="${id}-2">2</button>
            <div id="${id}-1" class="tab-content"></div><div id="${id}-2" class="tab-content"></div></div>`;
        render(group('a') + group('b'));
        initTabs('#a');
        initTabs('#b');
        for (const [, ids] of engagement.registerTabs.mock.calls) {
            expect([...ids].sort()).toEqual(['a-1', 'a-2', 'b-1', 'b-2']);
        }
    });

    it('tells the generated panels of two accordions apart', () => {
        const accordion = (id) => `<div id="${id}" data-component="accordion"><div data-title="1">x</div><div data-title="2">y</div></div>`;
        render(accordion('a') + accordion('b'));
        initAccordion('#a');
        initAccordion('#b');
        for (const [, ids] of engagement.registerAccordion.mock.calls) {
            expect([...ids].sort()).toEqual(['a-panel-item-1', 'a-panel-item-2', 'b-panel-item-1', 'b-panel-item-2']);
        }
        $('#b .accordion-button').click();
        expect(engagement.trackAccordionPanel).toHaveBeenCalledWith('slide-1', 'b-panel-item-1');
    });

    it('keeps plain panel IDs for a single accordion, matching saved progress', () => {
        render('<div id="a" data-component="accordion"><div data-title="1">x</div></div>');
        initAccordion('#a');
        expect(engagement.registerAccordion).toHaveBeenCalledWith('slide-1', ['item-1']);
        $('#a .accordion-button').click();
        expect(engagement.trackAccordionPanel).toHaveBeenCalledWith('slide-1', 'item-1');
    });
});

describe('accordion with the short data-title markup', () => {
    it('keeps the listeners of content inside its panels', () => {
        render('<div id="a" data-component="accordion"><div data-title="1"><button id="inner">Check</button></div></div>');
        const onClick = vi.fn();
        const inner = $('#inner');
        inner.addEventListener('click', onClick);
        initAccordion('#a');
        expect($('#inner')).toBe(inner);
        $('#inner').click();
        expect(onClick).toHaveBeenCalledTimes(1);
    });
});

describe('collapse', () => {
    const markup = (expanded) => `<div id="c"><div class="collapse-panel" id="p">Text</div>
        <button data-action="toggle-collapse" aria-controls="p" aria-expanded="${expanded}"></button></div>`;

    it('does not limit the height of a panel that starts open', () => {
        render(markup(true));
        initCollapse($('#c'));
        expect($('#p').style.maxHeight).toBe('none');
    });

    it('hides the closed panel when there is no transition (reduced motion)', () => {
        render(markup(true));
        initCollapse($('#c'));
        $('#c button').click();
        vi.advanceTimersByTime(1000);
        expect($('#p').style.display).toBe('none');
        $('#c button').click();
        vi.advanceTimersByTime(1000);
        expect($('#p').style.display).toBe('block');
        expect($('#p').style.maxHeight).toBe('none');
    });
});

describe('interactive image', () => {
    it('marks hotspots viewed on an earlier visit', () => {
        engagement.getSlideState.mockReturnValue({ tracked: { interactiveImageHotspotsViewed: ['one'] } });
        render('<div id="i"><button data-hotspot-id="one"></button><button data-hotspot-id="two"></button></div>');
        initInteractiveImage('#i');
        expect($('[data-hotspot-id="one"]').classList.contains('viewed')).toBe(true);
        expect($('[data-hotspot-id="two"]').classList.contains('viewed')).toBe(false);
    });
});

describe('tooltip', () => {
    const over = (el, type, relatedTarget = null) => el.dispatchEvent(new MouseEvent(type, { relatedTarget }));
    const tip = () => $('#shared-tooltip');

    beforeEach(() => {
        initTooltip();
        render(`<button id="a" data-tooltip="A" data-tooltip-delay="0" aria-describedby="help"><i></i></button>
            <button id="b" data-tooltip="B" data-tooltip-delay="0"></button>`);
    });
    afterEach(() => window.dispatchEvent(new Event('resize')));

    it('keeps the descriptions the element already had', () => {
        over($('#a'), 'mouseenter');
        expect($('#a').getAttribute('aria-describedby')).toBe('help shared-tooltip');
        over($('#a'), 'mouseleave');
        vi.runAllTimers();
        expect($('#a').getAttribute('aria-describedby')).toBe('help');
    });

    it('unlinks the previous element when moving straight to another', () => {
        over($('#b'), 'mouseenter');
        over($('#b'), 'mouseleave', $('#a'));
        over($('#a'), 'mouseenter');
        expect($('#b').hasAttribute('aria-describedby')).toBe(false);
    });

    it('stays while the pointer moves from an icon to the rest of the button', () => {
        over($('#a'), 'mouseenter');
        over($('#a i'), 'mouseleave', $('#a'));
        vi.runAllTimers();
        expect(tip().classList.contains('active')).toBe(true);
    });

    it('does not outlive its element', () => {
        over($('#a'), 'mouseenter');
        $('#a').remove();
        eventBus.emit('view:change', {});
        expect(tip().classList.contains('active')).toBe(false);

        $('#b').dataset.tooltipDelay = '200';
        over($('#b'), 'mouseenter');
        $('#b').remove();
        vi.runAllTimers();
        expect(tip().classList.contains('active')).toBe(false);
    });
});

describe('conditional content', () => {
    const conditional = (attributes) => {
        render(`<div id="c" ${attributes}>Text</div>`);
        return initConditional($('#c'));
    };

    it('appears as soon as the interaction is answered', () => {
        const instance = conditional('data-condition="interaction.q1"');
        expect($('#c').style.display).toBe('none');
        engagement.getSlideState.mockReturnValue({ tracked: { interactionsCompleted: { q1: { completed: true } } } });
        eventBus.emit('engagement:progress', {});
        expect($('#c').style.display).toBe('block');
        instance.destroy();
    });

    it('works on slides without required engagement', () => {
        const instance = conditional('data-condition="interaction.q1"');
        interactions.getInteraction.mockReturnValue({ id: 'q1', result: 'incorrect' });
        eventBus.emit('interaction:recorded', { id: 'q1' });
        expect($('#c').style.display).toBe('block');
        instance.destroy();
    });

    it('is removed even when there is no transition (reduced motion)', () => {
        const instance = conditional('data-condition="flag.done" data-show-when="false"');
        expect($('#c').style.display).toBe('block');
        flags.getFlag.mockReturnValue(true);
        eventBus.emit('flag:updated', {});
        vi.advanceTimersByTime(1000);
        expect($('#c').style.display).toBe('none');
        flags.getFlag.mockReset();
        instance.destroy();
    });

    it('is not removed when it is shown again before the hide finishes', () => {
        const instance = conditional('data-condition="flag.on"');
        for (const value of [true, false, true]) {
            flags.getFlag.mockReturnValue(value);
            eventBus.emit('flag:updated', {});
        }
        vi.advanceTimersByTime(1000);
        expect($('#c').style.display).toBe('block');
        flags.getFlag.mockReset();
        instance.destroy();
    });

    it('reads flag names that contain dots', () => {
        conditional('data-condition="flag.step.one"').destroy();
        expect(flags.getFlag).toHaveBeenCalledWith('step.one');
    });
});

describe('notifications', () => {
    it('keeps errors until dismissed and removes others', () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="notification-container"></div>');
        showNotification('Saved', 'success');
        showNotification('Connection lost', 'error');
        vi.advanceTimersByTime(60000);
        expect(document.querySelectorAll('.notification-success')).toHaveLength(0);
        expect(document.querySelectorAll('.notification-error')).toHaveLength(1);
        $('.notification-close').click();
        vi.advanceTimersByTime(1000);
        expect(document.querySelectorAll('.notification-error')).toHaveLength(0);
    });
});

describe('embed frame', () => {
    it('loads assets embedded in a portable export', () => {
        render('<div id="e" data-src="data:text/html,hi" data-embed-id="w"></div>');
        initEmbedFrame($('#e')).destroy();
        expect($('#e iframe').getAttribute('src')).toBe('data:text/html,hi');
    });
});

/**
 * Messages the app shell must get in front of a learner: startup errors before
 * the UI is initialized, failed saves, and working support links.
 */
import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dom = new JSDOM(`<!doctype html><body>
    <div id="app"></div><div id="brand"></div>
    <button id="sidebar-toggle"></button>
    <aside id="sidebar" class="sidebar collapsed"><button id="inside"></button></aside>
    <button id="exitBtn" class="btn btn-secondary" data-action="exit-course">Exit Course</button>
    <div id="global-modal" class="modal"><button class="modal-close"></button>
        <h2 id="global-modal-title"></h2><div id="global-modal-body"></div><div id="global-modal-footer"></div></div>
    <div class="modal-backdrop"></div></body>`, { url: 'https://lms.example.com/course/', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'requestAnimationFrame', 'MutationObserver', 'CustomEvent']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name]);
}

const notify = vi.hoisted(() => vi.fn());
const createLikert = vi.hoisted(() => vi.fn(() => ({ render: vi.fn(), getResponse: () => ({ overall: '4' }) })));
vi.mock('../../../course/course-config.js', () => ({
    courseConfig: { support: { email: 'help@example.com' }, completion: { promptForRating: true } }
}));
vi.mock('../../../framework/js/components/ui-components/notifications.js', () => ({ setup: vi.fn(), showNotification: notify }));
vi.mock('../../../framework/js/components/interactions/likert.js', () => ({ createLikertQuestion: createLikert }));
vi.mock('../../../framework/js/utilities/brand-logo.js', () => ({ renderBrand: vi.fn(async () => {}) }));
vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: {} }));
vi.mock('../../../framework/js/managers/audio-manager.js', () => ({ default: { isReady: () => false } }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 's' }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

const { eventBus } = await import('../../../framework/js/core/event-bus.js');
const AppUI = await import('../../../framework/js/app/AppUI.js');
const { keepsCourseLoaded } = await import('../../../framework/js/app/link-guard.js');

describe('app shell messages', () => {
    it('shows a startup error, as text, before the UI is initialized', async () => {
        AppUI.showErrorModal({ title: 'Session Expired', message: 'Missing <config>' });
        await Promise.resolve();
        expect(document.getElementById('global-modal').classList.contains('active')).toBe(true);
        expect(document.getElementById('global-modal-body').textContent).toContain('Missing <config>');
        AppUI.hideModal();
    });

    describe('once initialized', () => {
        beforeEach(() => notify.mockClear());

        it('reports a failed save once until saving works again', () => {
            AppUI.initAppUI();
            eventBus.emit('state:commitFailed', {});
            eventBus.emit('state:commitFailed', {});
            expect(notify).toHaveBeenCalledTimes(1);
            eventBus.emit('state:commitSuccess');
            eventBus.emit('state:commitFailed', {});
            expect(notify).toHaveBeenCalledTimes(2);
        });

        it('returns focus to the toggle when the sidebar closes around it', () => {
            AppUI.openSidebar();
            document.getElementById('inside').focus();
            AppUI.closeSidebar();
            expect(document.activeElement.id).toBe('sidebar-toggle');
        });

        it('leaves reporting the rating to Complete & Exit', async () => {
            AppUI.showModal('complete');
            await vi.waitFor(() => expect(createLikert).toHaveBeenCalled());
            // Uncontrolled questions have a Check Answer button that reports them too
            expect(createLikert.mock.calls[0][0]).toMatchObject({ id: 'course-rating', controlled: true });
            expect(AppUI.getCompletionModalData().rating).toBe('4');
            AppUI.hideModal();
        });

        it('does not call a suspended session complete', () => {
            eventBus.emit('ui:lockCourseForExit', { completed: false });
            expect(document.getElementById('exitBtn').textContent).toBe('Session Closed');
        });
    });
});

describe('links the anchor guard lets through', () => {
    const link = html => {
        const holder = document.createElement('div');
        holder.innerHTML = html;
        return holder.firstChild;
    };

    it.each([
        ['<a href="mailto:help@example.com">x</a>', true],
        ['<a href="tel:+15551234">x</a>', true],
        ['<a href="course/assets/docs/guide.pdf" download>x</a>', true],
        ['<a href="data:text/plain,hi" download>x</a>', true],
        ['<a href="https://elsewhere.example/guide.pdf" download>x</a>', false],
        ['<a href="page.html">x</a>', false],
        ['<a download>x</a>', false]
    ])('%s -> %s', (html, allowed) => {
        expect(keepsCourseLoaded(link(html))).toBe(allowed);
    });
});

// @vitest-environment jsdom
/**
 * Modal and lightbox: opening, stacking, focus and engagement tracking.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const engagement = vi.hoisted(() => ({ trackModalView: vi.fn(), trackModalAudioComplete: vi.fn(), trackLightboxView: vi.fn() }));
const audio = vi.hoisted(() => ({
    isReady: vi.fn(() => true), load: vi.fn(), unload: vi.fn(), isAudioCompleted: vi.fn(() => false),
    getState: vi.fn(() => ({})), togglePlayPause: vi.fn(() => Promise.resolve())
}));
const markdown = vi.hoisted(() => ({ fetchAndRenderMarkdown: vi.fn() }));

vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({ default: engagement }));
vi.mock('../../../framework/js/managers/audio-manager.js', () => ({ default: audio }));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({ getCurrentSlideId: () => 'slide-1' }));
vi.mock('../../../framework/js/components/ui-components/index.js', () => ({ announceToScreenReader: vi.fn() }));
vi.mock('../../../framework/js/utilities/markdown-renderer.js', () => markdown);
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));

import { logger } from '../../../framework/js/utilities/logger.js';

const $ = (selector) => document.querySelector(selector);
const isOpen = () => $('#global-modal').classList.contains('active');
const key = (name) => document.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));

describe('modal', () => {
    let Modal;

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        audio.isAudioCompleted.mockReturnValue(false);
        audio.load.mockResolvedValue();
        document.body.innerHTML = `
            <button id="opener">Open</button>
            <div id="global-modal" class="modal"><button class="modal-close" data-action="close-modal"></button>
                <h2 id="global-modal-title"></h2><div id="global-modal-body"></div><div id="global-modal-footer"></div></div>
            <div class="modal-backdrop"></div>`;
        Modal = await import('../../../framework/js/components/ui-components/modal.js');
        Modal.setup();
        $('#opener').focus();
    });

    it('opens while its narration is still loading', () => {
        audio.load.mockReturnValue(new Promise(() => {}));
        Modal.show({ title: 'Info', body: '<p>Text</p>', modalId: 'info', audio: { src: 'a.mp3' } });
        expect(isOpen()).toBe(true);
        $('[data-action="audio-play-pause"]').click();
        expect(audio.togglePlayPause).toHaveBeenCalledTimes(1);
        Modal.hide();
        expect(audio.unload).toHaveBeenCalled();
    });

    it('uses one narration ID for a modal without its own ID, however often it opens', async () => {
        for (let i = 0; i < 2; i++) {
            await Modal.show({ title: 'Info', body: '<p>Text</p>', audio: { src: 'a.mp3' } });
            Modal.hide();
        }
        expect(audio.load.mock.calls.map(call => call[1])).toEqual(['modal-a.mp3', 'modal-a.mp3']);
    });

    it('counts narration without data-audio-required, now or from an earlier visit', async () => {
        const { eventBus: bus } = await import('../../../framework/js/core/event-bus.js');
        await Modal.show({ title: 'Info', body: '', modalId: 'info', audio: { src: 'a.mp3' } });
        expect(engagement.trackModalAudioComplete).not.toHaveBeenCalled();
        bus.emit('audio:completed', { contextId: 'modal-info' });
        expect(engagement.trackModalAudioComplete).toHaveBeenCalledWith('slide-1', 'info');
        Modal.hide();

        engagement.trackModalAudioComplete.mockClear();
        audio.isAudioCompleted.mockReturnValue(true);
        await Modal.show({ title: 'Info', body: '', modalId: 'info', audio: { src: 'a.mp3' } });
        expect(engagement.trackModalAudioComplete).toHaveBeenCalledWith('slide-1', 'info');
    });

    it('does not count modals without an ID towards viewAllModals', () => {
        Modal.show({ title: 'Report', body: '' });
        Modal.init($('#opener'));
        $('#opener').click();
        $('#opener').removeAttribute('id');
        $('button').click();
        expect(engagement.trackModalView).not.toHaveBeenCalled();
        Modal.show({ title: 'Info', body: '', modalId: 'info' });
        expect(engagement.trackModalView).toHaveBeenCalledWith('slide-1', 'info');
    });

    it('keeps a modal that onClose opens', () => {
        Modal.show({ title: 'First', body: '1', onClose: () => Modal.show({ title: 'Second', body: '2' }) });
        Modal.hide();
        expect($('#global-modal-title').textContent).toBe('Second');
        expect($('#global-modal-body').textContent).toBe('2');
        key('Escape');
        expect(isOpen()).toBe(false);
    });

    it('closes the open modal before showing another', () => {
        const onClose = vi.fn();
        Modal.show({ title: 'First', body: '', audio: { src: 'a.mp3' }, onClose });
        Modal.show({ title: 'Second', body: '' });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(audio.unload).toHaveBeenCalledTimes(1);
        Modal.hide();
        expect(document.activeElement.id).toBe('opener');
    });

    it('leaves focus where onOpen put it', () => {
        vi.useFakeTimers();
        Modal.show({ title: 'Form', body: '<textarea id="t"></textarea>', onOpen: () => $('#t').focus() });
        vi.advanceTimersByTime(200);
        expect(document.activeElement.id).toBe('t');
        vi.useRealTimers();
    });

    it('shows body text that starts with # but is not an element ID', () => {
        const trigger = $('#opener');
        trigger.dataset.body = '#1 rule: stop, look & listen!';
        Modal.init(trigger);
        trigger.click();
        expect($('#global-modal-body').textContent).toBe('#1 rule: stop, look & listen!');
    });
});

describe('lightbox', () => {
    let Lightbox;
    const el = (selector) => $(`.lightbox ${selector}`);
    const visible = () => $('.lightbox').classList.contains('active');

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        document.body.innerHTML = `<div>
            <a id="a" href="assets/a.jpg" data-component="lightbox" data-lightbox-gallery="g"><img alt="A"></a>
            <a id="b" href="assets/b.jpg" data-component="lightbox" data-lightbox-gallery="g"><img alt="B"></a>
            <a id="doc" href="assets/doc.md" data-component="lightbox">Doc</a></div>`;
        markdown.fetchAndRenderMarkdown.mockResolvedValue('<p>thumb</p>');
        Lightbox = await import('../../../framework/js/components/ui-components/lightbox.js');
        document.querySelectorAll('[data-component]').forEach(trigger => Lightbox.init(trigger));
    });

    afterEach(() => Lightbox.close());

    it('counts views for viewAllLightboxes, including gallery navigation', () => {
        $('#a').click();
        el('.lightbox-next').click();
        expect(engagement.trackLightboxView.mock.calls).toEqual([['slide-1', 'a'], ['slide-1', 'b']]);
    });

    it('keeps focus on the gallery button and returns it to the trigger', () => {
        $('#a').focus();
        $('#a').click();
        expect(document.activeElement).toBe(el('.lightbox-close'));
        el('.lightbox-next').focus();
        el('.lightbox-next').click();
        expect(document.activeElement).toBe(el('.lightbox-next'));
        const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        el('.lightbox-next').dispatchEvent(tab);
        expect(document.activeElement).toBe(el('.lightbox-close'));
        key('Escape');
        expect(document.activeElement.id).toBe('a');
    });

    it('does not reopen when a document finishes loading after it was closed', async () => {
        let finish;
        markdown.fetchAndRenderMarkdown.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        $('#doc').click();
        expect(visible()).toBe(true);
        Lightbox.close();
        finish('<p>late</p>');
        await Promise.resolve();
        await Promise.resolve();
        expect(visible()).toBe(false);
        expect(el('.lightbox-markdown').innerHTML).toBe('');
    });

    it('does not show gallery buttons on a document opened from elsewhere', () => {
        $('#a').click();
        Lightbox.close();
        Lightbox.open('assets/other.jpg');
        expect(el('.lightbox-next').style.display).toBe('none');
    });

    it('does not report an error when it unloads the image', () => {
        $('#a').click();
        Lightbox.close();
        el('.lightbox-image').dispatchEvent(new Event('error'));
        expect(logger.error).not.toHaveBeenCalled();
        expect(el('.lightbox-image').hasAttribute('src')).toBe(false);
    });

    it('opens assets embedded in a portable export', () => {
        const trigger = $('#a');
        trigger.setAttribute('href', 'data:image/png;base64,AAAA');
        trigger.click();
        expect(el('.lightbox-image').getAttribute('src')).toBe('data:image/png;base64,AAAA');
    });

    it('names a trigger whose content is replaced by a custom thumbnail', () => {
        document.body.insertAdjacentHTML('beforeend',
            '<a id="c" href="assets/c.pdf" data-lightbox-thumbnail="assets/c.png" data-lightbox-caption="The &quot;C&quot; guide">x</a>');
        Lightbox.init($('#c'));
        expect($('#c img').alt).toBe('The "C" guide');
    });
});


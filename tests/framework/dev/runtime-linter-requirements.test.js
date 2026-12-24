// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { validateRequirement } from '../../../framework/js/dev/runtime-linter.js';

function lint(requirement, html) {
    const content = document.createElement('div');
    content.innerHTML = html;
    const errors = [];
    validateRequirement('slide-1', requirement, content, errors, []);
    return errors;
}

describe('slideVideoComplete requirement', () => {
    const player = (src) => `<div data-component="video-player" data-video-id="v" data-video-src="${src}"></div>`;

    it('is accepted on a slide with a video file', () => {
        expect(lint({ type: 'slideVideoComplete' }, player('video/a.mp4'))).toEqual([]);
    });

    it('is an error when no video on the slide can complete it', () => {
        expect(lint({ type: 'slideVideoComplete' }, '<p></p>')[0]).toContain('no video-player component');
        expect(lint({ type: 'slideVideoComplete' }, player('https://vimeo.com/123'))[0]).toContain('YouTube or Vimeo');
    });
});

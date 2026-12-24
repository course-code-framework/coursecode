// @vitest-environment jsdom
/**
 * On phones the presentation layout has no side margins for its edge buttons,
 * so they must sit in a row of their own, at button size, not over the slide.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const css = path.resolve(import.meta.dirname, '../../framework/css');
const SHEETS = ['components/buttons.css', 'components/footer.css', 'components/audio-player.css',
    'layouts/presentation.css', 'responsive.css', 'responsive-structure.css'];

beforeAll(() => {
    for (const sheet of SHEETS) {
        const style = document.createElement('style');
        style.textContent = fs.readFileSync(path.join(css, sheet), 'utf8');
        document.head.append(style);
    }
    document.body.innerHTML = `<footer class="app-footer"><div class="nav-controls">
        <div class="nav-nav-buttons"><button id="prevBtn"></button><button id="nextBtn"></button></div>
        <div id="audio-player"></div>
        <div class="nav-exit-button"><button id="exitBtn"></button></div>
    </div></footer>`;
    const root = document.documentElement;
    root.dataset.layout = 'presentation';
    root.dataset.sidebarEnabled = 'false';
});

const styleOf = (selector) => getComputedStyle(document.querySelector(selector));

describe('presentation layout controls', () => {
    it('take part in the page flow on phones', () => {
        document.documentElement.className = 'bp-max-mobile-landscape bp-max-mobile-portrait';
        for (const selector of ['.nav-controls', '#audio-player', '.nav-exit-button']) {
            expect(styleOf(selector).position, selector).toBe('static');
        }
        expect(styleOf('footer').height).toBe('auto');
        for (const selector of ['#prevBtn', '#nextBtn', '#exitBtn']) {
            expect(styleOf(selector).width, selector).toBe('44px');
            expect(styleOf(selector).flexGrow || '0', selector).not.toBe('1');
        }
    });

    it('stay at the edges on larger screens', () => {
        document.documentElement.className = '';
        expect(styleOf('.nav-controls').position).toBe('fixed');
        expect(styleOf('.nav-exit-button').position).toBe('absolute');
    });
});

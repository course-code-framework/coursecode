// @vitest-environment jsdom
/**
 * Every layout must offer a way out. The footer's Exit button may be hidden
 * only where the header menu (article) or the sidebar offers one instead.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

const css = path.resolve(import.meta.dirname, '../../framework/css');
const SHEETS = ['components/footer.css', 'layouts/article.css', 'layouts/focused.css', 'layouts/presentation.css',
    'layouts/traditional.css', 'responsive.css', 'responsive-structure.css'];

beforeAll(() => {
    for (const sheet of SHEETS) {
        const style = document.createElement('style');
        style.textContent = fs.readFileSync(path.join(css, sheet), 'utf8');
        document.head.append(style);
    }
    document.body.innerHTML = '<footer class="app-footer"><div class="nav-controls"><div class="nav-exit-button"><button id="exitBtn"></button></div></div></footer>';
});

afterEach(() => {
    [...document.documentElement.attributes].forEach(({ name }) => document.documentElement.removeAttribute(name));
});

function isExitShown({ layout, sidebar, header, mobile }) {
    const root = document.documentElement;
    root.dataset.layout = layout;
    root.dataset.sidebarEnabled = String(sidebar);
    root.dataset.headerEnabled = String(header);
    root.classList.toggle('bp-max-mobile-landscape', mobile);
    return getComputedStyle(document.querySelector('.nav-exit-button')).display !== 'none';
}

describe.each([false, true])('footer Exit button (mobile: %s)', (mobile) => {
    it.each(['presentation', 'focused', 'traditional'])('is offered in the %s layout without a sidebar', (layout) => {
        expect(isExitShown({ layout, mobile, sidebar: false, header: true })).toBe(true);
        expect(isExitShown({ layout, mobile, sidebar: false, header: false })).toBe(true);
    });

    it.each(['presentation', 'focused'])('is offered in the %s layout when nothing can open the sidebar', (layout) => {
        expect(isExitShown({ layout, mobile, sidebar: true, header: false })).toBe(true);
    });

    it.each(['presentation', 'focused'])('leaves Exit to the sidebar in the %s layout', (layout) => {
        expect(isExitShown({ layout, mobile, sidebar: true, header: true })).toBe(false);
    });

    it('leaves Exit to the header menu in the article layout, if there is a header', () => {
        expect(isExitShown({ layout: 'article', mobile, sidebar: true, header: true })).toBe(false);
        expect(isExitShown({ layout: 'article', mobile, sidebar: false, header: false })).toBe(true);
    });
});

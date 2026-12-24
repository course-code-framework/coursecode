/**
 * Real-browser check of the theme token cascade and the documented checkbox
 * markup. Course CSS is injected as a <style> at the end of <head>, after
 * course/theme.css, which is the same cascade position as rules written in
 * theme.css.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { launchBrowser, loadCourse } from './helpers/setup.js';
import { goToSlide } from './helpers/automation.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
import { transformThemeCss } from '../../lib/theme-css.js';
const designTokens = fs.readFileSync(path.join(repoRoot, 'framework/css/design-tokens.css'), 'utf8');
const authoringGuide = fs.readFileSync(path.join(repoRoot, 'framework/docs/COURSE_AUTHORING_GUIDE.md'), 'utf8');

const darkBlock = designTokens.slice(designTokens.indexOf(':root[data-theme="dark"] {'));
const FRAMEWORK_LIGHT_BLUE = designTokens.match(/--palette-blue:[^;#]*(#[0-9a-f]{6})/i)[1].toLowerCase();
const FRAMEWORK_DARK_BLUE = darkBlock.match(/--palette-blue:[^;#]*(#[0-9a-f]{6})/i)[1].toLowerCase();
const FRAMEWORK_DARK_BG_PAGE = darkBlock.match(/--bg-page:\s*(#[0-9a-f]{6})/i)[1].toLowerCase();

const NAVY = '#001f3f';
const COURSE_DARK_BLUE = '#8fb3ff';

const DOCUMENTED_CHECKBOX_MARKUP = (() => {
    const section = authoringGuide.slice(authoringGuide.indexOf('### Checkbox Group'));
    return section.match(/```html\n([\s\S]*?)```/)[1];
})();

function rgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

describe('Dark mode token cascade (computed styles)', () => {
    let browser;
    let frame;
    let originalTheme;

    beforeAll(async () => {
        browser = await launchBrowser();
        ({ frame } = await loadCourse(browser));
        await goToSlide(frame, 'example-ui-showcase');
        originalTheme = await frame.evaluate(() => document.documentElement.getAttribute('data-theme'));
    }, 60000);

    afterEach(async () => {
        await frame.evaluate((theme) => {
            document.querySelectorAll('style[data-test-course-css]').forEach(el => el.remove());
            document.querySelectorAll('[data-test-fixture]').forEach(el => el.remove());
            if (theme === null) document.documentElement.removeAttribute('data-theme');
            else document.documentElement.setAttribute('data-theme', theme);
        }, originalTheme);
    });

    afterAll(async () => {
        if (browser) await browser.close();
    });

    async function addCourseCss(css) {
        await frame.evaluate((text) => {
            const style = document.createElement('style');
            style.dataset.testCourseCss = '';
            style.textContent = text;
            document.head.append(style);
        }, transformThemeCss(css));
    }

    /** Computed token and element colors on fresh probe elements (no transitions in flight). */
    async function readTheme(theme) {
        return frame.evaluate((t) => {
            const root = document.documentElement;
            root.setAttribute('data-theme', t);
            const container = document.querySelector('#slide-container') || document.body;

            const text = document.createElement('span');
            text.style.color = 'var(--color-primary)';
            const button = document.createElement('button');
            button.className = 'btn btn-primary';
            button.textContent = 'Probe';
            text.dataset.testFixture = '';
            button.dataset.testFixture = '';
            container.append(text, button);
            document.getAnimations().forEach(a => a.finish());

            const rootStyles = getComputedStyle(root);
            const result = {
                paletteBlue: rootStyles.getPropertyValue('--palette-blue').trim().toLowerCase(),
                bgPage: rootStyles.getPropertyValue('--bg-page').trim().toLowerCase(),
                fontSans: rootStyles.getPropertyValue('--font-family-sans').trim(),
                primaryText: getComputedStyle(text).color,
                primaryButtonBg: getComputedStyle(button).backgroundColor
            };
            text.remove();
            button.remove();
            return result;
        }, theme);
    }

    it('uses the framework palette in light and dark when the course sets nothing', async () => {
        const light = await readTheme('light');
        const dark = await readTheme('dark');

        expect(light.paletteBlue).toBe(FRAMEWORK_LIGHT_BLUE);
        expect(light.primaryButtonBg).toBe(rgb(FRAMEWORK_LIGHT_BLUE));
        expect(dark.paletteBlue).toBe(FRAMEWORK_DARK_BLUE);
        expect(dark.primaryButtonBg).toBe(rgb(FRAMEWORK_DARK_BLUE));
    });

    it('derives a lighter version of course navy in dark mode', async () => {
        await addCourseCss(`:root { --palette-blue: ${NAVY}; }`);

        const light = await readTheme('light');
        expect(light.paletteBlue).toBe(NAVY);
        expect(light.primaryText).toBe(rgb(NAVY));
        expect(light.primaryButtonBg).toBe(rgb(NAVY));

        const dark = await readTheme('dark');
        expect(dark.paletteBlue).not.toBe(NAVY);
        expect(dark.primaryText).not.toBe(rgb(NAVY));
        expect(dark.primaryButtonBg).toBe(dark.primaryText);
    });

    it('does not let a course :root page background leak into dark mode', async () => {
        await addCourseCss(':root { --bg-page: #fffaf0; }');

        expect((await readTheme('light')).bgPage).toBe('#fffaf0');
        expect((await readTheme('dark')).bgPage).toBe(FRAMEWORK_DARK_BG_PAGE);
    });

    it('keeps course tokens the dark theme does not set in both modes', async () => {
        await addCourseCss(':root { --font-family-sans: "Test Sans", sans-serif; }');

        expect((await readTheme('light')).fontSans).toBe('"Test Sans", sans-serif');
        expect((await readTheme('dark')).fontSans).toBe('"Test Sans", sans-serif');
    });

    it('applies an explicit course :root[data-theme="dark"] override in dark mode only', async () => {
        await addCourseCss(`
            :root { --palette-blue: ${NAVY}; }
            :root[data-theme="dark"] { --palette-blue: ${COURSE_DARK_BLUE}; }
        `);

        const light = await readTheme('light');
        expect(light.paletteBlue).toBe(NAVY);
        expect(light.primaryButtonBg).toBe(rgb(NAVY));

        const dark = await readTheme('dark');
        expect(dark.paletteBlue).toBe(COURSE_DARK_BLUE);
        expect(dark.primaryText).toBe(rgb(COURSE_DARK_BLUE));
        expect(dark.primaryButtonBg).toBe(rgb(COURSE_DARK_BLUE));
    });

    it('keeps the explicit dark override when it is written before the course :root block', async () => {
        await addCourseCss(`
            :root[data-theme="dark"] { --palette-blue: ${COURSE_DARK_BLUE}; }
            :root { --palette-blue: ${NAVY}; }
        `);

        expect((await readTheme('light')).paletteBlue).toBe(NAVY);
        expect((await readTheme('dark')).paletteBlue).toBe(COURSE_DARK_BLUE);
    });

    it('preserves a bare course dark override', async () => {
        await addCourseCss(`[data-theme="dark"] { --palette-blue: ${COURSE_DARK_BLUE}; }`);

        expect((await readTheme('dark')).paletteBlue).toBe(COURSE_DARK_BLUE);
    });
});

describe('Documented checkbox markup (real browser)', () => {
    let browser;
    let frame;

    beforeAll(async () => {
        browser = await launchBrowser();
        ({ frame } = await loadCourse(browser));
        await goToSlide(frame, 'example-ui-showcase');
        await frame.evaluate((markup) => {
            const wrapper = document.createElement('div');
            wrapper.id = 'doc-checkbox-fixture';
            wrapper.innerHTML = markup;
            (document.querySelector('#slide-container') || document.body).prepend(wrapper);
            wrapper.scrollIntoView({ block: 'center' });
        }, DOCUMENTED_CHECKBOX_MARKUP);
    }, 60000);

    afterAll(async () => {
        if (frame) await frame.evaluate(() => document.querySelector('#doc-checkbox-fixture')?.remove()).catch(() => {});
        if (browser) await browser.close();
    });

    const OPTION = '#doc-checkbox-fixture .checkbox-option:first-of-type';

    async function readOption() {
        return frame.evaluate((sel) => {
            document.getAnimations().forEach(a => a.finish());
            const option = document.querySelector(sel);
            const input = option.querySelector('input[type="checkbox"]');
            const custom = option.querySelector('.checkbox-custom');
            const probe = document.createElement('span');
            probe.style.color = 'var(--color-secondary)';
            option.append(probe);
            const secondary = getComputedStyle(probe).color;
            probe.remove();
            const box = getComputedStyle(custom);
            return {
                checked: input.checked,
                inputOpacity: getComputedStyle(input).opacity,
                boxWidth: box.width,
                boxHeight: box.height,
                boxBorderWidth: box.borderTopWidth,
                boxBg: box.backgroundColor,
                checkTransform: getComputedStyle(custom, '::after').transform,
                secondary
            };
        }, OPTION);
    }

    /** matrix(a, b, c, d, tx, ty) → scale a. */
    const scaleOf = (transform) => Number(transform.match(/^matrix\(([^,]+),/)?.[1]);

    it('hides the native input and draws the visible box on the empty span', async () => {
        const state = await readOption();

        expect(state.checked).toBe(false);
        expect(state.inputOpacity).toBe('0');
        expect(state.boxWidth).toBe('24px');
        expect(state.boxHeight).toBe('24px');
        expect(state.boxBorderWidth).not.toBe('0px');
        expect(scaleOf(state.checkTransform)).toBe(0);
    });

    it('toggles when the learner clicks the drawn box or the label text', async () => {
        await (await frame.$(`${OPTION} .checkbox-custom`)).click();
        const checked = await readOption();
        expect(checked.checked).toBe(true);
        expect(checked.boxBg).toBe(checked.secondary);
        expect(scaleOf(checked.checkTransform)).toBe(1);

        await (await frame.$(`${OPTION} .checkbox-label`)).click();
        const unchecked = await readOption();
        expect(unchecked.checked).toBe(false);
        expect(scaleOf(unchecked.checkTransform)).toBe(0);
    });

    it('toggles from the keyboard', async () => {
        await frame.focus(`${OPTION} input[type="checkbox"]`);
        await frame.page().keyboard.press('Space');

        expect((await readOption()).checked).toBe(true);

        await frame.page().keyboard.press('Space');
        expect((await readOption()).checked).toBe(false);
    });

    it('exposes the label text, without the drawn checkmark, as the accessible name', async () => {
        const labelText = await frame.evaluate((sel) =>
            document.querySelector(`${sel} .checkbox-label`).textContent.trim(), OPTION);

        const matches = await frame.$$(`::-p-aria([name="${labelText}"][role="checkbox"])`);
        expect(matches.length).toBe(1);
        const isFixtureInput = await matches[0].evaluate((el, sel) =>
            el === document.querySelector(`${sel} input[type="checkbox"]`), OPTION);
        expect(isFixtureInput).toBe(true);
    });

    it('exposes the group name from aria-labelledby', async () => {
        const groupName = await frame.evaluate(() => {
            const group = document.querySelector('#doc-checkbox-fixture .checkbox-group');
            return document.getElementById(group.getAttribute('aria-labelledby')).textContent.trim();
        });

        const groups = await frame.$$(`::-p-aria([name="${groupName}"][role="group"])`);
        expect(groups.length).toBe(1);
    });

    it('still emits checkbox-group:change from the initialized showcase group', async () => {
        const detail = await frame.evaluate(() => new Promise((resolve, reject) => {
            const group = document.querySelector('#demo-checkboxes');
            if (!group) return reject(new Error('Showcase checkbox group not rendered'));
            group.addEventListener('checkbox-group:change', (e) => resolve(e.detail), { once: true });
            group.querySelector('.checkbox-custom').click();
            setTimeout(() => reject(new Error('No checkbox-group:change event')), 2000);
        }));

        expect(detail.count).toBe(1);
        expect(detail.values).toEqual(['Choice A']);

        await frame.evaluate(() => {
            const input = document.querySelector('#demo-checkboxes input[type="checkbox"]');
            if (input.checked) input.click();
        });
    });
});

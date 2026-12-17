import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchBrowser, loadCourse } from './helpers/setup.js';
import { goToSlide } from './helpers/automation.js';

describe('Theme variants', () => {
    let browser;
    let frame;

    beforeAll(async () => {
        browser = await launchBrowser();
        ({ frame } = await loadCourse(browser));
        await goToSlide(frame, 'example-ui-showcase');
    }, 60000);

    afterAll(async () => {
        if (browser) await browser.close();
    });

    async function getAccordionStyles({ globalStyle = null, localStyle = null }) {
        return frame.evaluate(({ globalStyle: rootStyle, localStyle: componentStyle }) => {
            const root = document.documentElement;
            const accordion = document.querySelector('#demo-accordion');
            const firstItem = accordion?.querySelector('.accordion-item');
            const firstButton = accordion?.querySelector('.accordion-button');
            const firstBody = accordion?.querySelector('.accordion-body');

            if (!accordion || !firstItem || !firstButton || !firstBody) {
                throw new Error('Accordion fixture was not rendered');
            }

            if (rootStyle) root.dataset.accordionStyle = rootStyle;
            else root.removeAttribute('data-accordion-style');

            if (componentStyle) accordion.dataset.accordionStyle = componentStyle;
            else accordion.removeAttribute('data-accordion-style');

            const accordionStyles = getComputedStyle(accordion);
            const itemStyles = getComputedStyle(firstItem);
            const buttonStyles = getComputedStyle(firstButton);
            const bodyStyles = getComputedStyle(firstBody);

            return {
                container: {
                    display: accordionStyles.display,
                    gap: accordionStyles.gap,
                    borderTopWidth: accordionStyles.borderTopWidth,
                    boxShadow: accordionStyles.boxShadow
                },
                item: {
                    borderTopWidth: itemStyles.borderTopWidth,
                    borderBottomWidth: itemStyles.borderBottomWidth,
                    borderRadius: itemStyles.borderRadius,
                    marginBottom: itemStyles.marginBottom
                },
                button: {
                    borderRadius: buttonStyles.borderRadius,
                    backgroundColor: buttonStyles.backgroundColor
                },
                body: {
                    padding: bodyStyles.padding
                }
            };
        }, { globalStyle, localStyle });
    }

    it.each(['flush', 'separated', 'minimal', 'boxed'])(
        'applies the global %s style identically to a component-level style',
        async (style) => {
            const globalStyles = await getAccordionStyles({ globalStyle: style });
            const localStyles = await getAccordionStyles({ localStyle: style });

            expect(globalStyles).toEqual(localStyles);
        }
    );

    it('applies the global separated accordion style to the container and items', async () => {
        const styles = await getAccordionStyles({ globalStyle: 'separated' });

        expect(styles.container.display).toBe('flex');
        expect(styles.container.gap).not.toBe('normal');
        expect(styles.container.borderTopWidth).toBe('0px');
        expect(styles.container.boxShadow).toBe('none');
        expect(styles.item.borderTopWidth).toBe('1px');
        expect(styles.item.borderRadius).not.toBe('0px');
    });

    it('lets a component-level style override the global accordion style', async () => {
        const styles = await getAccordionStyles({
            globalStyle: 'separated',
            localStyle: 'flush'
        });

        expect(styles.container.display).toBe('block');
        expect(styles.container.gap).toBe('normal');
        expect(styles.container.borderTopWidth).toBe('0px');
        expect(styles.container.boxShadow).toBe('none');
        expect(styles.item.borderTopWidth).toBe('0px');
        expect(styles.item.borderRadius).toBe('0px');
    });

    it('continues to support a component-level separated style', async () => {
        const styles = await getAccordionStyles({ localStyle: 'separated' });

        expect(styles.container.display).toBe('flex');
        expect(styles.container.gap).not.toBe('normal');
        expect(styles.container.borderTopWidth).toBe('0px');
        expect(styles.item.borderTopWidth).toBe('1px');
        expect(styles.item.borderRadius).not.toBe('0px');
    });

    it('uses the theme success foreground token for success buttons', async () => {
        const styles = await frame.evaluate(() => {
            const root = document.documentElement;
            const button = document.createElement('button');
            button.className = 'btn btn-success';
            button.textContent = 'Check Answer';
            document.body.append(button);

            root.style.setProperty('--color-success', '#29b45e');
            root.style.setProperty('--color-on-success', '#000000');
            const computed = getComputedStyle(button);
            const result = {
                backgroundColor: computed.backgroundColor,
                color: computed.color
            };

            button.remove();
            root.style.removeProperty('--color-success');
            root.style.removeProperty('--color-on-success');
            return result;
        });

        expect(styles.backgroundColor).toBe('rgb(41, 180, 94)');
        expect(styles.color).toBe('rgb(0, 0, 0)');
    });

    // ---- Branding: article header, on-secondary, hero ----------------------

    /**
     * Runs `reader` in the course frame with a theme-like <style> appended after
     * framework.css and theme.css (same cascade position as course/theme.css)
     * and optional root attributes, then removes both. Readers get
     * window.__ccToRgb (resolves any CSS color to [r, g, b] through a canvas)
     * and window.__ccRelativeColor (relative color syntax support).
     */
    async function withTheme(css, attrs, reader) {
        await frame.evaluate(({ css: themeCss, attrs: rootAttrs }) => {
            const root = document.documentElement;
            const previous = {};
            for (const [name, value] of Object.entries(rootAttrs)) {
                previous[name] = root.getAttribute(name);
                root.setAttribute(name, value);
            }
            const style = document.createElement('style');
            style.id = 'cc-test-theme';
            style.textContent = themeCss;
            document.head.append(style);
            window.__ccRestoreAttrs = previous;

            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            window.__ccToRgb = (color) => {
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = '#000';
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 1, 1);
                return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3));
            };
            window.__ccRelativeColor = CSS.supports('color', 'color(from red xyz-d65 x y z)');
        }, { css, attrs });

        try {
            return await frame.evaluate(reader);
        } finally {
            await frame.evaluate(() => {
                const root = document.documentElement;
                document.getElementById('cc-test-theme')?.remove();
                for (const [name, value] of Object.entries(window.__ccRestoreAttrs || {})) {
                    if (value === null) root.removeAttribute(name);
                    else root.setAttribute(name, value);
                }
                delete window.__ccRestoreAttrs;
                delete window.__ccToRgb;
                delete window.__ccRelativeColor;
            });
        }
    }

    const toLinear = (c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    const luminance = ([r, g, b]) => 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    const contrast = (a, b) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };

    function readHeader() {
        const toRgb = window.__ccToRgb;
        const header = document.querySelector('.course-header');
        if (!header) throw new Error('Course header was not rendered');
        const probe = document.createElement('div');
        probe.style.cssText = 'background: var(--bg-surface); color: var(--color-primary);';
        document.body.append(probe);
        const probeStyles = getComputedStyle(probe);
        const result = {
            layout: document.documentElement.getAttribute('data-layout'),
            bg: toRgb(getComputedStyle(header).backgroundColor),
            text: toRgb(getComputedStyle(header).color),
            surface: toRgb(probeStyles.backgroundColor),
            primary: toRgb(probeStyles.color)
        };
        probe.remove();
        return result;
    }

    it('keeps the article header default (surface background, primary text)', async () => {
        const header = await withTheme('', {}, readHeader);

        expect(header.layout).toBe('article');
        expect(header.bg).toEqual(header.surface);
        expect(header.text).toEqual(header.primary);
    });

    it('lets a :root theme override set the article header background and text', async () => {
        const header = await withTheme(
            ':root { --header-bg: rgb(12, 34, 56); --header-text: rgb(250, 240, 230); }',
            {},
            readHeader
        );

        expect(header.layout).toBe('article');
        expect(header.bg).toEqual([12, 34, 56]);
        expect(header.text).toEqual([250, 240, 230]);
    });

    it('keeps the traditional header default (primary background, white text)', async () => {
        const header = await withTheme('', { 'data-layout': 'traditional' }, readHeader);

        expect(header.bg).toEqual(header.primary);
        expect(header.text).toEqual([255, 255, 255]);
    });

    function readSecondaryFills() {
        const toRgb = window.__ccToRgb;
        const relativeColorSupported = window.__ccRelativeColor;
        const host = document.createElement('div');
        host.innerHTML = `
            <div class="drag-item" id="t-drag">Item</div>
            <div class="sequence-item" id="t-seq"><span class="item-text">Step</span></div>
            <div data-component="steps"><div class="step"><div class="step-number" id="t-step">1</div></div></div>
            <label class="checkbox-option"><input type="checkbox" checked><span class="checkbox-custom" id="t-check"></span></label>
            <div id="t-grad-end" style="background-color: var(--color-secondary-gradient-end)"></div>`;
        document.body.append(host);
        const color = (id, pseudo) => toRgb(getComputedStyle(document.getElementById(id), pseudo).color);
        const result = {
            relativeColorSupported,
            secondary: toRgb(getComputedStyle(document.getElementById('t-drag')).backgroundColor),
            gradientEnd: toRgb(getComputedStyle(document.getElementById('t-grad-end')).backgroundColor),
            stepBackground: getComputedStyle(document.getElementById('t-step')).backgroundImage,
            drag: color('t-drag'),
            sequence: color('t-seq'),
            step: color('t-step'),
            checkmark: color('t-check', '::after')
        };
        host.remove();
        return result;
    }

    function expectAccessibleOnSecondary(fills) {
        for (const key of ['drag', 'sequence', 'step', 'checkmark']) {
            expect(fills[key], key).toEqual(fills.drag);
            expect(contrast(fills[key], fills.secondary), key).toBeGreaterThanOrEqual(4.5);
        }
        // Step numbers: whole gradient, both ends (sRGB mixing between them only moves away from the text)
        expect(fills.stepBackground).toContain('gradient');
        expect(contrast(fills.step, fills.gradientEnd)).toBeGreaterThanOrEqual(4.5);
    }

    it('uses an accessible on-secondary foreground with the default palette (light and dark mode)', async () => {
        expectAccessibleOnSecondary(await withTheme('', {}, readSecondaryFills));
        expectAccessibleOnSecondary(await withTheme('', { 'data-theme': 'dark' }, readSecondaryFills));
    });

    it.each([
        ['light secondary', '#ffe066'],
        ['mid secondary', '#3b82f6'],
        ['dark secondary', '#1e3a8a']
    ])('picks an accessible on-secondary foreground for a %s', async (_label, secondary) => {
        const fills = await withTheme(`:root { --color-secondary: ${secondary}; }`, {}, readSecondaryFills);
        if (!fills.relativeColorSupported) return; // static fallback only covers the default palette
        expectAccessibleOnSecondary(fills);
    });

    it('lets a theme set --color-on-secondary directly', async () => {
        const fills = await withTheme(':root { --color-on-secondary: rgb(1, 2, 3); }', {}, readSecondaryFills);
        expect(fills.drag).toEqual([1, 2, 3]);
        expect(fills.checkmark).toEqual([1, 2, 3]);
    });

    function readHero() {
        const host = document.querySelector('#slide-container') || document.body;
        const make = (inner, style = '') => {
            const hero = document.createElement('div');
            hero.setAttribute('data-component', 'hero');
            hero.setAttribute('style', style);
            hero.innerHTML = `<div class="hero-content">${inner}</div>`;
            host.append(hero);
            return hero;
        };
        const short = make('<h1 class="hero-title">Hi</h1>');
        const tall = make('<h1 class="hero-title">Hi</h1><div style="height: 1400px"></div>');
        const custom = make('<h1 class="hero-title">Hi</h1>', '--hero-min-height: 200px');
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        const result = {
            viewportHeight: window.innerHeight,
            expectedMinHeight: Math.min(30 * rem, Math.max(16 * rem, 0.45 * window.innerHeight)),
            shortMinHeight: parseFloat(getComputedStyle(short).minHeight),
            tallClientHeight: tall.clientHeight,
            tallScrollHeight: tall.scrollHeight,
            customMinHeight: getComputedStyle(custom).minHeight
        };
        [short, tall, custom].forEach(el => el.remove());
        return result;
    }

    it('gives the hero a modest configurable min-height that never clips content', async () => {
        const hero = await withTheme('', {}, readHero);

        // clamp(16rem, 45vh, 30rem): below the old 60vh whenever the viewport is taller than 16rem / 0.6
        expect(hero.shortMinHeight).toBeCloseTo(hero.expectedMinHeight, 0);
        if (hero.viewportHeight * 0.6 > hero.expectedMinHeight) {
            expect(hero.shortMinHeight).toBeLessThan(hero.viewportHeight * 0.6);
        }
        expect(hero.tallScrollHeight).toBeLessThanOrEqual(hero.tallClientHeight + 1);
        expect(hero.customMinHeight).toBe('200px');
    });
});

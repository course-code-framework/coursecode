/**
 * E2E Test: Project dashboard
 *
 * The template has no outline, so the preview opens on the project dashboard.
 * The course must load when the author leaves it.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { launchBrowser, URL } from './helpers/setup.js';
import { getCurrentSlide, waitForReady } from './helpers/automation.js';

describe('Project dashboard', () => {
    let browser, page;

    beforeAll(async () => {
        browser = await launchBrowser();
        page = await browser.newPage();
    });

    afterAll(async () => {
        if (browser) await browser.close();
    });

    it('should open the course from the dashboard', async () => {
        await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForSelector('#outline-close-btn', { visible: true, timeout: 10000 });
        expect(await page.$eval('#stub-player-course-frame', frame => frame.getAttribute('src'))).toBeFalsy();

        await page.click('#outline-close-btn');
        const frame = await waitForReady(page);
        expect(await getCurrentSlide(frame)).toBeTruthy();
    });
});

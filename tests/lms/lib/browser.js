/** Chrome for the LMS tests. */
import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer-core';
import { WORK_DIR } from './paths.js';

const CHROME_PATHS = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'];

export async function launchBrowser() {
    const executablePath = CHROME_PATHS.find(candidate => candidate && fs.existsSync(candidate));
    if (!executablePath) throw new Error('Chrome not found. Set CHROME_PATH.');
    return puppeteer.launch({
        executablePath,
        // Tall enough for the course and the LMS page around it
        defaultViewport: { width: 1280, height: 1400 },
        args: [
            '--no-sandbox',
            '--window-size=1280,1400',
            // The LMS is on this machine, under the same name its containers use
            '--host-resolver-rules=MAP lms.test 127.0.0.1',
            '--disable-popup-blocking'
        ]
    });
}

/** Answers the course's "Leave site?" prompt with Leave, and logs page problems. */
export function watchPage(page, log) {
    page.on('dialog', dialog => dialog.accept().catch(() => {}));
    page.on('console', message => {
        if (['error', 'warn'].includes(message.type())) log.push(`${message.type()}: ${message.text()}`);
    });
    page.on('pageerror', error => log.push(`pageerror: ${error.message}`));
    page.on('requestfailed', request => log.push(`requestfailed: ${request.url()} ${request.failure()?.errorText}`));
}

/** Closes a tab or window as the learner does, with its unload events. */
export async function closePage(page) {
    const closed = new Promise(resolve => page.once('close', resolve));
    await page.close({ runBeforeUnload: true });
    await closed;
}

/** Saves a screenshot of every open page. */
export async function saveScreenshots(browser, name) {
    const directory = path.join(WORK_DIR, 'artifacts');
    fs.mkdirSync(directory, { recursive: true });
    const pages = (await Promise.all(browser.browserContexts().map(context => context.pages()))).flat();
    await Promise.all(pages.map((page, index) =>
        page.screenshot({ path: path.join(directory, `${name}-${index}.png`) }).catch(() => {})
    ));
}

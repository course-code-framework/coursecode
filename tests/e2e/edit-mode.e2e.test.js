/**
 * E2E: visual editing in a real browser, against a course of its own.
 *
 * jsdom has no execCommand, focus order or native undo, and never reloads the
 * page, so this drives the real preview: click, type, save, rebuild, restart.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { launchBrowser } from './helpers/setup.js';
import { waitForReady } from './helpers/automation.js';
import { getTemplatesVersion } from '../../lib/course-parser.js';

const REPO = process.cwd();
const PORT = parseInt(process.env.E2E_EDIT_PORT || '4871');
const BASE = `http://localhost:${PORT}`;
const PROJECT = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-edit-'));
const SLIDES = path.join(PROJECT, 'course', 'slides');

const CONFIG = `export const courseConfig = {
    metadata: { title: 'Edit Test', version: '1.0.0', language: 'en' },
    format: 'scorm2004',
    layout: 'article',
    structure: [
        { type: 'slide', id: 'intro', component: '@slides/lesson-one.js', title: 'Intro', engagement: { required: false } },
        { type: 'slide', id: 'second', component: '@slides/second.js', title: 'Second', engagement: { required: false } }
    ],
    navigation: { sidebar: { enabled: true } },
    environment: { automation: { enabled: true, disableBeforeUnloadGuard: true } }
};
`;

/** Three templates whose first paragraph has the same path, two with the same text */
const INTRO = `import { notes } from './shared/notes.js';

export const slide = {
    render() {
        const root = document.createElement('div');
        const first = document.createElement('section');
        const second = document.createElement('section');
        const third = document.createElement('section');
        first.innerHTML = \`<p>Repeated text</p>\`;
        second.innerHTML = \`<p>Repeated text</p><p>Other text</p>\`;
        third.innerHTML = \`<p class="lead \${1 > 0 ? 'on' : ''}">Dynamic class</p><p class="old">Weight 10&nbsp;kg</p>\`;
        root.append(first, second, third, notes());
        root.querySelector('.old').classList.add('added-by-script');
        return root;
    }
};
`;

const NOTES = `export function notes() {
    const box = document.createElement('aside');
    box.innerHTML = \`<p>Shared note</p>\`;
    return box;
}
`;

const SECOND = `export const slide = {
    render() {
        const root = document.createElement('div');
        root.innerHTML = \`<h2>Second slide</h2>\`;
        return root;
    }
};
`;

let server;
let browser;
let page;
let frame;
let dialogs;

const read = file => fs.readFileSync(path.join(SLIDES, file), 'utf8');
/** Whether a complete save replaced the original (a file is empty for a moment while it is written) */
const isSaved = (file, original) => ![original, ''].includes(read(file));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, message, timeout = 20000) {
    const end = Date.now() + timeout;
    for (;;) {
        const value = await Promise.resolve().then(check).catch(() => null); // The frame can be mid-reload
        if (value) return value;
        if (Date.now() > end) throw new Error(`Timed out: ${message}`);
        await sleep(100);
    }
}

async function startServer() {
    server = spawn(process.execPath, [path.join(REPO, 'lib', 'preview-server.js'), `--port=${PORT}`], {
        cwd: PROJECT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '' }
    });
    let output = '';
    server.stdout.on('data', data => { output += data; });
    server.stderr.on('data', data => { output += data; });
    await until(() => output.includes(`Open: ${BASE}`) || (server.exitCode !== null && Promise.reject()), 'server start', 60000)
        .catch(error => { throw new Error(`${error.message}\n${output}`); });
}

async function stopServer() {
    if (!server || server.exitCode !== null) return;
    const closed = new Promise(resolve => server.once('exit', resolve));
    server.kill('SIGTERM');
    await closed;
}

function writeSlides() {
    fs.mkdirSync(path.join(SLIDES, 'shared'), { recursive: true });
    fs.writeFileSync(path.join(SLIDES, 'lesson-one.js'), INTRO);
    fs.writeFileSync(path.join(SLIDES, 'shared', 'notes.js'), NOTES);
    fs.writeFileSync(path.join(SLIDES, 'second.js'), SECOND);
}

const courseFrame = () => page.frames().find(f => f.name() === 'stub-player-course-frame');
const texts = selector => courseFrame().$$eval(selector, els => els.map(el => el.textContent));

/** Wait until the course shows the given text, i.e. the rebuild has reached the page */
const untilShown = text => until(
    async () => (await texts('[data-edit-source]')).some(shown => shown.includes(text)), `"${text}" on the page`
);

async function findByText(selector, text, index = 0) {
    return until(async () => {
        const matches = [];
        for (const el of await courseFrame().$$(selector)) {
            if ((await el.evaluate(node => node.textContent)) === text) matches.push(el);
        }
        return matches[index];
    }, `${selector} "${text}"`);
}

async function typeOver(el, text) {
    await el.click();
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type(text);
}

const setEditMode = async on => {
    const active = await page.$eval('#stub-player-edit-mode-btn', button => button.classList.contains('active'));
    if (active !== on) await page.$eval('#stub-player-edit-mode-btn', button => button.click());
};

/** Mark the player page, to notice later whether it was replaced */
const markPage = () => page.evaluate(() => { window.__samePage = true; });
const isSamePage = () => page.evaluate(() => window.__samePage === true);

beforeAll(async () => {
    fs.cpSync(path.join(REPO, 'template'), PROJECT, { recursive: true });
    for (const dir of ['framework', 'schemas']) {
        fs.cpSync(path.join(REPO, dir), path.join(PROJECT, dir), { recursive: true });
    }
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(PROJECT, 'node_modules'), 'junction');
    fs.rmSync(SLIDES, { recursive: true });
    fs.writeFileSync(path.join(PROJECT, 'course', 'course-config.js'), CONFIG);
    writeSlides();
    await startServer();
    browser = await launchBrowser();
    page = await browser.newPage();
    page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.accept(); });
    await page.goto(`${BASE}/?headless`, { waitUntil: 'load' });
    frame = await waitForReady(page);
}, 120000);

afterAll(async () => {
    await browser?.close();
    await stopServer();
    fs.rmSync(PROJECT, { recursive: true, force: true });
});

beforeEach(async () => {
    dialogs = [];
    if (read('lesson-one.js') !== INTRO || read('shared/notes.js') !== NOTES) {
        await setEditMode(false);
        const changedAt = new Date().toISOString();
        writeSlides();
        await until(async () => {
            const build = await (await fetch(`${BASE}/__mcp/errors`)).json();
            return build.lastBuildSuccess && build.lastBuildTime > changedAt;
        }, 'rebuild');
        await sleep(1500); // The page reload, and a second build if one file was seen late
        const versions = [INTRO, NOTES].map(getTemplatesVersion);
        await until(async () => {
            const sources = await courseFrame().$$eval('[data-edit-source]', els => els.map(el => el.dataset.editSource));
            return sources.length > 1 && sources.every(source => versions.includes(source.split('@')[1]));
        }, 'original slides');
    }
    await setEditMode(true);
});

describe('saving a text edit', () => {
    it.each([[0, 'first'], [1, 'second']])('writes to the template that was clicked, not one that looks the same (%i)', async (index, name) => {
        await typeOver(await findByText('p', 'Repeated text', index), 'Changed');
        await page.keyboard.press('Enter');
        await until(() => isSaved('lesson-one.js', INTRO), 'save');
        expect(read('lesson-one.js')).toBe(INTRO.replace(`${name}.innerHTML = \`<p>Repeated text</p>`, `${name}.innerHTML = \`<p>Changed</p>`));
        expect(dialogs).toEqual([]);
        await untilShown('Changed');
    });

    it('writes to the file the element comes from', async () => {
        await typeOver(await findByText('p', 'Shared note'), 'New note');
        await (await findByText('p', 'Other text')).click(); // Clicking elsewhere saves
        await until(() => isSaved('shared/notes.js', NOTES), 'save');
        expect(read('shared/notes.js')).toBe(NOTES.replace('Shared note', 'New note'));
        expect(read('lesson-one.js')).toBe(INTRO);
    });

    it('saves edits made in quick succession, before the page is rebuilt', async () => {
        await typeOver(await findByText('p', 'Repeated text', 1), 'One');
        await typeOver(await findByText('p', 'Other text'), 'Two');
        await typeOver(await findByText('p', 'Repeated text', 0), 'Three');
        await page.keyboard.press('Enter');
        const expected = INTRO
            .replace('second.innerHTML = `<p>Repeated text</p>', 'second.innerHTML = `<p>One</p>')
            .replace('Other text', 'Two')
            .replace('first.innerHTML = `<p>Repeated text</p>', 'first.innerHTML = `<p>Three</p>');
        await until(() => read('lesson-one.js') === expected, 'all three saves');
        expect(dialogs).toEqual([]);
    });

    it('refuses to save over a slide that changed underneath', async () => {
        await typeOver(await findByText('p', 'Repeated text', 0), 'Mine');
        const changed = INTRO.replace('first.innerHTML = `', 'first.innerHTML = `<p>Added above</p>');
        fs.writeFileSync(path.join(SLIDES, 'lesson-one.js'), changed);
        await sleep(4000); // The rebuild must not throw the text away while it is being typed
        expect(await courseFrame().$eval('[contenteditable="true"]', el => el.textContent)).toBe('Mine');
        await page.keyboard.press('Enter');
        await until(() => dialogs.length, 'refusal');
        expect(dialogs[0]).toMatch(/lesson-one\.js has changed since this page was built[\s\S]*Mine/);
        expect(read('lesson-one.js')).toBe(changed);
        await untilShown('Added above');
    });
});

describe('undo and cancel', () => {
    it('undoes typing with Ctrl+Z and saves nothing when the text is back as it was', async () => {
        const el = await findByText('p', 'Other text');
        await el.click();
        await page.keyboard.type(' more');
        expect(await el.evaluate(node => node.textContent)).toBe('Other text more');
        await page.keyboard.down('Control');
        for (let i = 0; i < 5; i++) await page.keyboard.press('z');
        await page.keyboard.up('Control');
        expect(await el.evaluate(node => node.textContent)).toBe('Other text');
        await page.keyboard.press('Enter');
        await sleep(500);
        expect(read('lesson-one.js')).toBe(INTRO);
    });

    it('drops the edit on Escape and stays in edit mode; a second Escape leaves it', async () => {
        const el = await findByText('p', 'Other text');
        await typeOver(el, 'Discard me');
        await page.keyboard.press('Escape');
        expect(await el.evaluate(node => node.textContent)).toBe('Other text');
        const isActive = () => page.$eval('#stub-player-edit-mode-btn', button => button.classList.contains('active'));
        expect(await isActive()).toBe(true);
        await page.keyboard.press('Escape');
        expect(await isActive()).toBe(false);
        expect(read('lesson-one.js')).toBe(INTRO);
    });

    it('changes nothing when a text is only clicked', async () => {
        await (await findByText('p', 'Weight 10\u00a0kg')).click();
        await page.keyboard.press('Enter');
        await sleep(500);
        expect(read('lesson-one.js')).toBe(INTRO);
    });

    it('leaves arrow keys, space and shortcuts to the text', async () => {
        const el = await findByText('p', 'Other text');
        await el.click();
        for (const key of ['ArrowLeft', 'ArrowLeft', 'ArrowRight', 'Space']) await page.keyboard.press(key);
        await page.keyboard.press('Home');
        await page.keyboard.type('n?');
        expect(await el.evaluate(node => node.textContent.replace(/\u00a0/g, ' '))).toBe('n?Other tex t');
        await page.keyboard.press('Escape');
    });
});

describe('formatting and tags', () => {
    it('saves bold as <strong>', async () => {
        const el = await findByText('p', 'Other text');
        await el.click({ clickCount: 1 });
        await page.keyboard.down('Control');
        await page.keyboard.press('a');
        await page.keyboard.press('b');
        await page.keyboard.up('Control');
        await page.keyboard.press('Enter');
        await until(() => isSaved('lesson-one.js', INTRO), 'save');
        expect(read('lesson-one.js')).toBe(INTRO.replace('Other text', '<strong>Other text</strong>'));
    });

    it('keeps editing after a toolbar button is clicked', async () => {
        await (await findByText('p', 'Other text')).click();
        await (await courseFrame().waitForSelector('[data-cmd="italic"]')).click();
        await page.keyboard.type(' more');
        await page.keyboard.press('Enter');
        await until(() => isSaved('lesson-one.js', INTRO), 'save');
        expect(read('lesson-one.js')).toBe(INTRO.replace('Other text', 'Other text<em> more</em>'));
    });

    const editTag = async (el, change) => {
        await el.click();
        const button = await courseFrame().waitForSelector('.tag-edit-btn');
        await button.click();
        const input = await courseFrame().waitForSelector('.tag-input');
        await input.evaluate((node, [from, to]) => { node.value = node.value.replace(from, to); }, change);
        await (await courseFrame().waitForSelector('.tag-save-btn')).click();
    };

    it('saves a new tag and classes, without a class that a script added', async () => {
        await editTag(await findByText('p', 'Weight 10\u00a0kg'), ['p class="old', 'h3 class="new old']);
        const expected = INTRO.replace('<p class="old">Weight 10&nbsp;kg</p>', '<h3 class="new old">Weight 10&nbsp;kg</h3>');
        await until(() => read('lesson-one.js') === expected, 'tag save');
        await until(async () => (await texts('h3.new')).length === 1, 'new tag on the page');
        expect(dialogs).toEqual([]);
    });

    it('refuses to replace classes that code sets', async () => {
        await editTag(await findByText('p', 'Dynamic class'), ['lead', 'other']);
        await until(async () => /Code in the slide file/.test(await courseFrame().$eval('.tag-input', el => el.title)), 'error');
        expect(read('lesson-one.js')).toBe(INTRO);
        await page.keyboard.press('Escape');
    });
});

describe('preview server settings and restarts', () => {
    it('applies /__lms/configure to the open page', async () => {
        const configure = body => fetch(`${BASE}/__lms/configure`, { method: 'POST', body: JSON.stringify(body) });
        const getValue = element => page.evaluate(name => window.API_1484_11.GetValue(name), element);
        await configure({ learnerName: 'Ada Lovelace', strictMode: true });
        await until(async () => (await getValue('cmi.learner_name')) === 'Ada Lovelace', 'learner name on the page');
        expect(await page.evaluate(() => window.API_1484_11.SetValue('cmi.learner_name', 'x'))).toBe('false');
        await page.evaluate(() => window.API_1484_11.Commit(''));
        await sleep(500);
        const state = await (await fetch(`${BASE}/__lms/state`)).json();
        expect(state).toMatchObject({ strict: true, cmiData: { 'cmi.learner_name': 'Ada Lovelace' } });

        await fetch(`${BASE}/__lms/reset`, { method: 'POST' });
        await until(async () => (await getValue('cmi.learner_name')) === 'Preview User', 'default name again');
    });

    it('reloads by itself after a restart', async () => {
        await setEditMode(false);
        await markPage();
        await stopServer();
        await until(() => page.$('#stub-player-connection-notice'), 'notice');
        await startServer();
        await until(async () => !(await isSamePage()), 'page reload');
        await untilShown('Repeated text');
        expect(await page.$('#stub-player-connection-notice')).toBeNull();
    });

    it('keeps an unsaved edit over a restart, saves it, and only then reloads', async () => {
        await setEditMode(true);
        await markPage();
        await typeOver(await findByText('p', 'Repeated text', 1), 'Typed before');
        await stopServer();
        await page.keyboard.type(' and during');
        await startServer();
        await sleep(6000); // Reconnected by now
        expect(await isSamePage()).toBe(true);
        expect(await page.$eval('#stub-player-connection-notice', el => el.textContent)).toContain('restarted');
        await page.keyboard.press('Enter');
        const expected = INTRO.replace('second.innerHTML = `<p>Repeated text</p>', 'second.innerHTML = `<p>Typed before and during</p>');
        await until(() => read('lesson-one.js') === expected, 'save to the new server');
        await until(async () => !(await isSamePage()), 'page reload');
        await untilShown('Typed before and during');
        expect(dialogs).toEqual([]);
    });

    it('finishes a save that was made while the server was away', async () => {
        const el = await findByText('p', 'Repeated text', 0);
        await stopServer();
        await typeOver(el, 'Saved offline');
        await page.keyboard.press('Enter');
        await sleep(1500);
        expect(read('lesson-one.js')).toBe(INTRO);
        await startServer();
        await until(() => read('lesson-one.js').includes('first.innerHTML = `<p>Saved offline</p>'), 'late save');
        await untilShown('Saved offline');
        expect(dialogs).toEqual([]);
    });
});

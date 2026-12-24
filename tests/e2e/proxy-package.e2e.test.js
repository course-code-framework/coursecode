/**
 * The proxy package in a real browser: an LMS page, proxy.html on the LMS's
 * site and the course on another site, as in production, so the browser puts
 * the course in its own process. Judged by what the LMS server receives.
 *
 * PROXY_BROWSER=firefox runs it in a system Firefox (FIREFOX_PATH).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import JSZip from 'jszip';
import { build } from 'vite';
import { createProxyPackage } from '../../lib/build-packaging.js';
import { CHROME_PATH } from './helpers/setup.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const firefox = process.env.PROXY_BROWSER === 'firefox';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** An LMS that saves on Commit and Finish, also while its page is closing. */
const LMS_SCRIPT = `
(function () {
    var q = new URLSearchParams(location.search), key = q.get('key'), v12 = q.get('version') === '1.2';
    var x = new XMLHttpRequest(); x.open('GET', '/state?key=' + key, false); x.send();
    var data = JSON.parse(x.responseText), state = 0, error = '0', saves = 0;
    var STATUS = v12 ? 'cmi.core.lesson_status' : 'cmi.completion_status';
    if (!(STATUS in data)) data[STATUS] = v12 ? 'not attempted' : 'unknown';
    function save(finished) {
        navigator.sendBeacon('/save?key=' + key, JSON.stringify({ data: data, finished: finished, at: [performance.timeOrigin, ++saves] }));
    }
    function init() { if (state) { error = '101'; return 'false'; } state = 1; error = '0'; return 'true'; }
    function get(k) { error = '0'; if (k in data) return data[k]; if (!v12) error = '403'; return ''; }
    function set(k, value) { if (state !== 1) { error = '301'; return 'false'; } error = '0'; data[k] = value; return 'true'; }
    function commit() { if (state !== 1) { error = '301'; return 'false'; } error = '0'; save(false); return 'true'; }
    function finish() { if (state !== 1) { error = '301'; return 'false'; } state = 2; error = '0'; save(true); return 'true'; }
    var last = function () { return error; }, text = function () { return ''; };
    if (v12) window.API = { LMSInitialize: init, LMSGetValue: get, LMSSetValue: set, LMSCommit: commit, LMSFinish: finish, LMSGetLastError: last, LMSGetErrorString: text, LMSGetDiagnostic: text };
    else window.API_1484_11 = { Initialize: init, GetValue: get, SetValue: set, Commit: commit, Terminate: finish, GetLastError: last, GetErrorString: text, GetDiagnostic: text };
})();`;

describe('proxy package in a browser', () => {
    let browser;
    let server;
    let port;
    let courseBundle;
    let courseDown = false;
    const packages = {};
    const saved = new Map();
    const starts = []; // 'ready', or why the course could not start
    let count = 0;

    beforeAll(async () => {
        const output = await build({
            configFile: false, root: ROOT, logLevel: 'error',
            resolve: { alias: { '@xapi/cmi5': path.join(ROOT, 'node_modules/@xapi/cmi5/dist/Cmi5.esm.js') } },
            build: { write: false, minify: false, target: 'esnext', rollupOptions: { input: path.join(ROOT, 'tests/e2e/helpers/proxy-course.js'), output: { format: 'es', codeSplitting: false } } }
        });
        courseBundle = [output].flat()[0].output.find(chunk => chunk.type === 'chunk').code;

        const versionOf = url => url.searchParams.get('version');
        server = http.createServer((req, res) => {
            const url = new URL(req.url, 'http://x');
            const key = url.searchParams.get('key');
            const send = (body, type = 'text/html') => res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }).end(body);
            if (url.pathname === '/state') {
                // A SCORM 2004 LMS starts a new, empty attempt unless the last one was suspended
                const last = saved.get(key);
                const over = last?.finished && 'cmi.exit' in last.data && last.data['cmi.exit'] !== 'suspend';
                return send(JSON.stringify(last && !over ? last.data : {}), 'application/json');
            }
            if (url.pathname === '/save') {
                let body = '';
                req.setEncoding('utf8');
                req.on('data', part => { body += part; });
                req.on('end', () => {
                    // Beacons sent while a page closes can arrive out of order
                    const next = JSON.parse(body);
                    const [launch, number] = saved.get(key)?.at ?? [0, 0];
                    if (next.at[0] > launch || (next.at[0] === launch && next.at[1] > number)) saved.set(key, next);
                    res.writeHead(204).end();
                });
                return;
            }
            if (url.pathname === '/started') {
                let body = '';
                req.on('data', part => { body += part; });
                req.on('end', () => { starts.push(body); res.writeHead(204).end(); });
                return;
            }
            if (url.pathname === '/lms') {
                const folder = `/package/${versionOf(url)}/${url.searchParams.get('bridge')}`;
                return send(`<script>${LMS_SCRIPT}</script><iframe id="sco" style="width:90%;height:400px" src="${folder}/proxy.html"></iframe>`);
            }
            if (url.pathname === '/bye') return send('LMS course list');
            if (url.pathname.startsWith('/package/')) {
                const [version, bridge, file] = url.pathname.split('/').slice(2);
                const old = bridge === 'old' && file === 'scorm-bridge.js';
                return send(old ? read('tests/e2e/fixtures/scorm-bridge-0.6.0.js') : packages[version][file], file.endsWith('.js') ? 'text/javascript' : 'text/html');
            }
            if (url.pathname === '/course') {
                if (courseDown) return req.socket.destroy();
                return send(`<!DOCTYPE html><html><head><meta name="lms-format" content="scorm${versionOf(url)}-proxy"></head><body><script type="module" src="/course.js"></script></body></html>`);
            }
            if (url.pathname === '/course.js') return send(courseBundle, 'text/javascript');
            res.writeHead(404).end();
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        port = server.address().port;

        for (const version of ['1.2', '2004']) {
            const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coursecode-proxy-'));
            const zipPath = await createProxyPackage({
                rootDir: outputDir,
                config: { title: 'Proxy', version: '1.0.0', lmsFormat: `scorm${version}-proxy`, externalUrl: `http://cdn.test:${port}/course?version=${version}` }
            });
            const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
            packages[version] = {};
            for (const file of ['proxy.html', 'scorm-bridge.js', 'pipwerks.js']) packages[version][file] = await zip.file(file).async('string');
            fs.rmSync(outputDir, { recursive: true, force: true });
        }

        // Without Puppeteer's feature flags, which turn off the isolation and
        // the back/forward cache that real browsers have
        const flags = firefox ? [] : (await puppeteer.defaultArgs()).filter(arg => /^--(disable|enable)-features/.test(arg));
        browser = await puppeteer.launch(firefox
            ? { browser: 'firefox', executablePath: process.env.FIREFOX_PATH ?? '/usr/bin/firefox', headless: true, extraPrefsFirefox: { 'network.dns.localDomains': 'lms.test,cdn.test' } }
            : { executablePath: CHROME_PATH, headless: true, ignoreDefaultArgs: ['--disable-back-forward-cache', ...flags], args: ['--no-sandbox', '--host-resolver-rules=MAP *.test 127.0.0.1'] });
    });

    afterAll(async () => {
        await browser?.close();
        await new Promise(resolve => (server ? server.close(resolve) : resolve()));
    });

    async function open(version, { bridge = 'new', key = `k${++count}` } = {}) {
        const page = await browser.newPage();
        // The course is allowed to close without asking
        page.on('dialog', dialog => dialog.accept().catch(() => {}));
        await page.goto(`http://lms.test:${port}/lms?version=${version}&key=${key}&bridge=${bridge}`);
        const run = async expression => {
            for (let i = 0; i < 100; i++) {
                const frame = page.frames().find(item => item.url().includes('/course?'));
                const state = await frame?.evaluate(() => window.course && (window.course.ready || window.course.error)).catch(() => null);
                if (state === true) return frame.evaluate(expression);
                if (state) throw new Error(state);
                await sleep(100);
            }
            throw new Error('the course did not start');
        };
        return { page, key, run, lms: () => saved.get(key) };
    }

    async function leave({ page }, how) {
        if (how === 'close') await page.close({ runBeforeUnload: true });
        else await page.goto(`http://lms.test:${port}/bye`);
        await sleep(1200);
    }

    const EXIT = { 1.2: 'cmi.core.exit', 2004: 'cmi.exit' };
    const STATUS = { 1.2: 'cmi.core.lesson_status', 2004: 'cmi.completion_status' };

    for (const version of ['1.2', '2004']) {
        for (const how of ['close', 'navigate']) {
            it.each(['new', 'old'])(`SCORM ${version}: keeps the last change on ${how} (%s package)`, async bridge => {
                const course = await open(version, { bridge });
                await course.run('course.bookmark("p1"); course.note("early"); course.save()');
                await course.run('course.note("last")');
                await leave(course, how);
                const { data, finished } = course.lms();
                expect(finished).toBe(true);
                expect(data[EXIT[version]]).toBe('suspend');
                if (bridge === 'new') expect(data[STATUS[version]]).toBe('incomplete');
                // Older packages take window messages, which Firefox sends without waiting
                if (firefox && bridge === 'old') return;
                const again = await open(version, { bridge, key: course.key });
                expect(await again.run('course.savedNote')).toBe('last');
                expect(await again.run('course.resumed')).toBe('p1');
                await again.page.close();
            });
        }

        it(`SCORM ${version}: starts a new session, or says it can't, after the browser's Back`, async () => {
            const course = await open(version);
            await course.run('course.note("early"); course.save()');
            await course.page.evaluate(() => { window.location.href = '/bye'; });
            await sleep(1200);
            expect(course.lms().finished).toBe(true);
            const before = starts.length;
            await course.page.evaluate(() => { history.back(); }).catch(() => {});
            // A restored page whose session is over would go on without saving
            for (let i = 0; i < 80 && starts.length === before; i++) await sleep(100);
            expect(starts.length).toBeGreaterThan(before);
            await course.page.close();
        });

        it(`SCORM ${version}: a completed course is still completed when it is opened again`, async () => {
            const course = await open(version);
            await course.run('course.note("done"); course.complete(); course.exit()');
            await leave(course, 'navigate');
            const { data, finished } = course.lms();
            expect(finished).toBe(true);
            expect(data[STATUS[version]]).toBe('completed');
            expect(data[EXIT[version]]).toBe('suspend');
            const again = await open(version, { key: course.key });
            expect(await again.run('course.savedNote')).toBe('done');
            expect(await again.run('course.completion')).toBe('completed');
            await again.page.close();
        });
    }

    it('tells the learner when the course does not load, and tries again', async () => {
        courseDown = true;
        const course = await open('1.2');
        const proxy = course.page.frames().find(frame => frame.url().includes('/proxy.html'));
        await proxy.waitForFunction(() => document.querySelector('#notice:not([hidden])'), { timeout: 25000 });
        courseDown = false;
        await proxy.evaluate(() => { document.querySelector('#notice button').click(); });
        expect(await course.run('course.ready')).toBe(true);
        expect(await proxy.evaluate(() => document.querySelector('#notice').hidden)).toBe(true);
    }, 45000);
});

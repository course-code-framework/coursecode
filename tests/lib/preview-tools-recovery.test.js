/**
 * Regression tests: the preview server and the MCP's browser must survive bad
 * requests, restarts and failed starts, and must not serve outdated results.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { HeadlessBrowser } from '../../lib/headless-browser.js';
import { handleApiRoutes } from '../../lib/preview-routes-api.js';
import { previewExport } from '../../lib/preview-export.js';
import { getCourseTitle } from '../../lib/preview-server.js';
import { getCssCatalog, lintCourse } from '../../lib/authoring-api.js';

let originalCwd;
let root;

beforeEach(() => {
    originalCwd = process.cwd();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-preview-'));
    fs.mkdirSync(path.join(root, 'course', 'slides'), { recursive: true });
    process.chdir(root);
});

afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(root, { recursive: true, force: true });
});

describe('headless browser', () => {
    it('closes the browser when the preview does not load', async () => {
        const headless = new HeadlessBrowser();
        const close = vi.fn();
        headless._launch = async () => {
            headless.browser = { connected: true, close };
            throw new Error('Navigation timeout');
        };
        await expect(headless.launch(4173)).rejects.toThrow('Navigation timeout');
        expect(close).toHaveBeenCalledTimes(1);
        expect(headless.isRunning()).toBe(false);
    });

    it('reconnects and reloads after the preview process is killed', async () => {
        let connections = 0;
        const server = http.createServer((req, res) => {
            connections++;
            res.writeHead(200, { 'Content-Type': 'text/event-stream' });
            res.write('data: connected\n\n');
            if (connections === 1) setTimeout(() => res.destroy(), 20);
        });
        await new Promise(resolve => server.listen(0, 'localhost', resolve));
        const headless = new HeadlessBrowser();
        headless.port = server.address().port;
        headless._scheduleReload = vi.fn();
        try {
            headless._startReloadListener();
            await vi.waitFor(() => expect(headless._scheduleReload).toHaveBeenCalledTimes(1), { timeout: 5000 });
            expect(connections).toBe(2);
        } finally {
            await headless.shutdown();
            server.closeAllConnections();
            server.close();
        }
    });

    it('restores the viewport when a full page capture fails', async () => {
        const headless = new HeadlessBrowser();
        headless.browser = {};
        headless.evaluate = vi.fn();
        headless._ensureCourseFrame = vi.fn();
        headless.courseFrame = { evaluate: vi.fn().mockResolvedValue(3000) };
        headless.page = {
            setViewport: vi.fn().mockResolvedValue(),
            $: vi.fn().mockResolvedValue({ boundingBox: async () => ({ height: 720 }), screenshot: async () => { throw new Error('capture failed'); } })
        };
        await expect(headless.screenshot({ fullPage: true })).rejects.toThrow('capture failed');
        expect(headless.page.setViewport).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    });
});

describe('preview API routes', () => {
    async function get(url) {
        const res = { writeHead(status) { this.status = status; return this; }, end(body) { this.body = body; this.done = true; } };
        const ctx = {
            paths: { coursePath: path.join(root, 'course') },
            simpleMarkdownToHtml: text => text,
            findSlideById: (structure, id) => structure.find(item => item.id === id)
        };
        await handleApiRoutes(ctx, { method: 'GET', url, headers: {} }, res, url.split('?')[0]);
        await vi.waitFor(() => expect(res.done).toBe(true));
        return res;
    }

    it('answers 404 when a reference preview names a folder', async () => {
        fs.mkdirSync(path.join(root, 'course', 'references', 'converted'), { recursive: true });
        expect((await get('/__stub-player/ref-preview?file=.')).status).toBe(404);
    });

    it('finds slide settings for an id that needs URL encoding', async () => {
        fs.writeFileSync(path.join(root, 'course', 'course-config.js'),
            'export const courseConfig = { structure: [{ type: "slide", id: "año 1" }] };');
        expect((await get(`/__slide-config/${encodeURIComponent('año 1')}`)).status).toBe(200);
    });
});

it('reads a course title that contains quotes', () => {
    const configPath = path.join(root, 'course', 'course-config.js');
    fs.writeFileSync(configPath, 'export const courseConfig = { metadata: { title: "What\'s New" } };');
    expect(getCourseTitle(path.join(root, 'course'))).toBe('What\'s New');
    fs.writeFileSync(configPath, 'export const courseConfig = { metadata: { title: \'What\\\'s New\' } };');
    expect(getCourseTitle(path.join(root, 'course'))).toBe('What\'s New');
});

it('lints a course whose config logs to the console', async () => {
    fs.writeFileSync(path.join(root, 'course', 'course-config.js'), `
        console.log('building config');
        export const courseConfig = { metadata: { title: 'T' }, structure: [] };`);
    const result = await lintCourse();
    expect(JSON.stringify(result)).not.toContain('Failed to parse lint output');
}, 20000);

it('lists classes added to theme.css after the first lookup', () => {
    const themePath = path.join(root, 'course', 'theme.css');
    fs.writeFileSync(path.join(root, 'course', 'course-config.js'), 'export const courseConfig = {};');
    fs.writeFileSync(themePath, '.first-class { color: red; }');
    getCssCatalog({ search: 'first-class' });
    fs.writeFileSync(themePath, '.added-later { color: red; }');
    expect(JSON.stringify(getCssCatalog({ search: 'added-later' }))).toContain('added-later');
});

it('exports a preview of an LTI build with the full Review content as HTML', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.mkdirSync(path.join(root, 'dist'));
    fs.mkdirSync(path.join(root, 'framework'));
    fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(root, 'dist', 'index.html'), '<p>course</p>');
    fs.writeFileSync(path.join(root, 'dist', 'lti-tool-config.json'), '{"client_name":"My LTI course"}');
    fs.writeFileSync(path.join(root, 'course', 'course-config.js'),
        'export const courseConfig = { metadata: { title: "T" }, structure: [{ type: "slide", id: "intro", component: "@slides/intro.js" }] };');
    const paragraph = `<p>${'word '.repeat(12000)}ending</p>`; // more than 40 KB
    fs.writeFileSync(path.join(root, 'course', 'slides', 'intro.js'), `root.innerHTML = \`${paragraph}\`;`);
    try {
        await previewExport({ skipBuild: true, output: path.join(root, 'preview') });
    } finally {
        vi.restoreAllMocks();
    }
    const html = fs.readFileSync(path.join(root, 'preview', 'index.html'), 'utf-8');
    expect(html).toContain('My LTI course');
    expect(html).toContain('ending');
    expect(html).not.toContain('Export Summary');
});

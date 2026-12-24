/**
 * Persistent Headless Browser for MCP Runtime Tools
 * 
 * Manages a long-lived headless Chrome instance that loads the preview URL.
 * All runtime tools (state, navigate, interact, reset, screenshot) execute
 * directly in the browser via page.evaluate(), replacing the old WebSocket relay.
 * 
 * Uses puppeteer-core with an installed Chromium-based browser (Chrome, Edge,
 * Chromium, or Brave). When none is installed, downloads Chrome Headless Shell
 * once into the shared Puppeteer cache.
 */

import puppeteer, { PUPPETEER_REVISIONS } from 'puppeteer-core';
import {
    Browser,
    computeExecutablePath,
    detectBrowserPlatform,
    install
} from '@puppeteer/browsers';
import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';

/**
 * Find the Chrome executable on the current platform.
 * @returns {string|null} Path to Chrome or null if not found
 */
function findChrome() {
    // Allow explicit override
    if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
        return process.env.CHROME_PATH;
    }

    const platform = os.platform();
    const candidates = [];

    if (platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
            path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
        );
    } else if (platform === 'linux') {
        candidates.push(
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium-browser',
            '/usr/bin/chromium',
            '/snap/bin/chromium',
            '/usr/bin/microsoft-edge',
            '/usr/bin/brave-browser'
        );
    } else if (platform === 'win32') {
        const programFiles = process.env['PROGRAMFILES'] || 'C:\\Program Files';
        const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
        const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
        candidates.push(
            path.join(programFiles, 'Google/Chrome/Application/chrome.exe'),
            path.join(programFilesX86, 'Google/Chrome/Application/chrome.exe'),
            path.join(localAppData, 'Google/Chrome/Application/chrome.exe'),
            // Edge ships with Windows, so most machines have a usable browser
            path.join(programFilesX86, 'Microsoft/Edge/Application/msedge.exe'),
            path.join(programFiles, 'Microsoft/Edge/Application/msedge.exe'),
            path.join(programFiles, 'BraveSoftware/Brave-Browser/Application/brave.exe'),
            path.join(localAppData, 'BraveSoftware/Brave-Browser/Application/brave.exe')
        );
    }

    return candidates.find(p => fs.existsSync(p)) || null;
}

/**
 * Directory for downloaded browsers. Shared with Puppeteer's default cache so a
 * browser another Puppeteer tool already downloaded is reused.
 */
function getBrowserCacheDir() {
    return process.env.PUPPETEER_CACHE_DIR || path.join(os.homedir(), '.cache', 'puppeteer');
}

/**
 * Return the path to Chrome Headless Shell, downloading it on first use.
 * The build matches the one this puppeteer-core release is tested against.
 * @param {{ cacheDir?: string, log?: (message: string) => void }} [options]
 * @returns {Promise<string>} Executable path
 */
export async function ensureDownloadedBrowser({ cacheDir = getBrowserCacheDir(), log = message => console.error(message) } = {}) {
    const platform = detectBrowserPlatform();
    if (!platform) {
        throw new Error(`No downloadable browser for ${os.platform()} ${os.arch()}. Install Google Chrome or set CHROME_PATH.`);
    }
    const options = {
        browser: Browser.CHROMEHEADLESSSHELL,
        buildId: PUPPETEER_REVISIONS['chrome-headless-shell'],
        platform,
        cacheDir
    };
    const executablePath = computeExecutablePath(options);
    if (fs.existsSync(executablePath)) return executablePath;

    // stdout carries the MCP protocol, so progress goes to stderr
    log(`[coursecode] No Chrome, Edge, Chromium, or Brave found. Downloading Chrome Headless Shell ${options.buildId} (about 100 MB, one time) to ${cacheDir}...`);
    try {
        const installed = await install(options);
        log('[coursecode] Browser download complete.');
        return installed.executablePath;
    } catch (error) {
        throw new Error(
            `Could not download a browser for previews: ${error.message}\n` +
            'Install Google Chrome (https://www.google.com/chrome/) or set CHROME_PATH to a Chromium-based browser.',
            { cause: error }
        );
    }
}

/**
 * Persistent headless browser manager.
 * Singleton — one browser per MCP server session.
 */
class HeadlessBrowser {
    constructor() {
        this.browser = null;
        this.page = null;
        this.courseFrame = null;
        this.port = null;
        this.chromePath = null;
        this._sseReloadListener = null;
        this._reconnectTimer = null;
        this._reloadDebounceTimer = null;
        this._reloadInProgress = false;
        this._reloadQueued = false;
        this._resolveReload = null;
        this._stopped = false;
        this._consoleLogs = [];
        this._viewport = { width: 1280, height: 720 };
        /** @type {Promise<void>|null} Tracks an in-flight reload so tool calls wait for it */
        this._reloadPromise = null;
    }

    /**
     * Launch headless Chrome and navigate to the preview URL.
     * @param {number} port - Preview server port
     * @returns {Promise<void>}
     */
    async launch(port) {
        // A browser that crashed or failed to start still holds a reload listener
        await this.shutdown();
        try {
            await this._launch(port);
        } catch (error) {
            await this.shutdown();
            throw error;
        }
    }

    /** @private */
    async _launch(port) {
        this.port = port;
        this.chromePath = findChrome() || await ensureDownloadedBrowser();

        this._stopped = false;
        this.browser = await puppeteer.launch({
            executablePath: this.chromePath,
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-gpu',
                '--disable-dev-shm-usage',
                '--disable-extensions',
                '--no-first-run',
                '--mute-audio'
            ]
        });

        this.page = await this.browser.newPage();
        await this.page.setViewport(this._viewport);

        // Capture console warnings and errors
        this._consoleLogs = [];
        this.page.on('console', msg => {
            const type = msg.type();
            if (type === 'warning' || type === 'error') {
                this._consoleLogs.push({
                    type,
                    text: msg.text(),
                    time: new Date().toISOString()
                });
                // Cap buffer
                if (this._consoleLogs.length > 50) this._consoleLogs.shift();
            }
        });

        // Navigate to preview and wait for course to load
        await this._navigateToPreview();

        // Listen for SSE reload events to auto-refresh on rebuild
        this._startReloadListener();
    }

    /**
     * Navigate to the preview URL and locate the course iframe.
     * @private
     */
    async _navigateToPreview() {
        // Clear stale console errors from the previous page load.
        // The page.goto() below will trigger teardown console noise from the
        // dying page — we only want post-reload errors.
        this._consoleLogs = [];

        const url = `http://localhost:${this.port}?headless`;
        await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 3000 });

        // The course runs inside an iframe — find it
        await this._locateCourseFrame();
    }

    /**
     * Find and cache the course iframe reference.
     * The stub player loads the course at /course/index.html in an iframe.
     * @private
     */
    async _locateCourseFrame() {
        // Poll for the course frame — the iframe DOM element exists immediately
        // but its content (/course/index.html) loads asynchronously.
        const startTime = Date.now();
        const timeout = 3000;

        while (Date.now() - startTime < timeout) {
            const frames = this.page.frames();
            this.courseFrame = frames.find(f => f.url().includes('/course/'));
            if (this.courseFrame) break;
            await new Promise(r => setTimeout(r, 200));
        }

        if (!this.courseFrame) {
            throw new Error('Could not locate course iframe in preview page');
        }

        // Wait for the framework to fully initialize (NavigationActions.init() etc.)
        // CourseCodeAutomation exists early but .ready is set after full boot
        await this.courseFrame.waitForFunction(
            () => window.CourseCodeAutomation?.ready === true,
            { timeout: 30000 }
        );
    }

    /**
     * Listen for SSE reload events from the preview server.
     * When Vite rebuilds, refresh the headless browser.
     * @private
     */
    _startReloadListener() {
        const reloadUrl = `http://localhost:${this.port}/__reload`;

        const connect = (isReconnect = false) => {
            if (this._stopped) return;

            const req = http.get(reloadUrl, (res) => {
                // The preview was restarted, so the page may show an old build
                if (isReconnect) this._scheduleReload();

                res.on('data', async (chunk) => {
                    if (this._stopped) return;
                    const data = chunk.toString();
                    if (data.includes('data: reload')) this._scheduleReload();
                });

                // 'end' is not emitted when the preview process is killed
                res.on('close', () => {
                    if (this._stopped || this._sseReloadListener !== req) return;
                    this._reconnectTimer = setTimeout(() => connect(true), 1000);
                });
            });

            req.on('error', () => {
                if (this._stopped || this._sseReloadListener !== req) return;
                this._reconnectTimer = setTimeout(() => connect(isReconnect), 2000);
            });

            this._sseReloadListener = req;
        };

        connect();
    }

    /**
     * Coalesce rapid preview rebuild notifications into one browser reload.
     * If another event arrives while navigation is running, perform one more
     * debounced reload before releasing tool calls waiting on _reloadPromise.
     * @private
     */
    _scheduleReload() {
        if (this._stopped) return;

        if (!this._reloadPromise) {
            this._reloadPromise = new Promise(resolve => {
                this._resolveReload = resolve;
            });
        }

        if (this._reloadInProgress) {
            this._reloadQueued = true;
            return;
        }

        if (this._reloadDebounceTimer) clearTimeout(this._reloadDebounceTimer);
        this._reloadDebounceTimer = setTimeout(() => this._performScheduledReload(), 300);
    }

    /** @private */
    async _performScheduledReload() {
        this._reloadDebounceTimer = null;
        this._reloadInProgress = true;
        this._reloadQueued = false;

        try {
            await this._navigateToPreview();
        } catch (_e) {
            // A later SSE event will retry after the preview finishes rebuilding.
        } finally {
            this._reloadInProgress = false;
        }

        if (this._reloadQueued) {
            this._scheduleReload();
            return;
        }

        const resolveReload = this._resolveReload;
        this._reloadPromise = null;
        this._resolveReload = null;
        resolveReload?.();
    }

    /**
     * Execute a function in the course iframe's context.
     * This is how runtime tools call CourseCodeAutomation methods.
     * 
     * @param {Function} fn - Function to evaluate (receives window.CourseCodeAutomation)
     * @param {...*} args - Arguments to pass to the function
     * @returns {Promise<*>} Result of the function
     */
    async evaluate(fn, ...args) {
        this._ensureRunning();
        await this._ensureCourseFrame();
        return this.courseFrame.evaluate(fn, ...args);
    }

    /**
     * Execute a function in the main page context (stub player, NOT the course iframe).
     * Use this to access stub player state like cmiData, apiLog, errorLog.
     * 
     * @param {Function} fn - Function to evaluate in the parent page
     * @param {...*} args - Arguments to pass to the function
     * @returns {Promise<*>} Result of the function
     */
    async evaluateParent(fn, ...args) {
        this._ensureRunning();
        return this.page.evaluate(fn, ...args);
    }

    /**
     * Get and clear buffered console warnings/errors.
     * @returns {Array<{type: string, text: string, time: string}>}
     */
    getConsoleLogs() {
        const logs = this._consoleLogs.slice();
        this._consoleLogs = [];
        return logs;
    }

    /**
     * Set the headless browser viewport size.
     * Accepts either a dimensions object or a named breakpoint string.
     * The viewport persists until explicitly changed again.
     *
     * @param {object|string} sizeOrBreakpoint - {width, height} or breakpoint name
     * @returns {Promise<{width: number, height: number, breakpoint?: string}>} Applied viewport
     */
    async setViewport(sizeOrBreakpoint) {
        this._ensureRunning();

        let width, height, breakpointName;

        if (typeof sizeOrBreakpoint === 'string') {
            // Resolve breakpoint name dynamically from the running course
            breakpointName = sizeOrBreakpoint;
            await this._ensureCourseFrame();
            const bp = await this.courseFrame.evaluate((name) => {
                const bpManager = window.CourseCode?.breakpointManager;
                if (!bpManager) return null;
                const breakpoints = bpManager.getBreakpoints();
                return breakpoints.find(b => b.name === name) || null;
            }, breakpointName);

            if (!bp) {
                // Get available names for error message
                const available = await this.courseFrame.evaluate(() => {
                    const bpManager = window.CourseCode?.breakpointManager;
                    if (!bpManager) return [];
                    return bpManager.getBreakpoints().map(b => b.name);
                });
                throw new Error(
                    `Unknown breakpoint "${breakpointName}". ` +
                    `Available: ${available.join(', ')}`
                );
            }

            // Use the breakpoint's boundary width
            width = bp.maxWidth ?? bp.minWidth;
            // Landscape breakpoints scale from the 16:9 base (1280x720). Portrait
            // ones must be taller than wide: 3:4 for tablets, 9:16 for phones.
            const portraitRatio = breakpointName.startsWith('tablet') ? 4 / 3 : 16 / 9;
            height = Math.round(width * (breakpointName.endsWith('portrait') ? portraitRatio : 9 / 16));
        } else {
            width = sizeOrBreakpoint.width;
            height = sizeOrBreakpoint.height;
            if (!width || !height) {
                throw new Error('Viewport requires both width and height, or a breakpoint name string.');
            }
        }

        this._viewport = { width, height };
        await this.page.setViewport(this._viewport);
        // Brief settle for layout reflow
        await new Promise(resolve => setTimeout(resolve, 100));

        return { width, height, ...(breakpointName ? { breakpoint: breakpointName } : {}) };
    }

    /**
     * Get the current viewport dimensions.
     * @returns {{width: number, height: number}}
     */
    getViewport() {
        return { ...this._viewport };
    }

    /**
     * Take a screenshot of the current page.
     *
     * Two quality modes optimize for token efficiency:
     * - normal (default): JPEG@50 (~20-40KB) — quick layout checks
     * - detailed: JPEG@90 (~100-200KB) — close text/element inspection
     *
     * Neither mode changes the viewport. The screenshot captures at the
     * current viewport size. Use setViewport() to change viewport independently.
     *
     * fullPage captures the entire scrollable course content by screenshotting
     * the course iframe element directly (bypasses the stub player chrome).
     *
     * @param {object} options
     * @param {string} [options.slideId] - Navigate to this slide before screenshotting
     * @param {boolean} [options.fullPage=false] - Capture full scrollable content
     * @param {boolean} [options.detailed=false] - Higher JPEG quality for close inspection
     * @returns {Promise<{data: string, mimeType: string}>} Base64-encoded JPEG
     */
    async screenshot(options = {}) {
        this._ensureRunning();

        const { slideId, fullPage = false, detailed = false, scrollY } = options;

        // Quality-only presets — viewport is NOT changed
        const quality = detailed ? 90 : 50;

        // Navigate to specific slide if requested
        if (slideId) {
            await this.evaluate(async (id) => {
                await window.CourseCodeAutomation.goToSlide(id);
            }, slideId);
            // Wait for slide transition
            await new Promise(resolve => setTimeout(resolve, 500));
        }

        // Scroll within the course iframe if requested
        if (scrollY !== undefined && scrollY >= 0) {
            await this._ensureCourseFrame();
            await this.courseFrame.evaluate((y) => {
                const container = document.querySelector('#content')
                    || document.querySelector('.slide-content')
                    || document.querySelector('[class*="slide"]')
                    || document.documentElement;
                container.scrollTop = y;
            }, scrollY);
            await new Promise(resolve => setTimeout(resolve, 100));
        }

        // Navigation focuses the new slide's heading for keyboard and screen
        // reader users. Automation has no pointer input, so the browser shows
        // that focus as keyboard focus; clear it so captures match what mouse
        // and touch learners see.
        await this.evaluate(() => {
            const active = document.activeElement;
            if (active && active !== document.body && active.getAttribute('tabindex') === '-1') {
                active.blur();
            }
        });

        let screenshotBuffer;

        if (fullPage) {
            // For fullPage, measure the iframe content's full scrollable height,
            // temporarily expand the viewport so nothing is clipped, then screenshot.
            await this._ensureCourseFrame();
            const contentHeight = await this.courseFrame.evaluate(() => {
                const content = document.querySelector('#content');
                return Math.max(
                    content?.scrollHeight || 0,
                    document.body.scrollHeight,
                    document.documentElement.scrollHeight
                );
            });

            const iframeElement = await this.page.$('iframe');
            const iframeBox = await iframeElement?.boundingBox();
            const playerChromeHeight = Math.max(0, this._viewport.height - (iframeBox?.height || this._viewport.height));
            const fullHeight = Math.max(contentHeight + playerChromeHeight, this._viewport.height);
            try {
                await this.page.setViewport({ width: this._viewport.width, height: fullHeight });
                await new Promise(resolve => setTimeout(resolve, 200));

                if (iframeElement) {
                    screenshotBuffer = await iframeElement.screenshot({
                        type: 'jpeg',
                        quality
                    });
                } else {
                    screenshotBuffer = await this.page.screenshot({
                        type: 'jpeg',
                        quality,
                        fullPage: true
                    });
                }
            } finally {
                // Restore viewport height (fullPage temporarily expanded it)
                await this.page.setViewport(this._viewport);
            }
        } else {
            screenshotBuffer = await this.page.screenshot({
                type: 'jpeg',
                quality
            });
        }

        return {
            // Puppeteer >=22 returns Uint8Array, whose toString() ignores the
            // 'base64' argument — wrap in Buffer so encoding applies.
            data: Buffer.from(screenshotBuffer).toString('base64'),
            mimeType: 'image/jpeg'
        };
    }

    /**
     * Ensure the browser is running, throw if not.
     * @private
     */
    _ensureRunning() {
        if (!this.browser || !this.page) {
            throw new Error('Headless browser not running. Call launch() first.');
        }
    }

    /**
     * Ensure the course frame reference is still valid (survives page reloads).
     * @private
     */
    async _ensureCourseFrame() {
        // If an SSE-triggered reload is in progress, wait for it to finish.
        // This prevents tool calls from hitting a mid-reinitializing framework
        // ("NavigationActions not initialized" errors after file edits).
        if (this._reloadPromise) {
            await this._reloadPromise;
        }

        try {
            // Check that the frame is still attached AND the framework is ready.
            // The stub player (in-page JS) may reload the iframe before the Node-side
            // SSE handler sets _reloadPromise, so we must also verify readiness here.
            const ready = await this.courseFrame.evaluate(
                () => window.CourseCodeAutomation?.ready === true
            );
            if (!ready) {
                // Frame is attached but framework is reinitializing — wait for it
                await this._locateCourseFrame();
            }
        } catch (_e) {
            // Frame detached (page reloaded), re-locate it
            await this._locateCourseFrame();
        }
    }

    /**
     * Check if the browser is running.
     * @returns {boolean}
     */
    isRunning() {
        return this.browser !== null && this.browser.connected;
    }

    /**
     * Cleanly shut down the browser.
     */
    async shutdown() {
        this._stopped = true;

        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }

        if (this._reloadDebounceTimer) {
            clearTimeout(this._reloadDebounceTimer);
            this._reloadDebounceTimer = null;
        }

        this._reloadQueued = false;
        this._reloadInProgress = false;
        this._resolveReload?.();
        this._resolveReload = null;
        this._reloadPromise = null;

        if (this._sseReloadListener) {
            this._sseReloadListener.destroy();
            this._sseReloadListener = null;
        }

        const { browser } = this;
        this.browser = null;
        this.page = null;
        this.courseFrame = null;
        if (browser?.connected) await browser.close();
    }
}

// Singleton instance
const headless = new HeadlessBrowser();
export default headless;
export { HeadlessBrowser, findChrome };

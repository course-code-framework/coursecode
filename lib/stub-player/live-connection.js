/**
 * stub-player/live-connection.js - Connection between the open page and the preview server
 *
 * Follows builds and server restarts over Server-Sent Events. Reloads by itself,
 * but never while the page holds an edit that isn't in the course files yet.
 */

import { applyLmsSettings } from './lms-api.js';
import { hasUnsavedText } from './edit-mode.js';
import { collectEdits } from './edit-utils.js';

const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 5000;
const CHECK_EDITS_MS = 250;
/** Panel fields save themselves this long after typing at the latest */
const FIELD_SAVE_DELAY_MS = 1500;

const SAVE_ENDPOINTS = new Set([
    '/__edit', '/__edit-tag', '/__edit-interaction', '/__edit-assessment', '/__write', '/__theme-edit'
]);

const OTHER_COURSE_MESSAGE = 'The preview server at this address now shows another course. Edits on this page can\'t be saved.';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let config = {};
let unfinishedSaves = 0;
let lastFieldInput = -Infinity;
let uncommittedField = null;
let lastBuild = null;
let otherCourse = false;
let reloadingPage = false;
let reloadingCourse = false;

/** Whether the course frame holds typed text, or a save is on its way */
const isCourseBusy = () => unfinishedSaves > 0 || hasUnsavedText();

/** Whether a reload of the whole page would lose something the author typed */
export function hasUnsavedEdits() {
    if (isCourseBusy() || Date.now() - lastFieldInput < FIELD_SAVE_DELAY_MS) return true;
    if (uncommittedField && uncommittedField === document.activeElement) return true;
    return [...document.querySelectorAll('.edit-form')].some(form => {
        const popup = form.closest('#stub-player-interaction-editor');
        return (!popup || popup.classList.contains('visible')) && Object.keys(collectEdits(form)).length > 0;
    });
}

// =============================================================================
// SAVES
// =============================================================================

/**
 * Get the token of the server that answers now.
 * @returns {Promise<boolean>} true when saving again can work
 */
async function refreshSession(send) {
    const response = await send('/__session', { cache: 'no-store' });
    if (!response.ok) return false;
    const session = await response.json();
    if (session.courseId !== config.courseId) {
        showOtherCourse();
        return false;
    }
    if (!session.previewToken || session.previewToken === config.previewToken) return false;
    config.previewToken = session.previewToken;
    return true;
}

/** Send a save, and keep trying while the preview server is away */
async function save(send, input, init) {
    unfinishedSaves++;
    try {
        for (;;) {
            try {
                const response = await send(input, init);
                // A restarted server has a new token, and can even serve another course
                if (response.status === 403 && await refreshSession(send)) continue;
                return otherCourse ? Response.json({ error: OTHER_COURSE_MESSAGE }, { status: 409 }) : response;
            } catch {
                await wait(RETRY_MIN_MS);
            }
        }
    } finally {
        unfinishedSaves--;
    }
}

function keepSavesAcrossRestarts() {
    const send = window.fetch.bind(window);
    window.fetch = (input, init) => (
        SAVE_ENDPOINTS.has(input) && init?.method === 'POST' ? save(send, input, init) : send(input, init)
    );
    document.addEventListener('input', ({ target }) => {
        if (target.closest?.('.edit-form')) return;
        lastFieldInput = Date.now();
        uncommittedField = target;
    }, true);
    document.addEventListener('change', () => {
        lastFieldInput = Date.now();
        uncommittedField = null;
    }, true);
}

// =============================================================================
// RELOADS
// =============================================================================

async function reloadCourse() {
    if (reloadingCourse) return;
    reloadingCourse = true;
    while (isCourseBusy()) await wait(CHECK_EDITS_MS);
    reloadingCourse = false;
    if (reloadingPage) return;
    console.log('[Live Reload] Rebuilding complete, reloading course...');
    // Clear error log before reload to prevent stale errors
    window.stubPlayer?.clearErrors?.();
    document.getElementById('stub-player-course-frame')?.contentWindow?.location.reload();
}

/** The page belongs to a server that is gone: replace it once nothing would be lost */
async function reloadPage() {
    if (reloadingPage) return;
    reloadingPage = true;
    while (hasUnsavedEdits() && !otherCourse) await wait(CHECK_EDITS_MS);
    reloadingPage = false;
    if (!otherCourse) window.location.reload();
}

function showOtherCourse() {
    otherCourse = true;
    showNotice('other-course', OTHER_COURSE_MESSAGE);
}

function handleServerState({ serverId, courseId, build, lmsSettings }) {
    if (courseId !== config.courseId) {
        // Nothing here can be saved to the other course, so only the author can decide
        if (hasUnsavedEdits()) showOtherCourse();
        else window.location.reload();
        return;
    }
    otherCourse = false;
    if (serverId !== config.serverId) {
        if (hasUnsavedEdits()) {
            showNotice('restarted', 'The preview server restarted. This page reloads when your edits are saved or cancelled.');
        }
        reloadPage();
        return;
    }
    hideNotice();
    applyLmsSettings(lmsSettings);
    if (lastBuild && build !== lastBuild) reloadCourse();
    lastBuild = build;
}

/** Keep listening for as long as the page is open */
function connect(retryDelay = RETRY_MIN_MS) {
    const events = new EventSource('/__reload');
    events.addEventListener('preview', event => {
        retryDelay = RETRY_MIN_MS;
        handleServerState(JSON.parse(event.data));
    });
    events.onerror = () => {
        events.close();
        showNotice('disconnected', 'The preview server is not running. This page reconnects by itself and keeps your unsaved edits.');
        setTimeout(() => connect(Math.min(retryDelay * 1.5, RETRY_MAX_MS)), retryDelay);
    };
}

// =============================================================================
// NOTICE
// =============================================================================

function showNotice(kind, message) {
    let notice = document.getElementById('stub-player-connection-notice');
    if (!notice) {
        notice = document.createElement('div');
        notice.id = 'stub-player-connection-notice';
        notice.setAttribute('role', 'status');
        document.body.appendChild(notice);
    }
    if (notice.dataset.kind === kind) return;
    notice.dataset.kind = kind;
    notice.textContent = message;
    if (kind === 'disconnected') return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Reload now';
    button.addEventListener('click', () => window.location.reload());
    notice.appendChild(button);
}

function hideNotice() {
    document.getElementById('stub-player-connection-notice')?.remove();
}

export function startLiveConnection() {
    config = window.STUB_CONFIG;
    keepSavesAcrossRestarts();
    // After load, or the browser reports the stream as interrupting the page load
    if (document.readyState === 'complete') connect();
    else window.addEventListener('load', () => connect());
}

/**
 * @file cmi5-driver.js
 * @description cmi5 driver implementation using @xapi/cmi5 package.
 * Extends HttpDriverBase for shared mock state, suspend data, and semantic interface.
 *
 * The @xapi/cmi5 package handles:
 * - Authentication via fetch URL
 * - Launch data retrieval
 * - cmi5-defined statements (Initialized, Completed, Passed, Failed, Terminated)
 * - Statement timing and duration calculations
 *
 * This driver adds:
 * - xAPI statement methods (objectives, interactions, assessments, slides)
 * - suspend_data persistence via xAPI State API
 * - Bookmark persistence via xAPI State API
 * - Emergency save via authenticated keepalive fetch
 */

import { HttpDriverBase } from './http-driver-base.js';
import { eventBus } from '../core/event-bus.js';
import { logger } from '../utilities/logger.js';
import { createUuid } from '../utilities/utilities.js';

// @xapi/cmi5 is dynamically imported in initialize() to avoid bundling for non-cmi5 builds

// State document IDs for xAPI State API
const STATE_ID_SUSPEND_DATA = 'https://w3id.org/xapi/cmi5/state/suspend_data';
const STATE_ID_BOOKMARK = 'https://w3id.org/xapi/cmi5/state/bookmark';

// cmi5-defined statement vocabulary (mirrors @xapi/cmi5) for unload-time statements
const CMI5_CATEGORY = { id: 'https://w3id.org/xapi/cmi5/context/categories/cmi5' };
const MOVE_ON_CATEGORY = { id: 'https://w3id.org/xapi/cmi5/context/categories/moveon' };
const MASTERY_SCORE_EXTENSION = 'https://w3id.org/xapi/cmi5/context/extensions/masteryscore';
const LIFECYCLE_VERBS = {
    completed: { id: 'http://adlnet.gov/expapi/verbs/completed', display: { 'en-US': 'completed' } },
    passed: { id: 'http://adlnet.gov/expapi/verbs/passed', display: { 'en-US': 'passed' } },
    failed: { id: 'http://adlnet.gov/expapi/verbs/failed', display: { 'en-US': 'failed' } },
    terminated: { id: 'http://adlnet.gov/expapi/verbs/terminated', display: { 'en-US': 'terminated' } }
};

// Browsers cap the combined body size of in-flight keepalive requests at 64KiB.
const KEEPALIVE_BUDGET_BYTES = 60 * 1024;

// Outcome delivery: the LRS must not hold up saving or leaving. The timeout
// keeps a commit or exit within the limits in lms-connection.js.
const STATEMENT_TIMEOUT_MS = 4000;
const OUTCOME_RETRY_BASE_MS = 2000;
const OUTCOME_RETRY_MAX_MS = 60000;
const EXIT_RETRY_MS = 1000;
const DETAIL_BATCH_SIZE = 50;
const RETURN_NOTICE_MS = 6000;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function byteLength(text) {
    return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length * 3;
}

function httpStatus(error) {
    const status = error?.response?.status ?? error?.status;
    return Number.isInteger(status) ? status : null;
}

/** The LMS understood the statement and refused it, as it does with a duplicate. */
function isClientRejection(error) {
    const status = httpStatus(error);
    // 401, 408 and 429 say nothing about the statement itself
    return status >= 400 && status < 500 && ![401, 408, 429].includes(status);
}

/** No answer from the LRS itself, so the statement may have been recorded. */
function isDeliveryUnknown(error) {
    return [null, 502, 504].includes(httpStatus(error));
}

function sanitizeInitializationMessage(message) {
    return String(message || 'Unknown cmi5 initialization error')
        .replace(/(https?:\/\/[^\s?#]+)\?[^\s)]+/gi, '$1?[redacted]')
        .replace(/(Basic\s+)[A-Za-z0-9+/=._-]+/gi, '$1[redacted]');
}

/**
 * Classify cmi5 initialization failures without exposing launch credentials.
 * Only explicit token-expiry errors are treated as an expired session; generic
 * HTTP 400 and network/fetch failures remain actionable initialization errors.
 */
export function classifyCmi5InitializationError(error) {
    const status = error?.response?.status ?? error?.status ?? null;
    const code = error?.code || null;
    const message = sanitizeInitializationMessage(error?.message);
    const explicitlyExpired = /(?:fetch|token|credential).{0,50}(?:expired|already used|invalid)|(?:expired|already used|invalid).{0,50}(?:fetch|token|credential)/i.test(message);
    const networkFailure = code === 'ERR_NETWORK' ||
        code === 'ECONNABORTED' ||
        /failed to fetch|network error|cors|load failed/i.test(message);

    if (explicitlyExpired) {
        return {
            category: 'session_expired',
            status,
            code,
            message: 'Your session has expired. Please return to the learning management system to resume this course.',
            userFacing: true,
        };
    }

    if (networkFailure) {
        return {
            category: 'network',
            status,
            code,
            message: 'Unable to contact the LMS cmi5 service. Check the LMS launch endpoint, CORS policy, and network connectivity.',
            userFacing: false,
        };
    }

    if (status === 401 || status === 403) {
        return {
            category: 'authentication',
            status,
            code,
            message: `The LMS rejected cmi5 authentication (HTTP ${status}).`,
            userFacing: false,
        };
    }

    if (status) {
        return {
            category: 'http',
            status,
            code,
            message: `The LMS rejected cmi5 initialization (HTTP ${status}): ${message}`,
            userFacing: false,
        };
    }

    return {
        category: 'unknown',
        status,
        code,
        message,
        userFacing: false,
    };
}

/** Return a safe cmi5 return URL, or null for invalid/non-web protocols. */
export function getSafeCmi5ReturnUrl(value) {
    if (!value || typeof value !== 'string') return null;

    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
        return null;
    }
}

// =============================================================================
// cmi5 Driver Class
// =============================================================================

export class Cmi5Driver extends HttpDriverBase {
    constructor() {
        super();
        this._cmi5 = null; // @xapi/cmi5 instance

        // Track what statements we've sent (persisted for resume)
        this._sentComplete = false;
        this._sentResult = false;
        this._sentSuccessStatus = null;
        this._resultSentThisSession = false;
        this._outcomeFlush = null;
        this._outcomeRetryTimer = null;
        this._outcomeRetryDelayMs = OUTCOME_RETRY_BASE_MS;
        this._unansweredSends = new Map(); // verb -> promise of a send that timed out
        this._resultSkipLogged = null;

        // Outcome statements built in this session: verb -> { score, statement }.
        // A resend repeats the same statement, so an LRS that did store the first
        // one, but whose answer was lost, doesn't record the outcome twice.
        this._outcomeStatements = new Map();

        // Detail statements waiting to be sent: { statement, resolve, reject }
        this._detailQueue = [];
        this._isSendingDetails = false;

        // A result was scored that no Passed/Failed has reported yet. The success
        // status alone can't tell: it is "failed" before and after another failed
        // attempt, and is re-reported without one.
        this._resultPending = false;
        this._onAssessmentSubmitted = () => this._markResultPending();

        // Outcome statements whose delivery could not be confirmed (sent during
        // an unload, or never answered): { complete, completeId, result, score,
        // resultId }. The next launch looks the ids up. If the LMS rejects a resend
        // as a duplicate, it is treated as already recorded.
        this._unconfirmedOutcomes = null;
    }

    // =========================================================================
    // Interface Implementation
    // =========================================================================

    getFormat() {
        return 'cmi5';
    }

    getCapabilities() {
        return {
            supportsObjectives: true,    // via suspend_data
            supportsInteractions: true,  // via suspend_data
            supportsComments: true,      // via suspend_data and xAPI statements
            supportsEmergencySave: true,
            maxSuspendDataBytes: 0,      // unlimited (LRS-dependent)
            asyncCommit: true,
            isSingleUseLaunch: !this._mock
        };
    }

    /**
     * Initializes the cmi5 connection.
     */
    async initialize() {
        if (this._isConnected) {
            return true;
        }
        this._connectLearnerEvents();

        // Check for cmi5 dev API (stub player or standalone preview)
        // Search current window and parent frame (stub player injects on parent)
        // Try/catch guards against DOMException in cross-origin iframes
        let devApi = typeof window !== 'undefined' && window.cmi5;
        if (!devApi && typeof window !== 'undefined' && window.parent !== window) {
            try { devApi = window.parent.cmi5; } catch (_e) { /* cross-origin parent */ }
        }
        if (devApi) {
            logger.info('[Cmi5Driver] Using cmi5 development API');
            this._mock = true;
            this._devApi = devApi;
            this._devApi.initialize();
            this._loadMockState();
            this._isConnected = true;
            this._logMockStatement('initialized', { verb: 'initialized' });
            return true;
        }

        // Check for cmi5 launch parameters
        if (!this._hasLaunchParameters()) {
            if (import.meta.env.DEV) {
                logger.info('[Cmi5Driver] No cmi5 launch parameters. Using localStorage mock.');
                this._mock = true;
                this._loadMockState();
                this._isConnected = true;
                this._logMockStatement('initialized', { verb: 'initialized' });
                return true;
            }
            throw new Error('[Cmi5Driver] No cmi5 launch parameters detected. Expected fetch, endpoint, actor, registration, and activityId URL parameters.');
        }

        // Production mode: dynamically import @xapi/cmi5
        try {
            const Cmi5Module = await import('@xapi/cmi5');
            const Cmi5 = Cmi5Module.default || Cmi5Module.Cmi5 || Cmi5Module;

            if (!Cmi5 || typeof Cmi5 !== 'function') {
                throw new Error('Failed to load Cmi5 class from @xapi/cmi5 module');
            }

            if (typeof Cmi5.instance !== 'undefined') {
                this._cmi5 = Cmi5.instance;
            } else if (typeof Cmi5.isCmiAvailable !== 'undefined' && Cmi5.isCmiAvailable) {
                this._cmi5 = new Cmi5();
            } else {
                this._cmi5 = new Cmi5(this._getLaunchParametersFromURL());
            }

            this._requireAuthToken();
            await this._cmi5.initialize();
            this._dropEmptyMasteryScore();
            await this._prefetchState();
            await this._confirmOutcomes();

            this._isConnected = true;
            logger.debug('[Cmi5Driver] Initialized via @xapi/cmi5');
            return true;

        } catch (error) {
            if (import.meta.env.DEV) {
                logger.warn('[Cmi5Driver] @xapi/cmi5 unavailable, using mock mode:', error.message);
                this._mock = true;
                this._loadMockState();
                this._isConnected = true;
                return true;
            }

            const diagnostic = classifyCmi5InitializationError(error);
            const logContext = {
                domain: 'cmi5',
                operation: 'initialize',
                category: diagnostic.category,
                status: diagnostic.status,
                code: diagnostic.code,
                userFacing: diagnostic.userFacing,
            };

            if (diagnostic.userFacing) {
                logger.warn('[Cmi5Driver] Session expired during initialization', logContext);
            } else {
                logger.error('[Cmi5Driver] Initialization failed', logContext);
            }

            const initializationError = new Error(`[Cmi5Driver] ${diagnostic.message}`);
            initializationError.code = diagnostic.code;
            initializationError.httpStatus = diagnostic.status;
            initializationError.cmi5Category = diagnostic.category;
            if (diagnostic.userFacing) {
                initializationError.isSessionExpired = true;
                initializationError.userFacing = true;
            }
            throw initializationError;
        }
    }

    /**
     * Terminates the cmi5 session.
     */
    async terminate() {
        if (!this._isConnected || this._isTerminated) {
            return true;
        }

        if (this._mock) {
            return this._terminateMock();
        }

        clearTimeout(this._outcomeRetryTimer);
        this._outcomeRetryTimer = null;

        // State and outcome failures are logged but must never prevent the
        // Terminated statement: without it the LMS keeps the session open.
        // (StateManager commits before this, and blocks the exit if that fails.)
        let persistError = null;
        try {
            await this._persistState();
        } catch (error) {
            persistError = error;
            logger.error('[Cmi5Driver] Failed to persist state before termination:', error);
        }

        const areOutcomesDelivered = await this._tryTwice(() => this._flushOutcomeStatements({ final: true }), 'outcome statements');
        if (!areOutcomesDelivered) eventBus.emit('lms:gradePending', { final: true });

        // Also records which outcomes are still unconfirmed
        if (this._bookmarkDirty || this._suspendDataDirty) {
            try {
                await this._persistState();
                persistError = null;
            } catch (error) {
                logger.error('[Cmi5Driver] Retry of state persistence before termination failed:', error);
            }
        }

        const returnURL = this._cmi5.getLaunchData?.()?.returnURL || null;
        const isTerminatedSent = await this._tryTwice(() => this._sendOnce('terminated', () => this._cmi5.terminate()), 'Terminated');
        if (!isTerminatedSent && persistError) {
            throw new Error(`[Cmi5Driver] Termination failed: ${persistError.message}`);
        }
        // With the state saved the learner can leave: an LMS that got no
        // Terminated closes the session as Abandoned on the next launch.
        this._isTerminated = true;
        if (areOutcomesDelivered) {
            this._navigateToReturnUrl(returnURL);
        } else {
            setTimeout(() => this._navigateToReturnUrl(returnURL), RETURN_NOTICE_MS);
        }
        return true;
    }

    /**
     * Makes a last attempt, and another shortly after unless the LRS isn't answering.
     * @returns {Promise<boolean>} True if one succeeded
     */
    async _tryTwice(send, label) {
        for (let isRetry = false; ; isRetry = true) {
            try {
                await send();
                return true;
            } catch (error) {
                logger.error(`[Cmi5Driver] Could not send ${label} before leaving`, {
                    domain: 'cmi5', operation: 'terminate', error: error?.message
                });
                if (isRetry || error?.isStatementTimeout) return false;
                await delay(EXIT_RETRY_MS);
            }
        }
    }

    /**
     * Sends a Failed that waits for the end of the session, before a course
     * restart erases it. A restart ends the session.
     */
    async reportHeldResult() {
        if (this._mock) return;
        await this._tryTwice(() => this._flushOutcomeStatements({ final: true }), 'outcome statements');
    }

    /** Learns about attempts from courses that have no scoring configured. */
    _connectLearnerEvents() {
        eventBus.off('assessment:submitted', this._onAssessmentSubmitted);
        eventBus.on('assessment:submitted', this._onAssessmentSubmitted);
    }

    _markResultPending() {
        this._resultPending = true;
        this._bookmarkDirty = true;
        if (this._mock) this._saveMockState();
    }

    /**
     * Emergency save using authenticated keepalive requests for page unload scenarios.
     */
    emergencySave() {
        if (this._mock || this._isTerminated) {
            if (this._mock) {
                this._saveMockState();
            }
            return;
        }

        if (!this._cmi5) {
            logger.warn('[Cmi5Driver] emergencySave called but cmi5 not initialized');
            return;
        }

        const params = this._cmi5.getLaunchParameters();
        if (!params) {
            logger.warn('[Cmi5Driver] emergencySave: No launch parameters available');
            return;
        }

        const endpoint = params.endpoint?.replace(/\/$/, '');
        const authToken = this._cmi5.getAuthToken?.();
        if (!endpoint || !authToken) {
            logger.warn('[Cmi5Driver] Emergency save unavailable because the authenticated LRS connection is incomplete', {
                domain: 'cmi5',
                operation: 'emergencySave',
                hasEndpoint: Boolean(endpoint),
                hasAuthToken: Boolean(authToken)
            });
            return;
        }
        const registration = params.registration;
        const activityId = encodeURIComponent(params.activityId);
        const agent = encodeURIComponent(JSON.stringify(params.actor));
        const stateUrl = stateId =>
            `${endpoint}/activities/state?stateId=${encodeURIComponent(stateId)}&activityId=${activityId}&agent=${agent}&registration=${registration}`;

        // In sending order. Terminated goes last: an LMS refuses anything after
        // it, state included. The priority is the share of the keepalive budget:
        // the outcomes first, suspend_data (the largest) last.
        const { statements, outcomes } = this._buildUnloadStatements(params);
        const requests = [];
        // Not together with the outcomes, which one refused statement would hold up
        const details = this._detailQueue.splice(0).map(({ statement }) => statement);
        if (details.length) {
            requests.push({ priority: 3, label: 'detail statements', method: 'POST', url: `${endpoint}/statements`, body: JSON.stringify(details) });
        }
        if (outcomes.complete || outcomes.result) {
            this._unconfirmedOutcomes = outcomes;
            this._bookmarkDirty = true;
        }
        if (this._bookmarkDirty) {
            requests.push({ priority: 2, label: 'bookmark', method: 'PUT', url: stateUrl(STATE_ID_BOOKMARK), body: JSON.stringify(this._bookmarkState()) });
        }
        if (this._suspendDataDirty && this._suspendDataCache !== null) {
            requests.push({ priority: 4, label: 'suspend_data', method: 'PUT', url: stateUrl(STATE_ID_SUSPEND_DATA), body: JSON.stringify(this._suspendDataCache) });
        }
        requests.push({ priority: 1, label: 'statements', method: 'POST', url: `${endpoint}/statements`, body: JSON.stringify(statements) });

        let budget = KEEPALIVE_BUDGET_BYTES;
        const withinBudget = new Set();
        for (const request of [...requests].sort((a, b) => a.priority - b.priority)) {
            const size = byteLength(request.body);
            if (size <= budget) {
                budget -= size;
                withinBudget.add(request);
            } else {
                logger.warn(`[Cmi5Driver] Emergency save: ${request.label} (${size} bytes) exceeds the remaining keepalive budget; sending without keepalive`);
            }
        }
        for (const request of requests) {
            const { label, method, url, body } = request;
            this._sendAuthenticatedUnloadRequest({ label, method, url, body, authToken, keepalive: withinBudget.has(request) });
        }

        // Terminated has been sent; nothing more may be sent in this session.
        this._isTerminated = true;
    }

    /**
     * Builds the cmi5-defined statements still owed at unload, ending with
     * Terminated. Mirrors the @xapi/cmi5 statement shapes.
     * @returns {{ statements: object[], outcomes: { complete: boolean, completeId?: string, result: string|null, score?: number|null, resultId?: string } }}
     */
    _buildUnloadStatements(params) {
        const launchData = this._cmi5.getLaunchData?.() || {};
        const initializedAt = this._cmi5.getInitializedDate?.();
        const elapsedMs = initializedAt ? Date.now() - new Date(initializedAt).getTime() : 0;
        const duration = `PT${Math.max(0, elapsedMs / 1000).toFixed(2)}S`;
        const masteryScore = this._getMasteryScore();
        const statements = [];
        const outcomes = { complete: false, result: null };
        const lifecycle = (verb, result, extra = {}) => {
            const base = launchData.contextTemplate || {};
            return {
                id: createUuid(),
                actor: params.actor,
                timestamp: new Date().toISOString(),
                verb: LIFECYCLE_VERBS[verb],
                object: { objectType: 'Activity', id: params.activityId },
                result: { ...result, duration },
                context: {
                    ...base,
                    registration: params.registration,
                    contextActivities: {
                        ...(base.contextActivities || {}),
                        category: [
                            ...(base.contextActivities?.category || []),
                            CMI5_CATEGORY,
                            ...(extra.moveOn ? [MOVE_ON_CATEGORY] : [])
                        ]
                    },
                    ...(extra.masteryScore !== undefined
                        ? { extensions: { ...(base.extensions || {}), [MASTERY_SCORE_EXTENSION]: extra.masteryScore } }
                        : {})
                }
            };
        };

        if ((launchData.launchMode || 'Normal') === 'Normal') {
            if (this._completionStatus === 'completed' && !this._sentComplete) {
                statements.push(this._builtOutcome('completed', null) || lifecycle('completed', { completion: true }, { moveOn: true }));
                outcomes.complete = true;
                outcomes.completeId = statements.at(-1).id;
            }
            const pending = this._pendingResult({ final: true });
            if (pending) {
                statements.push(this._builtOutcome(pending.verb, pending.score) || lifecycle(pending.verb, {
                    ...(pending.score !== null ? { score: { scaled: pending.score } } : {}),
                    success: pending.verb === 'passed'
                }, { moveOn: true, masteryScore: masteryScore ?? undefined }));
                outcomes.result = pending.verb;
                outcomes.score = pending.score;
                outcomes.resultId = statements.at(-1).id;
            }
        }

        statements.push(lifecycle('terminated', {}));
        return { statements, outcomes };
    }

    _navigateToReturnUrl(returnURL) {
        if (!returnURL) return;

        const safeReturnURL = getSafeCmi5ReturnUrl(returnURL);
        if (!safeReturnURL) {
            logger.warn('[Cmi5Driver] Ignoring invalid cmi5 returnURL', {
                domain: 'cmi5',
                operation: 'return',
            });
            return;
        }

        if (typeof window === 'undefined' || typeof window.location?.assign !== 'function') return;

        try {
            window.location.assign(safeReturnURL);
        } catch (error) {
            logger.warn('[Cmi5Driver] Unable to navigate to cmi5 returnURL', {
                domain: 'cmi5',
                operation: 'return',
                message: error?.message,
            });
        }
    }

    /**
     * Saves the learner state, then sends the outcomes. Only a state failure
     * fails the commit: the saved state marks undelivered outcomes as pending.
     */
    async commit() {
        const result = await super.commit();
        if (!result || this._mock) return result;
        // A waiting retry already owns the pending outcomes
        if (!this._outcomeRetryTimer) await this._deliverOutcomes();
        return true;
    }

    /** Sends the pending outcomes; a failure is logged and retried with backoff. */
    async _deliverOutcomes() {
        try {
            await this._flushOutcomeStatements();
            this._outcomeRetryDelayMs = OUTCOME_RETRY_BASE_MS;
        } catch (error) {
            logger.error('[Cmi5Driver] Outcome statements not delivered; they stay pending and will be sent again', {
                domain: 'cmi5', operation: 'sendOutcomes', error: error?.message
            });
            eventBus.emit('lms:gradePending', { final: false });
            clearTimeout(this._outcomeRetryTimer);
            this._outcomeRetryTimer = setTimeout(() => {
                this._outcomeRetryTimer = null;
                if (!this._isTerminated) void this._deliverOutcomes();
            }, this._outcomeRetryDelayMs);
            this._outcomeRetryDelayMs = Math.min(this._outcomeRetryDelayMs * 2, OUTCOME_RETRY_MAX_MS);
        }
    }

    reportScore(score) {
        super.reportScore(score);
        this._markResultPending();
    }

    reportSuccess(status) {
        // Back to unknown (course restart): there is no result to report
        if (status === 'unknown') this._resultPending = false;
        super.reportSuccess(status);
    }

    // =========================================================================
    // Semantic Reads (override)
    // =========================================================================

    getLearnerInfo() {
        if (this._cmi5) {
            const params = this._cmi5.getLaunchParameters();
            return {
                id: params?.actor?.mbox || params?.actor?.account?.name || '',
                name: params?.actor?.name || ''
            };
        }
        return { id: 'dev-learner', name: 'Development User' };
    }

    // =========================================================================
    // xAPI Statement Methods (cmi5-specific)
    // =========================================================================

    getLaunchData() {
        if (this._mock) {
            if (this._devApi && typeof this._devApi.getLaunchData === 'function') {
                return this._devApi.getLaunchData();
            }
            return {
                launchMode: 'Normal',
                moveOn: 'NotApplicable',
                masteryScore: null,
                activityId: 'mock-activity-id',
                registration: 'mock-registration-id'
            };
        }

        if (!this._cmi5) {
            return null;
        }

        try {
            const launchData = this._cmi5.getLaunchData();
            const params = this._cmi5.getLaunchParameters();

            return {
                launchMode: launchData?.launchMode || 'Normal',
                moveOn: launchData?.moveOn || 'NotApplicable',
                masteryScore: launchData?.masteryScore ?? null,
                activityId: params?.activityId || null,
                registration: params?.registration || null,
                returnURL: launchData?.returnURL || null,
                entitlementKey: launchData?.entitlementKey || null
            };
        } catch (error) {
            logger.warn('[Cmi5Driver] Error getting launch data:', error.message);
            return null;
        }
    }

    async sendObjectiveStatement(data) {
        if (this._mock) {
            this._logMockStatement('objective', data);
            return;
        }

        if (!this._cmi5) {
            throw new Error('Cannot send objective statement: cmi5 not initialized');
        }

        const params = this._cmi5.getLaunchParameters();

        const verbMap = {
            'completed': 'http://adlnet.gov/expapi/verbs/completed',
            'progressed': 'http://adlnet.gov/expapi/verbs/progressed',
            'passed': 'http://adlnet.gov/expapi/verbs/passed',
            'failed': 'http://adlnet.gov/expapi/verbs/failed'
        };

        const verbId = verbMap[data.verb] || verbMap['progressed'];
        const verbDisplay = data.verb || 'progressed';

        const statement = {
            actor: params.actor,
            verb: {
                id: verbId,
                display: { 'en-US': verbDisplay }
            },
            object: {
                id: this._activityObjectId(params.activityId, 'objectives', data.id),
                definition: {
                    type: 'http://adlnet.gov/expapi/activities/objective',
                    name: data.name ? { 'en-US': data.name } : { 'en-US': data.id }
                }
            },
            context: this._buildAllowedStatementContext(params)
        };

        // null/undefined/NaN mean "no score" — never report them as scaled 0.
        const hasScore = Number.isFinite(data.score);
        if (hasScore || data.duration || ['completed', 'passed', 'failed'].includes(data.verb)) {
            statement.result = {};
            if (hasScore) {
                statement.result.score = { scaled: data.score };
            }
            if (data.duration) {
                statement.result.duration = data.duration;
            }
            if (data.verb === 'completed' || data.verb === 'passed') {
                statement.result.completion = true;
            }
            if (data.verb === 'passed' || data.verb === 'failed') {
                statement.result.success = data.verb === 'passed';
            }
        }

        try {
            await this._sendDetailStatement(this._withStatementIdentity(statement, data));
            logger.debug(`[Cmi5Driver] Sent objective statement: ${data.verb} for ${data.id}`);
        } catch (error) {
            logger.error('[Cmi5Driver] Failed to send objective statement:', error);
            throw error;
        }
    }

    async sendInteractionStatement(data) {
        if (this._mock) {
            this._logMockStatement('interaction', data);
            // Forward interaction data to dev API for server-side tracking
            if (this._devApi && typeof this._devApi.recordInteraction === 'function') {
                this._devApi.recordInteraction(data);
            }
            return;
        }

        if (!this._cmi5) {
            throw new Error('Cannot send interaction statement: cmi5 not initialized');
        }

        const params = this._cmi5.getLaunchParameters();

        const interactionTypeMap = {
            'choice': 'choice',
            'true-false': 'true-false',
            'fill-in': 'fill-in',
            'long-fill-in': 'long-fill-in',
            'matching': 'matching',
            'performance': 'performance',
            'sequencing': 'sequencing',
            'likert': 'likert',
            'numeric': 'numeric',
            'other': 'other'
        };

        const statement = {
            actor: params.actor,
            verb: {
                id: 'http://adlnet.gov/expapi/verbs/answered',
                display: { 'en-US': 'answered' }
            },
            object: {
                id: this._activityObjectId(params.activityId, 'interactions', data.id),
                definition: {
                    type: 'http://adlnet.gov/expapi/activities/cmi.interaction',
                    interactionType: interactionTypeMap[data.type] || 'other'
                }
            },
            result: {
                response: String(data.response),
                // Omitted for likert/survey/neutral responses where correctness does not apply
                ...(typeof data.correct === 'boolean' ? { success: data.correct } : {})
            },
            context: this._buildAllowedStatementContext(params)
        };

        if (data.description) {
            statement.object.definition.description = { 'en-US': data.description };
        }

        if (data.duration) {
            statement.result.duration = data.duration;
        }

        if (data.objectiveId) {
            statement.context.contextActivities.other = [{
                id: this._activityObjectId(params.activityId, 'objectives', data.objectiveId),
                definition: { type: 'http://adlnet.gov/expapi/activities/objective' }
            }];
        }

        try {
            await this._sendDetailStatement(this._withStatementIdentity(statement, data));
            const outcome = typeof data.correct === 'boolean' ? (data.correct ? 'correct' : 'incorrect') : 'not scored';
            logger.debug(`[Cmi5Driver] Sent interaction statement: ${data.id} (${outcome})`);
        } catch (error) {
            logger.error('[Cmi5Driver] Failed to send interaction statement:', error);
            throw error;
        }
    }

    async sendAssessmentStatement(data) {
        if (this._mock) {
            this._logMockStatement('assessment', data);
            return;
        }

        if (!this._cmi5) {
            throw new Error('Cannot send assessment statement: cmi5 not initialized');
        }

        const params = this._cmi5.getLaunchParameters();

        const statement = {
            actor: params.actor,
            verb: {
                id: 'http://adlnet.gov/expapi/verbs/completed',
                display: { 'en-US': 'completed' }
            },
            object: {
                id: this._activityObjectId(params.activityId, 'assessments', data.id),
                definition: {
                    type: 'http://adlnet.gov/expapi/activities/assessment',
                    name: data.name ? { 'en-US': data.name } : { 'en-US': data.id }
                }
            },
            result: {
                score: {
                    scaled: data.score,
                    raw: data.correctCount,
                    max: data.questionCount,
                    min: 0
                },
                success: data.passed,
                completion: true
            },
            context: this._buildAllowedStatementContext(params, {
                extensions: {
                    'https://w3id.org/xapi/cmi5/context/extensions/attemptNumber': data.attemptNumber
                }
            })
        };

        if (data.duration) {
            statement.result.duration = data.duration;
        }

        try {
            await this._sendDetailStatement(this._withStatementIdentity(statement, data));
            logger.debug(`[Cmi5Driver] Sent assessment statement: ${data.id} (${data.passed ? 'passed' : 'failed'}) attempt ${data.attemptNumber}`);
        } catch (error) {
            logger.error('[Cmi5Driver] Failed to send assessment statement:', error);
            throw error;
        }
    }

    async sendCommentStatement(data) {
        if (this._mock) {
            this._logMockStatement('comment', data);
            return;
        }

        if (!this._cmi5) {
            throw new Error('Cannot send comment statement: cmi5 not initialized');
        }

        const params = this._cmi5.getLaunchParameters();

        const statement = {
            actor: params.actor,
            verb: {
                id: 'http://adlnet.gov/expapi/verbs/commented',
                display: { 'en-US': 'commented' }
            },
            object: data.location
                ? {
                    id: this._activityObjectId(params.activityId, 'comments', data.location),
                    definition: { name: { 'en-US': data.location } }
                }
                : { id: params.activityId },
            result: { response: data.text },
            context: this._buildAllowedStatementContext(params)
        };

        try {
            await this._sendDetailStatement(this._withStatementIdentity(statement, data));
            logger.debug('[Cmi5Driver] Sent comment statement');
        } catch (error) {
            logger.error('[Cmi5Driver] Failed to send comment statement:', error);
            throw error;
        }
    }

    async sendSlideStatement(data) {
        if (this._mock) {
            this._logMockStatement('slide', data);
            return;
        }

        if (!this._cmi5) {
            throw new Error('Cannot send slide statement: cmi5 not initialized');
        }

        const params = this._cmi5.getLaunchParameters();

        const statement = {
            actor: params.actor,
            verb: {
                id: 'http://adlnet.gov/expapi/verbs/experienced',
                display: { 'en-US': 'experienced' }
            },
            object: {
                id: this._activityObjectId(params.activityId, 'slides', data.id),
                definition: {
                    type: 'http://adlnet.gov/expapi/activities/media',
                    name: data.title ? { 'en-US': data.title } : { 'en-US': data.id }
                }
            },
            context: this._buildAllowedStatementContext(params)
        };

        if (data.duration) {
            statement.result = {
                duration: data.duration
            };
        }

        try {
            await this._sendDetailStatement(this._withStatementIdentity(statement, data));
            logger.debug(`[Cmi5Driver] Sent slide statement: experienced ${data.id} (${data.duration || 'no duration'})`);
        } catch (error) {
            logger.error('[Cmi5Driver] Failed to send slide statement:', error);
            throw error;
        }
    }

    // =========================================================================
    // Private: Launch Parameters
    // =========================================================================

    _hasLaunchParameters() {
        const params = new URLSearchParams(window.location.search);
        return Boolean(
            params.get('fetch') &&
            params.get('endpoint') &&
            params.get('actor') &&
            params.get('registration') &&
            params.get('activityId')
        );
    }

    _getLaunchParametersFromURL() {
        const params = new URLSearchParams(window.location.search);
        const launchParams = {
            fetch: params.get('fetch'),
            endpoint: params.get('endpoint'),
            registration: params.get('registration'),
            activityId: params.get('activityId')
        };

        const actorParam = params.get('actor');
        if (actorParam) {
            try {
                launchParams.actor = JSON.parse(actorParam);
            } catch {
                launchParams.actor = actorParam;
            }
        }

        return launchParams;
    }

    // =========================================================================
    // Private: State Management via xAPI State API
    // =========================================================================

    async _prefetchState() {
        const params = this._cmi5.getLaunchParameters();
        const xapi = this._cmi5.xapi;

        try {
            const response = await xapi.getState({
                agent: params.actor,
                activityId: params.activityId,
                stateId: STATE_ID_SUSPEND_DATA,
                registration: params.registration
            });
            this._suspendDataCache = response.data || null;
            if (this._suspendDataCache) {
                logger.debug('[Cmi5Driver] Loaded suspend_data from State API');
            }
        } catch (error) {
            if (error.response?.status !== 404) {
                throw new Error(`Unable to load suspend_data: ${error.message}`);
            }
            this._suspendDataCache = null;
        }

        try {
            const response = await xapi.getState({
                agent: params.actor,
                activityId: params.activityId,
                stateId: STATE_ID_BOOKMARK,
                registration: params.registration
            });
            const bookmarkData = response.data;
            if (bookmarkData) {
                this._bookmarkCache = bookmarkData.location || null;
                this._completionStatus = bookmarkData.completionStatus || 'unknown';
                this._successStatus = bookmarkData.successStatus || 'unknown';
                this._score = bookmarkData.score ?? null;
                this._sentComplete = bookmarkData.sentComplete || false;
                this._sentResult = bookmarkData.sentResult || false;
                this._sentSuccessStatus = bookmarkData.sentSuccessStatus ||
                    (this._sentResult && ['passed', 'failed'].includes(this._successStatus)
                        ? this._successStatus
                        : null);
                this._unconfirmedOutcomes = bookmarkData.unconfirmedOutcomes || null;
                this._resultPending = bookmarkData.resultPending || false;
                logger.debug('[Cmi5Driver] Loaded bookmark from State API:', this._bookmarkCache);
            }
        } catch (error) {
            if (error.response?.status !== 404) {
                throw new Error(`Unable to load bookmark state: ${error.message}`);
            }
        }
    }

    /**
     * The LMS answers a second request to the fetch URL, as after a page reload,
     * with 200 and an error instead of a token (cmi5 8.2.3). @xapi/cmi5 would
     * go on without one.
     */
    _requireAuthToken() {
        const getToken = this._cmi5.getAuthTokenFromLMS;
        if (typeof getToken !== 'function') return;
        this._cmi5.getAuthTokenFromLMS = async fetchUrl => {
            const token = await getToken.call(this._cmi5, fetchUrl);
            if (!token) throw new Error('The LMS gave no launch token: already used or expired');
            return token;
        };
    }

    /**
     * Looks up the outcomes whose delivery the last session could not confirm.
     * Sending them again would be refused, or recorded twice, if they did arrive.
     * Without an answer they stay unconfirmed and are sent again.
     */
    async _confirmOutcomes() {
        const { completeId, resultId, result } = this._unconfirmedOutcomes || {};
        const [isCompleteStored, isResultStored] = await Promise.all([completeId, resultId].map(id => this._isStored(id)));
        if (isCompleteStored) {
            this._sentComplete = true;
            this._settleUnconfirmed('completed');
        }
        if (isResultStored) {
            this._sentResult = true;
            this._sentSuccessStatus = result;
            this._resultPending = false;
            this._settleUnconfirmed(result);
        }
        if (isCompleteStored || isResultStored) this._bookmarkDirty = true;
    }

    async _isStored(statementId) {
        if (!statementId) return false;
        let timer;
        try {
            const timeout = new Promise(resolve => { timer = setTimeout(resolve, STATEMENT_TIMEOUT_MS); });
            const response = await Promise.race([this._cmi5.xapi.getStatement({ statementId }), timeout]);
            return response?.data?.id === statementId;
        } catch (error) {
            if (httpStatus(error) !== 404) logger.warn('[Cmi5Driver] Could not look up an unconfirmed outcome:', error?.message);
            return false;
        } finally {
            clearTimeout(timer);
        }
    }

    async _persistState() {
        const params = this._cmi5.getLaunchParameters();
        const xapi = this._cmi5.xapi;

        // Clear dirty flags before each request (snapshotting the payload) so a
        // write made while the request is in flight stays dirty; re-set them
        // if the request fails.
        if (this._suspendDataDirty && this._suspendDataCache !== null) {
            const suspendData = this._suspendDataCache;
            this._suspendDataDirty = false;
            try {
                await xapi.setState({
                    agent: params.actor,
                    activityId: params.activityId,
                    stateId: STATE_ID_SUSPEND_DATA,
                    registration: params.registration,
                    state: suspendData
                });
                logger.debug('[Cmi5Driver] Persisted suspend_data');
            } catch (error) {
                this._suspendDataDirty = true;
                logger.error('[Cmi5Driver] Failed to persist suspend_data:', error);
                throw error;
            }
        }

        if (this._bookmarkDirty) {
            this._bookmarkDirty = false;
            try {
                await this._persistBookmark();
            } catch (error) {
                this._bookmarkDirty = true;
                throw error;
            }
        }
    }

    _bookmarkState() {
        return {
            location: this._bookmarkCache,
            completionStatus: this._completionStatus,
            successStatus: this._successStatus,
            score: this._score,
            sentComplete: this._sentComplete,
            sentResult: this._sentResult,
            sentSuccessStatus: this._sentSuccessStatus,
            ...(this._resultPending ? { resultPending: true } : {}),
            ...(this._unconfirmedOutcomes ? { unconfirmedOutcomes: this._unconfirmedOutcomes } : {})
        };
    }

    async _persistBookmark() {
        const params = this._cmi5.getLaunchParameters();
        const xapi = this._cmi5.xapi;

        try {
            await xapi.setState({
                agent: params.actor,
                activityId: params.activityId,
                stateId: STATE_ID_BOOKMARK,
                registration: params.registration,
                state: this._bookmarkState()
            });
            logger.debug('[Cmi5Driver] Persisted bookmark');
        } catch (error) {
            logger.error('[Cmi5Driver] Failed to persist bookmark:', error);
            throw error;
        }
    }

    /**
     * Persists sent flags immediately after a lifecycle statement succeeds so
     * a later failure cannot cause a duplicate statement on the next launch.
     * A failed write leaves the bookmark dirty for the next commit to retry
     * without blocking the remaining outcome statements.
     */
    async _persistSentFlags() {
        this._bookmarkDirty = false;
        try {
            await this._persistBookmark();
        } catch (error) {
            this._bookmarkDirty = true;
            logger.warn('[Cmi5Driver] Sent flags not yet persisted; will retry on next commit:', error?.message);
        }
    }

    _buildAllowedStatementContext(params, additions = {}) {
        const launchData = this._cmi5.getLaunchData?.() || {};
        const template = launchData.contextTemplate || {};
        const templateActivities = template.contextActivities || {};
        const additionalActivities = additions.contextActivities || {};
        const existingParents = [
            ...(templateActivities.parent || []),
            ...(additionalActivities.parent || [])
        ];
        if (!existingParents.some(activity => activity?.id === params.activityId)) {
            existingParents.push({ id: params.activityId });
        }

        return {
            ...template,
            ...additions,
            registration: params.registration,
            contextActivities: {
                ...templateActivities,
                ...additionalActivities,
                parent: existingParents
            },
            extensions: {
                ...(template.extensions || {}),
                ...(additions.extensions || {})
            }
        };
    }

    /**
     * Applies a caller-supplied statement id and timestamp so a retried
     * statement keeps its original identity and time instead of the retry's.
     */
    _withStatementIdentity(statement, data) {
        if (data?.statementId) statement.id = data.statementId;
        if (data?.timestamp) statement.timestamp = data.timestamp;
        return statement;
    }

    /**
     * Sends an objective, interaction, assessment, comment or slide statement.
     * One request at a time, so they are stored in order and a submitted exam
     * doesn't open a connection per question: what is reported meanwhile goes
     * out together in the next one.
     * @returns {Promise<void>} Settles once the LRS answered for this statement
     */
    _sendDetailStatement(statement) {
        return new Promise((resolve, reject) => {
            this._detailQueue.push({ statement, resolve, reject });
            if (!this._isSendingDetails) void this._sendDetailQueue();
        });
    }

    async _sendDetailQueue() {
        this._isSendingDetails = true;
        await null; // Collects the statements of the same event
        while (this._detailQueue.length) {
            const batch = this._detailQueue.splice(0, DETAIL_BATCH_SIZE);
            try {
                await this._postDetails(batch.map(({ statement }) => statement));
                batch.forEach(({ resolve }) => resolve());
            } catch (error) {
                // The LRS refuses a request as a whole: find the statement it is about
                if (batch.length > 1 && isClientRejection(error)) await this._sendDetailsOneByOne(batch);
                else batch.forEach(({ reject }) => reject(error));
            }
        }
        this._isSendingDetails = false;
    }

    async _sendDetailsOneByOne(batch) {
        for (const { statement, resolve, reject } of batch) {
            await this._postDetails([statement]).then(resolve, reject);
        }
    }

    async _postDetails(statements) {
        if (statements.length === 1) await this._cmi5.sendXapiStatement(statements[0]);
        else await this._cmi5.xapi.sendStatements({ statements });
    }

    _activityObjectId(activityId, collection, itemId) {
        const base = String(activityId).replace(/\/$/, '');
        return `${base}/${collection}/${encodeURIComponent(String(itemId))}`;
    }

    /** Mastery score from launch data, or null. */
    _getMasteryScore() {
        const raw = this._cmi5?.getLaunchData?.()?.masteryScore;
        if (raw === undefined || raw === null || raw === '' || Number.isNaN(Number(raw))) return null;
        return Number(raw);
    }

    /**
     * Some LMSs send `masteryScore: null` for a course without one. @xapi/cmi5
     * reads that as 0: it would refuse a Passed that has no score.
     */
    _dropEmptyMasteryScore() {
        if (this._getMasteryScore() === null) delete this._cmi5.getLaunchData?.()?.masteryScore;
    }

    /**
     * Decides which result verb may be sent for the current success status.
     * When the LMS supplies a masteryScore, cmi5 requires the AU to judge
     * pass/fail against it (and @xapi/cmi5 refuses Passed below mastery), so
     * the score decides. A Passed with no score cannot satisfy a mastery
     * score, so nothing is sent until a score is reported; Failed needs no
     * score.
     * @returns {'passed'|'failed'|null}
     */
    _resolveResultVerb() {
        if (!['passed', 'failed'].includes(this._successStatus)) return null;
        const masteryScore = this._getMasteryScore();
        if (masteryScore === null) return this._successStatus;

        let verb;
        if (this._score === null) {
            verb = this._successStatus === 'failed' ? 'failed' : null;
        } else {
            verb = this._score >= masteryScore ? 'passed' : 'failed';
        }

        if (verb !== this._successStatus) {
            const key = `${this._successStatus}:${this._score}:${masteryScore}`;
            if (this._resultSkipLogged !== key) {
                this._resultSkipLogged = key;
                logger.warn(verb
                    ? `[Cmi5Driver] Reported "${this._successStatus}" overridden to "${verb}": score ${this._score} vs masteryScore ${masteryScore}`
                    : `[Cmi5Driver] Passed not sent: masteryScore ${masteryScore} requires a score but none was reported`);
            }
        }
        return verb;
    }

    /**
     * The result to send now, or null. cmi5 (9.3) allows one Passed or Failed
     * per session, one Passed per registration, and no Failed after a Passed.
     * So Passed is sent as soon as it is earned and is final, and Failed waits
     * for the end of the session, where a retake can still replace it.
     * @param {object} [options]
     * @param {boolean} [options.final=false] - The session is ending
     * @returns {{ verb: 'passed'|'failed', score: number|null }|null}
     */
    _pendingResult({ final = false } = {}) {
        // Also covers a Failed sent before an exit that did not finish: Passed
        // goes out next session
        if (this._resultSentThisSession || this._sentSuccessStatus === 'passed') {
            this._logKeptPass();
            return null;
        }
        const verb = this._resolveResultVerb();
        if (verb === 'passed') {
            // Sent by a version that did not record which result it was
            const isUnknownResult = this._sentResult && this._sentSuccessStatus === null;
            return isUnknownResult ? null : { verb, score: this._score };
        }
        // Earned earlier, but its delivery is unconfirmed: it still stands
        const unconfirmed = this._unconfirmedOutcomes;
        if (unconfirmed?.result === 'passed') {
            this._logKeptPass();
            return unconfirmed.score === undefined ? null : { verb: 'passed', score: unconfirmed.score };
        }
        if (verb !== 'failed' || !final) return null;
        const isReported = this._sentResult && !(this._sentSuccessStatus === 'failed' && this._resultPending);
        return isReported ? null : { verb, score: this._score };
    }

    _logKeptPass() {
        if (this._keptPassLogged || this._sentSuccessStatus === 'failed' || this._resolveResultVerb() !== 'failed') return;
        this._keptPassLogged = true;
        logger.info('[Cmi5Driver] Failed not sent: Passed was already sent for this registration, which is final in cmi5');
    }

    async _flushOutcomeStatements(options) {
        // Serialize flushes: a commit racing terminate must not send the
        // same lifecycle statement twice.
        const run = (this._outcomeFlush || Promise.resolve()).then(() => this._sendPendingOutcomes(options));
        this._outcomeFlush = run.catch(() => {});
        return run;
    }

    /** Sends each pending outcome; one being refused doesn't hold up the other. */
    async _sendPendingOutcomes(options) {
        if (this._mock || !this._cmi5) return;
        const launchMode = this._cmi5.getLaunchData?.()?.launchMode || 'Normal';
        if (launchMode !== 'Normal') return;

        let failure = null;
        if (this._completionStatus === 'completed' && !this._sentComplete) {
            try {
                await this._sendLifecycleStatement('completed', null, () => this._cmi5.complete(this._keepingStatement('completed', null)));
                this._sentComplete = true;
                logger.debug('[Cmi5Driver] Sent Completed statement');
                await this._persistSentFlags();
            } catch (error) {
                failure = error;
                // An LRS that doesn't answer won't answer the next one either
                if (error?.isStatementTimeout) throw error;
            }
        }

        const pending = this._pendingResult(options);
        if (pending) {
            const { verb, score } = pending;
            const scoreObj = score !== null ? { scaled: score } : undefined;
            this._resultPending = false; // A score reported while sending sets it again
            try {
                await this._sendLifecycleStatement(verb, score, () => (verb === 'passed'
                    ? this._cmi5.pass(scoreObj, this._keepingStatement(verb, score))
                    : this._cmi5.fail(scoreObj, this._keepingStatement(verb, score))));
            } catch (error) {
                this._resultPending = true;
                throw error;
            }
            this._sentResult = true;
            this._sentSuccessStatus = verb;
            this._resultSentThisSession = true;
            logger.debug(`[Cmi5Driver] Sent ${verb === 'passed' ? 'Passed' : 'Failed'} statement`);
            await this._persistSentFlags();
        }
        if (failure) throw failure;
    }

    /** The outcome statement already built in this session for the same result. */
    _builtOutcome(verb, score) {
        const built = this._outcomeStatements.get(verb);
        return built && built.score === score ? built.statement : null;
    }

    /** Options for @xapi/cmi5 that send the statement of the first attempt again. */
    _keepingStatement(verb, score) {
        return {
            transform: statement => {
                const built = this._builtOutcome(verb, score);
                if (built) return built;
                this._outcomeStatements.set(verb, { score, statement });
                return statement;
            }
        };
    }

    /**
     * Sends one outcome statement. When an earlier send of the same outcome
     * could not be confirmed and the LMS now rejects the resend, the earlier
     * statement is assumed recorded rather than retried forever.
     */
    async _sendLifecycleStatement(verb, score, send) {
        const isComplete = verb === 'completed';
        try {
            await this._sendOnce(verb, send);
        } catch (error) {
            const unconfirmed = this._unconfirmedOutcomes;
            const wasUnconfirmed = isComplete ? unconfirmed?.complete === true : unconfirmed?.result === verb;
            if (!wasUnconfirmed || !isClientRejection(error)) {
                if (isDeliveryUnknown(error)) {
                    this._unconfirmedOutcomes = {
                        complete: false,
                        result: null,
                        ...unconfirmed,
                        ...(isComplete
                            ? { complete: true, completeId: this._outcomeStatements.get(verb)?.statement.id }
                            : { result: verb, score, resultId: this._outcomeStatements.get(verb)?.statement.id })
                    };
                    this._bookmarkDirty = true;
                }
                throw error;
            }
            logger.warn(`[Cmi5Driver] LMS rejected resend of an unconfirmed ${verb} statement; treating it as already recorded`);
        }
        this._settleUnconfirmed(verb);
    }

    /** The LMS has this outcome: its delivery is no longer in doubt. */
    _settleUnconfirmed(verb) {
        const unconfirmed = this._unconfirmedOutcomes;
        if (!unconfirmed) return;
        if (verb === 'completed') {
            this._unconfirmedOutcomes = unconfirmed.result ? { ...unconfirmed, complete: false, completeId: undefined } : null;
        } else {
            this._unconfirmedOutcomes = unconfirmed.complete
                ? { complete: true, completeId: unconfirmed.completeId, result: null }
                : null;
        }
    }

    /**
     * Sends a statement, waiting a limited time for the answer. After a timeout
     * the next attempt waits for the same request instead of sending a duplicate.
     */
    async _sendOnce(verb, send) {
        const request = this._unansweredSends.get(verb) ?? (async () => send())();
        this._unansweredSends.delete(verb);
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                this._unansweredSends.set(verb, request);
                request.catch(() => { /* Handled by the next attempt */ });
                reject(Object.assign(new Error(`No answer from the LRS to the ${verb} statement`), { isStatementTimeout: true }));
            }, STATEMENT_TIMEOUT_MS);
        });
        try {
            await Promise.race([request, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    _sendAuthenticatedUnloadRequest({ url, method, body, authToken, label, keepalive }) {
        const authorization = /^(Basic|Bearer)\s/i.test(authToken)
            ? authToken
            : `Basic ${authToken}`;
        try {
            fetch(url, {
                method,
                headers: {
                    'Authorization': authorization,
                    'X-Experience-API-Version': '1.0.3',
                    'Content-Type': 'application/json'
                },
                body,
                keepalive
            }).then(response => {
                if (!response.ok) {
                    throw new Error(`${response.status} ${response.statusText || ''}`.trim());
                }
                logger.debug(`[Cmi5Driver] Emergency save: ${label} persisted`);
            }).catch(error => this._logUnloadFailure(label, error));
        } catch (error) {
            this._logUnloadFailure(label, error);
        }
    }

    _logUnloadFailure(label, error) {
        logger.error(`[Cmi5Driver] Emergency save failed for ${label}`, {
            domain: 'cmi5',
            operation: 'emergencySave',
            label,
            error: error?.message,
            stack: error?.stack
        });
    }

    // =========================================================================
    // Private: Development Mode (no real LRS)
    // =========================================================================

    /** Records only the outcomes a real LMS would get at the end of this session. */
    _logMockOutcomes() {
        if (this._completionStatus === 'completed' && !this._sentComplete) {
            this._logMockStatement('completed', { verb: 'completed' });
            this._sentComplete = true;
        }
        const pending = this._pendingResult({ final: true });
        if (pending) {
            const { verb, score } = pending;
            this._logMockStatement(verb, { verb, score });
            this._sentResult = true;
            this._resultPending = false;
            this._sentSuccessStatus = verb;
            this._resultSentThisSession = true;
        }
        this._saveMockState();
    }

    _loadMockState() {
        try {
            if (this._devApi) {
                const state = this._devApi.getState('cmi5_state');
                if (state) {
                    this._mockState = state;
                    this._bookmarkCache = state.bookmark || null;
                    this._completionStatus = state.completionStatus || 'unknown';
                    this._successStatus = state.successStatus || 'unknown';
                    this._score = state.score ?? null;
                    this._sentComplete = state.sentComplete || false;
                    this._sentResult = state.sentResult || false;
                    this._resultPending = state.resultPending || false;
                    this._sentSuccessStatus = state.sentSuccessStatus ||
                        (this._sentResult && ['passed', 'failed'].includes(this._successStatus)
                            ? this._successStatus
                            : null);
                }
                this._mockState.suspendData = this._devApi.getState('suspend_data') || null;
                return;
            }

            const stored = localStorage.getItem('cmi5_dev_state');
            if (stored) {
                const parsed = JSON.parse(stored);
                this._mockState = parsed;
                this._bookmarkCache = parsed.bookmark || null;
                this._completionStatus = parsed.completionStatus || 'unknown';
                this._successStatus = parsed.successStatus || 'unknown';
                this._score = parsed.score ?? null;
                this._sentComplete = parsed.sentComplete || false;
                this._sentResult = parsed.sentResult || false;
                this._resultPending = parsed.resultPending || false;
                this._sentSuccessStatus = parsed.sentSuccessStatus ||
                    (this._sentResult && ['passed', 'failed'].includes(this._successStatus)
                        ? this._successStatus
                        : null);
            }
        } catch (_e) {
            this._mockState = {};
        }
    }

    _saveMockState() {
        try {
            const state = {
                ...this._mockState,
                bookmark: this._bookmarkCache,
                completionStatus: this._completionStatus,
                successStatus: this._successStatus,
                score: this._score,
                sentComplete: this._sentComplete,
                sentResult: this._sentResult,
                sentSuccessStatus: this._sentSuccessStatus,
                resultPending: this._resultPending
            };

            if (this._devApi) {
                this._devApi.setState('cmi5_state', state);
                if (this._mockState.suspendData) {
                    this._devApi.setState('suspend_data', this._mockState.suspendData);
                }
                return;
            }

            localStorage.setItem('cmi5_dev_state', JSON.stringify(state));
        } catch (e) {
            logger.warn('[Cmi5Driver] Failed to save mock state:', e);
        }
    }
}

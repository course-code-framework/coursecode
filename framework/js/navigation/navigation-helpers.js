/**
 * @file navigation-helpers.js
 * @description Pure utility functions for navigation logic.
 * These functions have no side effects and don't depend on module state.
 * @author Seth
 * @version 1.0.0
 */

import { courseConfig } from '../../../course/course-config.js';

/**
 * Whether the course is running in a preview/development context where
 * learner-facing gating may be bypassed:
 * - a non-production build (`coursecode dev` / preview server use --mode development), or
 * - a production build hosted by the CourseCode stub player (static preview
 *   export), detected by the stub player's same-origin parent window.
 *
 * Production builds launched from an LMS never qualify, so a learner cannot
 * self-certify completion by adding ?skipGating=true to the launch URL.
 * @returns {boolean}
 */
export function isPreviewContext() {
    // Only an explicit non-production Vite mode counts; an unknown mode
    // (non-Vite environment) is treated like production.
    const buildMode = import.meta?.env?.MODE;
    if (buildMode && buildMode !== 'production') return true;
    if (import.meta?.env?.VITE_COURSECODE_LOCAL) return true;

    try {
        // Cross-origin parents (LMS players) throw here and are not previews
        return window.parent !== window && Boolean(window.parent?.STUB_CONFIG);
    } catch (_error) {
        return false;
    }
}

/**
 * Whether the course is running in learner preview: the preview behaves like a
 * learner launch, so slide locks and engagement requirements are enforced even
 * when authoring tools are open, `environment.development.disableGating` is
 * true, or a skip-gating switch is set.
 *
 * Turned on by any of:
 * - `coursecode preview --learner-preview` (the stub player's
 *   `STUB_CONFIG.learnerPreview`, read from a same-origin parent window)
 * - `?learnerPreview=true` on the preview page (forwarded to the course URL)
 * - `window.__COURSECODE_LEARNER_PREVIEW === true` (set by the stub player)
 *
 * Learner preview can only turn gating on, never off, so honouring it outside
 * a preview changes nothing: LMS-launched production builds never bypass gating.
 * @returns {boolean}
 */
export function isLearnerPreview() {
    if (typeof window === 'undefined') return false;
    if (window.__COURSECODE_LEARNER_PREVIEW === true) return true;

    try {
        const value = new URLSearchParams(window.location?.search || '').get('learnerPreview');
        if (value === 'true' || value === '1') return true;
    } catch (_error) {
        // Ignore malformed locations
    }

    try {
        // Cross-origin parents (LMS players) throw here
        return window.parent !== window && window.parent?.STUB_CONFIG?.learnerPreview === true;
    } catch (_error) {
        return false;
    }
}

/**
 * Checks if gating should be bypassed.
 * 
 * Bypass conditions (any of):
 * 1. Development mode + disableGating config = true
 * 2. URL parameter ?skipGating=true (preview contexts only, e.g. static preview exports)
 * 3. Global flag window.__SCORM_PREVIEW_SKIP_GATING (set by stub player; preview contexts only)
 *
 * Never bypassed in learner preview (see isLearnerPreview) or when
 * window.__FORCE_GATING is set.
 * 
 * @returns {boolean} True if gating should be bypassed
 */
export function shouldBypassGating() {
    // Test override: force gating on regardless of other flags
    if (window.__FORCE_GATING === true) return false;

    // Learner preview enforces locks the way a learner would meet them
    if (isLearnerPreview()) return false;

    // Preview-only switches. Never honoured in a production build delivered
    // through an LMS (see isPreviewContext).
    if (isPreviewContext()) {
        // Check URL parameter (for preview exports and the preview server)
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('skipGating') === 'true') {
            return true;
        }

        // Check global flag (set by stub LMS player)
        if (window.__SCORM_PREVIEW_SKIP_GATING === true) {
            return true;
        }
    }
    
    // Check dev mode config
    const buildMode = import.meta?.env?.MODE;
    const isProductionBuild = buildMode === 'production';
    const devGatingDisabled = courseConfig.environment?.development?.disableGating === true;
    return !isProductionBuild && devGatingDisabled;
}

/**
 * Checks if engagement requirements should be bypassed in development mode.
 * Semantically clearer alias for shouldBypassGating.
 * @returns {boolean} True if engagement checks should be bypassed
 */
export function shouldBypassEngagement() {
    return shouldBypassGating();
}

/**
 * Total time spent on a slide in milliseconds, including the visit in progress.
 * @param {string} slideId - The slide to measure
 * @param {object} stateManager - StateManager instance for reading course state
 * @returns {number} Milliseconds spent on the slide
 */
export function getTimeOnSlideMs(slideId, stateManager) {
    const sessionData = stateManager.getDomainState('sessionData');
    const recorded = sessionData?.slideDurations?.[slideId] || 0;
    const activeStartTime = sessionData?.slideStartTimes?.[slideId];
    return activeStartTime ? recorded + (Date.now() - activeStartTime) : recorded;
}

/**
 * Evaluates a single gating condition against current course state.
 * This is a pure function that takes all dependencies as parameters.
 * 
 * @param {object} condition - The condition to evaluate
 * @param {object} stateManager - StateManager instance for reading course state
 * @param {Map} assessmentConfigs - Map of assessment configurations
 * @returns {boolean} True if the condition is met
 * @throws {Error} If condition type is unknown
 */
export function evaluateGatingCondition(condition, stateManager, assessmentConfigs) {
    if (!condition || typeof condition !== 'object') {
        return false;
    }

    switch (condition.type) {
        case 'objectiveStatus': {
            const objective = stateManager.getDomainState('objectives')?.[condition.objectiveId];
            if (!objective) return false;

            const { completion_status, success_status } = condition;

            // No valid field specified
            if (completion_status === undefined && success_status === undefined) return false;

            // Every status that is specified must match
            return (completion_status === undefined || objective.completion_status === completion_status) &&
                (success_status === undefined || objective.success_status === success_status);
        }

        case 'assessmentStatus': {
            // Read from the per-assessment domain (e.g., 'assessment_final-exam')
            const assessmentDomain = stateManager.getDomainState(`assessment_${condition.assessmentId}`);
            if (!assessmentDomain) return false;

            const summary = assessmentDomain.summary;
            if (!summary || !summary.lastResults) return false;

            const passed = summary.lastResults.passed;

            switch (condition.requires) {
                case 'completed':
                    return summary.submitted === true;
                case 'passed':
                    return passed === true;
                case 'failed':
                    return summary.submitted === true && passed === false;
                default:
                    return false;
            }
        }

        case 'assessmentAttempts': {
            // Read from the per-assessment domain
            const assessmentDomain = stateManager.getDomainState(`assessment_${condition.assessmentId}`);
            if (!assessmentDomain) return false;

            const summary = assessmentDomain.summary;
            const attempts = summary?.attempts || 0;

            if (condition.min !== undefined && attempts < condition.min) return false;
            if (condition.max !== undefined && attempts > condition.max) return false;
            return true;
        }

        case 'assessmentConfig': {
            const config = assessmentConfigs.get(condition.assessmentId);
            if (!config) return false;

            // Helper to get nested property value
            const getPropertyValue = (obj, path) => path.split('.').reduce((o, k) => (o || {})[k], obj);
            const value = getPropertyValue(config, condition.property);

            if (value === undefined) return false;

            if (condition.equals !== undefined) {
                return value === condition.equals;
            }
            if (condition.greaterThan !== undefined) {
                return typeof value === 'number' && value > condition.greaterThan;
            }
            if (condition.lessThan !== undefined) {
                return typeof value === 'number' && value < condition.lessThan;
            }
            // If just checking for property existence
            return true;
        }

        case 'flag': // documented name, same as the engagement requirement type
        case 'stateFlag': {
            const flags = stateManager.getDomainState('flags');
            const value = flags?.[condition.key];
            if (condition.equals !== undefined) {
                return value === condition.equals;
            }
            if (condition.exists !== undefined) {
                return condition.exists ? value !== undefined : value === undefined;
            }
            return !!value;
        }

        case 'timeOnSlide': {
            const minSeconds = condition.minSeconds;
            if (typeof minSeconds !== 'number' || !Number.isFinite(minSeconds) || minSeconds <= 0) {
                return false;
            }
            return getTimeOnSlideMs(condition.slideId, stateManager) / 1000 >= minSeconds;
        }

        case 'custom': {
            // Custom conditions can use a function or reference custom state
            if (typeof condition.evaluate === 'function') {
                return condition.evaluate(stateManager);
            }
            return false;
        }

        default:
            throw new Error(`Unknown gating condition type: ${condition.type}. Valid types: objectiveStatus, assessmentStatus, assessmentAttempts, assessmentConfig, flag (or stateFlag), timeOnSlide, custom.`);
    }
}

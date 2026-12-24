import stateManager from '../state/index.js';
import * as CourseHelpers from '../utilities/course-helpers.js';
import * as NavigationActions from '../navigation/NavigationActions.js';
import * as NavigationState from '../navigation/NavigationState.js';
import * as AssessmentManager from '../managers/assessment-manager.js';
import commentManager from '../managers/comment-manager.js';
import { eventBus } from '../core/event-bus.js';
import { courseConfig } from '../../../course/course-config.js';
import { showNotification, getCompletionModalData } from './AppUI.js';
import { announceToScreenReader } from '../components/ui-components/index.js';
import * as AppState from './AppState.js';

import { shouldBypassGating } from '../navigation/navigation-helpers.js';
import { isSlideInSequence } from '../navigation/navigation-validators.js';
import { logger } from '../utilities/logger.js';

// Re-export UI functions for use by other modules
export { showNotification };


/**
 * Initializes the AppActions module by setting up event handlers for exit buttons.
 */
export function initAppActions() {
    _initEventListeners();

    // Slide start times are persisted (engagement reads them while a slide is
    // open), but any left in restored state belong to a previous session whose
    // timer was never ended. Counting from them would add the time the learner
    // was away from the course, so discard them before navigation starts.
    _discardStaleSlideTimers();

    // Listen for navigation events to handle timing and completion
    eventBus.on('navigation:beforeChange', ({ fromSlideId }) => endSessionTimer(fromSlideId));
    eventBus.on('navigation:changed', ({ toSlideId }) => startSessionTimer(toSlideId));
    eventBus.on('navigation:completeCheck', checkCompletion);
    // An assessment on the last slide completes the course on submission, with
    // no later navigation to trigger the check
    eventBus.on('assessment:submitted', checkCompletion);

    // Close the running slide timer when the page goes away so this session's
    // time is credited. Capture phase so it runs before the LMS connection's
    // own pagehide save.
    window.addEventListener('pagehide', _endCurrentSlideTimer, { capture: true });
    // Restored from the back/forward cache: resume timing the current slide
    window.addEventListener('pageshow', (event) => {
        const currentSlideId = event.persisted ? NavigationState.getCurrentSlideId() : null;
        if (currentSlideId) startSessionTimer(currentSlideId);
    });

    logger.debug('AppActions initialized.');
}

/**
 * Removes slide start times restored from a previous session.
 * @private
 */
function _discardStaleSlideTimers() {
    try {
        const sessionData = stateManager.getDomainState('sessionData');
        if (sessionData?.slideStartTimes && Object.keys(sessionData.slideStartTimes).length > 0) {
            stateManager.setDomainState('sessionData', { ...sessionData, slideStartTimes: {} });
            logger.debug('[AppActions] Discarded slide timers left over from a previous session');
        }
    } catch (error) {
        logger.warn(`[AppActions] Could not reset stale slide timers: ${error.message}`);
    }
}

/**
 * Ends the timer for the slide currently shown (exit, pagehide).
 * @private
 */
function _endCurrentSlideTimer() {
    try {
        const currentSlideId = NavigationState.getCurrentSlideId();
        if (currentSlideId) {
            endSessionTimer(currentSlideId);
        }
    } catch (error) {
        logger.warn(`[AppActions] Could not end slide timer: ${error.message}`);
    }
}

/**
 * Sets up a global event listener for all application-level actions.
 * @private
 */
function _initEventListeners() {
    document.body.addEventListener('click', async (event) => {
        const actionTarget = event.target.closest('[data-action]');
        if (!actionTarget) return;

        const action = actionTarget.dataset.action;

        switch (action) {
            case 'exit-course':
                await _handleExitClick();
                break;
            case 'confirm-exit':
                await exit();
                break;
            case 'confirm-complete':
                await _completeAndExit();
                break;
            case 'confirm-restart':
                await restartCourse();
                break;
            case 'refresh-page':
                window.location.reload();
                break;

            case 'provide-feedback':
                _handleProvideFeedback();
                break;
        }
    });
}



async function _handleProvideFeedback() {

    const feedback = prompt('Please provide feedback about your learning experience:');
    if (feedback) {
        commentManager.addComment(feedback, 'course-feedback');
        announceToScreenReader('Thank you for your feedback!');
    }
}


/**
 * Checks if the course completion criteria have been met.
 * Delegates to appropriate managers to determine completion status.
 *
 * Criteria:
 * 1. User is on the last slide or a summary slide (NavigationManager)
 * 2. All assessments with completion requirements have met those requirements (AssessmentManager)
 *
 * If all criteria are met, it updates the state and shows the completion modal.
 * @returns {Promise<boolean>} True if the course is complete, otherwise false.
 */
export async function checkCompletion() {
    const onCompletionSlide = NavigationActions.isOnLastSlide();
    const currentCompletionStatus = stateManager.getCompletion() || 'incomplete';

    // If not on a completion slide, we don't process completion/success status yet.
    if (!onCompletionSlide) {
        const currentSuccessStatus = currentCompletionStatus === 'completed'
            ? (stateManager.getSuccess() || 'unknown')
            : 'unknown';

        eventBus.emit('course:statusChanged', {
            completionStatus: currentCompletionStatus,
            successStatus: currentSuccessStatus,
            isOnLastSlide: false
        });
        return false;
    }

    // Always re-evaluate on a completion slide. Completion and success are
    // independent: a learner can complete a first attempt with a failed
    // success status, then pass a permitted retake later in the same or a
    // resumed session.
    const assessmentConfigs = await CourseHelpers.getAssessmentConfigs();
    // A conditional assessment (navigation.sequence) that isn't part of this
    // learner's path can't be taken, so it can't be required either.
    const assessmentSlides = (await CourseHelpers.getSlidesByType('assessment')).filter(s =>
        !s.navigation?.sequence || isSlideInSequence(s, stateManager, assessmentConfigs)
    );

    // Completion is based on submission requirements.
    const assessmentsRequiringSubmission = assessmentSlides.filter(s =>
        assessmentConfigs.get(AssessmentManager.resolveAssessmentId(s))?.completionRequirements?.requireSubmission
    );

    const meets = (slide, requirement) => AssessmentManager.meetsCompletionRequirements(
        AssessmentManager.resolveAssessmentId(slide),
        { [requirement]: true }
    );
    const allSubmitted = assessmentsRequiringSubmission.every(s => meets(s, 'requireSubmission'));

    let completionStatus = allSubmitted ? 'completed' : 'incomplete';

    // Success is based on passing requirements.
    const assessmentsRequiringPass = assessmentSlides.filter(s =>
        assessmentConfigs.get(AssessmentManager.resolveAssessmentId(s))?.completionRequirements?.requirePass
    );

    let successStatus = 'unknown';
    if (assessmentsRequiringPass.length > 0) {
        const notPassed = assessmentsRequiringPass.filter(s => !meets(s, 'requirePass'));
        if (notPassed.length === 0) {
            successStatus = 'passed';
        } else if (completionStatus === 'completed' || notPassed.some(s => meets(s, 'requireSubmission'))) {
            successStatus = 'failed';
        }
        // Otherwise the learner has only opened the assessment: no result yet
        // Note: Course score reporting is handled by ScoreManager (configure in course-config.js)
    } else if (completionStatus === 'completed') {
        // If the course is completed and no assessments required passing, then success is 'passed'.
        successStatus = 'passed';
    }

    // The LMS can hold a result whose answers are gone, because they didn't fit
    // or an updated course couldn't read them. Lost answers don't undo a result.
    const isAnswerMissing = [...assessmentsRequiringSubmission, ...assessmentsRequiringPass]
        .some(s => !meets(s, 'requireSubmission'));
    if (currentCompletionStatus === 'completed' && isAnswerMissing) {
        completionStatus = 'completed';
        successStatus = stateManager.getSuccess() || 'unknown';
    }

    // Persist the determined completion and success statuses.
    stateManager.reportCompletion(completionStatus);
    stateManager.reportSuccess(successStatus);

    // Flush critical completion status to LMS immediately
    // Course completion is a critical action - don't rely on debounce
    try {
        await stateManager.flush();
    } catch (error) {
        // The status is stored and the commit is retried automatically. A failed
        // save must not leave the Exit button without a response.
        logger.error(`Failed to save completion status: ${error.message}`, { domain: 'app', operation: 'checkCompletion', stack: error.stack });
    }

    logger.debug(`[AppActions] checkCompletion: completionStatus=${completionStatus}, successStatus=${successStatus}`);

    eventBus.emit('course:statusChanged', {
        completionStatus,
        successStatus,
        // The learner may have navigated away while the save was in progress
        isOnLastSlide: NavigationActions.isOnLastSlide()
    });

    // Return true only if the course is actually complete
    return completionStatus === 'completed';
}

/**
 * Sets the flag indicating a legitimate exit is occurring.
 * This is called by any intentional exit action to signal to the 'beforeunload'
 * guard that it should allow the page to unload.
 */
export function setExitFlag() {
    AppState.setExitIntentional(true);
}

/**
 * Finalizes the current slide's progress before exiting.
 * Marks the current slide as visited and updates the progress measure.
 * @private
 */
function _finalizeCurrentSlideProgress() {
    const currentSlideId = NavigationState.getCurrentSlideId();
    if (currentSlideId) {
        // Credit time on the current slide before the session is suspended
        _endCurrentSlideTimer();

        NavigationState.addVisitedSlide(currentSlideId);

        // Update progress one final time using the same dynamic sequence rules
        // as navigation (conditional/remedial slides must not inflate it).
        NavigationActions.syncProgressMeasure();
    }
}

/**
 * Exits the course, saving the current state (suspend data).
 */
export async function exit() {
    if (AppState.isExitInProgress()) return; // e.g. a double click

    setExitFlag();

    // Mark the current slide as visited before exiting
    // This ensures that if the user exits from the last slide, it counts toward progress
    _finalizeCurrentSlideProgress();
    AppState.setExitInProgress(true);

    try {
        if (await stateManager.exitCourseWithSuspend()) {
            eventBus.emit('ui:lockCourseForExit', { completed: false });
        } else {
            _handleExitFailure();
        }
    } catch (error) {
        logger.error(`Failed to exit course: ${error.message}`, { domain: 'app', operation: 'exit', stack: error.stack });
        _handleExitFailure();
    }
}

/**
 * Tells the learner the exit didn't finish and lets them try it again.
 * @private
 */
function _handleExitFailure() {
    AppState.setExitInProgress(false);
    showNotification('We were unable to finalize the session automatically. Please close this window manually.', 'warning', 6000);
}

/**
 * Gathers final feedback/rating and exits the course after marking it as complete.
 * This is called when the user explicitly clicks "Complete & Exit" in the completion modal.
 */
async function _completeAndExit() {
    if (AppState.isExitInProgress()) return; // e.g. a double click

    setExitFlag();

    // Mark the current slide as visited before exiting
    // This ensures the final slide counts toward progress
    _finalizeCurrentSlideProgress();

    // CRITICAL: Ensure completion status is set to 'completed' when user explicitly completes
    // This handles edge cases where checkCompletion() may not have set it (e.g., dev bypass)
    const currentStatus = stateManager.getCompletion();
    if (currentStatus !== 'completed') {
        logger.debug('[AppActions] Setting completion status to completed on explicit user completion');
        stateManager.reportCompletion('completed');
        
        // Also set success status if not already set
        const currentSuccess = stateManager.getSuccess();
        if (!currentSuccess || currentSuccess === 'unknown') {
            stateManager.reportSuccess('passed');
        }
    }

    // Gather feedback and rating from the completion modal
    const { rating, comment } = getCompletionModalData();

    if (rating) {
        commentManager.addRating(rating);
    }

    if (comment) {
        commentManager.addComment(comment, 'course-completion');
    }

    AppState.setExitInProgress(true);

    // DEFENSIVE: Force an immediate commit after setting all completion data
    // This ensures completion + feedback is persisted even if subsequent operations fail
    try {
        await stateManager.flush();
    } catch (error) {
        // Exiting commits again and reports its own failure
        logger.error(`Failed to save before exit: ${error.message}`, { domain: 'app', operation: 'completeAndExit', stack: error.stack });
    }

    // Show saving indicator and give LMS time to persist before terminating
    _exitWithSavingDelay();
}

/**
 * Performs the actual exit with a brief delay to ensure LMS persistence.
 * Shows a "Saving..." indicator to prevent users from closing prematurely.
 * @private
 */
function _exitWithSavingDelay() {
    // Show saving indicator
    showNotification('Saving your progress...', 'info', 2000);

    // Brief delay to allow LMS to process the commit
    // This helps with LMSs that have slow backend persistence
    setTimeout(async () => {
        try {
            const exitResult = await stateManager.exitCourseComplete();

            if (exitResult) {
                eventBus.emit('ui:lockCourseForExit', { completed: true });
            } else {
                _handleExitFailure();
            }
        } catch (error) {
            logger.error(`Failed to complete exit: ${error.message}`, { domain: 'app', operation: 'completeAndExit', stack: error.stack });
            _handleExitFailure();
        }
    }, 500);
}

/**
 * Handles the initial click on the main exit button.
 * It checks for completion first; if not complete, it shows the exit confirmation modal.
 * In dev mode with gating disabled, allows immediate completion from the last slide.
 * @private
 */
async function _handleExitClick() {
    // Check completion status (handles normal completion flow)
    if (await checkCompletion()) {
        showCompletionModal();
        return;
    }

    // Dev mode override: if gating is disabled and we're on the last slide,
    // show completion modal even if requirements aren't met
    if (shouldBypassGating() && NavigationActions.isOnLastSlide()) {
        showCompletionModal();
        return;
    }

    eventBus.emit('ui:showModal', 'exit');
}


/**
 * Starts tracking time spent on a slide by recording start time in state.
 * If a timer is already running for this slide, it ends the previous session first.
 * @param {string} slideId - The ID of the slide to track.
 */
export function startSessionTimer(slideId) {
    if (!slideId) {
        throw new Error('[AppActions] startSessionTimer called without slideId');
    }

    const sessionData = stateManager.getDomainState('sessionData') || {};
    sessionData.slideStartTimes = sessionData.slideStartTimes || {};
    sessionData.slideDurations = sessionData.slideDurations || {};

    // If there's already a start time, end that session first
    const existingStartTime = sessionData.slideStartTimes[slideId];
    if (existingStartTime) {
        const duration = Date.now() - existingStartTime;
        sessionData.slideDurations[slideId] = (sessionData.slideDurations[slideId] || 0) + duration;
    }

    // Record new start time
    sessionData.slideStartTimes[slideId] = Date.now();
    stateManager.setDomainState('sessionData', sessionData);

    logger.debug(`[AppActions] Session timer started for: ${slideId}`);
}

/**
 * Ends the session timer for a slide and records the duration.
 * @param {string} slideId - The ID of the slide to stop tracking.
 * @returns {number|null} Duration in milliseconds, or null if no timer was active.
 */
export function endSessionTimer(slideId) {
    if (!slideId) {
        throw new Error('[AppActions] endSessionTimer called without slideId');
    }

    const sessionData = stateManager.getDomainState('sessionData') || {};
    sessionData.slideStartTimes = sessionData.slideStartTimes || {};
    sessionData.slideDurations = sessionData.slideDurations || {};

    const startTime = sessionData.slideStartTimes[slideId];
    if (!startTime) {
        return null; // No timer was active - expected behavior
    }

    const duration = Date.now() - startTime;
    sessionData.slideDurations[slideId] = (sessionData.slideDurations[slideId] || 0) + duration;
    delete sessionData.slideStartTimes[slideId];

    stateManager.setDomainState('sessionData', sessionData);
    logger.debug(`[AppActions] Session timer ended for: ${slideId}, duration: ${duration}ms`);
    return duration;
}

/**
 * Calculates the total session duration by summing all slide durations.
 * @returns {number} Total duration in milliseconds.
 */
export function getSessionDuration() {
    const sessionData = stateManager.getDomainState('sessionData') || {};
    const slideDurations = sessionData.slideDurations || {};
    return Object.values(slideDurations).reduce((total, duration) => total + duration, 0);
}

export function showCompletionModal() {
    const completionFeatures = courseConfig.completion || {};
    eventBus.emit('ui:prepareCompletionModal', {
        promptForComments: !!completionFeatures.promptForComments,
        promptForRating: !!completionFeatures.promptForRating,
    });
    eventBus.emit('ui:showModal', 'complete');
}

/**
 * Restarts the course by clearing all SCORM suspend data and reloading the page.
 * This is typically used when a learner has exhausted all assessment attempts.
 * WARNING: This cannot be undone - all progress will be lost.
 */
export async function restartCourse() {
    try {
        // Clear all suspend data
        await stateManager.clearAllData();

        // The beforeunload guard must not trigger since we're explicitly restarting
        setExitFlag();
        if (stateManager.canReload()) {
            // Reload the page to reinitialize from scratch
            window.location.reload();
        } else if (await stateManager.exitCourseWithSuspend()) {
            // Back to the LMS: the next launch starts from the first slide
            eventBus.emit('ui:lockCourseForExit', { completed: false });
        } else {
            _handleExitFailure();
        }
    } catch (error) {
        logger.error(`Failed to restart course: ${error.message}`, { domain: 'app', operation: 'restartCourse', stack: error.stack });
        throw error;
    }
}

/** The smallest course the proxy tests can drive: the real state and LMS modules, no UI. */
import stateManager from '../../../framework/js/state/state-manager.js';

window.course = { ready: false, error: null };
try {
    await stateManager.initializeConnection();
    stateManager.initialize();
    Object.assign(window.course, {
        ready: true,
        completion: stateManager.getCompletion(),
        resumed: stateManager.getBookmark(),
        bookmark: value => stateManager.setBookmark(value),
        // Saved with a delay, so a change made right before leaving is still pending
        note: value => stateManager.setDomainState('note', { value }),
        savedNote: stateManager.getDomainState('note')?.value,
        complete: () => stateManager.reportCompletion('completed'),
        save: () => stateManager.flush(),
        exit: () => stateManager.exitCourseComplete()
    });
} catch (error) {
    window.course.error = error.message;
}
navigator.sendBeacon('/started', window.course.error ?? 'ready');

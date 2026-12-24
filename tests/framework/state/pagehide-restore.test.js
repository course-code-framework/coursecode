import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));
vi.mock('../../../framework/js/state/state-manager.js', () => ({
    default: { prepareEmergencySave: vi.fn(), exitCourseWithSuspend: vi.fn() }
}));

import { LMSConnection } from '../../../framework/js/state/lms-connection.js';

describe('page restored from the back/forward cache', () => {
    const originalWindow = globalThis.window;
    let listeners;
    let reload;

    beforeEach(() => {
        listeners = {};
        reload = vi.fn();
        globalThis.window = {
            addEventListener: (type, cb) => { listeners[type] = cb; },
            location: { reload }
        };
    });

    afterEach(() => {
        globalThis.window = originalWindow;
    });

    function connect({ endsSession }) {
        const conn = new LMSConnection();
        let terminated = false;
        conn.driver = {
            isTerminated: () => terminated,
            emergencySave: () => { terminated = endsSession; }
        };
        conn.setupLifecycleHandlers();
        return { end: () => { terminated = true; } };
    }

    it('reloads when hiding the page ended the LMS session', () => {
        connect({ endsSession: true });
        listeners.pagehide();
        listeners.pageshow({ persisted: true });
        expect(reload).toHaveBeenCalledOnce();
    });

    it('does not reload on a normal page load', () => {
        connect({ endsSession: true });
        listeners.pageshow({ persisted: false });
        expect(reload).not.toHaveBeenCalled();
    });

    it('does not reload when the session is still open (LTI, standalone)', () => {
        connect({ endsSession: false });
        listeners.pagehide();
        listeners.pageshow({ persisted: true });
        expect(reload).not.toHaveBeenCalled();
    });

    it('does not reload after the learner exited the course', () => {
        connect({ endsSession: true }).end();
        listeners.pagehide();
        listeners.pageshow({ persisted: true });
        expect(reload).not.toHaveBeenCalled();
    });
});

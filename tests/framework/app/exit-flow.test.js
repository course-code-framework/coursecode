/**
 * Exit, restart and completion when saves fail, buttons are double-clicked or
 * the course ends on an assessment.
 */
import { JSDOM } from 'jsdom';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://lms.example.com/' });
vi.stubGlobal('window', dom.window);
vi.stubGlobal('document', dom.window.document);
afterAll(() => vi.unstubAllGlobals());

const mocks = vi.hoisted(() => ({
    state: {},
    lastSlide: true,
    assessments: [],
    submitted: new Set(),
    addRating: vi.fn(),
    showNotification: vi.fn(),
    stateManager: {
        getDomainState: vi.fn(() => null),
        setDomainState: vi.fn(),
        getCompletion: vi.fn(() => 'incomplete'),
        getSuccess: vi.fn(() => 'unknown'),
        reportCompletion: vi.fn(),
        reportSuccess: vi.fn(),
        flush: vi.fn(),
        exitCourseWithSuspend: vi.fn(),
        exitCourseComplete: vi.fn(),
        clearAllData: vi.fn(),
        canReload: vi.fn(() => true)
    }
}));

vi.mock('../../../course/course-config.js', () => ({ courseConfig: {} }));
vi.mock('../../../framework/js/state/index.js', () => ({ default: mocks.stateManager }));
vi.mock('../../../framework/js/navigation/NavigationActions.js', () => ({
    isOnLastSlide: () => mocks.lastSlide,
    syncProgressMeasure: vi.fn()
}));
vi.mock('../../../framework/js/navigation/NavigationState.js', () => ({
    getCurrentSlideId: () => 'last',
    addVisitedSlide: vi.fn()
}));
vi.mock('../../../framework/js/utilities/course-helpers.js', () => ({
    getSlidesByType: async () => mocks.assessments,
    getAssessmentConfigs: async () => new Map(mocks.assessments.map(a => [a.id, { completionRequirements: { requireSubmission: true } }]))
}));
vi.mock('../../../framework/js/managers/assessment-manager.js', () => ({
    resolveAssessmentId: slide => slide.id,
    meetsCompletionRequirements: id => mocks.submitted.has(id)
}));
vi.mock('../../../framework/js/managers/comment-manager.js', () => ({
    default: { addRating: mocks.addRating, addComment: vi.fn() }
}));
vi.mock('../../../framework/js/app/AppUI.js', () => ({
    showNotification: mocks.showNotification,
    getCompletionModalData: () => ({ rating: '5', comment: null })
}));
vi.mock('../../../framework/js/components/ui-components/index.js', () => ({ announceToScreenReader: vi.fn() }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

import { eventBus } from '../../../framework/js/core/event-bus.js';
import * as AppState from '../../../framework/js/app/AppState.js';
import * as AppActions from '../../../framework/js/app/AppActions.js';

const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const statuses = [];
const modals = [];
const locks = [];

AppActions.initAppActions();
eventBus.on('course:statusChanged', status => statuses.push(status));
eventBus.on('ui:showModal', key => modals.push(key));
eventBus.on('ui:lockCourseForExit', data => locks.push(data));

function click(action) {
    document.body.innerHTML = `<button data-action="${action}"></button>`;
    document.querySelector('button').click();
}

beforeEach(() => {
    vi.clearAllMocks();
    statuses.length = modals.length = locks.length = 0;
    mocks.lastSlide = true;
    mocks.assessments = [];
    mocks.submitted.clear();
    mocks.stateManager.flush.mockResolvedValue(true);
    mocks.stateManager.exitCourseWithSuspend.mockResolvedValue(true);
    mocks.stateManager.exitCourseComplete.mockResolvedValue(true);
    AppState.setExitInProgress(false);
    AppState.setExitIntentional(false);
});

describe('exit when the LMS does not save', () => {
    it('Exit on the last slide still opens the completion dialog', async () => {
        mocks.stateManager.flush.mockRejectedValue(new Error('commit failed'));
        click('exit-course');
        await settle(5);
        expect(modals).toEqual(['complete']);
    });

    it('a failed exit tells the learner and can be retried', async () => {
        mocks.stateManager.exitCourseWithSuspend.mockRejectedValueOnce(new Error('terminate failed'));
        click('confirm-exit');
        await settle(5);
        expect(mocks.showNotification).toHaveBeenCalledWith(expect.stringContaining('unable to finalize'), 'warning', 6000);

        click('confirm-exit');
        await settle(5);
        expect(locks).toEqual([{ completed: false }]);
    });

    it('Complete & Exit still exits when the save before it fails', async () => {
        mocks.stateManager.flush.mockRejectedValue(new Error('commit failed'));
        click('confirm-complete');
        await settle(600);
        expect(locks).toEqual([{ completed: true }]);
    });
});

it('a double click on Complete & Exit records the rating and exits once', async () => {
    document.body.innerHTML = '<button data-action="confirm-complete"></button>';
    const button = document.querySelector('button');
    button.click();
    await settle(20);
    button.click();
    await settle(600);
    expect(mocks.addRating).toHaveBeenCalledTimes(1);
    expect(mocks.stateManager.exitCourseComplete).toHaveBeenCalledTimes(1);
});

it('restarting marks the reload as intentional so the browser does not warn', async () => {
    mocks.stateManager.clearAllData.mockResolvedValue();
    await AppActions.restartCourse(); // jsdom ignores reload()
    expect(AppState.isExitIntentional()).toBe(true);
    expect(mocks.stateManager.exitCourseWithSuspend).not.toHaveBeenCalled();
});

it('restarting returns to the LMS when the launch URL works only once (cmi5)', async () => {
    mocks.stateManager.canReload.mockReturnValueOnce(false);
    await AppActions.restartCourse();
    expect(mocks.stateManager.clearAllData).toHaveBeenCalled();
    expect(locks).toEqual([{ completed: false }]);
});

describe('completion', () => {
    const conditional = {
        id: 'extra', type: 'assessment',
        navigation: { sequence: { includeByDefault: false } }
    };

    it('is reported when an assessment on the last slide is submitted', async () => {
        mocks.assessments = [{ id: 'exam', type: 'assessment' }];
        mocks.submitted.add('exam');
        eventBus.emit('assessment:submitted', { assessmentId: 'exam' });
        await settle(5);
        expect(mocks.stateManager.reportCompletion).toHaveBeenCalledWith('completed');
        expect(statuses.at(-1)).toMatchObject({ completionStatus: 'completed', isOnLastSlide: true });
    });

    it('does not wait for a conditional assessment outside this learner\'s path', async () => {
        mocks.assessments = [conditional];
        await expect(AppActions.checkCompletion()).resolves.toBe(true);
    });

    it('still waits for a locked assessment that is part of the course', async () => {
        mocks.assessments = [{
            id: 'exam', type: 'assessment', menu: { hidden: true },
            navigation: { gating: { conditions: [{ type: 'flag', key: 'ready' }] } }
        }];
        await expect(AppActions.checkCompletion()).resolves.toBe(false);
    });

    it('does not show the completion button after the learner has moved on during a slow save', async () => {
        mocks.stateManager.flush.mockImplementation(async () => { mocks.lastSlide = false; });
        await AppActions.checkCompletion();
        expect(statuses.at(-1).isOnLastSlide).toBe(false);
    });
});

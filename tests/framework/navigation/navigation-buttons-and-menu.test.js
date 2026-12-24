/**
 * Regression tests for Previous/Next state, menu locking and time gates,
 * run against the real NavigationUI. Uses JSDOM directly because the jsdom test
 * environment can't mock the course config import, which only exists in projects.
 */
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dom = new JSDOM('<!doctype html>', { url: 'https://lms.example.com/' });
vi.stubGlobal('window', dom.window);
vi.stubGlobal('document', dom.window.document);
afterAll(() => vi.unstubAllGlobals());

const mocks = vi.hoisted(() => ({
    domains: {},
    incomplete: new Set(),
    slides: []
}));

vi.mock('../../../course/course-config.js', () => ({ courseConfig: {} }));
vi.mock('../../../framework/js/state/index.js', () => ({
    default: {
        getDomainState: key => mocks.domains[key],
        setDomainState: (key, value) => { mocks.domains[key] = value; },
        getEntryMode: () => 'ab-initio',
        getBookmark: () => '',
        setBookmark: vi.fn(),
        updateProgressMeasure: vi.fn()
    }
}));
vi.mock('../../../framework/js/managers/assessment-manager.js', () => ({
    resolveAssessmentId: slide => slide.id,
    meetsCompletionRequirements: () => true
}));
vi.mock('../../../framework/js/app/AppActions.js', () => ({ showNotification: vi.fn() }));
vi.mock('../../../framework/js/app/AppUI.js', () => ({ showFooter: vi.fn() }));
vi.mock('../../../framework/js/engagement/engagement-manager.js', () => ({
    default: {
        evaluateRequirements: id => ({ complete: !mocks.incomplete.has(id), progress: {}, unmetRequirements: [] }),
        getProgress: () => null,
        cleanupSlide: vi.fn()
    }
}));
vi.mock('../../../framework/js/managers/accessibility-manager.js', () => ({ default: { announce: vi.fn() } }));
vi.mock('../../../framework/js/utilities/logger.js', () => ({
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn() }
}));
vi.mock('../../../framework/js/utilities/course-helpers.js', () => ({
    getSlideIndex: async id => mocks.slides.findIndex(s => s.id === id)
}));

const slide = (id, extra = {}) => ({ id, title: id, type: 'slide', engagement: { required: false }, ...extra });
const menuEntry = (id, label = id) => ({ type: 'slide', id, label, slideIndex: 0 });

let nav;

async function start(slides, menuTree = slides.map(s => menuEntry(s.id))) {
    vi.resetModules();
    mocks.slides = slides;
    document.documentElement.replaceChild(document.createElement('body'), document.body);
    document.body.innerHTML = `
        <nav id="menu"></nav>
        <main id="content"><div id="slide-container"></div></main>
        <button id="prevBtn"></button><button id="nextBtn"></button>`;
    document.getElementById('content').scrollTo = () => {};
    nav = await import('../../../framework/js/navigation/NavigationActions.js');
    await nav.init(slides, { showView: async () => {} }, menuTree, new Map());
}

const next = () => document.getElementById('nextBtn');
const prev = () => document.getElementById('prevBtn');
const item = id => document.querySelector(`.nav-item[data-slide-id="${id}"]`);

beforeEach(() => {
    // Production build: gating is enforced
    vi.stubEnv('MODE', 'production');
    for (const key of Object.keys(mocks.domains)) delete mocks.domains[key];
    mocks.incomplete.clear();
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

const lockedGate = { conditions: [{ type: 'flag', key: 'passed' }], message: 'Pass the exam first.' };

describe('Next and Previous follow the slide\'s own targets', () => {
    it('Next stays usable on a remedial slide whose exitTarget is open, though the following slide is locked', async () => {
        await start([
            slide('exam'),
            slide('remedial', { navigation: { controls: { exitTarget: 'exam' } } }),
            slide('summary', { navigation: { gating: lockedGate } })
        ]);
        await nav.goToSlide('remedial');
        expect(next().disabled).toBe(false);

        await nav.goToNextAvailableSlide();
        expect(nav.getCurrentSlideId()).toBe('exam');
    });

    it('Next stays usable when the slide with a nextTarget is the last one', async () => {
        await start([slide('a'), slide('b', { navigation: { controls: { nextTarget: 'a' } } })]);
        await nav.goToSlide('b');
        expect(next().disabled).toBe(false);
        expect(nav.isOnLastSlide()).toBe(true);
    });

    it('Next is blocked with the target\'s message when the target is locked', async () => {
        await start([
            slide('a', { navigation: { controls: { nextTarget: 'c' } } }),
            slide('b'),
            slide('c', { navigation: { gating: lockedGate } })
        ]);
        expect(next().disabled).toBe(true);
        expect(next().dataset.tooltip).toBe('Pass the exam first.');
    });

    it('starts on the first included slide, with Previous disabled, when the opening slide is excluded', async () => {
        await start([
            slide('hidden', { navigation: { sequence: { includeByDefault: false } } }),
            slide('a'),
            slide('b')
        ]);
        expect(nav.getCurrentSlideId()).toBe('a');
        expect(prev().disabled).toBe(true);
        await nav.goToSlide('b');
        expect(prev().disabled).toBe(false);
    });

    it('Previous is enabled on the first slide when it has a previousTarget', async () => {
        await start([slide('a', { navigation: { controls: { previousTarget: 'b' } } }), slide('b')]);
        expect(prev().disabled).toBe(false);
    });
});

describe('menu locking', () => {
    const required = { engagement: { required: true, requirements: [] } };

    it('unlocks later items, and drops their lock message, as soon as the open slide is complete', async () => {
        mocks.incomplete.add('a');
        await start([slide('a', required), slide('b')]);
        const button = item('b').querySelector('button');
        expect(item('b').classList.contains('locked')).toBe(true);
        expect(button.dataset.tooltip).toBe('Complete all required content in "a" before continuing.');
        expect(button.getAttribute('aria-label')).toContain('"a"');

        mocks.incomplete.clear();
        nav.sync();
        expect(item('b').classList.contains('locked')).toBe(false);
        expect(button.hasAttribute('data-tooltip')).toBe(false);
        expect(button.getAttribute('aria-label')).toBe('Go to b');
    });

    it('shows labels as text and keeps the whole of a label with quotes', async () => {
        await start([slide('a')], [menuEntry('a', 'The "<main>" tag')]);
        expect(item('a').querySelector('.slide-label').textContent).toBe('The "<main>" tag');
        expect(item('a').querySelector('button').getAttribute('aria-label')).toBe('Go to The "<main>" tag');
    });

    it('keeps every section around the current slide open', async () => {
        const section = (id, children) => ({ type: 'section', id, label: id, collapsible: true, defaultExpanded: true, children });
        await start([slide('a'), slide('b')], [
            section('outer', [section('inner', [menuEntry('a')])]),
            section('other', [menuEntry('b')])
        ]);
        const expanded = id => document.querySelector(`[data-section-id="${id}"]`).classList.contains('expanded');
        expect([expanded('outer'), expanded('inner'), expanded('other')]).toEqual([true, true, false]);
    });
});

describe('gating conditions', () => {
    it('opens a slide gated on time spent on the current slide once that time has passed', async () => {
        vi.useFakeTimers();
        await start([
            slide('a'),
            slide('b', { navigation: { gating: { conditions: [{ type: 'timeOnSlide', slideId: 'a', minSeconds: 30 }] } } })
        ]);
        // AppActions starts the slide timer on navigation:changed
        mocks.domains.sessionData = { slideStartTimes: { a: Date.now() }, slideDurations: {} };
        nav.sync();
        expect(next().disabled).toBe(true);

        await vi.advanceTimersByTimeAsync(31000);
        expect(next().disabled).toBe(false);
    });

    it('accepts the documented "flag" type and checks every objective status given', async () => {
        const { evaluateGatingCondition } = await import('../../../framework/js/navigation/navigation-helpers.js');
        const state = { getDomainState: key => ({ flags: { done: true }, objectives: { o: { completion_status: 'completed', success_status: 'failed' } } })[key] };
        expect(evaluateGatingCondition({ type: 'flag', key: 'done', equals: true }, state, new Map())).toBe(true);
        expect(evaluateGatingCondition(
            { type: 'objectiveStatus', objectiveId: 'o', completion_status: 'completed', success_status: 'passed' }, state, new Map()
        )).toBe(false);
    });
});

// @vitest-environment jsdom
/**
 * Preview panels: what an author does in a panel must reach the course files
 * in a form the framework accepts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectEdits, renderEditForm } from '../../lib/stub-player/edit-utils.js';
import { createConfigPanelHandlers, generateConfigPanel } from '../../lib/stub-player/config-panel.js';
import { createInteractionsPanelHandlers, generateInteractionsPanel } from '../../lib/stub-player/interactions-panel.js';
import { createEditModeHandlers } from '../../lib/stub-player/edit-mode.js';

const flush = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const json = (data, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => data, text: async () => '' });

let posts;
let routes;

beforeEach(() => {
    posts = [];
    routes = {};
    vi.stubGlobal('alert', vi.fn());
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
        if (options?.method === 'POST') {
            posts.push({ url, body: JSON.parse(options.body) });
            return routes[url] || json({ success: true });
        }
        return routes[url] || json({}, false);
    }));
});

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
});

function change(element, value) {
    element.value = value;
    element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input'));
}

const text = { type: 'string' };

describe('interaction edit form', () => {
    function open(item, properties) {
        document.body.innerHTML = renderEditForm(item, properties ? { properties } : null);
        return document.querySelector('.edit-form');
    }

    it('sends only changed values, with their paths and types', () => {
        const form = open(
            { prompt: 'P', tolerance: 0, units: 'kg', template: 'a {{b}}', caseSensitive: false },
            { prompt: text, tolerance: { type: 'number' }, units: text, template: text, caseSensitive: { type: 'boolean' } }
        );
        expect(form.querySelector('[name="tolerance"]').value).toBe('0');
        expect(collectEdits(form)).toEqual({});
        form.querySelector('[name="template"]').value = 'c {{d}}';
        form.querySelector('[name="tolerance"]').value = '';
        form.querySelector('[name="caseSensitive"]').value = 'true';
        expect(collectEdits(form)).toEqual({ template: 'c {{d}}', tolerance: null, caseSensitive: true });
    });

    it('edits drag-drop items, likert scale and choices by their real keys', () => {
        const form = open({
            items: [{ id: 'i1', content: 'Apple' }],
            dropZones: [{ id: 'z', label: 'Fruit' }],
            scale: [{ value: 1, text: 'Low' }],
            choices: [{ value: 'a"b', text: 'A' }, { value: 'c', text: 'C' }],
            correctAnswer: 'a"b'
        }, Object.fromEntries(['items', 'dropZones', 'scale', 'choices'].map(name => [name, { type: 'array' }])));
        expect(form.querySelector('[name="item-0"]').value).toBe('Apple');
        expect(form.querySelector('[name="scale-label-0"]').value).toBe('Low');
        form.querySelector('[name="item-0"]').value = 'Pear';
        form.querySelector('[name="scale-label-0"]').value = 'None';
        form.querySelector('[name="zone-label-0"]').value = 'Food';
        const radios = form.querySelectorAll('[name="correctChoice"]');
        expect(radios[0].value).toBe('a"b');
        radios[1].checked = true;
        expect(collectEdits(form)).toEqual({
            'items[0].content': 'Pear', 'scale[0].text': 'None', 'dropZones[0].label': 'Food', correctAnswer: 'c'
        });
    });

    it('lets a multi-select question have several correct choices', () => {
        const form = open({
            multiple: true, choices: [{ value: 'a', text: 'A', correct: true }, { value: 'b', text: 'B' }]
        }, { choices: { type: 'array' } });
        form.querySelectorAll('[name="correctChoice"]')[1].checked = true;
        expect(collectEdits(form)).toEqual({ 'choices[1].correct': true });
    });
});

describe('interactions panel', () => {
    async function open(tab) {
        document.body.innerHTML = generateInteractionsPanel();
        const navigateToSlide = vi.fn();
        const panel = createInteractionsPanelHandlers({ getCmiData: () => ({ 'cmi.location': 'exam-slide' }), navigateToSlide });
        routes['/_content-manifest.json'] = json({ slides: {} });
        routes['/__interaction-schemas'] = json({ schemas: {} });
        routes['/__assessments'] = json({ assessments: [{
            id: 'exam', slideId: 'exam-slide', title: 'Exam', settings: { randomizeOnRetake: false },
            questions: [], questionBanks: [{ id: 'b', questions: [{ id: 'q1', type: 'true-false', prompt: 'Old', correctAnswer: true }] }]
        }] });
        panel.setTab(tab);
        await panel.loadInteractions();
        return navigateToSlide;
    }

    it('edits question-bank questions in the slide file and keeps the form open when a save fails', async () => {
        await open('slide');
        document.querySelector('.interaction-edit-btn').click();
        document.querySelector('[name="prompt"]').value = 'New';
        routes['/__edit-interaction'] = json({ error: 'nope' }, false);
        document.querySelector('.edit-save-btn').click();
        await flush();
        expect(posts).toEqual([{ url: '/__edit-interaction', body: { slideId: 'exam-slide', interactionId: 'q1', edits: { prompt: 'New' } } }]);
        expect(document.querySelector('[name="prompt"]').value).toBe('New');
    });

    it('shows the framework\'s passing score when the assessment sets none', async () => {
        await open('assessments');
        expect(document.querySelector('[data-field="passingScore"]').value).toBe('70');
    });

    it('navigates once and saves settings under the slide id', async () => {
        const navigateToSlide = await open('assessments');
        document.querySelector('.assessment-meta .interaction-nav-btn').click();
        expect(navigateToSlide.mock.calls).toEqual([['exam-slide']]);
        const toggle = document.querySelector('[data-field="randomizeOnRetake"]');
        expect(toggle.classList.contains('on')).toBe(false);
        toggle.click();
        await flush();
        expect(posts[0].body).toEqual({ assessmentId: 'exam-slide', field: 'randomizeOnRetake', value: true });
    });
});

describe('config panel', () => {
    async function open(tab, config = {}, slide = {}) {
        document.body.innerHTML = generateConfigPanel();
        const panel = createConfigPanelHandlers({ getCmiData: () => ({ 'cmi.location': 's1' }) });
        routes['/__config'] = json({
            metadata: {}, slideDefaults: {}, navigation: {}, features: {}, scoring: null, objectives: [], objectiveIds: [],
            slideIds: [{ id: 's1', title: 'One', type: 'slide' }, { id: 'exam', title: 'Exam', type: 'assessment' }], ...config
        });
        routes['/__theme'] = json({ tokens: [] });
        routes['/__slide-config/s1'] = json({ id: 's1', ...slide });
        await panel.loadConfig();
        if (tab !== 'course') document.querySelector(`#stub-player-config-tabs [data-tab="${tab}"]`).click();
        await flush(20);
    }
    const written = () => posts.filter(post => post.url === '/__write').map(post => post.body);

    it('turns scoring on with the sources the course needs to start', async () => {
        await open('course');
        change(document.querySelector('#config-scoring-type'), 'weighted');
        await flush();
        expect(written()).toEqual([{ target: 'config', id: 'scoring', value: { type: 'weighted', sources: [{ id: 'assessment:exam', weight: 1 }] } }]);
    });

    it('adds the first gating condition and removes gating', async () => {
        await open('slide');
        document.querySelector('.gating-add-btn').click();
        await flush(20);
        change(document.querySelector('.gating-mode-select'), '');
        await flush();
        expect(written()).toEqual([
            { target: 'gating', id: 's1', value: { mode: 'all', conditions: [{ type: 'assessmentStatus', assessmentId: 'exam', requires: 'passed' }] } },
            { target: 'gating', id: 's1', value: null }
        ]);
    });

    it('requires engagement with a requirements list', async () => {
        await open('slide');
        document.querySelector('[data-slide-path="engagement.required"]').click();
        await flush();
        expect(written()[0].value).toEqual({ 'engagement.required': true, 'engagement.requirements': [] });
    });

    it('saves objective lists as arrays and flag values with their type', async () => {
        await open('objectives', { objectives: [
            { id: 'a', criteria: { type: 'allSlidesVisited', slideIds: ['s1'] } },
            { id: 'b', criteria: { type: 'allFlags', flags: ['x', { key: 'y', equals: 2 }] } },
            { id: 'c', criteria: { type: 'flag', key: 'k' } }
        ] });
        change(document.querySelector('[data-obj-path="criteria.slideIds"]'), 's1, exam');
        change(document.querySelector('[data-obj-path="criteria.flags"]'), 'y, z');
        change(document.querySelector('[data-obj-path="criteria.equals"]'), 'true');
        await flush(550);
        expect(written().map(({ value }) => value)).toEqual([
            { 'criteria.slideIds': ['s1', 'exam'] }, { 'criteria.flags': [{ key: 'y', equals: 2 }, 'z'] }, { 'criteria.equals': true }
        ]);
    });

    it('saves the defaults shown for a new criteria type', async () => {
        await open('objectives', { objectives: [{ id: 'a' }] });
        change(document.querySelector('[data-obj-path="criteria.type"]'), 'timeOnSlide');
        await flush();
        expect(written()[0].value).toEqual({ criteria: { type: 'timeOnSlide', slideId: '', minSeconds: 30 } });
    });

    it('shows every requirement type and adds time requirements lint accepts', async () => {
        const slide = { engagement: { required: true, requirements: [{ type: 'viewAllPanels' }] } };
        await open('engagement', {}, slide);
        expect(document.querySelector('.engagement-req-type').value).toBe('viewAllPanels');
        document.querySelector('.engagement-req-add').click();
        await flush();
        expect(written()[0].value['engagement.requirements'][1]).toEqual({ type: 'timeOnSlide', seconds: 30 });
    });
});

describe('edit mode', () => {
    it('saves unfinished text when edit mode is turned off', async () => {
        document.body.innerHTML = '<button id="stub-player-edit-mode-btn"></button><iframe id="stub-player-course-frame"></iframe>';
        const doc = document.getElementById('stub-player-course-frame').contentDocument;
        doc.queryCommandState = () => false; // Not implemented by jsdom
        doc.body.innerHTML = '<p data-edit-path="p.0">Old</p>';
        createEditModeHandlers({ getCmiData: () => ({ 'cmi.location': 'intro' }) });
        const button = document.getElementById('stub-player-edit-mode-btn');
        button.click();
        const paragraph = doc.querySelector('p');
        paragraph.click();
        paragraph.textContent = 'New';
        button.click();
        await flush();
        expect(posts).toHaveLength(1);
        expect(posts[0].body).toMatchObject({ slideFile: 'intro.js', editPath: 'p.0', newText: 'New', originalText: 'Old' });
        expect(paragraph.textContent).toBe('New');
    });

    describe('several saves on one page', () => {
        let doc;
        const el = text => [...doc.querySelectorAll('p, h2')].find(node => node.textContent === text);

        beforeEach(() => {
            document.body.innerHTML = '<button id="stub-player-edit-mode-btn"></button><iframe id="stub-player-course-frame"></iframe>';
            doc = document.getElementById('stub-player-course-frame').contentDocument;
            doc.queryCommandState = () => false;
            doc.body.innerHTML = `
                <p data-edit-path="p.0" data-edit-source="a.js#0@v1">One</p><p data-edit-path="p.1" data-edit-source="a.js#0@v1">Two</p>
                <p data-edit-path="p.0" data-edit-source="a.js#1@v1">Three</p><p data-edit-path="p.0" data-edit-source="b.js#0@v1">Other</p>`;
            createEditModeHandlers({ getCmiData: () => ({ 'cmi.location': 'intro' }) });
            document.getElementById('stub-player-edit-mode-btn').click();
        });
        afterEach(async () => {
            document.getElementById('stub-player-edit-mode-btn').click();
            await flush();
        });

        it('sends each save with the source as the save before left it', async () => {
            routes['/__edit'] = json({ success: true, version: 'v2' });
            const [one, three] = [el('One'), el('Three')];
            one.click();
            one.textContent = 'One!';
            three.click(); // Saves the first
            three.textContent = 'Three!';
            el('Other').click();
            await flush();
            expect(posts.map(({ body }) => body.editSource)).toEqual(['a.js#0@v1', 'a.js#1@v2']);
            expect(el('Other').dataset.editSource).toBe('b.js#0@v1');
        });

        it('keeps an edit open while its toolbar is used, and follows moved paths', async () => {
            routes['/__edit-tag'] = json({ success: true, version: 'v2', movedPaths: { 'p.0': 'h2.0', 'p.1': 'p.0' } });
            const one = el('One');
            const press = selector => {
                const button = doc.querySelector(selector);
                button.dispatchEvent(new doc.defaultView.MouseEvent('mousedown', { bubbles: true }));
                (button.isConnected ? button : doc.querySelector('.stub-player-format-toolbar')).click();
            };
            one.click();
            press('.tag-edit-btn');
            expect(one.getAttribute('contenteditable')).toBe('true');
            doc.querySelector('.tag-input').value = '<h2 class="big">';
            press('.tag-save-btn');
            await flush();
            expect(posts[0].body).toMatchObject({ editPath: 'p.0', newTag: 'h2', newClasses: 'big', shownClasses: '' });
            expect(el('Two').dataset).toMatchObject({ editPath: 'p.0', editSource: 'a.js#0@v2' });
            expect(el('Three').dataset).toMatchObject({ editPath: 'p.0', editSource: 'a.js#1@v2' });
        });

        it('saves nothing for text that was only clicked', async () => {
            const one = el('One');
            one.innerHTML = 'One <b>bold</b>&nbsp;x';
            one.click();
            el('Other').click();
            await flush();
            expect(posts).toEqual([]);
            expect(one.innerHTML).toBe('One <b>bold</b>&nbsp;x');
        });

        it('shows the lost text when a save is refused', async () => {
            routes['/__edit'] = json({ error: 'changed' }, false);
            const one = el('One');
            one.click();
            one.textContent = 'My words';
            el('Other').click();
            await flush();
            expect(alert.mock.calls.flat().join()).toMatch(/changed[\s\S]*My words/);
            expect(one.textContent).toBe('One');
        });
    });
});

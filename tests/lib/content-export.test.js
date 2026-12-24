/**
 * Regression tests: the content export and the Review panel must show all of a
 * slide's readable content, every question type and question bank, and must
 * honour the --no-answers / --no-feedback / --no-interactions options.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getContentExport } from '../../lib/export-content.js';
import { generateContentHtml } from '../../lib/stub-player/content-generator.js';
import { interactionToJson } from '../../lib/interaction-formatters.js';
import { describeContent, parseElements } from '../../lib/course-parser.js';

const SLIDE = `
export const slide = { render(root) {
    root.innerHTML = \`
        <header class="slide-header"><h1>Q&amp;A</h1><p>Intro</p></header>
        <table><tr><th>Name</th><th>Use</th></tr><tr><td>A | B</td><td>first<br>second</td></tr></table>
        <div data-component="tabs">
            <div class="tab-list"><button data-action="select-tab" data-tab="one">Overview</button><button data-action="select-tab" data-tab="two">Details</button></div>
            <div id="one" class="tab-content"><p>Overview text</p></div>
            <div id="two" class="tab-content"><p>Details text</p></div>
        </div>
        <div data-component="steps"><div class="step"><div class="step-number">1</div><div class="step-content"><h3>Plan</h3><p>Write it down</p></div></div></div>
        <div data-component="stats"><div class="stat"><span class="stat-value">98%</span><span class="stat-label">Pass rate</span></div></div>
        <div data-component="checklist"><div class="checklist-item completed"><span>Done item</span></div><div class="checklist-item"><span>Open item</span></div></div>
        <aside class="callout"><h4>Watch out</h4><p>Callout text</p></aside>
        <h4>Small heading</h4>
        <pre><code>line one
line &lt;two&gt;</code></pre>
    \`;
    createMultipleChoiceQuestion({ id: 'mc', prompt: 'Pick', choices: [{ value: 'a', text: 'Alpha' }, { value: 'b', text: 'Beta' }], correctAnswer: 'b', feedback: { correct: 'Well done' } });
    createMatchingQuestion({ id: 'match', prompt: 'Pair', pairs: [{ id: 'p', text: 'Dog', match: 'Bark' }] });
    createFillInQuestion({ id: 'fill', prompt: 'Complete', template: 'The {{word}}', blanks: { word: { correct: 'secret' } } });
} };`;

const EXAM = `
export const config = {
    id: 'exam', assessmentId: 'exam', title: 'Exam', settings: { passingScore: 80 },
    questionBanks: [{ id: 'bank', selectCount: 1, questions: [
        { type: 'multiple-choice', id: 'bank-q', prompt: 'Bank question', choices: [{ value: 'a', text: 'Yes', correct: true }, { value: 'b', text: 'No' }] }
    ] }]
};
export const slide = createAssessment(config);`;

const CONFIG = `
export const courseConfig = {
    metadata: { title: 'Course', version: 2 },
    objectives: [{ id: 'o', description: 'All', criteria: { type: 'allSlidesVisited' } }],
    structure: [
        { type: 'slide', id: 'intro', component: '@slides/intro.js', title: 'Intro', navigation: { gating: { conditions: [{ type: 'stateFlag', key: 'seen' }] } } },
        { type: 'assessment', id: 'exam', component: '@slides/exam.js', title: 'Exam' },
        { type: 'assessment', id: 'broken', component: '@slides/broken.js', title: 'Broken' }
    ]
};`;

let coursePath;

beforeEach(() => {
    coursePath = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-content-'));
    fs.mkdirSync(path.join(coursePath, 'slides'));
    fs.writeFileSync(path.join(coursePath, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(coursePath, 'course-config.js'), CONFIG);
    fs.writeFileSync(path.join(coursePath, 'slides', 'intro.js'), SLIDE);
    fs.writeFileSync(path.join(coursePath, 'slides', 'exam.js'), EXAM);
    fs.writeFileSync(path.join(coursePath, 'slides', 'broken.js'), 'export const slide = {};');
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(coursePath, { recursive: true, force: true });
});

describe('Markdown content export', () => {
    it('exports tables, tab titles, layout components and code', async () => {
        const md = await getContentExport({ coursePath });
        expect(md).toContain('| Name | Use |\n| --- | --- |\n| A \\| B | first second |');
        expect(md).toContain('<summary>Overview</summary>\n\nOverview text');
        expect(md).toContain('<summary>Details</summary>\n\nDetails text');
        expect(md).toContain('1. **Plan** - Write it down');
        expect(md).toContain('- **98%** - Pass rate');
        expect(md).toContain('- [x] Done item\n- [ ] Open item');
        expect(md).toContain('> #### Watch out\n>\n> Callout text');
        expect(md).toContain('#### Small heading');
        expect(md).toContain('```\nline one\nline <two>\n```');
    });

    it('exports question banks and survives an assessment it cannot read', async () => {
        const md = await getContentExport({ coursePath });
        expect(md).toContain('Bank question');
        expect(md).toContain('| A | Yes | ✓ |');
        expect(md).toContain('[Assessment configuration could not be read]');
        const quiz = await getContentExport({ coursePath, interactionsOnly: true });
        expect(quiz).toContain('Bank question');
        expect(quiz).toContain('Total assessment questions: 1');
    });

    const exportWith = settings => {
        fs.writeFileSync(path.join(coursePath, 'slides', 'exam.js'), EXAM.replace('{ passingScore: 80 }', settings));
        return Promise.all([
            getContentExport({ coursePath }), getContentExport({ coursePath, interactionsOnly: true }), generateContentHtml({ coursePath })
        ]);
    };

    it.each([
        ['{ allowReview: true }', 70],
        ['{ passingScore: null }', 70],
        ['{ passingScore: 0 }', 0]
    ])('shows the passing score that %s results in', async (settings, score) => {
        const [markdown, interactions, html] = await exportWith(settings);
        expect(markdown).toContain(`| Passing Score | ${score}% |`);
        expect(interactions).toContain(`**Passing Score:** ${score}%`);
        expect(html).toContain(`Passing score:</strong> ${score}%`);
    });

    it('does not claim a default when code sets the passing score', async () => {
        for (const output of await exportWith('{ passingScore: getScore() }')) expect(output).not.toMatch(/Passing score/i);
    });

    it.each([
        ['{ min: 5, max: null }', '5 or more'],
        ["{ exact: '', min: null, max: 9 }", '9 or less'],
        ['{ exact: null, min: 0, max: 9 }', '0 to 9'],
        ['{ exact: 0 }', '0']
    ])('treats empty bounds of %s as missing', async (range, text) => {
        fs.writeFileSync(path.join(coursePath, 'slides', 'intro.js'), SLIDE.replace('createFillInQuestion(',
            `createNumericQuestion({ id: 'num', prompt: 'How many', correctRange: ${range} });\n    createFillInQuestion(`));
        expect(await getContentExport({ coursePath })).toContain(`**Correct Answer:** ${text}\n`);
        expect(await generateContentHtml({ coursePath })).toMatch(new RegExp(`>[^<]*\\b${text}<`));
    });

    it('describes the slideVideoComplete requirement', async () => {
        fs.writeFileSync(path.join(coursePath, 'course-config.js'), CONFIG.replace("title: 'Intro',",
            "title: 'Intro', engagement: { required: true, requirements: [{ type: 'slideVideoComplete' }] },"));
        expect(await getContentExport({ coursePath })).toContain('Watch every video file on the slide');
    });

    it('marks correctAnswer choices and keeps the fill-in prompt', async () => {
        const md = await getContentExport({ coursePath });
        expect(md).toContain('| B | Beta | ✓ |');
        expect(md).toContain('**Prompt:** Complete');
        expect(md).toContain('Flag "seen" = true');
        expect(md).not.toContain('undefined');
    });
});

describe('JSON content export', () => {
    const load = async options => JSON.parse(await getContentExport({ coursePath, format: 'json', ...options }));

    it('includes questions, banks and matching items without internal schemas', async () => {
        const { structure } = await load();
        expect(structure[0].interactions.find(i => i.id === 'match').pairs).toEqual([{ id: 'p', text: 'Dog', match: 'Bark' }]);
        expect(structure[0].interactions[0]).not.toHaveProperty('schema');
        expect(structure[1].questionBanks[0].questions[0].id).toBe('bank-q');
    });

    it('leaves out answers, feedback and interactions when asked', async () => {
        const text = JSON.stringify((await load({ includeAnswers: false, includeFeedback: false })).structure.map(({ content: _content, ...item }) => item));
        for (const hidden of ['correctAnswer', '"correct"', 'secret', 'Bark', 'Well done']) expect(text).not.toContain(hidden);
        const { structure } = await load({ excludeInteractions: true });
        expect(structure[0]).not.toHaveProperty('interactions');
        expect(structure[1]).not.toHaveProperty('questionBanks');
        expect((await load({ interactionsOnly: true })).structure[0]).not.toHaveProperty('content');
    });

    it('accepts blanks written as an object', () => {
        const interaction = { id: 'f', type: 'fill-in', blanks: { word: { correct: 'x', placeholder: 'type' } } };
        expect(interactionToJson(interaction).blanks).toEqual([{ label: 'word', placeholder: 'type' }]);
    });
});

describe('Review panel content', () => {
    it('shows choices, assessment questions and entities correctly', async () => {
        const html = await generateContentHtml({ coursePath });
        expect(html).toContain('Q&amp;A');
        expect(html).not.toContain('&amp;amp;');
        expect(html).toMatch(/Beta <span class="correct-indicator">/);
        expect(html).toContain('Bank question');
        expect(html).toContain('Bark');
        expect(html).toContain('<th>Name</th>');
        expect(html).toContain('<summary>Overview</summary><p>Overview text</p>');
    });

    it('shows each piece of nested content once', async () => {
        const html = await generateContentHtml({ coursePath });
        for (const text of ['Callout text', 'Write it down', 'Details text']) {
            expect(html.split(text)).toHaveLength(2);
        }
    });

    it('finds a slide whose id differs from its file name', async () => {
        fs.renameSync(path.join(coursePath, 'slides', 'intro.js'), path.join(coursePath, 'slides', '01-intro.js'));
        fs.writeFileSync(path.join(coursePath, 'course-config.js'), CONFIG.replace('@slides/intro.js', '@slides/01-intro.js'));
        expect(await generateContentHtml({ coursePath })).toContain('Callout text');
    });
});

describe('describeContent', () => {
    it('keeps text written next to nested blocks', () => {
        expect(describeContent(parseElements('<ul><li>Outer<ul><li>Inner</li></ul></li></ul>'))).toEqual([{
            type: 'list', ordered: false, items: [{
                text: 'Outer', blocks: [{ type: 'list', ordered: false, items: [{ text: 'Inner', blocks: [] }] }]
            }]
        }]);
    });
});

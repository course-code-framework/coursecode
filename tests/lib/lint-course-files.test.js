/**
 * Regression tests: lint results must agree with the documented course format,
 * and catalogs must include the course's own files.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { lintCourse } from '../../lib/build-linter.js';
import { getAllIcons } from '../../lib/schema-extractor.js';
import { parseCmi5Manifest, parseManifest } from '../../lib/manifest-parser.js';

let project;
let cwd;

beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lint-'));
    cwd = process.cwd();
    process.chdir(project);
    write('course/theme.css', '');
});

afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(project, { recursive: true, force: true });
});

function write(file, content) {
    const target = path.join(project, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
}

function lint(slide, config = {}) {
    return lintCourse({
        metadata: { title: 'T', version: '1.0.0', language: 'en' },
        structure: [{ type: 'slide', id: 'one', component: '@slides/one.js', title: 'One', engagement: { required: false }, ...slide }],
        ...config
    }, path.join(project, 'course'));
}

const slideWith = html => `export const slide = { render() { const el = document.createElement('div'); el.innerHTML = \`${html}\`; return el; } };\n`;
const assessmentWith = (settings, extra = '') => `
export const config = { id: 'one', ${extra} settings: ${settings} };
const questions = [{ id: 'q1', type: 'true-false', prompt: 'P', weight: 1, correctAnswer: true }];
export const slide = { assessmentId: config.id, render() { return createAssessment({ ...config, questions }); } };
`;

describe('coursecode lint', () => {
    it('accepts conditional classes and still checks the literal ones', async () => {
        write('course/slides/one.js', slideWith('<div class="card ${on ? "is-on" : \'\'} made-up btn-${kind}">x</div><p class="${a}"></p>'));
        const { warnings } = await lint();
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('"made-up"');
    });

    it('accepts classes defined by a custom component\'s styles export', async () => {
        write('course/components/info-box.js', 'export const schema = { type: \'info-box\' };\nexport const styles = `.info-box-note { color: red; }`;\n');
        write('course/slides/one.js', slideWith('<div class="info-box-note">x</div>'));
        expect((await lint()).warnings).toEqual([]);
    });

    it('checks slideVideoComplete against the videos on the slide', async () => {
        const video = src => `<div data-component="video-player" data-video-id="v${src.length}" data-video-src="${src}"></div>`;
        const external = video('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
        const engagement = { required: true, requirements: [{ type: 'slideVideoComplete' }] };
        const lintVideos = async html => {
            write('course/slides/one.js', slideWith(html));
            const { errors, warnings } = await lint({ engagement });
            return [...errors, ...warnings].filter(message => message.includes('slideVideoComplete'));
        };
        expect(await lintVideos(external + video('https://cdn.example.com/a.mp4'))).toEqual([]);
        expect(await lintVideos(external)).toEqual([expect.stringContaining('only YouTube or Vimeo')]);
        expect(await lintVideos('<p>x</p>')).toEqual([expect.stringContaining('no video-player component')]);
    });

    it('accepts percent-encoded asset paths', async () => {
        write('course/assets/images/my photo.png', 'png');
        write('course/slides/one.js', slideWith('<img src="course/assets/images/my%20photo.png" alt="">'));
        expect((await lint()).errors).toEqual([]);
    });

    it('accepts the documented timeOnSlide and flag conditions', async () => {
        write('course/slides/one.js', slideWith('<p>x</p>'));
        const { errors } = await lint({
            engagement: { required: true, requirements: [{ type: 'timeOnSlide', minSeconds: 120 }] },
            navigation: { gating: { conditions: [{ type: 'flag', key: 'done' }] } }
        });
        expect(errors).toEqual([]);
    });

    it('accepts icons.js written with unquoted keys or no trailing semicolon', async () => {
        write('course/icons.js', 'export const customIcons = { rocket: `<path d="M1 1"/>` }\n');
        write('course/slides/one.js', slideWith('<p>x</p>'));
        expect((await lint({ menu: { icon: 'rocket' } })).warnings).toEqual([]);
        expect(getAllIcons().rocket).toMatchObject({ source: 'custom', svg: '<path d="M1 1"/>' });
    });

    it('reports invalid assessment settings and objective links', async () => {
        write('course/slides/one.js', assessmentWith('{ passingScore: 150 }', "assessmentObjective: 'nope',"));
        const { errors } = await lint({ type: 'assessment' });
        expect(errors.join('\n')).toMatch(/passingScore must be 0-100/);
        expect(errors.join('\n')).toMatch(/invalid assessmentObjective: "nope"/);
    });

    it('does not guess about assessment settings it cannot read', async () => {
        write('course/slides/one.js', assessmentWith('{ passingScore: getScore(), attemptsBeforeRemedial: 1, remedialSlideIds: getSlides() }', 'assessmentObjective: null,'));
        expect((await lint({ type: 'assessment' })).errors).toEqual([]);
    });

    const question = extra => `{ id: 'q1', type: 'true-false', prompt: 'P', correctAnswer: true${extra} }`;
    const exam = (config, body) => `
import { shared, makeQuestions } from './shared.js';
export const config = { id: 'one', assessmentObjective: null, settings: {}${config} };
export const slide = { assessmentId: config.id, render() { ${body} } };
`;

    it.each([
        ['questions defined in render()', '', `const questions = [${question('')}]; return AssessmentManager.createAssessment({ ...config, questions }, {});`, /Question 1 missing required 'weight'/],
        ['questions in the config', `, questions: [${question(", weight: '2'")}]`, 'return AssessmentManager.createAssessment(config);', /Question 1 weight must be a number, got "2"/],
        ['question banks', `, questionBanks: [{ id: 'b', selectCount: 1, questions: [${question(', weight: -1')}] }]`, 'return createAssessment(config);', /Bank 1 Question 1 weight must be positive/],
        ['questions without a type', ', questions: [{ id: \'q1\', prompt: \'P\', weight: 1 }]', 'return createAssessment(config);', /Question 1 missing required 'type'/]
    ])('checks the weight and fields of %s', async (_name, config, body, message) => {
        write('course/slides/one.js', exam(config, body));
        const { errors } = await lint({ type: 'assessment' });
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(message);
    });

    it.each([
        ['a computed weight', `, questions: [${question(', weight: POINTS * 2')}]`, 'return createAssessment(config);'],
        ['a spread question', `, questions: [{ ...shared, ${question('').slice(2)}, ...shared]`, 'return createAssessment(config);'],
        ['questions from a function', ', questions: makeQuestions()', 'return createAssessment(config);'],
        ['weights added later', '', `const questions = [${question('')}]; return createAssessment({ ...config, questions: questions.map(q => ({ ...q, weight: 1 })) });`],
        ['a bank filled at runtime', ', questionBanks: [{ id: \'b\', selectCount: 5, questions: [...makeQuestions()] }]', 'return createAssessment(config);']
    ])('does not guess about %s', async (_name, config, body) => {
        write('course/slides/one.js', exam(config, body));
        expect((await lint({ type: 'assessment' })).errors).toEqual([]);
    });

    it('checks gating on assessment slides', async () => {
        write('course/slides/one.js', assessmentWith('{}'));
        const { errors } = await lint({
            type: 'assessment',
            navigation: { gating: { conditions: [{ type: 'objectiveStatus', objectiveId: 'missing' }] } }
        });
        expect(errors.join('\n')).toContain('unknown objectiveId: "missing"');
    });
});

describe('manifest parser', () => {
    it('returns readable titles', () => {
        expect(parseCmi5Manifest('<course id="x"><title><langstring lang="en">Safety &amp; Health &lt;1&gt; &#39;A&apos;</langstring></title></course>').title)
            .toBe('Safety & Health <1> \'A\'');
        expect(parseManifest('<organization identifier="o"><title>R&amp;D &amp;lt;</title></organization>').title).toBe('R&D &lt;');
    });
});

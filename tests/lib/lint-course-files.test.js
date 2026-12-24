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
const questions = [{ id: 'q1', type: 'true-false', prompt: 'P', correctAnswer: true }];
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

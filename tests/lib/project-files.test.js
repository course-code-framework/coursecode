/**
 * Regression tests: create, clean, new, and upgrade must not corrupt or delete
 * files the author owns.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { stampCourseTitle } from '../../lib/create.js';
import { clean, newAssessment, newSlide } from '../../lib/scaffold.js';
import { upgrade } from '../../lib/upgrade.js';

const TEMPLATE_ASSETS = fileURLToPath(new URL('../../template/course/assets', import.meta.url));

let project;
let cwd;

beforeEach(() => {
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-project-'));
    cwd = process.cwd();
    process.chdir(project);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.mkdirSync(path.join(project, 'course', 'slides'), { recursive: true });
});

afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    fs.rmSync(project, { recursive: true, force: true });
});

const read = file => fs.readFileSync(path.join(project, file), 'utf-8');

describe('stampCourseTitle', () => {
    it('keeps dollar signs in the title', () => {
        const result = stampCourseTitle("    title: 'Course Title',\n", "Save $1 & $$ with $&");
        expect(result).toBe("    title: 'Save $1 & $$ with $&',\n");
    });
});

describe('coursecode clean', () => {
    it('keeps a demo-named asset the author replaced and removes untouched demos', () => {
        fs.cpSync(TEMPLATE_ASSETS, path.join(project, 'course', 'assets'), { recursive: true });
        fs.writeFileSync(path.join(project, 'course/assets/images/logo.svg'), '<svg>client logo</svg>');
        clean();
        expect(read('course/assets/images/logo.svg')).toBe('<svg>client logo</svg>');
        expect(fs.existsSync(path.join(project, 'course/assets/images/course-architecture.svg'))).toBe(false);
        expect(fs.existsSync(path.join(project, 'course/assets/docs/example_pdf_2.pdf'))).toBe(false);
    });
});

describe('coursecode new', () => {
    it('writes loadable files for ids with punctuation', async () => {
        newSlide("what's `new` & ${next}");
        const slide = await import(pathToFileURL(path.join(project, 'course/slides', "what's `new` & ${next}.js")).href);
        const container = {};
        vi.stubGlobal('document', { createElement: () => container });
        slide.slide.render();
        expect(container.innerHTML).toContain("What's `new` &amp; ${next}");

        newAssessment("what's-next");
        vi.stubGlobal('CourseCode', { AssessmentManager: {} });
        const assessment = await import(pathToFileURL(path.join(project, 'course/slides', "what's-next.js")).href);
        vi.unstubAllGlobals();
        expect(assessment.config.id).toBe("what's-next");
    });

    it('accepts an id typed with its .js extension', () => {
        newSlide('intro.js');
        expect(fs.existsSync(path.join(project, 'course/slides/intro.js'))).toBe(true);
    });
});

describe('coursecode upgrade', () => {
    it('upgrades a project whose .coursecoderc.json has no frameworkVersion', async () => {
        fs.writeFileSync(path.join(project, '.coursecoderc.json'), '{"cloudId":"abc"}');
        await upgrade();
        const rc = JSON.parse(read('.coursecoderc.json'));
        expect(rc.cloudId).toBe('abc');
        expect(rc.frameworkVersion).toMatch(/^\d+\.\d+\.\d+/);
        expect(fs.existsSync(path.join(project, 'framework'))).toBe(true);
    });

    it('never overwrites an earlier config backup', async () => {
        fs.writeFileSync(path.join(project, '.coursecoderc.json'), '{"frameworkVersion":"0.0.1"}');
        fs.writeFileSync(path.join(project, 'vite.config.js'), '// author config');
        await upgrade({ configs: true, force: true });
        fs.writeFileSync(path.join(project, 'vite.config.js'), '// second config');
        await upgrade({ configs: true, force: true });
        expect(read('vite.config.js.backup')).toBe('// author config');
        expect(read('vite.config.js.backup-2')).toBe('// second config');
    });
});

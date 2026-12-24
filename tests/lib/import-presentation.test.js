/**
 * Regression tests: a course imported from PowerPoint must be loadable by the
 * framework, keep every slide image in order, and never leave a half-made
 * project behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { importInPlace, importPresentation } from '../../lib/import.js';
import { lintCourse } from '../../lib/build-linter.js';
import { flattenStructure } from '../../lib/validation-rules.js';

let work;
let cwd;

beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-import-'));
    cwd = process.cwd();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    fs.rmSync(work, { recursive: true, force: true });
});

function writeImages(names) {
    const dir = path.join(work, 'images');
    fs.mkdirSync(dir, { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(dir, name), name);
    return dir;
}

function writeDeck(name = 'Safety Training.pptx') {
    const deck = path.join(work, name);
    fs.writeFileSync(deck, 'not a real pptx');
    return deck;
}

async function loadConfig(courseDir) {
    const url = `${pathToFileURL(path.join(courseDir, 'course-config.js')).href}?t=${Math.random()}`;
    return (await import(url)).courseConfig;
}

describe('PowerPoint import', () => {
    it('generates slide modules and a config the framework can load', async () => {
        const courseDir = path.join(work, 'course');
        const slidesDir = writeImages(['Slide1.PNG', 'Slide2.PNG']);
        await importInPlace(writeDeck(), courseDir, { slidesDir });

        const config = await loadConfig(courseDir);
        expect(config.metadata.title).toBe('Safety Training');
        const slides = flattenStructure(config.structure);
        expect(slides).toHaveLength(2);
        for (const slide of slides) {
            expect(slide.type).toBe('slide');
            expect(slide.engagement).toEqual({ required: false });
            const file = path.join(courseDir, slide.component.replace('@slides/', 'slides/'));
            const module = await import(pathToFileURL(file).href);
            const container = {};
            vi.stubGlobal('document', { createElement: () => container });
            module.slide.render();
            vi.unstubAllGlobals();
            const src = container.innerHTML.match(/src="([^"]+)"/)[1];
            expect(fs.existsSync(path.join(work, src))).toBe(true);
        }
        const { errors } = await lintCourse(config, courseDir);
        expect(errors).toEqual([]);
    });

    it('keeps every image, in natural order, whatever the files are called', async () => {
        const courseDir = path.join(work, 'course');
        const slidesDir = writeImages(['Module 2 - Slide10.png', 'Module 2 - Slide1.png', 'Module 2 - Slide3.png']);
        await importInPlace(writeDeck(), courseDir, { slidesDir });

        const read = n => fs.readFileSync(path.join(courseDir, 'assets', 'slides', `slide-0${n}.png`), 'utf-8');
        expect([read(1), read(2), read(3)]).toEqual([
            'Module 2 - Slide1.png', 'Module 2 - Slide3.png', 'Module 2 - Slide10.png'
        ]);
    });

    it('does not create a project when the slide images are missing', async () => {
        process.chdir(work);
        vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
        const deck = writeDeck();
        await expect(importPresentation(deck, { slidesDir: path.join(work, 'nope'), install: false })).rejects.toThrow('exit 1');
        await expect(importPresentation(deck, { slidesDir: writeImages([]), install: false })).rejects.toThrow('exit 1');
        expect(fs.existsSync(path.join(work, 'safety-training'))).toBe(false);
    });

    it('uses --name as the course title and prints the real folder', async () => {
        process.chdir(work);
        await importPresentation(writeDeck(), {
            name: 'Seth\'s Fire & Safety', slidesDir: writeImages(['1.png']), install: false
        });
        const config = await loadConfig(path.join(work, 'seths-fire-safety', 'course'));
        expect(config.metadata.title).toBe('Seth\'s Fire & Safety');
        const output = console.log.mock.calls.flat().join('\n');
        expect(output).toContain('cd seths-fire-safety\n   coursecode preview');
    });
});

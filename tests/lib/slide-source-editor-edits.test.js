/**
 * Visual edits must change only the value the author edited, whatever the
 * slide source around it looks like.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    editAssessmentSetting, editContent, editInteractionField, editInteractionFields, editTag
} from '../../lib/slide-source-editor.js';
import { getTemplatesVersion, parseElements, resolveElementByPath } from '../../lib/course-parser.js';

const findElementByPath = (html, target) => resolveElementByPath(parseElements(html), target);

let coursePath;
let slidePath;

beforeEach(() => {
    coursePath = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-edits-'));
    fs.mkdirSync(path.join(coursePath, 'slides'));
    slidePath = path.join(coursePath, 'slides', 'intro.js');
});

afterEach(() => fs.rmSync(coursePath, { recursive: true, force: true }));

const read = () => fs.readFileSync(slidePath, 'utf8');
const writeSlide = source => fs.writeFileSync(slidePath, source);
const editField = (field, value, id = 'q1') => editInteractionField(coursePath, 'intro', id, field, value);

describe('interaction fields', () => {
    it.each([
        ['an apostrophe in a double-quoted string', '"What\'s X?"'],
        ['an escaped quote', "'It\\'s X?'"],
        ['a brace in the text', "'Use } to close'"],
        ['quotes in a template literal', '`Say "hi" and \'bye\'`']
    ])('replaces a prompt with %s', (_name, literal) => {
        writeSlide(`createTrueFalseQuestion({ id: 'q1', prompt: ${literal}, correctAnswer: true });\n`);
        editField('prompt', 'New "prompt" it\'s `$& ${x}`');
        const configs = [];
        new Function('createTrueFalseQuestion', read())(config => configs.push(config));
        expect(configs).toEqual([{ id: 'q1', prompt: 'New "prompt" it\'s `$& ${x}`', correctAnswer: true }]);
        expect(read().match(/prompt:/g)).toHaveLength(1);
    });

    it('replaces a whole array value', () => {
        writeSlide("createX({ id: 'q1', correctAnswer: ['a', 'b'], tolerance: 1 });\n");
        editField('correctAnswer', ['c']);
        expect(read()).toBe("createX({ id: 'q1', correctAnswer: ['c'], tolerance: 1 });\n");
    });

    it('ignores comments and nested objects that look like the field', () => {
        writeSlide([
            'createX({',
            "    // prompt: 'not this' }",
            "    feedback: { prompt: 'nor this' },",
            "    id: 'q1',",
            "    prompt: 'Old'",
            '});',
            ''
        ].join('\n'));
        editField('prompt', 'New');
        expect(read()).toContain("// prompt: 'not this' }");
        expect(read()).toContain("feedback: { prompt: 'nor this' }");
        expect(read()).toContain("    prompt: 'New'\n");
    });

    it('edits the interaction, not a choice that has the same id', () => {
        writeSlide("const items = [{ id: 'q1', text: 'x' }];\ncreateX({ id: 'q1', prompt: 'Old', items });\n");
        editField('prompt', 'New');
        expect(read()).toContain("createX({ id: 'q1', prompt: 'New', items });");
    });

    it('adds a missing value field instead of reporting a save that did nothing', () => {
        writeSlide("createX({\n    id: 'q1',\n    prompt: 'P' // shown first\n});\n");
        editField('tolerance', '0.5');
        expect(read()).toBe("createX({\n    id: 'q1',\n    prompt: 'P', // shown first\n    tolerance: 0.5\n});\n");
    });

    it('keeps a numeric-looking string answer a string', () => {
        writeSlide("createX({ id: 'q1', correctAnswer: '1' });\n");
        editField('correctAnswer', '2');
        expect(read()).toContain("correctAnswer: '2'");
    });

    it('refuses to replace a computed or shared value', () => {
        const source = "const shared = [{ value: 'a', text: 'A' }];\ncreateX({ id: 'q1', prompt: t('p'), choices: shared });\ncreateX({ id: 'q2', choices: shared });\n";
        writeSlide(source);
        expect(() => editField('prompt', 'New')).toThrow(/computed in the slide source/);
        expect(() => editField('choices[0].text', 'New')).toThrow();
        expect(read()).toBe(source);
    });

    it('saves several fields of an assessment question at once', () => {
        writeSlide([
            'export const config = { id: \'intro\', questionBanks: [{ id: \'b\', questions: [',
            "    { id: 'q1', type: 'multiple-choice', prompt: 'Old', correctAnswer: 'a', choices: [{ value: 'a', text: \"It's\" }, { value: 'b', text: 'B', correct: true }] }",
            ']}] };',
            ''
        ].join('\n'));
        editInteractionFields(coursePath, 'intro', 'q1', {
            prompt: 'New', correctAnswer: 'b', 'choices[0].text': 'Yes', 'choices[1].correct': false
        });
        expect(read()).toContain("{ id: 'q1', type: 'multiple-choice', prompt: 'New', correctAnswer: 'b', choices: [{ value: 'a', text: \"Yes\" }, { value: 'b', text: 'B', correct: false }] }");
    });

    it('saves nothing when one of several edits fails', () => {
        const source = "createX({ id: 'q1', prompt: 'Old' });\n";
        writeSlide(source);
        expect(() => editInteractionFields(coursePath, 'intro', 'q1', { prompt: 'New', 'choices[4].text': 'x' })).toThrow();
        expect(read()).toBe(source);
    });

    it('rejects prototype paths', () => {
        writeSlide("createX({ id: 'q1' });\n");
        expect(() => editInteractionFields(coursePath, 'intro', 'q1', { '__proto__.x': 1 })).toThrow(/Unrecognized/);
    });
});

describe('assessment settings', () => {
    const settings = body => `export const config = {\n    id: 'intro',\n    // settings: { passingScore: 1 }\n    settings: {\n${body}\n    }\n};\n`;

    it('edits the setting, not a comment that mentions it', () => {
        writeSlide(settings('        allowRetake: true, // passingScore: 10 is too low\n        passingScore: 80'));
        editAssessmentSetting(coursePath, 'intro', 'passingScore', 90);
        expect(read()).toBe(settings('        allowRetake: true, // passingScore: 10 is too low\n        passingScore: 90'));
    });

    it('adds a setting that is not in the file yet', () => {
        writeSlide(settings('        passingScore: 80'));
        editAssessmentSetting(coursePath, 'intro', 'allowReview', false);
        expect(read()).toBe(settings('        passingScore: 80,\n        allowReview: false'));
    });

    it('writes list values that contain replacement patterns literally', () => {
        writeSlide(settings("        remedialSlideIds: ['a]b', 'c']"));
        editAssessmentSetting(coursePath, 'intro', 'remedialSlideIds', ["$&'x"]);
        expect(read()).toContain("remedialSlideIds: ['$&\\'x']");
    });

    it('creates the settings block when the assessment has none', () => {
        writeSlide("export const config = { id: 'intro', title: 'Quiz' };\n");
        editAssessmentSetting(coursePath, 'intro', 'passingScore', 70);
        expect(read()).toContain('passingScore: 70');
    });

    it('keeps CRLF line endings', () => {
        writeSlide(settings('        passingScore: 80').replace(/\n/g, '\r\n'));
        editAssessmentSetting(coursePath, 'intro', 'allowReview', false);
        expect(read().replace(/\r\n/g, '')).not.toContain('\n');
    });
});

describe('slide markup', () => {
    const markup = html => `export const slide = { render(el) {\n    el.innerHTML = \`${html}\`;\n} };\n`;
    const edit = (editPath, text, original) => editContent(coursePath, 'intro.js', editPath, text, findElementByPath, { originalText: original });

    it.each([
        ['a self-closed SVG shape', '<div class="a"><svg><path d="M0"/><path d="M1" /></svg><p>Old</p></div><p>After</p>', 'a.0/p.0'],
        ['a commented-out tag', '<div class="a"><!-- <div> --><p>Old</p></div><p>After</p>', 'a.0/p.0'],
        ['">" in an attribute', '<div class="a" title="x > <b>"><p>Old</p></div><p>After</p>', 'a.0/p.0'],
        ['an arrow function', '<div class="a" data-n="${n(() => "}")}"><p>Old</p></div><p>After</p>', 'a.0/p.0'],
        ['a stray closing tag', '<div class="a"></span><p>Old</p></div><p>After</p>', 'a.0/p.0']
    ])('edits the right text next to %s', (_name, html, editPath) => {
        writeSlide(markup(html));
        edit(editPath, 'New');
        expect(read()).toBe(markup(html.replace('>Old<', '>New<')));
    });

    it('refuses an element with no closing tag instead of duplicating the file', () => {
        const source = markup('<div><p>One</div>');
        writeSlide(source);
        expect(() => edit('div.0/p.0', 'New')).toThrow(/no closing tag/);
        expect(read()).toBe(source);
    });

    it('edits the template that shows the text when a slide has several', () => {
        const source = `// el.innerHTML = \`<p>Commented</p>\`;\na.innerHTML = \`<p>First</p>\`;\nb.innerHTML = \`<p>It\\\`s second</p>\`;\n`;
        writeSlide(source);
        edit('p.0', 'New', 'It`s second');
        expect(read()).toBe(source.replace('It\\`s second', 'New'));
    });

    describe('with the exact source of the clicked element', () => {
        const source = 'a.innerHTML = `<p>Same</p>`;\nb.innerHTML = `<p>Same</p><p>Next</p>`;\n';
        const target = index => ({ originalText: 'Same', editSource: `intro.js#${index}@${getTemplatesVersion(source)}` });
        beforeEach(() => writeSlide(source));

        it('edits that template although another one looks the same', () => {
            const { version } = editContent(coursePath, 'wrong-name.js', 'p.0', 'New', findElementByPath, target(1));
            expect(read()).toBe(source.replace('b.innerHTML = `<p>Same', 'b.innerHTML = `<p>New'));
            expect(version).toBe(getTemplatesVersion(read()));
        });

        it('refuses when the templates changed since the page was built, but not for other code', () => {
            const stale = source.replace('a.innerHTML', 'z.innerHTML = `<p>Added</p>`;\na.innerHTML');
            writeSlide(stale);
            expect(() => editContent(coursePath, 'intro.js', 'p.0', 'New', findElementByPath, target(1))).toThrow(/changed since this page was built/);
            expect(() => editTag(coursePath, 'intro.js', 'p.0', 'h2', '', findElementByPath, target(1))).toThrow(/changed since this page was built/);
            expect(read()).toBe(stale);
            writeSlide(`// A comment\n${source}`);
            editContent(coursePath, 'intro.js', 'p.0', 'New', findElementByPath, target(0));
            expect(read()).toContain('a.innerHTML = `<p>New');
        });

        it('stays inside the slides folder', () => {
            for (const editSource of ['..%2F..%2Fsecret.js#0@abc', '../secret.js#0@abc', 'intro.js', '%#0@a', 7]) {
                expect(() => editContent(coursePath, 'intro.js', 'p.0', 'New', findElementByPath, { editSource })).toThrow(/Invalid/);
            }
        });

        it('reports the paths that a new tag moves', () => {
            const { movedPaths } = editTag(coursePath, 'intro.js', 'p.0', 'h2', '', findElementByPath, target(1));
            expect(movedPaths).toEqual({ 'p.0': 'h2.0', 'p.1': 'p.0' });
        });
    });

    it('refuses the only match when it does not have the text that was clicked', () => {
        const source = markup('<p>In the file</p>');
        writeSlide(source);
        expect(() => edit('p.0', 'New', 'From another file')).toThrow(/not where the slide file says/);
        expect(read()).toBe(source);
    });

    it('leaves classes that scripts added or removed out of a tag edit', () => {
        writeSlide(markup('<p class="card hidden">Text</p>'));
        editTag(coursePath, 'intro.js', 'card.0', 'p', 'card active big', findElementByPath, { shownClasses: 'card active' });
        expect(read()).toBe(markup('<p class="card big hidden">Text</p>'));
    });

    it('keeps an icon expression between words', () => {
        writeSlide(markup("<p>Click ${iconManager.getIcon('x', { size: 'md' })} now</p>"));
        edit('p.0', 'Press <svg class="i"><path d="M0"></path></svg> now');
        expect(read()).toBe(markup("<p>Press ${iconManager.getIcon('x', { size: 'md' })} now</p>"));
    });

    it('changes the tag and classes and keeps every other attribute as written', () => {
        writeSlide(markup('<my-box id="b" class="old" alt="" title="a > b" data-json=\'{"a":1}\' data-n="${n > 1}" hidden>Text</my-box>'));
        editTag(coursePath, 'intro.js', 'old.0', 'section', 'new wide', findElementByPath);
        expect(read()).toBe(markup('<section class="new wide" id="b" alt="" title="a > b" data-json=\'{"a":1}\' data-n="${n > 1}" hidden>Text</section>'));
    });
});

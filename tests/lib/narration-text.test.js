/**
 * Regression tests: narration text must reach the TTS provider exactly as the
 * author wrote it, whatever punctuation it contains.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseSlideNarration } from '../../framework/scripts/narration-parser.js';

let dir;

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-narr-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function parse(source) {
    const file = path.join(dir, 'intro.js');
    fs.writeFileSync(file, source);
    return parseSlideNarration(file, 'intro', dir);
}
const texts = items => Object.fromEntries((items || []).map(i => [i.key, i.text]));

describe('narration text parsing', () => {
    it.each([
        ['a URL', 'export const narration = `Visit https://example.com today.`;\nexport const slide = {};', 'Visit https://example.com today.'],
        ['a semicolon before a keyword', 'export const narration = `Breathe; let us begin; function matters.`;\nexport const slide = {};', 'Breathe; let us begin; function matters.'],
        ['no trailing semicolon', 'export const narration = `Hello`\nexport const slide = {}', 'Hello'],
        ['escaped quotes', "export const narration = 'It\\'s time';", "It's time"],
        ['escaped backticks', 'export const narration = `Use \\`code\\` here`;', 'Use `code` here'],
        ['joined strings', "export const narration = 'One ' +\n    'two';", 'One two'],
        ['an image/* string earlier in the file', "const accept = 'image/*';\nexport const narration = `Hello`;\n/** docs */\n", 'Hello']
    ])('keeps %s', (_label, source, expected) => {
        expect(texts(parse(source))).toEqual({ slide: expected });
    });

    it('keeps punctuation inside object narration', () => {
        const items = parse(`export const narration = {
            // voice for "slide: everything"
            voice_id: 'abc',
            slide: 'It\\'s here: https://example.com',
            'tips-modal': \`Set speed: 9 and "voice: 'x'" carefully\`,
        };`);
        expect(texts(items)).toEqual({
            slide: "It's here: https://example.com",
            'tips-modal': 'Set speed: 9 and "voice: \'x\'" carefully'
        });
        expect(items[0].settings).toEqual({ voice_id: 'abc' });
    });

    it('reads { text } narration in any quoting and position', () => {
        expect(texts(parse('export const narration = { text: "Next slide: safety" };'))).toEqual({ slide: 'Next slide: safety' });
        const [item] = parse('export const narration = { voice: "onyx", text: `Hi`, stability: 0.5, pitch: -2 };');
        expect(item).toMatchObject({ key: 'slide', text: 'Hi', settings: { voice: 'onyx', stability: '0.5', pitch: '-2' } });
    });

    it('treats a language code as a voice setting, not narration', () => {
        const items = parse('export const narration = { slide: `Hi`, language: "en-GB" };');
        expect(texts(items)).toEqual({ slide: 'Hi' });
        expect(items[0].settings).toEqual({ language: 'en-GB' });
    });

    it('ignores commented-out exports', () => {
        expect(parse('// export const narration = `Old`;\n/*\nexport const narration = `Older`;\n*/\nexport const slide = {};')).toBeNull();
    });
});

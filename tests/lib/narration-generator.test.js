/**
 * Regression tests for the narration generator script. Each run is a child
 * process in a temp project whose fetch is replaced, so no TTS API is called.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const FRAMEWORK_SCRIPTS = fileURLToPath(new URL('../../framework/scripts', import.meta.url));

let work;
let project;

beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-narrgen-'));
    project = path.join(work, 'Course #1');
    fs.cpSync(FRAMEWORK_SCRIPTS, path.join(project, 'framework', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(project, 'course', 'slides'), { recursive: true });
    fs.writeFileSync(path.join(project, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(project, 'course', 'course-config.js'),
        'export const courseConfig = { metadata: { title: "T" }, structure: [] };\n');
    writeSlide('one', '`One`');
    writeSlide('two', '`Two`');
    fs.writeFileSync(path.join(work, 'mock-fetch.mjs'), `
        import fs from 'fs';
        globalThis.fetch = async (url, options) => {
            fs.appendFileSync(${JSON.stringify(path.join(work, 'calls.log'))}, JSON.stringify({ url, headers: options.headers, body: options.body }) + '\\n');
            return new Response('mp3');
        };
    `);
});

afterEach(() => { fs.rmSync(work, { recursive: true, force: true }); });

function writeSlide(name, narration) {
    fs.writeFileSync(path.join(project, 'course', 'slides', `${name}.js`),
        `export const narration = ${narration};\nexport const slide = {};\n`);
}

function run(args = [], env = { DEEPGRAM_API_KEY: 'test-key' }) {
    fs.rmSync(path.join(work, 'calls.log'), { force: true });
    const result = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(work, 'mock-fetch.mjs')).href,
        path.join(project, 'framework', 'scripts', 'generate-narration.js'), ...args
    ], { cwd: project, env: { PATH: process.env.PATH, HOME: work, ...env }, encoding: 'utf-8' });
    const log = path.join(work, 'calls.log');
    const calls = fs.existsSync(log)
        ? fs.readFileSync(log, 'utf-8').trim().split('\n').map(line => JSON.parse(line))
        : [];
    return { ...result, calls };
}

describe('narration generator', () => {
    it('works in a folder whose name contains #', () => {
        const { status, calls } = run();
        expect(status).toBe(0);
        expect(calls).toHaveLength(2);
    });

    it('--force --slide does not make other slides regenerate', () => {
        run();
        expect(run(['--force', '--slide', 'one']).calls).toHaveLength(1);
        expect(run().calls).toHaveLength(0);
    });

    it('--dry-run works before an API key is set up', () => {
        const { status, stdout, calls } = run(['--dry-run'], {});
        expect(status).toBe(0);
        expect(stdout).toContain('2 generated');
        expect(calls).toHaveLength(0);
    });

    it('environment variables win over .env, and blank .env keys are harmless', () => {
        fs.writeFileSync(path.join(project, '.env'), 'TTS_PROVIDER=openai\nOPENAI_API_KEY = from-file\nELEVENLABS_API_KEY=\n');
        expect(run().calls[0]).toMatchObject({
            url: 'https://api.openai.com/v1/audio/speech', headers: { Authorization: 'Bearer from-file' }
        });
        fs.rmSync(path.join(project, '.narration-cache.json'));
        expect(run([], { TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'from-shell' }).calls[0].url)
            .toContain('api.elevenlabs.io');
    });

    it('sends an ElevenLabs stability of 0', () => {
        writeSlide('one', '{ text: `One`, stability: 0, similarity_boost: 0 }');
        const { calls } = run(['--slide', 'one'], { ELEVENLABS_API_KEY: 'k' });
        expect(JSON.parse(calls[0].body).voice_settings).toEqual({ stability: 0, similarity_boost: 0 });
    });
});

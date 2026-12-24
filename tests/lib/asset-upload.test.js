/**
 * Files dropped on the preview's Assets panel must land where slides look for them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getAssetFolder, parseAndSaveFiles } from '../../lib/preview-server.js';
import { getMimeType } from '../../lib/project-utils.js';

let assetsDir;

beforeEach(() => {
    assetsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-assets-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(assetsDir, { recursive: true, force: true });
});

describe('asset uploads', () => {
    it.each([
        ['video', ['clip.mp4', 'CLIP.MP4', 'a.m4v', 'a.webm', 'a.ogv', 'a.mov', 'a.vtt']],
        ['audio', ['a.mp3', 'a.wav', 'a.ogg', 'a.oga', 'a.opus', 'a.m4a', 'a.aac', 'a.flac', 'a.weba']],
        ['images', ['a.png', 'a.JPG', 'a.svg', 'a.avif']],
        ['docs', ['a.pdf', 'a.md', 'a.zip', 'mp4']]
    ])('sorts %s files', (folder, files) => {
        for (const file of files) expect([file, getAssetFolder(file)]).toEqual([file, folder]);
    });

    it('saves an uploaded video under assets/video', () => {
        const body = Buffer.from([
            '--b', 'Content-Disposition: form-data; name="files"; filename="intro.mp4"', 'Content-Type: video/mp4', '', 'MOVIE', '--b--', ''
        ].join('\r\n'));
        expect(parseAndSaveFiles(body, 'b', assetsDir)).toEqual([{ filename: 'intro.mp4', subdir: 'video' }]);
        expect(fs.readFileSync(path.join(assetsDir, 'video', 'intro.mp4'), 'utf8')).toBe('MOVIE');
        expect(fs.existsSync(path.join(assetsDir, 'docs'))).toBe(false);
    });

    it('serves every uploadable media type with a playable content type', () => {
        for (const ext of ['m4v', 'ogv', 'mov', 'webm', 'mp4']) expect(getMimeType(`a.${ext}`)).toMatch(/^video\//);
        for (const ext of ['aac', 'flac', 'oga', 'opus', 'weba', 'mp3']) expect(getMimeType(`a.${ext}`)).toMatch(/^audio\//);
    });
});

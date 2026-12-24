/**
 * Regression tests for Cloud CLI commands. fetch and the home directory are
 * always replaced: nothing here reaches CourseCode Cloud or real credentials.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let cwd;
let home;
let project;
let errors;
const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');

beforeEach(() => {
    cwd = process.cwd();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-home-'));
    project = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proj-'));
    process.chdir(project);
    vi.resetModules();
    vi.doMock('os', async () => {
        const actual = await vi.importActual('os');
        return { ...actual, default: { ...actual.default, homedir: () => home }, homedir: () => home };
    });
    vi.doMock('../../lib/project-utils.js', () => ({ validateProject: () => {} }));
    vi.doMock('../../lib/build.js', () => ({
        build: async () => {
            fs.mkdirSync(path.join(project, 'dist'), { recursive: true });
            fs.writeFileSync(path.join(project, 'dist', 'index.html'), '<html></html>');
        }
    }));
    fs.mkdirSync(path.join(home, '.coursecode'), { recursive: true });
    fs.writeFileSync(path.join(home, '.coursecode', 'credentials.json'), '{"token":"t"}');
    errors = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(message => { errors.push(message); });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
});

afterEach(() => {
    Object.defineProperty(process, 'stdin', stdinDescriptor);
    process.chdir(cwd);
    vi.restoreAllMocks();
    vi.doUnmock('os');
    vi.doUnmock('../../lib/project-utils.js');
    vi.doUnmock('../../lib/build.js');
    vi.resetModules();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
});

function respond(...responses) {
    const fetchMock = vi.fn();
    for (const [status, body] of responses) {
        fetchMock.mockResolvedValueOnce({ ok: status < 300, status, text: async () => JSON.stringify(body) });
    }
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
}

function stubStdin(input) {
    const stdin = new PassThrough();
    if (input === null) stdin.end();
    else stdin.write(input);
    Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
}

function bind(rc = {}) {
    fs.mkdirSync(path.join(project, '.coursecode'), { recursive: true });
    fs.writeFileSync(path.join(project, '.coursecode', 'project.json'), '{"slug":"demo","orgId":"o1","courseId":"c1"}');
    fs.writeFileSync(path.join(project, '.coursecoderc.json'), JSON.stringify({ frameworkVersion: '1.0.0', cloudId: 'c1', orgId: 'o1', ...rc }));
}
const readRc = () => JSON.parse(fs.readFileSync(path.join(project, '.coursecoderc.json'), 'utf-8'));
const cloud = () => import('../../lib/cloud.js');
const orgs = [{ id: 'o1', name: 'A', role: 'owner' }, { id: 'o2', name: 'B', role: 'owner' }];

describe('interactive prompts', () => {
    it.each(['abc\n', '\n', '9\n'])('rejects %j as an organization choice', async (input) => {
        bind();
        fs.rmSync(path.join(project, '.coursecoderc.json'));
        fs.writeFileSync(path.join(project, '.coursecode', 'project.json'), '{"slug":"demo"}');
        respond([200, { found: false, orgs }]);
        stubStdin(input);
        await expect((await cloud()).deploy()).rejects.toThrow('exit 1');
        expect(errors.join()).toContain('Invalid selection');
    });

    it('rejects a non-numeric deployment choice', async () => {
        bind();
        respond([200, { deployments: [{ id: 'd1', created_at: '2026-01-01', file_count: 1 }] }]);
        stubStdin('latest\n');
        await expect((await cloud()).promote({ production: true })).rejects.toThrow('exit 1');
        expect(errors.join()).toContain('Invalid selection');
    });

    it('fails instead of silently succeeding when input is closed', async () => {
        bind();
        const fetchMock = respond();
        stubStdin(null);
        await expect((await cloud()).deleteCourse()).rejects.toThrow('No answer');
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('expired sessions', () => {
    it('fails fast without a login prompt when not interactive', async () => {
        const fetchMock = respond([401, { error: 'Unauthorized' }]);
        stubStdin(null);
        await expect((await cloud()).whoami({ json: true })).rejects.toThrow('exit 1');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(errors.join()).toContain('coursecode login');
    });
});

describe('deploy', () => {
    it('explains a folder name that cannot become a course URL', async () => {
        const folder = path.join(project, '安全培训');
        fs.mkdirSync(folder);
        process.chdir(folder);
        const fetchMock = respond();
        await expect((await cloud()).status()).rejects.toThrow('exit 1');
        expect(fetchMock).not.toHaveBeenCalled();
        expect(errors.join()).toContain('project.json');
    });

    it('blocks --promote --preview for a GitHub-linked course before building', async () => {
        bind({ sourceType: 'github', githubRepo: 'a/b' });
        const fetchMock = respond([200, { github_repo: 'a/b' }]);
        await expect((await cloud()).deploy({ promote: true, preview: true })).rejects.toThrow('exit 1');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fs.existsSync(path.join(project, 'dist'))).toBe(false);
    });

    it('allows more time for large uploads', async () => {
        const { uploadTimeoutMs } = await cloud();
        expect(uploadTimeoutMs(10)).toBeGreaterThanOrEqual(60_000);
        expect(uploadTimeoutMs(200 * 1024 * 1024)).toBeGreaterThan(30 * 60_000);
    });
});

describe('delete', () => {
    it('clears the local binding and GitHub link so the course can be deployed again', async () => {
        bind({ sourceType: 'github', githubRepo: 'a/b' });
        respond([200, { deleted: true, source_type: 'github', github_repo: 'a/b' }]);
        await (await cloud()).deleteCourse({ json: true, force: true });
        expect(readRc()).toEqual({ frameworkVersion: '1.0.0' });
    });
});

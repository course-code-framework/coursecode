import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveNpmCommand } from '../../lib/npm-command.js';

const temporary = [];
afterEach(() => temporary.splice(0).forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

// A Windows-style Node install: node.exe next to node_modules/npm/bin/*-cli.js
function nodeInstall() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coursecode npm command '));
    temporary.push(root);
    const bin = path.join(root, 'node_modules', 'npm', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'npm-cli.js'), '// fixture');
    fs.writeFileSync(path.join(bin, 'npx-cli.js'), '// fixture');
    return { execPath: path.join(root, 'node.exe'), bin };
}

const args = ['install', '--no-audit', '--no-fund'];

describe('resolveNpmCommand', () => {
    it('runs npm directly outside Windows', () => {
        expect(resolveNpmCommand('npm', args, { env: {}, platform: 'linux' })).toEqual({ command: 'npm', args, options: {} });
    });

    it('runs npm and npx JS entries with Node on Windows, so no shell is needed', () => {
        const { execPath, bin } = nodeInstall();
        const options = { env: {}, platform: 'win32', execPath, electron: false };
        expect(resolveNpmCommand('npm', args, options)).toEqual({ command: execPath, args: [path.join(bin, 'npm-cli.js'), ...args], options: {} });
        expect(resolveNpmCommand('npx', ['vite', 'build'], options).args).toEqual([path.join(bin, 'npx-cli.js'), 'vite', 'build']);
    });

    it('prefers the npm that started CourseCode', () => {
        const { bin } = nodeInstall();
        const target = resolveNpmCommand('npm', args, {
            env: { npm_execpath: path.join(bin, 'npx-cli.js') },
            platform: 'win32',
            execPath: path.join(os.tmpdir(), 'elsewhere', 'node.exe'),
            electron: false
        });
        expect(target.args[0]).toBe(path.join(bin, 'npm-cli.js'));
    });

    it('falls back to cmd.exe with quoted arguments instead of shell: true', () => {
        const target = resolveNpmCommand('npx', ['coursecode', 'create', 'My Course'], {
            env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' },
            platform: 'win32',
            execPath: path.join(os.tmpdir(), 'no-npm-here', 'node.exe'),
            electron: false
        });
        expect(target).toEqual({
            command: 'C:\\Windows\\system32\\cmd.exe',
            args: ['/d', '/s', '/c', '"npx coursecode create "My Course""'],
            options: { windowsVerbatimArguments: true }
        });
    });

    it('does not run npm through Electron', () => {
        const { execPath } = nodeInstall();
        const target = resolveNpmCommand('npm', args, { env: {}, platform: 'win32', execPath, electron: true });
        expect(target.command).toBe('cmd.exe');
    });

    it('honors COURSECODE_NPM_CLI and COURSECODE_NPX_CLI on every platform', () => {
        const env = { COURSECODE_NPM_CLI: '/opt/npm/bin/npm-cli.js', COURSECODE_NPX_CLI: '/opt/npm/bin/npx-cli.js' };
        expect(resolveNpmCommand('npm', args, { env, platform: 'linux', execPath: '/usr/bin/node' }))
            .toEqual({ command: '/usr/bin/node', args: ['/opt/npm/bin/npm-cli.js', ...args], options: {} });
        expect(resolveNpmCommand('npx', ['coursecode', 'preview'], { env, platform: 'win32', execPath: 'C:\\node\\node.exe' }).args)
            .toEqual(['/opt/npm/bin/npx-cli.js', 'coursecode', 'preview']);
    });

    it('never asks spawn for a shell', () => {
        const source = fs.readFileSync(new URL('../../lib/npm-command.js', import.meta.url), 'utf-8');
        expect(source).toContain('shell: false');
        for (const file of ['build.js', 'dev.js', 'create.js', 'portable-html.js', 'preview-export.js', 'authoring-api.js']) {
            const code = fs.readFileSync(new URL(`../../lib/${file}`, import.meta.url), 'utf-8');
            expect(code, file).not.toMatch(/shell:\s*(?:true|!|process\.platform)/);
        }
    });
});

/**
 * Regression tests that run real CLI builds in a temp project, using this
 * checkout's node_modules.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CLI = path.join(ROOT, 'bin', 'cli.js');

let work;
let project;

function cli(args, cwd = project) {
    // A set NODE_EXTRA_CA_CERTS keeps the CLI from exporting system certificates
    const env = { ...process.env, NODE_EXTRA_CA_CERTS: path.join(work, 'none.pem') };
    delete env.COURSECODE_LIB_DIR;
    return spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf-8' });
}

beforeAll(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-build-'));
    project = path.join(work, 'save-more');
    cli(['create', 'Save $& more', '--blank', '--no-install'], work);
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(project, 'node_modules'), 'junction');
}, 60_000);

afterAll(() => { fs.rmSync(work, { recursive: true, force: true }); });

describe('coursecode build', () => {
    it('honors --no-zip and keeps dollar signs in the title', () => {
        const result = cli(['build', '--no-zip', '--no-lint']);
        expect(result.status, result.stderr).toBe(0);
        expect(fs.readdirSync(project).filter(f => f.endsWith('.zip'))).toEqual([]);
        const html = fs.readFileSync(path.join(project, 'dist', 'index.html'), 'utf-8');
        expect(html).toContain('<meta name="coursecode-id" content="Save $&amp; more:1.0.0" />');
        expect(fs.existsSync(path.join(project, 'dist', 'cmi5.xml'))).toBe(true);
    }, 60_000);

    it('exports HTML when coursecode is not installed in the project', () => {
        const result = cli(['export', 'html', '--no-lint', '-o', 'out.html']);
        expect(result.status, result.stderr).toBe(0);
        expect(fs.existsSync(path.join(project, 'out.html'))).toBe(true);
    }, 60_000);
});

describe('coursecode dev', () => {
    it('reports failure when the watch build cannot start', () => {
        fs.writeFileSync(path.join(project, 'vite.config.js'), 'throw new Error("broken config");\n');
        const result = cli(['dev']);
        expect(result.status).not.toBe(0);
    }, 60_000);
});

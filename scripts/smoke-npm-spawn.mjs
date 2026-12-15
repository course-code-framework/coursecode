/**
 * Create, build, and export a course in a folder whose path has spaces, using
 * this checkout's CLI. Fails if any step fails or Node prints DEP0190 (an args
 * array passed to a child process with `shell: true`). CI runs it on Windows,
 * where npm and npx are .cmd shims; see lib/npm-command.js.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coursecode spawn smoke '));
const project = path.join(root, 'My Course');
fs.mkdirSync(project);

function run(args) {
    console.log(`\n> coursecode ${args.join(' ')}`);
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: project, encoding: 'utf-8', maxBuffer: 50 * 1024 * 1024 });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    process.stdout.write(output);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`coursecode ${args.join(' ')} exited with code ${result.status}`);
    if (output.includes('DEP0190')) throw new Error(`coursecode ${args.join(' ')} printed DEP0190`);
}

function assertExists(file) {
    if (!fs.existsSync(path.join(project, file))) throw new Error(`Missing ${file} in ${project}`);
}

try {
    run(['create', '.', '--blank']); // npm install
    assertExists('node_modules/coursecode/bin/cli.js');
    run(['build', '--format', 'scorm1.2']); // npm run build
    run(['build', '--format', 'scorm1.2', '--no-lint']); // npx vite build
    run(['export', 'html', '--output', 'Course Export.html']); // npm run build, portable
    assertExists('Course Export.html');
    console.log(`\nPASS: create, build, and export work in "${project}" with Node ${process.versions.node} and no DEP0190`);
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}

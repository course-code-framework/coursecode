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
import { resolveNpmCommand } from '../lib/npm-command.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repo, 'bin', 'cli.js');
const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf-8'));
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

function npm(args, cwd) {
    const { command, args: npmArgs, options } = resolveNpmCommand('npm', args);
    return spawnSync(command, npmArgs, { cwd, encoding: 'utf-8', ...options });
}

/** A release PR's version is not on npm yet, so its project installs this checkout. */
function installCheckout() {
    console.log(`\ncoursecode@${version} is not on npm yet: installing this checkout`);
    const packed = npm(['pack', '--silent', '--ignore-scripts', '--pack-destination', root], repo);
    if (packed.status !== 0) throw new Error(`npm pack failed: ${packed.stderr}`);
    const file = path.join(project, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf-8'));
    pkg.devDependencies.coursecode = `file:../coursecode-${version}.tgz`;
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2));
    const installed = npm(['install', '--no-audit', '--no-fund'], project);
    if (installed.status !== 0) throw new Error(`npm install failed: ${installed.stderr}`);
}

function assertExists(file) {
    if (!fs.existsSync(path.join(project, file))) throw new Error(`Missing ${file} in ${project}`);
}

try {
    const published = npm(['view', `coursecode@${version}`, 'version'], root).stdout?.trim() === version;
    run(['create', '.', '--blank', ...(published ? [] : ['--no-install'])]); // npm install
    if (!published) installCheckout();
    assertExists('node_modules/coursecode/bin/cli.js');
    run(['build', '--format', 'scorm1.2']); // npm run build
    run(['build', '--format', 'scorm1.2', '--no-lint']); // npx vite build
    run(['export', 'html', '--output', 'Course Export.html']); // npm run build, portable
    assertExists('Course Export.html');
    console.log(`\nPASS: create, build, and export work in "${project}" with Node ${process.versions.node} and no DEP0190`);
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}

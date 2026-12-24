/**
 * Builds the LMS test course the way a course author does (coursecode create,
 * then coursecode build) and writes the packages to tests/lms/.work/packages.
 *
 *   node tests/lms/build-course.js scorm1.2
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const LMS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(LMS_DIR, '../../bin/cli.js');
const WORK = path.join(LMS_DIR, '.work');
const PACKAGES = path.join(WORK, 'packages');
const VARIANTS = ['exam', 'no-assessment'];

function coursecode(args, cwd, env = {}) {
    const { status } = spawnSync(process.execPath, [CLI, ...args], {
        cwd, stdio: 'inherit', env: { ...process.env, ...env }
    });
    if (status !== 0) throw new Error(`coursecode ${args.join(' ')} failed`);
}

const format = process.argv[2];
if (!format) throw new Error('Usage: node tests/lms/build-course.js <scorm1.2|scorm2004>');

const project = path.join(WORK, 'project');
fs.rmSync(project, { recursive: true, force: true });
fs.mkdirSync(PACKAGES, { recursive: true });
coursecode(['create', 'project', '--blank', '--no-install'], WORK);
fs.rmSync(path.join(project, 'course', 'slides'), { recursive: true });
fs.cpSync(path.join(LMS_DIR, 'course'), path.join(project, 'course'), { recursive: true });

for (const variant of VARIANTS) {
    for (const name of fs.readdirSync(project).filter(file => file.endsWith('.zip'))) {
        fs.rmSync(path.join(project, name));
    }
    coursecode(['build', '--format', format, '--no-lint'], project, { LMS_COURSE_VARIANT: variant });
    const zips = fs.readdirSync(project).filter(file => file.endsWith('.zip'));
    if (zips.length !== 1) throw new Error(`Expected one package, found: ${zips.join(', ') || 'none'}`);
    const target = path.join(PACKAGES, `${format}-${variant}.zip`);
    fs.copyFileSync(path.join(project, zips[0]), target);
    console.log(`Package: ${target}`);
}

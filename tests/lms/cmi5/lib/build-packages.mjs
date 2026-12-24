/**
 * Builds the test courses into cmi5 packages the way a course project does:
 * template/vite.config.js, the framework from this checkout, and the zip from
 * the packaging code. Output: .work/packages/<course>.zip
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const HERE = fileURLToPath(new URL('../', import.meta.url));
const WORK = path.join(HERE, '.work');
const PACKAGES = path.join(WORK, 'packages');

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(PACKAGES, { recursive: true });

for (const course of fs.readdirSync(path.join(HERE, 'courses'))) {
    const project = path.join(WORK, course);
    fs.cpSync(path.join(ROOT, 'framework'), path.join(project, 'framework'), {
        recursive: true,
        filter: source => !source.startsWith(path.join(ROOT, 'framework', 'dist'))
    });
    fs.cpSync(path.join(ROOT, 'schemas'), path.join(project, 'schemas'), { recursive: true });
    fs.cpSync(path.join(ROOT, 'template', 'course', 'icons.js'), path.join(project, 'course', 'icons.js'));
    fs.cpSync(path.join(ROOT, 'template', 'course', 'theme.css'), path.join(project, 'course', 'theme.css'));
    fs.cpSync(path.join(HERE, 'courses', course), path.join(project, 'course'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'template', 'vite.config.js'), path.join(project, 'vite.config.js'));

    const { status } = spawnSync(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
        cwd: project,
        stdio: 'inherit',
        env: { ...process.env, LMS_FORMAT: 'cmi5', COURSECODE_LIB_DIR: path.join(ROOT, 'lib') }
    });
    const zip = fs.readdirSync(project).find(name => name.endsWith('_cmi5.zip'));
    if (status !== 0 || !zip) throw new Error(`Building the "${course}" test course failed`);
    fs.renameSync(path.join(project, zip), path.join(PACKAGES, `${course}.zip`));
    fs.rmSync(project, { recursive: true });
    console.log(`Built ${course}.zip`);
}

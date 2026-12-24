/**
 * Finds the cmi5 packages under test.
 *
 * CMI5_SCORED_ZIP and CMI5_SIMPLE_ZIP replace a built package with another one
 * made from the same test course, e.g. a package downloaded from a cloud host.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGES = fileURLToPath(new URL('../.work/packages/', import.meta.url));

function basePackage(course) {
    const zip = process.env[`CMI5_${course.toUpperCase()}_ZIP`] || path.join(PACKAGES, `${course}.zip`);
    if (!fs.existsSync(zip)) throw new Error(`${zip} not found. Run: node tests/lms/cmi5/lib/build-packages.mjs`);
    return zip;
}

/**
 * Reads a package, optionally with another moveOn or masteryScore in cmi5.xml.
 * @returns {Buffer} The zip
 */
export function readPackage(course, { moveOn, masteryScore } = {}) {
    const zip = basePackage(course);
    if (moveOn === undefined && masteryScore === undefined) return fs.readFileSync(zip);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmi5-package-'));
    try {
        const copy = path.join(dir, 'package.zip');
        fs.copyFileSync(zip, copy);
        let xml = execFileSync('unzip', ['-p', copy, 'cmi5.xml'], { encoding: 'utf8' });
        if (moveOn) xml = xml.replace(/ moveOn="[^"]*"/, ` moveOn="${moveOn}"`);
        if (masteryScore !== undefined) {
            xml = xml.replace(/ masteryScore="[^"]*"/, '').replace(/ moveOn=/, ` masteryScore="${masteryScore}" moveOn=`);
        }
        fs.writeFileSync(path.join(dir, 'cmi5.xml'), xml);
        execFileSync('zip', ['-q', 'package.zip', 'cmi5.xml'], { cwd: dir });
        return fs.readFileSync(copy);
    } finally {
        fs.rmSync(dir, { recursive: true });
    }
}

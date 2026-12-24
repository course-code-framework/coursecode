import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const LMS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORK_DIR = path.join(LMS_DIR, '.work');
export const PACKAGE_DIR = path.join(WORK_DIR, 'packages');

/** Puts a package in the folder the LMS containers can read. Returns its file name. */
export function stagePackage(zip) {
    const name = path.basename(zip);
    const target = path.join(PACKAGE_DIR, name);
    if (path.resolve(zip) !== target) {
        fs.mkdirSync(PACKAGE_DIR, { recursive: true });
        fs.copyFileSync(zip, target);
    }
    return name;
}

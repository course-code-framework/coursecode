import path from 'path';
import { fileURLToPath } from 'url';

export const LMS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORK_DIR = path.join(LMS_DIR, '.work');

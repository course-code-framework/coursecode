/** Runs the scripts in tests/lms/<lms>/cli inside the LMS container, and reads their values. */
import { execFileSync } from 'child_process';
import path from 'path';
import { LMS_DIR } from './paths.js';

/** Runs a script with --name=value options. Returns its JSON; the LMS may print other lines around it. */
export function runCli(lms, script, options) {
    const output = execFileSync('docker', [
        'compose', 'exec', '-T', '--user', 'www-data', 'lms', 'php', `/harness/${script}.php`,
        ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)
    ], { cwd: path.join(LMS_DIR, lms), encoding: 'utf8', maxBuffer: 1 << 26 });
    const result = output.split('\n').findLast(line => line.startsWith('{'));
    if (!result) throw new Error(`${script}.php printed no result:\n${output}`);
    return JSON.parse(result);
}

/** Seconds in a SCORM 1.2 time (HHHH:MM:SS.SS) or an ISO 8601 duration. */
export function toSeconds(time) {
    if (!time) return 0;
    const iso = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(time);
    if (iso) {
        const [days, hours, minutes, seconds] = iso.slice(1).map(part => Number(part || 0));
        return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
    }
    const [hours, minutes, seconds] = time.split(':').map(Number);
    return (hours * 60 + minutes) * 60 + seconds;
}

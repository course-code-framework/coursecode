/** Moodle (SCORM 1.2): import, launch and records. Install it with tests/lms/moodle/install.sh. */
import { execFileSync } from 'child_process';
import path from 'path';
import { LMS_DIR } from './paths.js';
import { toSeconds } from './cmi.js';

const BASE = 'http://lms.test';
const PASSWORD = 'Learner-1234';

function cli(script, options) {
    const output = execFileSync('docker', [
        'compose', 'exec', '-T', '--user', 'www-data', 'lms', 'php', `/harness/${script}.php`,
        ...Object.entries(options).map(([name, value]) => `--${name}=${value}`)
    ], { cwd: path.join(LMS_DIR, 'moodle'), encoding: 'utf8', maxBuffer: 1 << 26 });
    return JSON.parse(output.trim().split('\n').at(-1));
}

/** Rows of cmi.<name>_0, cmi.<name>_1... as objects. */
function rows(elements, name) {
    const list = [];
    for (const [element, value] of Object.entries(elements)) {
        const match = new RegExp(`^cmi\\.${name}_(\\d+)\\.(.+)$`).exec(element);
        if (match) (list[match[1]] ??= {})[match[2]] = value;
    }
    return list;
}

export const moodle = {
    name: 'moodle',
    format: 'scorm1.2',
    suspendLimit: 4096,

    /** Adds a package from tests/lms/.work/packages. `popup` opens it in a new window. */
    importPackage(zip, { name, popup = false }) {
        return cli('import', { zip: `/packages/${path.basename(zip)}`, name, popup: popup ? 1 : 0 }).cmid;
    },

    addLearner(username) {
        cli('learner', { username, password: PASSWORD });
        return username;
    },

    async login(page, learner) {
        await page.goto(`${BASE}/login/index.php`);
        await page.type('#username', learner);
        await page.type('#password', PASSWORD);
        await Promise.all([page.waitForNavigation(), page.click('#loginbtn')]);
        if (page.url().includes('/login/')) throw new Error(`Moodle refused the login of ${learner}`);
    },

    /** Opens the activity with Moodle's Enter button. Returns the page that holds the course. */
    async launch(page, activity, { popup = false } = {}) {
        await page.goto(`${BASE}/mod/scorm/view.php?id=${activity}`);
        const enter = '#scormviewform button[value="normal"]';
        if (popup) {
            const opened = new Promise(resolve => page.once('popup', resolve));
            await page.click(enter);
            return opened;
        }
        await Promise.all([page.waitForNavigation(), page.click(enter)]);
        return page;
    },

    /** Leaves the course page with Moodle's own link instead of the course's exit button. */
    async leaveByLink(page) {
        await Promise.all([page.waitForNavigation(), page.click('a[href*="/course/view.php"]')]);
    },

    /** What Moodle recorded for the learner's latest attempt. */
    records(learner, activity) {
        const { attempts, grade } = cli('records', { username: learner, cmid: activity });
        const elements = Object.entries(attempts).at(-1)?.[1] ?? {};
        return {
            attempts: Object.keys(attempts).length,
            grade,
            status: elements['cmi.core.lesson_status'],
            score: elements['cmi.core.score.raw'],
            scoreMin: elements['cmi.core.score.min'],
            scoreMax: elements['cmi.core.score.max'],
            location: elements['cmi.core.lesson_location'],
            exit: elements['cmi.core.exit'],
            totalSeconds: toSeconds(elements['cmi.core.total_time']),
            suspendData: elements['cmi.suspend_data'] ?? '',
            comments: elements['cmi.comments'],
            interactions: rows(elements, 'interactions').map(row => ({
                id: row.id,
                type: row.type,
                response: row.student_response,
                result: row.result,
                pattern: row['correct_responses_0.pattern'],
                objective: row['objectives_0.id'],
                time: row.time
            })),
            objectives: rows(elements, 'objectives').map(row => ({
                id: row.id, status: row.status, score: row['score.raw']
            }))
        };
    }
};

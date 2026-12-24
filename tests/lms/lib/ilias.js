/** ILIAS (SCORM 2004 4th Edition): import, launch and records. Install it with tests/lms/ilias/install.sh. */
import { stagePackage } from './paths.js';
import { runCli, toSeconds } from './cli.js';

const BASE = 'http://lms.test';
const PASSWORD = 'Learner-1234';
const cli = (script, options) => runCli('ilias', script, options);
const text = value => (value === null || value === undefined ? undefined : String(value));

/** ILIAS's own learning progress, as its pages show it. */
const PROGRESS = ['not attempted', 'in progress', 'completed', 'failed'];

export const ilias = {
    name: 'ilias',
    format: 'scorm2004',
    suspendLimit: 64000,
    grades: { passed: 'completed', failed: 'failed' },
    // ILIAS turns the answers "true" and "false" into booleans, and stores those as text
    storedAnswers: { true: '1', false: '' },
    // Complete & Exit ends the attempt (cmi.exit is not "suspend"), and ILIAS starts the next one from nothing
    keepsFinishedAttempt: false,
    attemptsAfter: visits => visits, // It counts every launch

    importPackage(zip, { name, popup = false }) {
        return cli('import', { zip: `/packages/${stagePackage(zip)}`, name, popup: popup ? 1 : 0 }).refid;
    },

    addLearner(username) {
        cli('learner', { username, password: PASSWORD });
        return username;
    },

    async login(page, learner) {
        await page.goto(`${BASE}/login.php`);
        const password = await page.waitForSelector('form input[type="password"]');
        const form = await password.evaluateHandle(input => input.form);
        await (await form.$('input[type="text"]')).type(learner);
        await password.type(PASSWORD);
        await Promise.all([page.waitForNavigation(), password.press('Enter')]);
        if (page.url().includes('login.php') || await page.$('form input[type="password"]')) {
            throw new Error(`ILIAS refused the login of ${learner}: ${page.url()}`);
        }
    },

    /** Opens the module. Returns the page that holds the course. */
    async launch(page, module, { popup = false } = {}) {
        if (!popup) {
            await page.goto(`${BASE}/ilias.php?baseClass=ilSAHSPresentationGUI&ref_id=${module}`);
            return page;
        }
        await page.goto(`${BASE}/ilias.php?baseClass=ilSAHSPresentationGUI&cmd=infoScreen&ref_id=${module}`);
        const opened = new Promise(resolve => page.once('popup', resolve));
        await page.click('[href*="startSAHS"], [onclick*="startSAHS"]');
        return opened;
    },

    /** Leaves the player for another ILIAS page instead of using the course's exit button. */
    async leaveByLink(page) {
        await page.goto(`${BASE}/ilias.php?baseClass=ilDashboardGUI`);
    },

    /** What ILIAS recorded for the learner. It keeps one record per learner and overwrites it. */
    records(learner, module) {
        const { node, interactions, patterns, objectives, comments, user, progress } = cli('records', { username: learner, refid: module });
        return {
            attempts: user?.package_attempts ?? 0,
            grade: PROGRESS[progress] ?? progress,
            status: node ? `${node.completion_status}, ${node.success_status}` : undefined,
            score: text(node?.c_raw),
            scoreScaled: text(node?.scaled),
            scoreMin: text(node?.c_min),
            scoreMax: text(node?.c_max),
            location: node?.location,
            exit: node?.c_exit,
            totalSeconds: toSeconds(node?.total_time),
            suspendData: node?.suspend_data ?? '',
            comments: comments.map(row => row.c_comment),
            interactions: interactions.map(row => ({
                id: row.id,
                type: row.c_type,
                response: row.learner_response,
                result: row.result,
                time: row.c_timestamp
            })),
            patterns,
            // Without a status: the objective of an interaction, which ILIAS stores apart from it
            objectives: objectives.filter(row => row.success_status).map(row => ({ id: row.id, status: row.success_status, score: text(row.c_raw) }))
        };
    }
};

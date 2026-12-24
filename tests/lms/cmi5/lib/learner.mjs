/**
 * A learner with a registration for a freshly imported package.
 *
 *   const learner = await enroll({ course: 'scored', moveOn: 'Passed' });
 *   const window = await learner.launch();
 *   ...
 *   const record = await learner.record();
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, inject, onTestFinished } from 'vitest';
import { CourseWindow, launchBrowser } from './browser.mjs';
import { checkCmi5Rules, isCmi5Defined, sessionOf, verbOf, EXTENSIONS } from './cmi5-rules.mjs';
import { readPackage } from './packages.mjs';
import { Player } from './player.mjs';
import { readCourseRequests, readStatements } from './records.mjs';
import { sleep, until } from './env.mjs';

const ARTIFACTS = fileURLToPath(new URL('../.artifacts/', import.meta.url));

/** Call once per test file. Returns enroll(). */
export function useLearners(browserOptions) {
    let browser;
    beforeAll(async () => { browser = await launchBrowser(browserOptions); });
    afterAll(async () => { await browser?.close(); });

    return async function enroll({ course = 'scored', moveOn, masteryScore } = {}) {
        const player = new Player(inject('playerToken'));
        const actor = { objectType: 'Agent', account: { homePage: 'https://lms.example', name: randomUUID() } };
        const imported = await player.importZip(readPackage(course, { moveOn, masteryScore }));
        const { code } = await player.register(imported.id, actor);
        const context = await browser.createBrowserContext();
        const learner = new Learner({ player, actor, imported, code, context, masteryScore });
        onTestFinished(async ({ task }) => {
            if (task.result?.state === 'fail') await learner.saveArtifacts(task.name);
            await context.close().catch(() => { /* A crashed page can hold it up */ });
        });
        return learner;
    };
}

class Learner {
    constructor({ player, actor, imported, code, context, masteryScore }) {
        Object.assign(this, { player, actor, imported, context, masteryScore });
        this.registration = code;
        this.windows = [];
        [this.au] = imported.metadata.aus;
        /** Requests the player refused that a test expects: (request) => boolean */
        this.expectRefused = () => false;
    }

    async launch({ launchMode = 'Normal' } = {}) {
        const { id, url } = await this.player.launch(this.imported.id, {
            actor: this.actor, registration: this.registration, launchMode: launchMode || undefined
        });
        const window = await CourseWindow.open(this.context, url);
        window.sessionId = id;
        window.launchUrl = url;
        this.windows.push(window);
        return window;
    }

    statements() {
        return readStatements(this.registration);
    }

    requests() {
        return readCourseRequests(this.registration);
    }

    /** Waits until a statement with this verb is stored for the activity itself. */
    async waitForStatement(verb, { count = 1, timeout } = {}) {
        await until(async () => (await this.statements())
            .filter(statement => isCmi5Defined(statement) && verbOf(statement) === verb).length >= count,
        `${count} ${verb} statement(s) in the LRS`, { timeout });
    }

    /** Waits until the course has sent nothing for a moment and everything is answered. */
    async settle(quietMs = 700) {
        let previous = -1;
        await until(async () => {
            const requests = await this.requests();
            const isQuiet = requests.length === previous && requests.every(({ status, outage }) => status !== null || outage);
            previous = requests.length;
            if (!isQuiet) await sleep(quietMs);
            return isQuiet;
        }, 'the requests of the course to finish', { timeout: 30000 });
    }

    /**
     * Everything that was stored, after checking it against the cmi5 rules and
     * that the player refused nothing.
     */
    async record() {
        await this.settle();
        const [statements, requests, registration] = await Promise.all([
            this.statements(), this.requests(), this.player.registration(this.registration)
        ]);

        const refused = requests.filter(entry => entry.status >= 400 && !(entry.status === 404 && entry.method === 'GET') && !this.expectRefused(entry));
        if (refused.length) {
            throw new Error(`The player refused ${refused.length} request(s) of the course:\n${refused
                .map(entry => `  ${entry.at} ${entry.method} ${entry.path} ${entry.stateId || (entry.verbs || []).join(', ')}: ${entry.status} ${entry.answer}`).join('\n')}`);
        }
        checkCmi5Rules(statements, {
            actor: this.actor, activityId: this.au.lmsId, publisherId: this.au.id, masteryScore: this.masteryScore
        });

        const sessionIds = [...new Set(statements.filter(statement => verbOf(statement) === 'launched').map(sessionOf))];
        return {
            statements,
            requests,
            au: registration.aus[0],
            sessions: sessionIds.map(id => {
                const session = statements.filter(statement => sessionOf(statement) === id);
                return {
                    id,
                    mode: session[0].context.extensions[`${EXTENSIONS}launchmode`],
                    /** The cmi5-defined verbs in stored order, LMS statements included */
                    verbs: session.filter(isCmi5Defined).map(verbOf),
                    find: verb => session.find(statement => isCmi5Defined(statement) && verbOf(statement) === verb),
                    /** Detail statements, e.g. details('answered') */
                    details: verb => session.filter(statement => !isCmi5Defined(statement) && verbOf(statement) === verb)
                };
            })
        };
    }

    async saveArtifacts(testName) {
        const dir = path.join(ARTIFACTS, testName.replace(/[^a-z0-9]+/gi, '-').slice(0, 100));
        fs.mkdirSync(dir, { recursive: true });
        const save = async (name, read) => {
            try {
                fs.writeFileSync(path.join(dir, name), JSON.stringify(await read(), null, 2));
            } catch (error) {
                fs.writeFileSync(path.join(dir, name), String(error));
            }
        };
        await save('statements.json', () => this.statements());
        await save('requests.json', () => this.requests());
        await save('registration.json', () => this.player.registration(this.registration));
        for (const [index, window] of this.windows.entries()) {
            const name = `window-${index + 1}`;
            await save(`${name}-session.json`, () => this.player.session(window.sessionId));
            fs.writeFileSync(path.join(dir, `${name}-console.txt`), window.console.join('\n'));
            if (window.page.isClosed()) continue;
            await Promise.race([
                window.page.screenshot({ path: path.join(dir, `${name}.png`) }).catch(() => { /* Crashed page */ }),
                sleep(5000)
            ]);
        }
    }
}

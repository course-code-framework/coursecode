/**
 * The cmi5 rules for a registration's statements, as the content test suite
 * (CATAPULT cts/) judges them, plus consistency of times and durations.
 * Section numbers are from the cmi5 specification.
 */
import { expect } from 'vitest';

const CMI5 = 'https://w3id.org/xapi/cmi5/context/categories/cmi5';
const MOVE_ON = 'https://w3id.org/xapi/cmi5/context/categories/moveon';
export const EXTENSIONS = 'https://w3id.org/xapi/cmi5/context/extensions/';
const AU_VERBS = ['initialized', 'completed', 'passed', 'failed', 'terminated'].map(verb => `http://adlnet.gov/expapi/verbs/${verb}`);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Clocks and rounding: comment and interaction times have whole seconds. */
const TOLERANCE_MS = 1500;

export const verbOf = statement => statement.verb.id.split('/').pop();
export const sessionOf = statement => statement.context?.extensions?.[`${EXTENSIONS}sessionid`];
const categoriesOf = statement => (statement.context?.contextActivities?.category || []).map(({ id }) => id);
export const isCmi5Defined = statement => categoriesOf(statement).includes(CMI5);

export function durationMs(duration) {
    const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(duration);
    if (!match) throw new Error(`Not an ISO 8601 duration: ${duration}`);
    const [, hours = 0, minutes = 0, seconds = 0] = match.map(Number).map(value => value || 0);
    return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

const count = (statements, verb) => statements.filter(statement => verbOf(statement) === verb).length;
const time = statement => Date.parse(statement.timestamp);

function checkCommon(statement, { actor, activityId, publisherId }) {
    const name = verbOf(statement);
    expect(statement.id, `${name}: id (9.1)`).toMatch(UUID);
    expect(statement.timestamp, `${name}: UTC timestamp (9.7)`).toMatch(/(Z|\+00:?00)$/);
    expect(statement.actor.account, `${name}: actor (9.2)`).toEqual(actor.account);
    expect(statement.context.contextActivities.grouping, `${name}: publisher id from the context template (10.2.1)`)
        .toEqual(expect.arrayContaining([expect.objectContaining({ id: publisherId })]));
    expect(statement.object.id, `${name}: about this activity`).toMatch(new RegExp(`^${activityId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|$)`));
}

function checkDefined(statement, { initialized, masteryScore }) {
    const verb = verbOf(statement);
    const result = statement.result || {};
    const isMoveOn = ['completed', 'passed', 'failed'].includes(verb);
    expect(AU_VERBS, 'cmi5-defined verb (9.3)').toContain(statement.verb.id);
    expect(categoriesOf(statement), `${verb}: categories (9.6.2)`).toEqual(isMoveOn ? [CMI5, MOVE_ON] : [CMI5]);
    expect(result.completion, `${verb}: completion (9.5.3)`).toBe(verb === 'completed' ? true : undefined);
    expect(result.success, `${verb}: success (9.5.2)`).toBe({ passed: true, failed: false }[verb]);

    const isResult = ['passed', 'failed'].includes(verb);
    if (!isResult) expect(result.score, `${verb}: no score (9.5.1)`).toBeUndefined();
    if (result.score) {
        expect(result.score.scaled).toBeGreaterThanOrEqual(0);
        expect(result.score.scaled).toBeLessThanOrEqual(1);
        if (masteryScore !== undefined) {
            expect(result.score.scaled >= masteryScore, `${verb}: score against the mastery score (9.3.4, 9.3.5)`).toBe(verb === 'passed');
        }
    }
    expect(statement.context.extensions[`${EXTENSIONS}masteryscore`], `${verb}: mastery score (9.6.3.2)`)
        .toBe(isResult ? masteryScore : undefined);

    if (verb === 'initialized') return;
    const elapsed = time(statement) - time(initialized);
    expect(Math.abs(durationMs(result.duration) - elapsed), `${verb}: duration ${result.duration} against ${elapsed} ms (9.5.4)`)
        .toBeLessThan(TOLERANCE_MS);
}

/**
 * @param {object[]} statements - All statements of one registration, as stored
 * @param {object} launch - { actor, activityId, publisherId, masteryScore }
 */
export function checkCmi5Rules(statements, launch) {
    const own = statements.filter(statement => !['launched', 'abandoned', 'satisfied', 'waived'].includes(verbOf(statement)));
    const defined = own.filter(isCmi5Defined);

    expect(count(defined, 'completed'), 'one Completed per registration (9.3)').toBeLessThanOrEqual(1);
    expect(count(defined, 'passed'), 'one Passed per registration (9.3)').toBeLessThanOrEqual(1);
    const afterPassed = defined.slice(defined.findIndex(statement => verbOf(statement) === 'passed') + 1);
    if (count(defined, 'passed')) expect(count(afterPassed, 'failed'), 'no Failed after Passed (9.3)').toBe(0);

    for (const sessionId of new Set(statements.map(sessionOf))) {
        const session = own.filter(statement => sessionOf(statement) === sessionId);
        if (!session.length) continue;
        const sessionDefined = session.filter(isCmi5Defined);
        const [initialized] = session;
        const launched = statements.find(statement => sessionOf(statement) === sessionId && verbOf(statement) === 'launched');
        expect(launched, 'every session was launched by the LMS').toBeDefined();
        const mode = launched.context.extensions[`${EXTENSIONS}launchmode`];

        expect(verbOf(initialized), 'Initialized comes first (9.3.2)').toBe('initialized');
        expect(count(sessionDefined, 'initialized'), 'one Initialized per session').toBe(1);
        expect(count(sessionDefined, 'terminated'), 'one Terminated per session at most').toBeLessThanOrEqual(1);
        if (count(sessionDefined, 'terminated')) expect(verbOf(session.at(-1)), 'Terminated comes last (9.3.8)').toBe('terminated');
        expect(count(sessionDefined, 'passed') + count(sessionDefined, 'failed'), 'one result per session (9.3)').toBeLessThanOrEqual(1);
        if (mode !== 'Normal') {
            expect(sessionDefined.map(verbOf).filter(verb => !['initialized', 'terminated'].includes(verb)), `no outcomes in ${mode} mode (10.2.2)`).toEqual([]);
        }

        let previous = time(launched);
        for (const statement of session) {
            checkCommon(statement, launch);
            if (!isCmi5Defined(statement)) {
                expect(categoriesOf(statement), 'moveOn category only on cmi5-defined statements (9.6.2.2)').not.toContain(MOVE_ON);
                expect(time(statement), `${verbOf(statement)}: within the session`).toBeGreaterThan(time(initialized) - TOLERANCE_MS);
                expect(time(statement), `${verbOf(statement)}: within the session`).toBeLessThan(time(session.at(-1)) + TOLERANCE_MS);
                continue;
            }
            checkDefined(statement, { initialized, masteryScore: launch.masteryScore });
            expect(time(statement), `${verbOf(statement)}: timestamps in order`).toBeGreaterThanOrEqual(previous);
            previous = time(statement);
        }
    }
}
